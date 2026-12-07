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
import { findScrollableAncestor, harvestVirtualizedConversation } from '@/core/extraction/virtual-scroller';
import type {
  AdapterDiagnosticReport,
  NormalizedArtifact,
  NormalizedAttachment,
  NormalizedConversation,
  NormalizedMessage,
  NormalizedProject,
} from '@/core/schema';
import { validateConversation } from '@/core/schema';

export class GeminiAdapter implements PlatformAdapter {
  readonly id: PlatformId = 'gemini';
  readonly name = 'Google Gemini';
  readonly version = '1.0.0';

  detectPlatform(url: string): boolean {
    try {
      return new URL(url).hostname.toLowerCase() === 'gemini.google.com';
    } catch {
      return url.includes('gemini.google.com');
    }
  }

  detectSurface(url: string, doc: Document): string {
    try {
      const p = new URL(url).pathname.toLowerCase();
      if (p.includes('/gem')) return 'gems';
      if (p.includes('/canvas')) return 'canvas';
    } catch {
      /* ignore */
    }
    if (doc.querySelector('canvas-panel, [data-testid*="canvas"]')) return 'canvas';
    if (doc.querySelector('[data-testid*="live-audio"], .gemini-live-active')) return 'live';
    return 'chat';
  }

  discoverConversations(doc: Document, url: string): DiscoveredConversationSummary[] {
    const out: DiscoveredConversationSummary[] = [];
    const seen = new Set<string>();
    for (const a of Array.from(doc.querySelectorAll('a[href*="/app/"]'))) {
      const href = a.getAttribute('href') || '';
      const m = href.match(/\/app\/([A-Za-z0-9_-]+)/);
      if (!m?.[1] || seen.has(m[1])) continue;
      seen.add(m[1]);
      out.push({
        id: m[1],
        platform: 'gemini',
        title: (a.textContent || '').trim() || m[1],
        url: href.startsWith('http') ? href : new URL(href, url).toString(),
      });
    }
    return out;
  }

  discoverProjects(doc: Document, _url: string): NormalizedProject[] {
    const out: NormalizedProject[] = [];
    for (const g of Array.from(doc.querySelectorAll('gem-tile, [data-testid*="gem"]'))) {
      out.push({
        id: g.getAttribute('data-id') || `gem_${out.length + 1}`,
        platform: 'gemini',
        title: (g.textContent || '').trim() || 'Gem',
        instructions: g.getAttribute('data-instructions') || undefined,
      });
    }
    return out;
  }

  inspectMetadata(doc: Document, url: string): ConversationMetadata {
    const m = url.match(/\/app\/([A-Za-z0-9_-]+)/);
    return {
      id: m?.[1] || 'current',
      platform: 'gemini',
      surface: this.detectSurface(url, doc),
      title: doc.querySelector('title')?.textContent?.trim() || 'Gemini',
      url,
    };
  }

  async extractConversation(ctx: ExtractionContext): Promise<NormalizedConversation> {
    const { doc, url } = ctx;
    const meta = this.inspectMetadata(doc, url);
    const conversationId = meta.id;
    const first = doc.querySelector('user-query, model-response');
    const scrollContainer =
      (doc.querySelector('infinite-scroller, main') as HTMLElement) || findScrollableAncestor(first);

    const collectVisible = () => {
      const nodes = Array.from(doc.querySelectorAll('user-query, model-response'));
      return nodes.map((el, idx) => {
        const messageId = el.getAttribute('data-message-id') || `gemini_msg_${idx}`;
        const role: 'user' | 'assistant' =
          el.tagName.toLowerCase() === 'user-query' ? 'user' : 'assistant';
        const explicitOrder = Number(el.getAttribute('data-turn-index'));
        const orderHint =
          Number.isFinite(explicitOrder) && el.hasAttribute('data-turn-index')
            ? explicitOrder
            : (scrollContainer ? Math.max(0, Math.floor(scrollContainer.scrollTop)) : 0) * 1000 + idx;
        const parsed = parseDomElementToBlocks(el, {
          platform: 'gemini',
          conversationId,
          messageId,
        });
        return {
          stableKey: messageId,
          orderHint,
          data: { messageId, role, parsed },
        };
      });
    };

    const result = await harvestVirtualizedConversation({
      scrollContainer,
      collectVisible,
      stepDelayMs: ctx.stepDelayMs ?? 0,
      signal: ctx.signal,
      onProgress: ctx.onProgress,
      isAtBeginning: () => !scrollContainer || scrollContainer.scrollTop <= 1,
    });

    const attachments: NormalizedAttachment[] = [...this.collectAttachments(doc, conversationId)];
    const citations: NonNullable<NormalizedConversation['citations']> = [];
    const media: NonNullable<NormalizedConversation['media']> = [];
    const messages: NormalizedMessage[] = result.items.map((d) => {
      attachments.push(...d.parsed.attachments);
      citations.push(...d.parsed.citations);
      media.push(...d.parsed.media);
      return {
        id: d.messageId,
        role: d.role,
        blocks: d.parsed.blocks.length > 0 ? d.parsed.blocks : [{ type: 'text', text: '' }],
        attachmentIds: d.parsed.attachments.map((a) => a.id),
        citationIds: d.parsed.citations.map((c) => c.id),
      };
    });

    const artifacts = this.extractArtifacts(doc, conversationId);

    return validateConversation({
      id: conversationId,
      platform: 'gemini',
      title: meta.title,
      sourceUrl: url,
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
    const panels = Array.from(doc.querySelectorAll('canvas-panel, [data-testid*="canvas"]'));
    panels.forEach((c, idx) => {
      const codeEl = c.querySelector('pre code, pre');
      const content = (codeEl?.textContent || c.textContent || '').trim();
      out.push({
        id: `gemini_canvas_${idx + 1}`,
        title: c.querySelector('h1,h2,h3')?.textContent?.trim() || `Gemini Canvas ${idx + 1}`,
        kind: codeEl ? 'code' : 'canvas',
        currentRevision: 1,
        revisions: [{ revision: 1, content }],
      });
    });
    return out;
  }

  collectAttachments(doc: Document, conversationId: string): NormalizedAttachment[] {
    const out: NormalizedAttachment[] = [];
    let seq = 0;
    for (const a of Array.from(doc.querySelectorAll('a[href*="googleusercontent.com"], a[download]'))) {
      const href = a.getAttribute('href') || '';
      const allowlisted = isAllowedAttachmentUrlForPlatform('gemini', href);
      seq += 1;
      const rawName = a.getAttribute('download') || (a.textContent || '').trim() || `gemini_file_${seq}`;
      out.push({
        id: `gemini_att_${seq}`,
        originalFilename: rawName,
        safeFilename: sanitizeSafeFilename(rawName, `gemini_file_${seq}`),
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
        'rich-textarea div.ql-editor[contenteditable="true"]',
        'div.ql-editor[role="textbox"][contenteditable="true"]',
        '[contenteditable="true"]',
      ],
      submitButton: ['button[aria-label*="Send"]', 'button.send-button'],
      fileInput: ['input[type="file"]'],
      stopButton: ['button[aria-label*="Stop"]'],
      errorBanner: ['[role="alert"]'],
    };
  }

  runDiagnostics(doc: Document, _url: string): AdapterDiagnosticReport {
    const issues: string[] = [];
    if (!doc.querySelector('infinite-scroller, main')) issues.push('missing transcript container');
    if (!doc.querySelector('user-query, model-response')) issues.push('unrecognized message structure');
    if (!doc.querySelector('rich-textarea, .ql-editor, [contenteditable="true"]')) issues.push('missing composer');
    const ok = issues.length === 0;
    return { platform: 'gemini', ok, message: ok ? 'OK' : issues.join('; '), details: { issues } };
  }
}

export function importGeminiTakeoutExport(rawJson: unknown): NormalizedConversation[] {
  const arr = Array.isArray(rawJson)
    ? rawJson
    : Array.isArray((rawJson as Record<string, unknown>)?.conversations)
      ? ((rawJson as Record<string, unknown>).conversations as unknown[])
      : [];

  return arr.map((item, idx) => {
    const c = item as Record<string, unknown>;
    const rawMsgs = Array.isArray(c.messages)
      ? (c.messages as Array<Record<string, unknown>>)
      : Array.isArray(c.turns)
        ? (c.turns as Array<Record<string, unknown>>)
        : [];
    const messages: NormalizedMessage[] = rawMsgs.map((m, i) => {
      const roleStr = String(m.role || (i % 2 === 0 ? 'user' : 'assistant')).toLowerCase();
      const role: NormalizedMessage['role'] =
        roleStr === 'model' || roleStr === 'assistant' ? 'assistant' : 'user';
      const parts = Array.isArray(m.parts) ? (m.parts as Array<Record<string, unknown>>).map((p) => String(p.text || '')).join('\n') : '';
      const text = parts || (typeof m.text === 'string' ? m.text : typeof m.content === 'string' ? m.content : '');
      return {
        id: String(m.id || `gemini_m_${i}`),
        role,
        blocks: [{ type: 'markdown', markdown: text }],
      };
    });
    return validateConversation({
      id: String(c.id || `gemini_conv_${idx}`),
      platform: 'gemini',
      title: typeof c.title === 'string' ? c.title : 'Gemini Conversation',
      messages,
      extractionReport: { completeness: 'complete' },
    });
  });
}
