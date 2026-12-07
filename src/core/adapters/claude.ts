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

function fnv1aHash(input: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

/**
 * Queries top-level Claude message turn elements across legacy (.font-claude-message,
 * [data-testid="transcript-row"]) and modern (.font-claude-response, [data-is-streaming],
 * [data-testid="user-message"]) Claude web layouts, filtering out nested descendants so
 * every turn is captured once and never double-counted.
 */
function queryClaudeTurnNodes(doc: Document): Element[] {
  const selector = [
    "[data-testid='user-message']",
    "[data-testid='transcript-row']",
    '.font-claude-response',
    '.font-claude-message',
    '[data-is-streaming]',
    '[data-message-author-role]',
  ].join(', ');
  const raw = Array.from(doc.querySelectorAll(selector));
  if (raw.length === 0) return [];
  const rawSet = new Set<Element>(raw);
  return raw.filter((el) => {
    let parent = el.parentElement;
    while (parent) {
      if (rawSet.has(parent)) return false;
      parent = parent.parentElement;
    }
    return true;
  });
}

function claudeEntryFromHref(
  href: string,
  baseUrl: string
): { id: string; url: string; projectId?: string } | null {
  try {
    const u = new URL(href, baseUrl);
    if (u.hostname.toLowerCase() !== 'claude.ai') return null;
    const chatMatch = u.pathname.match(/^\/chat\/([A-Za-z0-9_-]{6,})\/?$/);
    if (chatMatch?.[1]) {
      return { id: chatMatch[1], url: `${u.origin}/chat/${chatMatch[1]}` };
    }
    const codeMatch = u.pathname.match(/^\/code\/([A-Za-z0-9_-]{6,})\/?$/);
    if (codeMatch?.[1]) {
      return { id: `code_${codeMatch[1]}`, url: `${u.origin}/code/${codeMatch[1]}` };
    }
    const designMatch = u.pathname.match(/^\/design\/([A-Za-z0-9_-]{6,})\/?$/);
    if (designMatch?.[1]) {
      return { id: `design_${designMatch[1]}`, url: `${u.origin}/design/${designMatch[1]}` };
    }
    return null;
  } catch {
    return null;
  }
}

export class ClaudeAdapter implements PlatformAdapter {
  readonly id: PlatformId = 'claude';
  readonly name = 'Claude';
  readonly version = '1.1.0';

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
      if (p.includes('/recents')) return 'recents';
      if (p.includes('/code')) return 'code';
      if (p.includes('/design') || p.includes('/cowork')) return 'design';
    } catch {
      /* ignore */
    }
    if (doc.querySelector("[data-testid*='artifact'], .artifact-panel, #markdown-artifact")) return 'artifacts';
    return 'chat';
  }

  discoverConversations(doc: Document, url: string): DiscoveredConversationSummary[] {
    const out: DiscoveredConversationSummary[] = [];
    const seen = new Set<string>();
    const activeProjectId = url.match(/\/project\/([A-Za-z0-9_-]+)/)?.[1];

    const addEntry = (id: string, title: string, fullUrl: string, projectId?: string) => {
      const key = id.toLowerCase();
      if (!id || seen.has(key)) return;
      seen.add(key);
      out.push({
        id,
        platform: 'claude',
        title: title.replace(/\s+/g, ' ').trim() || id,
        url: fullUrl,
        projectId: projectId || activeProjectId,
      });
    };

    for (const a of Array.from(doc.querySelectorAll('a[href*="/chat/"], a[href*="/code/"], a[href*="/design/"]'))) {
      const href = a.getAttribute('href') || '';
      const parsed = claudeEntryFromHref(href, url);
      if (!parsed) continue;
      const titleEl = a.querySelector('span, div, p');
      const label = (titleEl?.textContent || a.getAttribute('aria-label') || a.textContent || '').trim();
      const projAncestor = a.closest('[data-project-id]')?.getAttribute('data-project-id') || undefined;
      addEntry(parsed.id, label, parsed.url, projAncestor);
    }

    // Always include the currently open Claude chat/code/design URL even when sidebar is collapsed
    const cur = claudeEntryFromHref(url, url);
    if (cur) {
      const meta = this.inspectMetadata(doc, url);
      addEntry(cur.id, meta.title || cur.id, cur.url, activeProjectId);
    }

    return out;
  }

  discoverProjects(doc: Document, url: string): NormalizedProject[] {
    const out: NormalizedProject[] = [];
    const seen = new Set<string>();
    for (const a of Array.from(doc.querySelectorAll('a[href*="/project/"]'))) {
      const href = a.getAttribute('href') || '';
      const m = href.match(/\/project\/([A-Za-z0-9_-]+)/);
      if (!m?.[1] || seen.has(m[1])) continue;
      seen.add(m[1]);
      let fullUrl = href;
      try {
        fullUrl = new URL(href, url).toString();
      } catch {
        /* keep raw */
      }
      out.push({
        id: m[1],
        platform: 'claude',
        title: (a.textContent || '').replace(/\s+/g, ' ').trim() || m[1],
        rawMeta: { url: fullUrl },
      });
    }
    const title = doc.querySelector('[data-testid*="project-title"], h1')?.textContent?.trim();
    const instructions = doc
      .querySelector('[data-testid*="instructions"], [data-testid*="project-instructions"]')
      ?.textContent?.trim();
    const fileLabels = Array.from(
      doc.querySelectorAll(
        '[data-testid*="knowledge"], [data-testid*="project-file"], [data-testid="file-thumbnail"]'
      )
    )
      .map((e) => (e.textContent || '').replace(/\s+/g, ' ').trim())
      .filter(Boolean);
    const currentProjId = url.match(/\/project\/([A-Za-z0-9_-]+)/)?.[1] || 'current';
    if (title && !out.some((p) => p.id === currentProjId || p.title === title)) {
      out.unshift({
        id: currentProjId,
        platform: 'claude',
        title,
        instructions,
        fileRefs: fileLabels.length > 0 ? fileLabels : undefined,
        rawMeta: { url },
      });
    }
    return out;
  }

  inspectMetadata(doc: Document, url: string): ConversationMetadata {
    const idMatch = url.match(/\/(?:chat|code|design)\/([A-Za-z0-9_-]+)/);
    const projectMatch = url.match(/\/project\/([A-Za-z0-9_-]+)/);
    const rawTitle = (doc.querySelector('title')?.textContent || '').trim();
    const cleanedTitle = rawTitle.replace(/\s*[-–—|]\s*Claude$/i, '').trim();
    const headerTitle = doc
      .querySelector('[data-testid="chat-title-button"], button[data-testid*="title"], header h1')
      ?.textContent?.trim();
    const title =
      (cleanedTitle && !/^claude$/i.test(cleanedTitle) ? cleanedTitle : '') ||
      headerTitle ||
      rawTitle ||
      'Claude';
    return {
      id: idMatch?.[1] || 'current',
      platform: 'claude',
      surface: this.detectSurface(url, doc),
      title,
      url,
      projectId: projectMatch?.[1],
    };
  }

  async extractConversation(ctx: ExtractionContext): Promise<NormalizedConversation> {
    const { doc, url } = ctx;
    const meta = this.inspectMetadata(doc, url);
    const conversationId = meta.id;

    const firstTurn = queryClaudeTurnNodes(doc)[0] ?? null;
    // CRITICAL: Resolve the scrollable ancestor of an actual message turn FIRST so we scroll
    // Claude's inner `overflow-y-auto`/`overflow-y-scroll` transcript container, NEVER the outer
    // fixed-height `<main>` shell (whose scrollHeight === clientHeight)!
    const scrollContainer = (() => {
      const fromTurn = findScrollableAncestor(firstTurn);
      if (fromTurn && fromTurn !== doc.documentElement && fromTurn !== doc.body) {
        return fromTurn;
      }
      const explicit = doc.querySelector(
        'main [data-testid="transcript-scroller"], [data-testid="transcript-scroller"], main'
      ) as HTMLElement | null;
      return explicit || fromTurn;
    })();
    const reversed = scrollContainer ? isColumnReverseScroller(scrollContainer) : false;

    const collectVisible = () => {
      const nodes = queryClaudeTurnNodes(doc);
      const seenPassKeys = new Map<string, number>();
      let prevSnippet = '';
      return nodes.map((el, idx) => {
        const isUser =
          el.matches("[data-testid='user-message']") ||
          el.getAttribute('data-author') === 'user' ||
          el.getAttribute('data-message-author-role') === 'user' ||
          Boolean(el.querySelector("[data-testid='user-message']"));
        const role: 'user' | 'assistant' = isUser ? 'user' : 'assistant';

        const rawText = (el.textContent || '').replace(/\s+/g, ' ').trim();
        const attrId = el.getAttribute('data-message-id') || el.getAttribute('data-row-id') || '';
        const baseKey =
          attrId ||
          `claude_${role}_${fnv1aHash(`${prevSnippet}|${rawText.slice(0, 180) || String(idx)}`)}`;
        const passOcc = seenPassKeys.get(baseKey) ?? 0;
        seenPassKeys.set(baseKey, passOcc + 1);
        const stableKey = passOcc === 0 ? baseKey : `${baseKey}_dup${passOcc}`;
        const messageId = attrId || stableKey;
        prevSnippet = rawText.slice(0, 48);

        const explicitOrder = Number(el.getAttribute('data-turn-index'));
        let rectTop: number | null = null;
        if (
          scrollContainer &&
          typeof el.getBoundingClientRect === 'function' &&
          typeof scrollContainer.getBoundingClientRect === 'function'
        ) {
          const elRect = el.getBoundingClientRect();
          const containerRect = scrollContainer.getBoundingClientRect();
          if (elRect.height > 0 || elRect.top !== 0 || containerRect.height > 0) {
            rectTop = Math.round(elRect.top - containerRect.top + scrollContainer.scrollTop);
          }
        }
        const orderHint =
          Number.isFinite(explicitOrder) && el.hasAttribute('data-turn-index')
            ? explicitOrder
            : rectTop !== null && Number.isFinite(rectTop)
              ? rectTop * 100 + idx
              : (scrollContainer ? Math.floor(Math.abs(scrollContainer.scrollTop)) : 0) * 1000 + idx;

        const parsed = parseDomElementToBlocks(el, {
          platform: 'claude',
          conversationId,
          messageId,
        });
        return {
          stableKey,
          orderHint,
          data: {
            messageId,
            role,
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
          : scrollContainer.scrollTop <= 2;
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
    const warnings = [...result.warnings, ...result.debugLog.map((l) => `[scroll] ${l}`)];
    if (meta.surface === 'code' || meta.surface === 'design') {
      warnings.push(
        `Extracted Claude ${meta.surface} surface from visible DOM; interactive sandboxed previews or remote git files not rendered in DOM cannot be read directly.`
      );
    }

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
        warnings,
        totals: { messages: messages.length, artifacts: artifacts.length, attachments: attachments.length },
      },
    });
  }

  extractArtifacts(doc: Document, _conversationId: string): NormalizedArtifact[] {
    const out: NormalizedArtifact[] = [];
    const seenTitles = new Set<string>();
    const panels = Array.from(
      doc.querySelectorAll(
        "[data-testid*='artifact-panel'], [data-testid*='artifact'], .artifact-panel, #markdown-artifact, .artifact-block-cell"
      )
    );
    const panelSet = new Set<Element>(panels);
    const topPanels = panels.filter((p) => {
      let cur = p.parentElement;
      while (cur) {
        if (panelSet.has(cur)) return false;
        cur = cur.parentElement;
      }
      return true;
    });

    topPanels.forEach((panel, idx) => {
      const title =
        panel.querySelector('h1, h2, h3, [data-testid*="artifact-title"], .font-medium')?.textContent?.trim() ||
        `Artifact ${idx + 1}`;
      const codeEl = panel.querySelector('pre code, code, pre');
      const content = (codeEl?.textContent || panel.textContent || '').trim();
      if (!content) return;
      const dedupeKey = `${title}::${content.slice(0, 120)}`;
      if (seenTitles.has(dedupeKey)) return;
      seenTitles.add(dedupeKey);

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
        id: `claude_art_${out.length + 1}`,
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
    const seen = new Set<string>();
    let seq = 0;

    for (const a of Array.from(doc.querySelectorAll('[data-testid*="attachment"] a[href], a[download]'))) {
      const href = a.getAttribute('href') || '';
      const rawName = a.getAttribute('download') || (a.textContent || '').trim() || `attachment_${seq + 1}`;
      const key = `${href}|${rawName}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const allowlisted = isAllowedAttachmentUrlForPlatform('claude', href);
      seq += 1;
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

    // Uploaded file chips / thumbnails without a direct download href
    for (const chip of Array.from(doc.querySelectorAll('[data-testid="file-thumbnail"], [data-testid*="file-card"]'))) {
      const label = (chip.getAttribute('aria-label') || chip.textContent || '').replace(/\s+/g, ' ').trim();
      if (!label || seen.has(`chip:${label}`)) continue;
      seen.add(`chip:${label}`);
      seq += 1;
      out.push({
        id: `claude_att_${seq}`,
        originalFilename: label.slice(0, 120),
        safeFilename: sanitizeSafeFilename(label.slice(0, 120), `attachment_${seq}`),
        origin: 'uploaded',
        recoveryStatus: 'metadata_only',
        sourceUrlAllowlisted: true,
        sourceConversationId: conversationId,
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

  runDiagnostics(doc: Document, url: string): AdapterDiagnosticReport {
    const issues: string[] = [];
    const surface = this.detectSurface(url, doc);
    const turnCount = queryClaudeTurnNodes(doc).length;
    const sidebarCount = doc.querySelectorAll('a[href*="/chat/"], a[href*="/code/"], a[href*="/design/"]').length;
    if (!doc.querySelector('main, [data-testid="transcript-scroller"]')) {
      issues.push('missing transcript container');
    }
    if (turnCount === 0 && surface !== 'recents' && surface !== 'projects') {
      issues.push('unrecognized message structure (open a chat with messages)');
    }
    if (!doc.querySelector('div[data-testid="chat-input"], .ProseMirror, [contenteditable="true"]') && surface === 'chat') {
      issues.push('missing composer');
    }
    const ok = issues.length === 0;
    return {
      platform: 'claude',
      ok,
      message: ok
        ? `OK (${turnCount} message turns, ${sidebarCount} chats visible, surface=${surface})`
        : issues.join('; '),
      details: { issues, turnCount, sidebarCount, surface },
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
