import type {
  PlatformAdapter,
  DiscoveredConversationSummary,
  ConversationMetadata,
  ExtractionContext,
  InteractionSelectors,
} from '@/core/adapters/types';
import type { PlatformId } from '@/core/capabilities/registry';
import { isAllowedAttachmentUrlForPlatform } from '@/core/capabilities/registry';
import { parseDomElementToBlocks, sanitizeSafeFilename } from '@/core/extraction/dom-parser';
import { findScrollableAncestor, harvestVirtualizedConversation } from '@/core/extraction/virtual-scroller';
import type {
  NormalizedArtifact,
  NormalizedAttachment,
  NormalizedConversation,
  NormalizedMessage,
  NormalizedProject,
  ConversationBranchGraph,
  BranchNode,
  AdapterDiagnosticReport,
} from '@/core/schema';

function fnv1aHash(input: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

function chatGptEntryFromHref(
  href: string,
  baseUrl: string
): { id: string; url: string; projectId?: string } | null {
  try {
    const u = new URL(href, baseUrl);
    const host = u.hostname.toLowerCase();
    if (host !== 'chatgpt.com' && host !== 'chat.openai.com') return null;

    // Project-scoped chat: /g/g-p-<projId>[-slug]/c/<chatId>
    const projChat = u.pathname.match(/^\/g\/(g-p-[A-Za-z0-9-]+?)(?:\/c\/([A-Za-z0-9-]+))\/?$/);
    if (projChat?.[1] && projChat?.[2]) {
      return {
        id: projChat[2],
        projectId: projChat[1],
        url: `${u.origin}${u.pathname.replace(/\/+$/, '')}`,
      };
    }

    // Custom GPT chat: /g/g-<gptId>/c/<chatId>
    const gptChat = u.pathname.match(/^\/g\/(g-[A-Za-z0-9-]+)\/c\/([A-Za-z0-9-]+)\/?$/);
    if (gptChat?.[2]) {
      return {
        id: gptChat[2],
        projectId: gptChat[1],
        url: `${u.origin}${u.pathname.replace(/\/+$/, '')}`,
      };
    }

    // Standard chat: /c/<chatId>
    const stdChat = u.pathname.match(/^\/c\/([A-Za-z0-9-]+)\/?$/);
    if (stdChat?.[1]) {
      return {
        id: stdChat[1],
        url: `${u.origin}/c/${stdChat[1]}`,
      };
    }

    // Codex task: /codex/tasks/<taskId>
    const codexTask = u.pathname.match(/^\/codex\/tasks\/([A-Za-z0-9_-]+)\/?$/);
    if (codexTask?.[1]) {
      return {
        id: `codex_${codexTask[1]}`,
        url: `${u.origin}/codex/tasks/${codexTask[1]}`,
      };
    }

    return null;
  } catch {
    return null;
  }
}

export class ChatGptAdapter implements PlatformAdapter {
  readonly id: PlatformId = 'chatgpt';
  readonly name = 'ChatGPT';
  readonly version = '1.1.0';

  detectPlatform(url: string): boolean {
    try {
      const u = new URL(url);
      return u.hostname === 'chatgpt.com' || u.hostname === 'chat.openai.com';
    } catch {
      return url.includes('chatgpt.com') || url.includes('chat.openai.com');
    }
  }

  detectSurface(url: string, doc: Document): string {
    try {
      const u = new URL(url);
      const path = u.pathname;
      if (path.includes('/g/g-p-')) return 'projects';
      if (path.includes('/codex')) return 'codex';
      if (path.includes('/share/')) return 'share';
    } catch {
      /* ignore */
    }
    if (doc.querySelector("[data-testid*='canvas'], .canvas-panel, #canvas-editor")) return 'canvas';
    return 'chat';
  }

  discoverConversations(doc: Document, url: string): DiscoveredConversationSummary[] {
    const out: DiscoveredConversationSummary[] = [];
    const seen = new Set<string>();
    const activeProjectId = url.match(/\/g\/(g-p-[A-Za-z0-9-]+)/)?.[1];

    const addEntry = (id: string, title: string, fullUrl: string, projectId?: string) => {
      if (!id || seen.has(id)) return;
      seen.add(id);
      out.push({
        id,
        platform: 'chatgpt',
        title: title.replace(/\s+/g, ' ').trim() || id,
        url: fullUrl,
        projectId: projectId || activeProjectId,
      });
    };

    const links = Array.from(doc.querySelectorAll('a[href*="/c/"], a[href*="/codex/tasks/"]'));
    for (const a of links) {
      const href = a.getAttribute('href') || '';
      const parsed = chatGptEntryFromHref(href, url);
      if (!parsed) continue;
      const title = (a.textContent || a.getAttribute('aria-label') || '').trim() || parsed.id;
      const projectAncestor = a.closest('[data-project-id], [data-testid*="project"]');
      const projectId = parsed.projectId || projectAncestor?.getAttribute('data-project-id') || undefined;
      addEntry(parsed.id, title, parsed.url, projectId);
    }

    // Always include currently open conversation even if sidebar is collapsed
    const cur = chatGptEntryFromHref(url, url);
    if (cur) {
      const meta = this.inspectMetadata(doc, url);
      addEntry(cur.id, meta.title || cur.id, cur.url, cur.projectId);
    }

    return out;
  }

  discoverProjects(doc: Document, url: string): NormalizedProject[] {
    const out: NormalizedProject[] = [];
    const seen = new Set<string>();
    const links = Array.from(doc.querySelectorAll('a[href*="/g/g-p-"]'));
    for (const a of links) {
      const href = a.getAttribute('href') || '';
      // Skip individual chats inside a project when building the project list itself
      if (/\/c\/[A-Za-z0-9-]+/.test(href)) continue;
      const m = href.match(/\/g\/(g-p-[A-Za-z0-9-]+)/);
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
        platform: 'chatgpt',
        title: (a.textContent || '').replace(/\s+/g, ' ').trim() || m[1],
        rawMeta: { url: fullUrl },
      });
    }
    const openTitle = doc.querySelector('[data-testid*="project-title"], h1')?.textContent?.trim() || undefined;
    const instructions = doc.querySelector('[data-testid*="instructions"]')?.textContent?.trim();
    const fileLabels = Array.from(doc.querySelectorAll('[data-testid*="project-file"], [data-testid*="file"]'))
      .map((e) => (e.textContent || '').replace(/\s+/g, ' ').trim())
      .filter(Boolean);
    const activeProjId = url.match(/\/g\/(g-p-[A-Za-z0-9-]+)/)?.[1] || 'current';
    if (openTitle && !out.some((p) => p.id === activeProjId || p.title === openTitle)) {
      out.unshift({
        id: activeProjId,
        platform: 'chatgpt',
        title: openTitle,
        instructions,
        fileRefs: fileLabels.length > 0 ? fileLabels : undefined,
        rawMeta: { url },
      });
    }
    return out;
  }

  inspectMetadata(doc: Document, url: string): ConversationMetadata {
    const idMatch = url.match(/\/c\/([A-Za-z0-9-]+)/) || url.match(/\/codex\/tasks\/([A-Za-z0-9_-]+)/);
    const projectMatch = url.match(/\/g\/(g-p-[A-Za-z0-9-]+)/);
    const id = idMatch && idMatch[1] ? idMatch[1] : 'current';
    const rawTitle = doc.querySelector('title')?.textContent?.trim() || 'ChatGPT';
    const title = rawTitle.replace(/\s*[-–—|]\s*ChatGPT$/i, '').trim() || rawTitle;
    return {
      id,
      platform: 'chatgpt',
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

    const firstTurn =
      doc.querySelector('[data-message-author-role]') ||
      doc.querySelector("article[data-testid^='conversation-turn-']");
    // CRITICAL: Resolve the real inner scrollable ancestor of a turn FIRST so we scroll
    // ChatGPT's inner overflow-y-auto scroller rather than a non-scrolling outer <main>!
    const scrollContainer = (() => {
      const fromTurn = findScrollableAncestor(firstTurn);
      if (fromTurn && fromTurn !== doc.documentElement && fromTurn !== doc.body) {
        return fromTurn;
      }
      const explicit = doc.querySelector('main [data-testid="conversation-scroll"], main') as HTMLElement | null;
      return explicit || fromTurn;
    })();

    const collectVisible = () => {
      const turns = Array.from(doc.querySelectorAll('[data-message-author-role]'));
      const nodes =
        turns.length > 0
          ? turns
          : Array.from(doc.querySelectorAll("article[data-testid^='conversation-turn-']"));
      const seenPassKeys = new Map<string, number>();
      let prevSnippet = '';
      return nodes.map((el, idx) => {
        const role = (el.getAttribute('data-message-author-role') || '').toLowerCase();
        const msgRole: 'user' | 'assistant' | 'system' =
          role === 'user' ? 'user' : role === 'assistant' ? 'assistant' : 'system';
        const rawText = (el.textContent || '').replace(/\s+/g, ' ').trim();
        const attrId = el.getAttribute('data-message-id') || '';
        const baseKey =
          attrId || `chatgpt_${msgRole}_${fnv1aHash(`${prevSnippet}|${rawText.slice(0, 180) || String(idx)}`)}`;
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
              : (scrollContainer ? Math.max(0, Math.floor(scrollContainer.scrollTop)) : 0) * 1000 + idx;

        const parsed = parseDomElementToBlocks(el, { platform: 'chatgpt', conversationId, messageId });
        const branchBtn = el.querySelector('button[aria-label*="branch"], button');
        const branchMatch = branchBtn?.textContent?.trim().match(/^(\d+)\s*\/\s*(\d+)$/);
        return {
          stableKey,
          orderHint,
          data: {
            messageId,
            msgRole,
            authorModel: el.getAttribute('data-message-model-slug') || undefined,
            parsed,
            branchSibling: branchMatch ? Number(branchMatch[1]) : undefined,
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
      isAtBeginning: () => !scrollContainer || scrollContainer.scrollTop <= 2,
    });

    const messages: NormalizedMessage[] = [];
    const allAttachments: NormalizedAttachment[] = [...this.collectAttachments(doc, conversationId)];
    const allCitations: NormalizedConversation['citations'] = [];
    const allMedia: NormalizedConversation['media'] = [];
    const allArtifacts: NormalizedArtifact[] = [];
    let hasBranches = false;

    for (const d of result.items) {
      const msg: NormalizedMessage = {
        id: d.messageId,
        role: d.msgRole,
        authorModel: d.authorModel,
        blocks: d.parsed.blocks,
        attachmentIds: d.parsed.attachments.map((a) => a.id),
        citationIds: d.parsed.citations.map((c) => c.id),
      };
      if (d.branchSibling !== undefined) {
        hasBranches = true;
        msg.siblingIndex = d.branchSibling;
        msg.branchId = `${d.messageId}_branch`;
      }
      messages.push(msg);
      allAttachments.push(...d.parsed.attachments);
      allCitations.push(...d.parsed.citations);
      allMedia.push(...d.parsed.media);
    }

    const artifacts = this.extractArtifacts(doc, conversationId);
    allArtifacts.push(...artifacts);

    const branchGraph: ConversationBranchGraph | undefined = hasBranches
      ? {
          nodes: messages.map((m) => ({ id: m.id, messageId: m.id, children: [] })),
          edges: [],
        }
      : undefined;

    return {
      id: conversationId,
      platform: 'chatgpt',
      title: meta.title,
      sourceUrl: url,
      projectId: meta.projectId,
      messages,
      attachments: allAttachments,
      citations: allCitations,
      media: allMedia,
      artifacts: allArtifacts,
      branchGraph,
      artifactIds: allArtifacts.map((a) => a.id),
      attachmentIds: allAttachments.map((a) => a.id),
      citationIds: allCitations.map((c) => c.id),
      mediaIds: allMedia.map((m) => m.id),
      extractionReport: {
        completeness: result.completeness,
        warnings: [...result.warnings, ...result.debugLog.map((l) => `[scroll] ${l}`)],
        totals: { messages: messages.length, artifacts: allArtifacts.length },
      },
    };
  }

  extractArtifacts(doc: Document, _conversationId: string): NormalizedArtifact[] {
    const out: NormalizedArtifact[] = [];
    const panels = Array.from(
      doc.querySelectorAll("[data-testid*='canvas'], .canvas-panel, #canvas-editor")
    );
    panels.forEach((panel, i) => {
      const title = panel.querySelector('h1,h2,h3,[data-testid*="title"]')?.textContent?.trim() || `Canvas ${i + 1}`;
      const codeEl = panel.querySelector('pre code, pre');
      const content = (codeEl?.textContent || panel.textContent || '').trim();
      if (!content) return;
      const isCode = Boolean(codeEl);
      const artifact: NormalizedArtifact = {
        id: `canvas_${i + 1}`,
        title,
        kind: isCode ? 'code' : panel.querySelector('article, .document') ? 'document' : 'canvas',
        language: codeEl?.className.match(/language-([a-z0-9_+-]+)/i)?.[1],
        currentRevision: 1,
        revisions: [{ revision: 1, content }],
      };
      out.push(artifact);
    });
    return out;
  }

  collectAttachments(doc: Document, conversationId: string): NormalizedAttachment[] {
    const out: NormalizedAttachment[] = [];
    const seen = new Set<string>();
    const links = Array.from(doc.querySelectorAll('a[href]'));
    let seq = 0;
    for (const a of links) {
      const href = a.getAttribute('href') || '';
      if (!isAllowedAttachmentUrlForPlatform('chatgpt', href)) continue;
      if (!href.includes('oaiusercontent.com') && !a.hasAttribute('download')) continue;
      if (seen.has(href)) continue;
      seen.add(href);
      seq += 1;
      const filename = a.getAttribute('download') || (a.textContent || '').trim() || `file_${seq}`;
      out.push({
        id: `att_${seq}`,
        originalFilename: filename,
        safeFilename: sanitizeSafeFilename(filename, `file_${seq}`),
        origin: 'uploaded',
        recoveryStatus: 'metadata_only',
        sourceUrlAllowlisted: true,
        sourceConversationId: conversationId,
        rawMeta: { url: href },
      });
    }
    return out;
  }

  getInteractionSelectors(): InteractionSelectors {
    return {
      composer: ['#prompt-textarea', 'div[contenteditable="true"]', 'textarea'],
      submitButton: ['button[data-testid="send-button"]', 'button[aria-label*="Send"]'],
      fileInput: ['input[type="file"]'],
      stopButton: ['button[data-testid="stop-button"]', 'button[aria-label*="Stop"]'],
      errorBanner: ['[role="alert"]', '.error-banner'],
    };
  }

  runDiagnostics(doc: Document, url: string): AdapterDiagnosticReport {
    const issues: string[] = [];
    const turnCount = doc.querySelectorAll(
      '[data-message-author-role], article[data-testid^="conversation-turn-"]'
    ).length;
    const sidebarCount = doc.querySelectorAll('a[href*="/c/"], a[href*="/g/g-p-"]').length;
    if (!doc.querySelector('main, [data-testid*="conversation"]')) {
      issues.push('missing transcript container');
    }
    if (turnCount === 0 && !url.includes('/g/g-p-')) {
      issues.push('unrecognized message structure');
    }
    if (!doc.querySelector('#prompt-textarea, div[contenteditable="true"], textarea')) {
      issues.push('missing composer');
    }
    const ok = issues.length === 0;
    return {
      platform: 'chatgpt',
      ok,
      message: ok ? `OK (${turnCount} message turns, ${sidebarCount} chats/projects visible)` : issues.join('; '),
      details: { issues, turnCount, sidebarCount },
    };
  }
}

export function importChatGptOfficialExport(rawJson: unknown): NormalizedConversation[] {
  const arr = Array.isArray(rawJson) ? rawJson : [rawJson];
  const out: NormalizedConversation[] = [];
  for (const item of arr) {
    const conv = item as any;
    const id = conv.id || conv.conversation_id || String(Math.random());
    const title = conv.title;
    const mapping = conv.mapping || {};
    const nodes: BranchNode[] = [];
    const messages: NormalizedMessage[] = [];
    const idToMsg = new Map<string, string>();
    for (const [nodeId, node] of Object.entries(mapping)) {
      const msg = (node as any).message;
      if (!msg) continue;
      const role = msg.author?.role || 'assistant';
      const content = msg.content?.parts?.join('\n') || msg.content?.text || '';
      const mid = msg.id || nodeId;
      idToMsg.set(nodeId, mid);
      messages.push({
        id: mid,
        parentId: msg.parent || undefined,
        role: role === 'user' ? 'user' : role === 'assistant' ? 'assistant' : role === 'system' ? 'system' : 'tool',
        createdAt: msg.create_time ? new Date(msg.create_time * 1000).toISOString() : undefined,
        blocks: [{ type: 'markdown', markdown: content }],
      });
      nodes.push({
        id: nodeId,
        parentId: (node as any).parent || undefined,
        messageId: mid,
        children: (node as any).children || [],
      });
    }
    const branchGraph: ConversationBranchGraph = {
      rootId: Object.keys(mapping).find((k) => !(mapping as any)[k].parent) || undefined,
      nodes,
      edges: nodes.flatMap((n) => (n.children || []).map((c) => ({ from: n.id, to: c }))),
    };
    out.push({
      id,
      platform: 'chatgpt',
      title,
      createdAt: conv.create_time ? new Date(conv.create_time * 1000).toISOString() : undefined,
      updatedAt: conv.update_time ? new Date(conv.update_time * 1000).toISOString() : undefined,
      messages,
      branchGraph,
      extractionReport: { completeness: 'complete' },
    });
  }
  return out;
}
