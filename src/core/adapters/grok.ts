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

export class GrokAdapter implements PlatformAdapter {
  readonly id: PlatformId = 'grok';
  readonly name = 'Grok';
  readonly version = '1.0.0';

  detectPlatform(url: string): boolean {
    try {
      const u = new URL(url);
      const h = u.hostname.toLowerCase();
      return h === 'grok.com' || (h === 'x.com' && u.pathname.toLowerCase().startsWith('/i/grok'));
    } catch {
      return url.includes('grok.com') || url.includes('x.com/i/grok');
    }
  }

  detectSurface(url: string, _doc: Document): string {
    try {
      const p = new URL(url).pathname.toLowerCase();
      if (p.includes('/project')) return 'projects';
      if (p.includes('/imagine')) return 'imagine';
    } catch {
      /* ignore */
    }
    return 'chat';
  }

  discoverConversations(doc: Document, url: string): DiscoveredConversationSummary[] {
    const out: DiscoveredConversationSummary[] = [];
    const seen = new Set<string>();
    for (const a of Array.from(doc.querySelectorAll('a[href*="/chat/"], a[href*="/c/"]'))) {
      const href = a.getAttribute('href') || '';
      const m = href.match(/\/(?:chat|c)\/([A-Za-z0-9_-]+)/);
      if (!m?.[1] || seen.has(m[1])) continue;
      seen.add(m[1]);
      out.push({
        id: m[1],
        platform: 'grok',
        title: (a.textContent || '').trim() || m[1],
        url: href.startsWith('http') ? href : new URL(href, url).toString(),
      });
    }
    return out;
  }

  discoverProjects(doc: Document, _url: string): NormalizedProject[] {
    const out: NormalizedProject[] = [];
    const title = doc.querySelector('[data-testid*="project-title"], h1')?.textContent?.trim();
    if (title) out.push({ id: 'current', platform: 'grok', title });
    return out;
  }

  inspectMetadata(doc: Document, url: string): ConversationMetadata {
    const m = url.match(/\/(?:chat|c)\/([A-Za-z0-9_-]+)/);
    return {
      id: m?.[1] || 'current',
      platform: 'grok',
      surface: this.detectSurface(url, doc),
      title: doc.querySelector('title')?.textContent?.trim() || 'Grok',
      url,
    };
  }

  async extractConversation(ctx: ExtractionContext): Promise<NormalizedConversation> {
    const { doc, url } = ctx;
    const meta = this.inspectMetadata(doc, url);
    const conversationId = meta.id;
    const first = doc.querySelector('[data-testid*="message"], article');
    const scrollContainer = (doc.querySelector('main') as HTMLElement) || findScrollableAncestor(first);

    const collectVisible = () => {
      const nodes = Array.from(doc.querySelectorAll('[data-testid*="message"], article'));
      return nodes.map((el, idx) => {
        const messageId = el.getAttribute('data-message-id') || `grok_msg_${idx}`;
        const explicitOrder = Number(el.getAttribute('data-turn-index'));
        const orderHint =
          Number.isFinite(explicitOrder) && el.hasAttribute('data-turn-index')
            ? explicitOrder
            : (scrollContainer ? Math.max(0, Math.floor(scrollContainer.scrollTop)) : 0) * 1000 + idx;
        const cls = `${el.className || ''} ${el.getAttribute('data-testid') || ''}`.toLowerCase();
        const role: 'user' | 'assistant' = cls.includes('user')
          ? 'user'
          : cls.includes('assistant') || cls.includes('response')
            ? 'assistant'
            : idx % 2 === 0
              ? 'user'
              : 'assistant';
        const parsed = parseDomElementToBlocks(el, {
          platform: 'grok',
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

    return validateConversation({
      id: conversationId,
      platform: 'grok',
      title: meta.title,
      sourceUrl: url,
      messages,
      attachments,
      citations,
      media,
      attachmentIds: attachments.map((a) => a.id),
      citationIds: citations.map((c) => c.id),
      mediaIds: media.map((m) => m.id),
      extractionReport: {
        completeness: result.completeness,
        warnings: result.warnings,
        totals: { messages: messages.length, media: media.length },
      },
    });
  }

  extractArtifacts(doc: Document, _conversationId: string): NormalizedArtifact[] {
    const out: NormalizedArtifact[] = [];
    for (const [idx, panel] of Array.from(doc.querySelectorAll('[data-testid*="artifact"], .code-artifact')).entries()) {
      out.push({
        id: `grok_art_${idx + 1}`,
        title: panel.querySelector('h2,h3')?.textContent?.trim() || `Grok Artifact ${idx + 1}`,
        kind: 'code',
        currentRevision: 1,
        revisions: [{ revision: 1, content: (panel.textContent || '').trim() }],
      });
    }
    return out;
  }

  collectAttachments(doc: Document, conversationId: string): NormalizedAttachment[] {
    const out: NormalizedAttachment[] = [];
    let seq = 0;
    for (const a of Array.from(doc.querySelectorAll('a[download]'))) {
      const href = a.getAttribute('href') || '';
      const allowlisted = isAllowedAttachmentUrlForPlatform('grok', href);
      seq += 1;
      const rawName = a.getAttribute('download') || (a.textContent || '').trim() || `grok_file_${seq}`;
      out.push({
        id: `grok_att_${seq}`,
        originalFilename: rawName,
        safeFilename: sanitizeSafeFilename(rawName, `grok_file_${seq}`),
        origin: 'generated',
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
        'div[data-testid="chat-input"] [contenteditable="true"]',
        'div.tiptap.ProseMirror[role="textbox"]',
        'textarea',
      ],
      submitButton: ['button[aria-label*="Send"]', 'button[type="submit"]'],
      fileInput: ['input[type="file"]'],
      stopButton: ['button[aria-label*="Stop"]'],
      errorBanner: ['[role="alert"]'],
    };
  }

  runDiagnostics(doc: Document, _url: string): AdapterDiagnosticReport {
    const issues: string[] = [];
    if (!doc.querySelector('main')) issues.push('missing transcript container');
    if (!doc.querySelector('[data-testid*="message"], article')) issues.push('unrecognized message structure');
    if (!doc.querySelector('[contenteditable="true"], textarea')) issues.push('missing composer');
    const ok = issues.length === 0;
    return { platform: 'grok', ok, message: ok ? 'OK' : issues.join('; '), details: { issues } };
  }
}
