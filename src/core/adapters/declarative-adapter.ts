import type {
  ConversationMetadata,
  DiscoveredConversationSummary,
  ExtractionContext,
  InteractionSelectors,
  PlatformAdapter,
} from '@/core/adapters/types';
import type { PlatformId } from '@/core/capabilities/registry';
import {
  PLATFORM_REGISTRY,
  detectPlatformFromUrl,
  isAllowedAttachmentUrlForPlatform,
} from '@/core/capabilities/registry';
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

export interface DeclarativeAdapterSpec {
  id: PlatformId;
  version?: string;
  containerSelectors: string[];
  messageSelectors: string[];
  userRoleMatcher: (el: Element, idx: number) => 'user' | 'assistant';
  modelSelector?: (el: Element) => string | undefined;
  conversationLinkPattern?: RegExp;
  projectSelector?: string;
  artifactSelector?: string;
  interactionSelectors: InteractionSelectors;
  surfaceDetector?: (url: string, doc: Document) => string;
}

/**
 * Reusable, schema-validated PlatformAdapter implementation driven by semantic/accessible
 * selector specs rather than fragile monolithic scrapers (Section 21 & 22).
 */
export class DeclarativePlatformAdapter implements PlatformAdapter {
  readonly id: PlatformId;
  readonly name: string;
  readonly version: string;
  private readonly spec: DeclarativeAdapterSpec;

  constructor(spec: DeclarativeAdapterSpec) {
    this.spec = spec;
    this.id = spec.id;
    this.name = PLATFORM_REGISTRY[spec.id].name;
    this.version = spec.version ?? '1.0.0';
  }

  detectPlatform(url: string): boolean {
    if (this.id === 'generic') return true;
    return detectPlatformFromUrl(url) === this.id;
  }

  detectSurface(url: string, doc: Document): string {
    if (this.spec.surfaceDetector) return this.spec.surfaceDetector(url, doc);
    return PLATFORM_REGISTRY[this.id].surfaces[0]?.id ?? 'chat';
  }

  discoverConversations(doc: Document, url: string): DiscoveredConversationSummary[] {
    if (!this.spec.conversationLinkPattern) return [];
    const out: DiscoveredConversationSummary[] = [];
    const seen = new Set<string>();
    for (const a of Array.from(doc.querySelectorAll('a[href]'))) {
      const href = a.getAttribute('href') || '';
      const m = href.match(this.spec.conversationLinkPattern);
      if (!m?.[1] || seen.has(m[1])) continue;
      seen.add(m[1]);
      let fullUrl = href;
      try {
        fullUrl = href.startsWith('http') ? href : new URL(href, url).toString();
      } catch {
        /* keep raw */
      }
      out.push({
        id: m[1],
        platform: this.id,
        title: (a.textContent || '').trim() || m[1],
        url: fullUrl,
      });
    }
    return out;
  }

  discoverProjects(doc: Document, _url: string): NormalizedProject[] {
    if (!this.spec.projectSelector) return [];
    const out: NormalizedProject[] = [];
    Array.from(doc.querySelectorAll(this.spec.projectSelector)).forEach((el, idx) => {
      const title = (el.textContent || '').trim();
      if (!title) return;
      out.push({
        id: el.getAttribute('data-id') || `${this.id}_proj_${idx + 1}`,
        platform: this.id,
        title: title.slice(0, 120),
      });
    });
    return out;
  }

  inspectMetadata(doc: Document, url: string): ConversationMetadata {
    const m = this.spec.conversationLinkPattern ? url.match(this.spec.conversationLinkPattern) : null;
    return {
      id: m?.[1] || `${this.id}_current`,
      platform: this.id,
      surface: this.detectSurface(url, doc),
      title: doc.querySelector('title')?.textContent?.trim() || this.name,
      url,
    };
  }

  async extractConversation(ctx: ExtractionContext): Promise<NormalizedConversation> {
    const { doc, url } = ctx;
    const meta = this.inspectMetadata(doc, url);
    const conversationId = meta.id;
    const msgSel = this.spec.messageSelectors.join(', ');
    const contSel = this.spec.containerSelectors.join(', ');
    const firstMsg = doc.querySelector(msgSel);
    const scrollContainer =
      (doc.querySelector(contSel) as HTMLElement | null) || findScrollableAncestor(firstMsg);

    const collectVisible = () => {
      const nodes = Array.from(doc.querySelectorAll(msgSel));
      return nodes.map((el, idx) => {
        const messageId =
          el.getAttribute('data-message-id') ||
          el.getAttribute('id') ||
          `${this.id}_msg_${idx}`;
        const explicitOrder = Number(el.getAttribute('data-turn-index'));
        const orderHint =
          Number.isFinite(explicitOrder) && el.hasAttribute('data-turn-index')
            ? explicitOrder
            : (scrollContainer ? Math.max(0, Math.floor(scrollContainer.scrollTop)) : 0) * 1000 + idx;
        const role = this.spec.userRoleMatcher(el, idx);
        const authorModel = this.spec.modelSelector?.(el);
        const parsed = parseDomElementToBlocks(el, {
          platform: this.id,
          conversationId,
          messageId,
        });
        return {
          stableKey: messageId,
          orderHint,
          data: { messageId, role, authorModel, parsed },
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
        authorModel: d.authorModel,
        blocks: d.parsed.blocks.length > 0 ? d.parsed.blocks : [{ type: 'text', text: '' }],
        attachmentIds: d.parsed.attachments.map((a) => a.id),
        citationIds: d.parsed.citations.map((c) => c.id),
      };
    });

    const artifacts = this.extractArtifacts(doc, conversationId);
    // Generic fallback NEVER claims verified full completeness
    const completeness =
      this.id === 'generic'
        ? messages.length > 0
          ? 'unverified'
          : 'partial'
        : result.completeness;

    return validateConversation({
      id: conversationId,
      platform: this.id,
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
        completeness,
        warnings:
          this.id === 'generic'
            ? [...result.warnings, 'Generic fallback extractor used; completeness cannot be verified.']
            : result.warnings,
        totals: { messages: messages.length, artifacts: artifacts.length, citations: citations.length },
      },
    });
  }

  extractArtifacts(doc: Document, _conversationId: string): NormalizedArtifact[] {
    if (!this.spec.artifactSelector) return [];
    const out: NormalizedArtifact[] = [];
    Array.from(doc.querySelectorAll(this.spec.artifactSelector)).forEach((panel, idx) => {
      const codeEl = panel.querySelector('pre code, pre');
      const content = (codeEl?.textContent || panel.textContent || '').trim();
      if (!content) return;
      out.push({
        id: `${this.id}_art_${idx + 1}`,
        title: panel.querySelector('h1,h2,h3')?.textContent?.trim() || `${this.name} Artifact ${idx + 1}`,
        kind: codeEl ? 'code' : 'document',
        currentRevision: 1,
        revisions: [{ revision: 1, content }],
      });
    });
    return out;
  }

  collectAttachments(doc: Document, conversationId: string): NormalizedAttachment[] {
    const out: NormalizedAttachment[] = [];
    let seq = 0;
    for (const a of Array.from(doc.querySelectorAll('a[download]'))) {
      const href = a.getAttribute('href') || '';
      const allowlisted = isAllowedAttachmentUrlForPlatform(this.id, href);
      seq += 1;
      const rawName = a.getAttribute('download') || (a.textContent || '').trim() || `file_${seq}`;
      out.push({
        id: `${this.id}_att_${seq}`,
        originalFilename: rawName,
        safeFilename: sanitizeSafeFilename(rawName, `file_${seq}`),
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
    return this.spec.interactionSelectors;
  }

  runDiagnostics(doc: Document, _url: string): AdapterDiagnosticReport {
    const issues: string[] = [];
    if (!doc.querySelector(this.spec.containerSelectors.join(', '))) {
      issues.push('missing transcript container');
    }
    if (!doc.querySelector(this.spec.messageSelectors.join(', '))) {
      issues.push('unrecognized message structure');
    }
    if (
      this.spec.interactionSelectors.composer.length > 0 &&
      !doc.querySelector(this.spec.interactionSelectors.composer.join(', '))
    ) {
      issues.push('missing composer');
    }
    const ok = issues.length === 0;
    return {
      platform: this.id,
      ok,
      message: ok ? 'OK' : issues.join('; '),
      details: { issues, adapterVersion: this.version },
    };
  }
}
