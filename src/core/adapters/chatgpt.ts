import type { PlatformAdapter, DiscoveredConversationSummary, ConversationMetadata, ExtractionContext, InteractionSelectors } from '@/core/adapters/types';
import type { PlatformId } from '@/core/capabilities/registry';
import { isAllowedAttachmentUrlForPlatform } from '@/core/capabilities/registry';
import { parseDomElementToBlocks, sanitizeSafeFilename } from '@/core/extraction/dom-parser';
import { findScrollableAncestor, harvestVirtualizedConversation } from '@/core/extraction/virtual-scroller';
import type {
  NormalizedArtifact, NormalizedAttachment, NormalizedConversation, NormalizedMessage,
  NormalizedProject, ConversationBranchGraph, BranchNode, ArtifactRevision, CompletenessStatus,
  AdapterDiagnosticReport,
} from '@/core/schema';

export class ChatGptAdapter implements PlatformAdapter {
  readonly id: PlatformId = 'chatgpt';
  readonly name = 'ChatGPT';
  readonly version = '1.0.0';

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
    } catch { /* ignore */ }
    if (doc.querySelector("[data-testid*='canvas'], .canvas-panel")) return 'canvas';
    return 'chat';
  }

  discoverConversations(doc: Document, url: string): DiscoveredConversationSummary[] {
    const out: DiscoveredConversationSummary[] = [];
    const links = Array.from(doc.querySelectorAll('a[href*="/c/"]'));
    for (const a of links) {
      const href = a.getAttribute('href') || '';
      const m = href.match(/\/c\/([A-Za-z0-9-]+)/);
      if (!m) continue;
      const id = m[1]!;
      const title = (a.textContent || '').trim() || id;
      const fullUrl = href.startsWith('http') ? href : new URL(href, url).toString();
      // projectId if under a project nav group
      const projectAncestor = a.closest('[data-project-id], [data-testid*="project"]');
      const projectId = projectAncestor?.getAttribute('data-project-id') || undefined;
      out.push({ id, platform: 'chatgpt', title, url: fullUrl, projectId });
    }
    // dedupe
    const seen = new Set<string>();
    return out.filter((c) => (seen.has(c.id) ? false : (seen.add(c.id), true)));
  }

  discoverProjects(doc: Document, url: string): NormalizedProject[] {
    const out: NormalizedProject[] = [];
    const links = Array.from(doc.querySelectorAll('a[href*="/g/g-p-"]'));
    for (const a of links) {
      const href = a.getAttribute('href') || '';
      const m = href.match(/\/g\/(g-p-[A-Za-z0-9-]+)/);
      if (!m) continue;
      const id = m[1]!;
      const title = (a.textContent || '').trim() || id;
      out.push({ id, platform: 'chatgpt', title });
    }
    // open project title/instructions/file labels
    const openTitle = doc.querySelector('[data-testid*="project-title"], h1')?.textContent?.trim() || undefined;
    const instructions = doc.querySelector('[data-testid*="instructions"]')?.textContent?.trim();
    const fileLabels = Array.from(doc.querySelectorAll('[data-testid*="file"]')).map((e) => (e.textContent || '').trim()).filter(Boolean);
    if (openTitle && !out.some((p) => p.title === openTitle)) {
      out.unshift({ id: 'current', platform: 'chatgpt', title: openTitle, instructions, fileRefs: fileLabels });
    }
    return out;
  }

  inspectMetadata(doc: Document, url: string): ConversationMetadata {
    const idMatch = url.match(/\/c\/([A-Za-z0-9-]+)/);
    const id = idMatch && idMatch[1] ? idMatch[1] : 'current';
    const title = doc.querySelector('title')?.textContent?.trim() || 'ChatGPT';
    return { id, platform: 'chatgpt', surface: this.detectSurface(url, doc), title, url };
  }

  async extractConversation(ctx: ExtractionContext): Promise<NormalizedConversation> {
    const { doc, url } = ctx;
    const meta = this.inspectMetadata(doc, url);
    const conversationId = meta.id;

    const firstTurn =
      doc.querySelector('[data-message-author-role]') ||
      doc.querySelector("article[data-testid^='conversation-turn-']");
    const scrollContainer =
      (doc.querySelector('main [data-testid="conversation-scroll"], main') as HTMLElement) ||
      findScrollableAncestor(firstTurn);

    // Re-query the live DOM on EVERY scroll window so virtualized messages swapped in are captured!
    const collectVisible = () => {
      const turns = Array.from(doc.querySelectorAll('[data-message-author-role]'));
      const nodes =
        turns.length > 0
          ? turns
          : Array.from(doc.querySelectorAll("article[data-testid^='conversation-turn-']"));
      return nodes.map((el, idx) => {
        const role = (el.getAttribute('data-message-author-role') || '').toLowerCase();
        const msgRole: 'user' | 'assistant' | 'system' =
          role === 'user' ? 'user' : role === 'assistant' ? 'assistant' : 'system';
        const messageId = el.getAttribute('data-message-id') || `msg_${idx}`;
        const explicitOrder = Number(el.getAttribute('data-turn-index'));
        const orderHint = Number.isFinite(explicitOrder) && el.hasAttribute('data-turn-index')
          ? explicitOrder
          : (scrollContainer ? Math.max(0, Math.floor(scrollContainer.scrollTop)) : 0) * 1000 + idx;
        // Parse immediately while the node is mounted in the virtualized DOM!
        const parsed = parseDomElementToBlocks(el, { platform: 'chatgpt', conversationId, messageId });
        const branchBtn = el.querySelector('button[aria-label*="branch"], button');
        const branchMatch = branchBtn?.textContent?.trim().match(/^(\d+)\s*\/\s*(\d+)$/);
        return {
          stableKey: messageId,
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
      isAtBeginning: () => !scrollContainer || scrollContainer.scrollTop <= 1,
    });

    const messages: NormalizedMessage[] = [];
    const allAttachments: NormalizedAttachment[] = [];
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

    // artifacts
    const artifacts = this.extractArtifacts(doc, conversationId);
    allArtifacts.push(...artifacts);

    const branchGraph: ConversationBranchGraph | undefined = hasBranches
      ? {
          nodes: messages.map((m) => ({ id: m.id, messageId: m.id, children: [] })),
          edges: [],
        }
      : undefined;

    const conv: NormalizedConversation = {
      id: conversationId,
      platform: 'chatgpt',
      title: meta.title,
      sourceUrl: url,
      messages,
      attachments: allAttachments,
      citations: allCitations,
      media: allMedia,
      artifacts: allArtifacts,
      branchGraph,
      extractionReport: {
        completeness: result.completeness,
        warnings: result.warnings,
        totals: { messages: messages.length },
      },
    };
    return conv;
  }

  extractArtifacts(doc: Document, conversationId: string): NormalizedArtifact[] {
    const out: NormalizedArtifact[] = [];
    const panels = Array.from(doc.querySelectorAll("[data-testid*='canvas'], .canvas-panel"));
    panels.forEach((panel, i) => {
      const title = panel.querySelector('h1,h2,h3,[data-testid*="title"]')?.textContent?.trim() || `Canvas ${i + 1}`;
      const codeEl = panel.querySelector('pre code, pre');
      const content = (codeEl?.textContent || panel.textContent || '').trim();
      const isCode = !!codeEl;
      const kind = isCode ? 'code' : 'document';
      const artifact: NormalizedArtifact = {
        id: `canvas_${i + 1}`,
        title,
        kind: 'canvas',
        currentRevision: 1,
        revisions: [{ revision: 1, content }],
      };
      // refine kind
      if (isCode) artifact.kind = 'code';
      else if (panel.querySelector('article, .document')) artifact.kind = 'document';
      out.push(artifact);
    });
    return out;
  }

  collectAttachments(doc: Document, conversationId: string): NormalizedAttachment[] {
    const out: NormalizedAttachment[] = [];
    const links = Array.from(doc.querySelectorAll('a[href]'));
    let seq = 0;
    for (const a of links) {
      const href = a.getAttribute('href') || '';
      if (!isAllowedAttachmentUrlForPlatform('chatgpt', href)) continue;
      if (!href.includes('oaiusercontent.com') && !href.includes('chatgpt.com')) continue;
      seq += 1;
      const filename = (a.textContent || '').trim() || `file_${seq}`;
      out.push({
        id: `att_${seq}`,
        originalFilename: filename,
        safeFilename: sanitizeSafeFilename(filename, `file_${seq}`),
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
      composer: ['#prompt-textarea', 'div[contenteditable="true"]', 'textarea'],
      submitButton: ['button[data-testid="send-button"]', 'button[aria-label*="Send"]'],
      fileInput: ['input[type="file"]'],
      stopButton: ['button[data-testid="stop-button"]', 'button[aria-label*="Stop"]'],
      errorBanner: ['[role="alert"]', '.error-banner'],
    };
  }

  runDiagnostics(doc: Document, url: string): AdapterDiagnosticReport {
    const details: Record<string, unknown> = {};
    const issues: string[] = [];
    if (!doc.querySelector('main, [data-testid*="conversation"]')) {
      issues.push('missing transcript container');
    }
    if (!doc.querySelector('[data-message-author-role], article[data-testid^="conversation-turn-"]')) {
      issues.push('unrecognized message structure');
    }
    if (!doc.querySelector('#prompt-textarea, div[contenteditable="true"], textarea')) {
      issues.push('missing composer');
    }
    const ok = issues.length === 0;
    return {
      platform: 'chatgpt',
      ok,
      message: ok ? 'OK' : issues.join('; '),
      details: { issues },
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
    // build branch graph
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
      nodes.push({ id: nodeId, parentId: (node as any).parent || undefined, messageId: mid, children: (node as any).children || [] });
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
