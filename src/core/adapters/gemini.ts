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

function fnv1aHash(input: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

function normalizeGeminiId(raw: string): string {
  const cleaned = raw.trim().replace(/^c_/i, '');
  if (!/^[A-Za-z0-9_-]{6,64}$/.test(cleaned)) return '';
  return cleaned;
}

/** Returns the conversation id only for genuine Gemini chat paths (/app/<id>, /u/N/app/<id>) on gemini.google.com. */
function geminiChatIdFromHref(href: string, baseUrl: string): string {
  try {
    const u = new URL(href, baseUrl);
    if (u.hostname.toLowerCase() !== 'gemini.google.com') return '';
    return u.pathname.match(/^(?:\/u\/\d+)?\/app\/([A-Za-z0-9_-]{6,64})\/?$/)?.[1] ?? '';
  } catch {
    return '';
  }
}

function canonicalUrlKey(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    return `${u.origin}${u.pathname}`.replace(/\/+$/, '').toLowerCase();
  } catch {
    return rawUrl.trim().toLowerCase();
  }
}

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
    const seenIds = new Set<string>();
    const seenUrls = new Set<string>();
    const handledElements = new WeakSet<Element>();

    const buildAccountPrefix = (): { origin: string; acctPrefix: string } => {
      try {
        const u = new URL(url);
        const acctPrefix = u.pathname.match(/^(\/u\/\d+)/)?.[1] ?? '';
        return { origin: u.origin, acctPrefix };
      } catch {
        return { origin: 'https://gemini.google.com', acctPrefix: '' };
      }
    };

    const addEntry = (rawId: string, title: string, href: string) => {
      const id = normalizeGeminiId(rawId);
      if (!id) return;
      const idKey = id.toLowerCase();
      if (seenIds.has(idKey)) return;

      let fullUrl = href;
      try {
        fullUrl = href.startsWith('http') ? href : new URL(href, url).toString();
      } catch {
        /* keep raw */
      }
      const urlKey = canonicalUrlKey(fullUrl);
      if (seenUrls.has(urlKey)) return;

      seenIds.add(idKey);
      seenUrls.add(urlKey);
      out.push({
        id,
        platform: 'gemini',
        title: title.replace(/\s+/g, ' ').trim() || id,
        url: fullUrl,
      });
    };

    // 1) Sidebar conversation anchor links (standard Gemini & /u/N/app/<id> accounts)
    const linkSelectors = [
      'a[href*="/app/"]',
      'conversations-list a[href]',
      '[data-test-id="conversation"] a[href]',
      'a[data-test-id="conversation"]',
    ].join(', ');
    for (const a of Array.from(doc.querySelectorAll(linkSelectors))) {
      const href = a.getAttribute('href') || '';
      const chatId = geminiChatIdFromHref(href, url);
      if (!chatId) continue;
      handledElements.add(a);
      const container = a.closest('[data-test-id="conversation"], [data-conversation-id]');
      if (container) handledElements.add(container);
      const titleEl = a.querySelector('.conversation-title, [data-test-id="conversation-title"]');
      const label = (titleEl?.textContent || a.getAttribute('aria-label') || a.textContent || '').trim();
      addEntry(chatId, label, href);
    }

    // 2) Button/div sidebar items carrying data-conversation-id / jslog ONLY when Pass 1 didn't already capture them
    const { origin, acctPrefix } = buildAccountPrefix();
    for (const item of Array.from(
      doc.querySelectorAll('[data-test-id="conversation"], [data-conversation-id]')
    )) {
      if (handledElements.has(item)) continue;
      if (item.matches('a[href*="/app/"]') || item.querySelector('a[href*="/app/"]')) continue;
      const dataAttr = item.getAttribute('data-conversation-id') || '';
      const jslog = item.getAttribute('jslog') || '';
      const jslogMatch = jslog.match(/(?:^|[\s;,["'])c_([A-Za-z0-9_-]{8,64})(?=$|[\s;,\]"'])/);
      const rawCid = dataAttr || jslogMatch?.[1] || '';
      const cid = normalizeGeminiId(rawCid);
      if (!cid) continue;
      const titleEl = item.querySelector('.conversation-title, [data-test-id="conversation-title"]');
      const label = (titleEl?.textContent || item.textContent || '').trim();
      addEntry(cid, label, `${origin}${acctPrefix}/app/${cid}`);
    }

    // 3) Always include the currently open conversation even if the left sidebar is collapsed
    const curId = geminiChatIdFromHref(url, url);
    if (curId) {
      const meta = this.inspectMetadata(doc, url);
      addEntry(curId, meta.title || curId, url);
    }

    // 4) Gemini renders desktop + mobile/overlay sidenavs: collapse an exactly repeated title sequence
    if (out.length >= 2 && out.length % 2 === 0) {
      const half = out.length / 2;
      const same = out.slice(0, half).every((e, i) => e.title === out[i + half]!.title);
      if (same) out.length = half;
    }

    return out;
  }

  discoverProjects(doc: Document, _url: string): NormalizedProject[] {
    const out: NormalizedProject[] = [];
    for (const g of Array.from(doc.querySelectorAll('gem-tile, [data-testid*="gem"], a[href*="/gem/"]'))) {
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
    const activeSidebarTitle = doc
      .querySelector(
        '.conversation-title.active, a[aria-current="page"], [data-test-id="conversation-title"], .selected .conversation-title, h1'
      )
      ?.textContent?.trim();
    const docTitle = doc.querySelector('title')?.textContent?.trim() || '';
    const firstQuery = doc
      .querySelector('user-query .query-text, user-query .query-text-line, user-query')
      ?.textContent?.trim();
    const cleanedDocTitle =
      docTitle && !/^google\s*gemini$/i.test(docTitle) && !/^gemini$/i.test(docTitle)
        ? docTitle.replace(/\s*[-–—|]\s*Google Gemini$/i, '').trim()
        : '';
    const title =
      activeSidebarTitle ||
      cleanedDocTitle ||
      (firstQuery ? firstQuery.slice(0, 72) : '') ||
      'Gemini';
    return {
      id: m?.[1] || 'current',
      platform: 'gemini',
      surface: this.detectSurface(url, doc),
      title,
      url,
    };
  }

  async extractConversation(ctx: ExtractionContext): Promise<NormalizedConversation> {
    const { doc, url } = ctx;
    const meta = this.inspectMetadata(doc, url);
    const conversationId = meta.id;

    const queryTurnNodes = (): Element[] => {
      const primary = Array.from(doc.querySelectorAll('user-query, model-response'));
      if (primary.length > 0) return primary;
      const fallback = Array.from(
        doc.querySelectorAll(
          '[data-turn-role], [data-message-author-role], .user-query-container, .model-response-container'
        )
      );
      return fallback;
    };

    const first = queryTurnNodes()[0] ?? null;
    // CRITICAL: Resolve the scrollable ancestor of an actual message turn FIRST so we never
    // accidentally scroll Gemini's left sidebar `infinite-scroller`!
    const scrollContainer = (() => {
      const fromTurn = findScrollableAncestor(first);
      if (fromTurn && fromTurn !== doc.documentElement && fromTurn !== doc.body) {
        return fromTurn;
      }
      const chatScroller = doc.querySelector(
        'infinite-scroller.chat-history, #chat-history infinite-scroller, #chat-history, chat-window infinite-scroller, chat-window-content, main'
      ) as HTMLElement | null;
      return chatScroller || fromTurn;
    })();

    const collectVisible = () => {
      const nodes = queryTurnNodes();
      const seenPassKeys = new Map<string, number>();
      let prevSnippet = '';
      return nodes.map((el, idx) => {
        const tag = el.tagName.toLowerCase();
        const roleAttr = (
          el.getAttribute('data-turn-role') ||
          el.getAttribute('data-message-author-role') ||
          ''
        ).toLowerCase();
        const role: 'user' | 'assistant' =
          tag === 'user-query' ||
          roleAttr === 'user' ||
          roleAttr === 'human' ||
          el.classList.contains('user-query-container')
            ? 'user'
            : 'assistant';

        // Prefer clean inner body container to avoid scraping Gemini's UI buttons (Copy/Share/Like)
        const contentRoot =
          el.querySelector(
            'message-content, .markdown, .markdown-main-panel, .query-text, .query-text-line, .response-content'
          ) || el;

        const rawText = (contentRoot.textContent || '').trim();
        const containerId =
          el.getAttribute('data-message-id') ||
          el.id ||
          el.closest('.conversation-container')?.id ||
          '';
        const baseKey =
          containerId && containerId !== 'chat-history'
            ? `${containerId}_${role}`
            : `gemini_${role}_${fnv1aHash(`${prevSnippet}|${rawText.slice(0, 180) || String(idx)}`)}`;
        const passOcc = seenPassKeys.get(baseKey) ?? 0;
        seenPassKeys.set(baseKey, passOcc + 1);
        const stableKey = passOcc === 0 ? baseKey : `${baseKey}_dup${passOcc}`;
        prevSnippet = rawText.slice(0, 48);

        const messageId =
          containerId && containerId !== 'chat-history'
            ? `${containerId}_${role}`
            : stableKey;

        const explicitOrder = Number(el.getAttribute('data-turn-index'));
        // Use exact vertical document position relative to scroll container when live layout rects exist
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
              : (scrollContainer ? Math.max(0, Math.floor(scrollContainer.scrollTop)) : 0) * 1000 + idx;

        const parsed = parseDomElementToBlocks(contentRoot, {
          platform: 'gemini',
          conversationId,
          messageId,
        });
        return {
          stableKey,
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
      isAtBeginning: () => !scrollContainer || scrollContainer.scrollTop <= 2,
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
        warnings: [...result.warnings, ...result.debugLog.map((l) => `[scroll] ${l}`)],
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
    const hasContainer = Boolean(
      doc.querySelector('infinite-scroller.chat-history, #chat-history, chat-window, infinite-scroller, main')
    );
    const turnCount = doc.querySelectorAll(
      'user-query, model-response, [data-turn-role], [data-message-author-role]'
    ).length;
    const sidebarCount = doc.querySelectorAll(
      'a[href*="/app/"], [data-test-id="conversation"], [data-conversation-id]'
    ).length;
    if (!hasContainer) issues.push('missing transcript container');
    if (turnCount === 0) issues.push('unrecognized message structure (open a chat with messages)');
    if (!doc.querySelector('rich-textarea, .ql-editor, [contenteditable="true"]')) issues.push('missing composer');
    const ok = issues.length === 0;
    return {
      platform: 'gemini',
      ok,
      message: ok
        ? `OK (${turnCount} message turns, ${sidebarCount} sidebar chats detected)`
        : issues.join('; '),
      details: { issues, turnCount, sidebarCount },
    };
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
