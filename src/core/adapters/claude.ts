import type {
  ConversationMetadata,
  DiscoveredConversationSummary,
  ExtractionContext,
  InteractionSelectors,
  PlatformAdapter,
} from '@/core/adapters/types';
import type { PlatformId } from '@/core/capabilities/registry';
import { isAllowedAttachmentUrlForPlatform } from '@/core/capabilities/registry';
import { parseDomElementToBlocks, sanitizeSafeFilename } from '@/core/extraction/dom-parser';
import {
  findScrollableAncestor,
  harvestVirtualizedConversation,
  isColumnReverseScroller,
} from '@/core/extraction/virtual-scroller';
import type {
  AdapterDiagnosticReport,
  ArtifactRevision,
  NormalizedArtifact,
  NormalizedAttachment,
  NormalizedConversation,
  NormalizedMessage,
  NormalizedProject,
} from '@/core/schema';
import { validateConversation } from '@/core/schema';

export class ClaudeAdapter implements PlatformAdapter {
  readonly id: PlatformId = 'claude';
  readonly name = 'Claude';
  readonly version = '1.0.0';

  detectPlatform(url: string): boolean {
    try {
      return new URL(url).hostname.toLowerCase() === 'claude.ai';
    } catch {
      return url.includes('claude.ai');
    }
  }

  detectSurface(url: string, doc: Document): string {
    try {
      const p = new URL(url).pathname.toLowerCase();
      if (p.includes('/project')) return 'projects';
      if (p.includes('/design') || p.includes('/cowork') || p.includes('/code')) return 'design';
    } catch {
      /* ignore */
    }
    if (doc.querySelector("[data-testid*='artifact'], .artifact-panel")) return 'artifacts';
    return 'chat';
  }

  discoverConversations(doc: Document, url: string): DiscoveredConversationSummary[] {
    const out: DiscoveredConversationSummary[] = [];
    const seen = new Set<string>();
    for (const a of Array.from(doc.querySelectorAll('a[href*="/chat/"]'))) {
      const href = a.getAttribute('href') || '';
      const m = href.match(/\/chat\/([A-Za-z0-9-]+)/);
      if (!m?.[1] || seen.has(m[1])) continue;
      seen.add(m[1]);
      out.push({
        id: m[1],
        platform: 'claude',
        title: (a.textContent || '').trim() || m[1],
        url: href.startsWith('http') ? href : new URL(href, url).toString(),
      });
    }
    return out;
  }

  discoverProjects(doc: Document, _url: string): NormalizedProject[] {
    const out: NormalizedProject[] = [];
    const seen = new Set<string>();
    for (const a of Array.from(doc.querySelectorAll('a[href*="/project/"]'))) {
      const href = a.getAttribute('href') || '';
      const m = href.match(/\/project\/([A-Za-z0-9-]+)/);
      if (!m?.[1] || seen.has(m[1])) continue;
      seen.add(m[1]);
      out.push({
        id: m[1],
        platform: 'claude',
        title: (a.textContent || '').trim() || m[1],
      });
    }
    const title = doc.querySelector('[data-testid*="project-title"], h1')?.textContent?.trim();
    const instructions = doc
      .querySelector('[data-testid*="instructions"], [data-testid*="project-instructions"]')
      ?.textContent?.trim();
    const fileLabels = Array.from(
      doc.querySelectorAll('[data-testid*="knowledge"], [data-testid*="project-file"]')
    )
      .map((e) => (e.textContent || '').trim())
      .filter(Boolean);
    if (title && !out.some((p) => p.title === title)) {
      out.unshift({
        id: 'current',
        platform: 'claude',
        title,
        instructions,
        fileRefs: fileLabels.length > 0 ? fileLabels : undefined,
      });
    }
    return out;
  }

  inspectMetadata(doc: Document, url: string): ConversationMetadata {
    const idMatch = url.match(/\/chat\/([A-Za-z0-9-]+)/);
    const projectMatch = url.match(/\/project\/([A-Za-z0-9-]+)/);
    return {
      id: idMatch?.[1] || 'current',
      platform: 'claude',
      surface: this.detectSurface(url, doc),
      title: doc.querySelector('title')?.textContent?.trim() || 'Claude',
      url,
      projectId: projectMatch?.[1],
    };
  }

  async extractConversation(ctx: ExtractionContext): Promise<NormalizedConversation> {
    const { doc, url } = ctx;
    const meta = this.inspectMetadata(doc, url);
    const conversationId = meta.id;
    const firstTurn = doc.querySelector(
      "[data-testid='user-message'], [data-testid='transcript-row'], .font-claude-message"
    );
    const scrollContainer =
      (doc.querySelector('main [data-testid="transcript-scroller"], main') as HTMLElement) ||
      findScrollableAncestor(firstTurn);
    const reversed = scrollContainer ? isColumnReverseScroller(scrollContainer) : false;

    const collectVisible = () => {
      const nodes = Array.from(
        doc.querySelectorAll(
          "[data-testid='user-message'], [data-testid='transcript-row'], .font-claude-message"
        )
      );
      return nodes.map((el, idx) => {
        const messageId =
          el.getAttribute('data-message-id') ||
          el.getAttribute('data-row-id') ||
          `claude_msg_${idx}`;
        const explicitOrder = Number(el.getAttribute('data-turn-index'));
        const orderHint =
          Number.isFinite(explicitOrder) && el.hasAttribute('data-turn-index')
            ? explicitOrder
            : (scrollContainer ? Math.floor(Math.abs(scrollContainer.scrollTop)) : 0) * 1000 + idx;
        const isUser =
          el.matches("[data-testid='user-message']") ||
          el.getAttribute('data-author') === 'user' ||
          Boolean(el.querySelector("[data-testid='user-message']"));
        const parsed = parseDomElementToBlocks(el, {
          platform: 'claude',
          conversationId,
          messageId,
        });
        return {
          stableKey: messageId,
          orderHint,
          data: {
            messageId,
            role: (isUser ? 'user' : 'assistant') as 'user' | 'assistant',
            authorModel: el.getAttribute('data-model') || undefined,
            parsed,
          },
        };
      });
    };

    const result = await harvestVirtualizedConversation({
      scrollContainer,
      collectVisible,
      stepDelayMs: ctx.stepDelayMs ?? 0,
      signal: ctx.signal,
      onProgress: ctx.onProgress,
      isAtBeginning: () => {
        if (!scrollContainer) return true;
        const maxTravel = Math.max(0, scrollContainer.scrollHeight - scrollContainer.clientHeight);
        return reversed
          ? Math.abs(scrollContainer.scrollTop) >= Math.max(0, maxTravel - 2)
          : scrollContainer.scrollTop <= 1;
      },
    });

    const attachments: NormalizedAttachment[] = [...this.collectAttachments(doc, conversationId)];
    const citations: NonNullable<NormalizedConversation['citations']> = [];
    const media: NonNullable<NormalizedConversation['media']> = [];
    const messages: NormalizedMessage[] = result.items.map((item) => {
      attachments.push(...item.parsed.attachments);
      citations.push(...item.parsed.citations);
      media.push(...item.parsed.media);
      return {
        id: item.messageId,
        role: item.role,
        authorModel: item.authorModel,
        blocks:
          item.parsed.blocks.length > 0
            ? item.parsed.blocks
            : [{ type: 'text', text: '' }],
        attachmentIds: item.parsed.attachments.map((a) => a.id),
        citationIds: item.parsed.citations.map((c) => c.id),
      };
    });

    const artifacts = this.extractArtifacts(doc, conversationId);

    return validateConversation({
      id: conversationId,
      platform: 'claude',
      title: meta.title,
      sourceUrl: url,
      projectId: meta.projectId,
      messages,
      attachments,
      artifacts,
      citations,
      media,
      artifactIds: artifacts.map((a) => a.id),
      attachmentIds: attachments.map((a) => a.id),
      citationIds: citations.map((c) => c.id),
      mediaIds: media.map((m) => m.id),
      extractionReport: {
        completeness: result.completeness,
        warnings: result.warnings,
        totals: { messages: messages.length, artifacts: artifacts.length },
      },
    });
  }

  extractArtifacts(doc: Document, _conversationId: string): NormalizedArtifact[] {
    const out: NormalizedArtifact[] = [];
    const panels = Array.from(doc.querySelectorAll("[data-testid*='artifact'], .artifact-panel"));
    panels.forEach((panel, idx) => {
      const title =
        panel.querySelector('h1, h2, h3, [data-testid*="artifact-title"]')?.textContent?.trim() ||
        `Artifact ${idx + 1}`;
      const codeEl = panel.querySelector('pre code, code, pre');
      const content = (codeEl?.textContent || panel.textContent || '').trim();
      const rawKind = (panel.getAttribute('data-artifact-type') || '').toLowerCase();
      let kind: NormalizedArtifact['kind'] = 'document';
      if (rawKind.includes('react') || content.includes('export default function')) kind = 'react';
      else if (rawKind.includes('svg') || content.trimStart().startsWith('<svg')) kind = 'svg';
      else if (rawKind.includes('html') || content.trimStart().startsWith('<!doctype html')) kind = 'html';
      else if (rawKind.includes('mermaid')) kind = 'diagram';
      else if (codeEl) kind = 'code';

      const revMatch = (panel.textContent || '').match(/v(\d+)\s*(?:of|\/)\s*(\d+)/i);
      const currentRevision = revMatch?.[1] ? Number(revMatch[1]) : 1;
      const totalRevs = revMatch?.[2] ? Math.max(currentRevision, Number(revMatch[2])) : currentRevision;
      const revisions: ArtifactRevision[] = Array.from({ length: totalRevs }, (_, i) => ({
        revision: i + 1,
        content: i + 1 === currentRevision ? content : undefined,
        rawMeta: i + 1 === currentRevision ? { active: true } : { notLoadedInDom: true },
      }));

      out.push({
        id: `claude_art_${idx + 1}`,
        title,
        kind,
        language: codeEl?.className.match(/language-([a-z0-9_+-]+)/i)?.[1],
        currentRevision,
        revisions,
      });
    });
    return out;
  }

  collectAttachments(doc: Document, conversationId: string): NormalizedAttachment[] {
    const out: NormalizedAttachment[] = [];
    let seq = 0;
    for (const a of Array.from(doc.querySelectorAll('[data-testid*="attachment"] a[href], a[download]'))) {
      const href = a.getAttribute('href') || '';
      const allowlisted = isAllowedAttachmentUrlForPlatform('claude', href);
      seq += 1;
      const rawName = a.getAttribute('download') || (a.textContent || '').trim() || `attachment_${seq}`;
      out.push({
        id: `claude_att_${seq}`,
        originalFilename: rawName,
        safeFilename: sanitizeSafeFilename(rawName, `attachment_${seq}`),
        origin: 'uploaded',
        recoveryStatus: allowlisted ? 'metadata_only' : 'access_denied',
        sourceUrlAllowlisted: allowlisted,
        sourceConversationId: conversationId,
        rawMeta: { url: href },
      });
    }
    return out;
  }

  getInteractionSelectors(): InteractionSelectors {
    return {
      composer: [
        'div[data-testid="chat-input"][contenteditable="true"]',
        'div.tiptap.ProseMirror[contenteditable="true"]',
        '[contenteditable="true"]',
      ],
      submitButton: ['button[aria-label*="Send"]', 'button[data-testid="send-button"]'],
      fileInput: ['input[type="file"]'],
      stopButton: ['button[aria-label*="Stop"]', 'button[data-testid="stop-button"]'],
      errorBanner: ['[role="alert"]'],
    };
  }

  runDiagnostics(doc: Document, _url: string): AdapterDiagnosticReport {
    const issues: string[] = [];
    if (!doc.querySelector('main, [data-testid="transcript-scroller"]')) {
      issues.push('missing transcript container');
    }
    if (!doc.querySelector("[data-testid='user-message'], [data-testid='transcript-row'], .font-claude-message")) {
      issues.push('unrecognized message structure');
    }
    if (!doc.querySelector('div[data-testid="chat-input"], .ProseMirror, [contenteditable="true"]')) {
      issues.push('missing composer');
    }
    const ok = issues.length === 0;
    return {
      platform: 'claude',
      ok,
      message: ok ? 'OK' : issues.join('; '),
      details: { issues },
    };
  }
}

export function importClaudeOfficialExport(rawJson: unknown): NormalizedConversation[] {
  const arr = Array.isArray(rawJson)
    ? rawJson
    : Array.isArray((rawJson as Record<string, unknown>)?.conversations)
      ? ((rawJson as Record<string, unknown>).conversations as unknown[])
      : [];

  return arr.map((item, idx) => {
    const c = item as Record<string, unknown>;
    const rawMsgs = Array.isArray(c.chat_messages)
      ? (c.chat_messages as Array<Record<string, unknown>>)
      : Array.isArray(c.messages)
        ? (c.messages as Array<Record<string, unknown>>)
        : [];
    const messages: NormalizedMessage[] = rawMsgs.map((m, i) => {
      const sender = String(m.sender || m.role || 'user').toLowerCase();
      const role: NormalizedMessage['role'] =
        sender === 'human' || sender === 'user' ? 'user' : 'assistant';
      const text = typeof m.text === 'string' ? m.text : typeof m.content === 'string' ? m.content : '';
      return {
        id: String(m.uuid || m.id || `claude_m_${i}`),
        role,
        createdAt: typeof m.created_at === 'string' ? m.created_at : undefined,
        blocks: [{ type: 'markdown', markdown: text }],
      };
    });
    return validateConversation({
      id: String(c.uuid || c.id || `claude_conv_${idx}`),
      platform: 'claude',
      title: typeof c.name === 'string' ? c.name : typeof c.title === 'string' ? c.title : 'Claude Conversation',
      projectId: typeof c.project_uuid === 'string' ? c.project_uuid : undefined,
      createdAt: typeof c.created_at === 'string' ? c.created_at : undefined,
      updatedAt: typeof c.updated_at === 'string' ? c.updated_at : undefined,
      messages,
      extractionReport: { completeness: 'complete' },
    });
  });
}
