import type { PlatformAdapter } from '@/core/adapters/types';
import type { PlatformId } from '@/core/capabilities/registry';
import { PLATFORM_REGISTRY, isCapabilityAvailable } from '@/core/capabilities/registry';

export type InteractionStage =
  | 'idle'
  | 'navigating'
  | 'validating_session'
  | 'preparing_conversation'
  | 'preparing_attachments'
  | 'uploading'
  | 'submitting'
  | 'generating'
  | 'detecting_completion'
  | 'extracting_result'
  | 'completed'
  | 'failed'
  | 'cancelled';

export interface InteractionAttachmentInput {
  filename: string;
  mimeType: string;
  bytes: Uint8Array;
}

export interface InteractionRequest {
  /** Explicit caller-supplied actionId for strict idempotency (prevents double submission!). */
  actionId: string;
  platform: PlatformId;
  prompt: string;
  attachments?: InteractionAttachmentInput[];
  /** Mandatory explicit user authorization flag — never auto-submit without user action. */
  userAuthorized: boolean;
  timeoutMs?: number;
  quiescenceMs?: number;
}

export interface InteractionResult {
  actionId: string;
  platform: PlatformId;
  stage: InteractionStage;
  ok: boolean;
  responseText?: string;
  error?: string;
  stageHistory: InteractionStage[];
  duplicateSuppressed?: boolean;
}

/**
 * Finds the first visible matching element from an ordered selector chain.
 */
export function queryFirstVisible(doc: Document, selectors: string[]): HTMLElement | null {
  for (const sel of selectors) {
    const candidates = Array.from(doc.querySelectorAll(sel));
    for (const el of candidates) {
      if (!(el instanceof HTMLElement)) continue;
      if (el.hasAttribute('disabled') || el.getAttribute('aria-disabled') === 'true') continue;
      if (el.style.display === 'none' || el.style.visibility === 'hidden') continue;
      return el;
    }
  }
  return null;
}

/**
 * Safely populates textarea, ProseMirror, Tiptap, Quill, or Lexical composers using
 * standard DOM events (no execCommand tricks or stealth hacks).
 */
export function populateComposerElement(el: HTMLElement, text: string): boolean {
  el.focus?.();
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) {
    const proto =
      el instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    if (setter) setter.call(el, text);
    else el.value = text;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  }
  if (el.isContentEditable || el.getAttribute('contenteditable') === 'true') {
    el.textContent = text;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  }
  return false;
}

/**
 * Deterministic, Idempotent Cross-Platform Interaction State Machine (Section 9):
 * Enforces explicit user authorization, capability gating, actionId deduplication
 * (never resubmits on uncertain completion), rate-limit/error detection, and cancellation.
 */
export class InteractionStateMachine {
  private readonly submittedActionIds = new Set<string>();
  private currentStage: InteractionStage = 'idle';

  getStage(): InteractionStage {
    return this.currentStage;
  }

  hasSubmitted(actionId: string): boolean {
    return this.submittedActionIds.has(actionId);
  }

  async executeInDocument(
    doc: Document,
    adapter: PlatformAdapter,
    req: InteractionRequest,
    signal?: AbortSignal
  ): Promise<InteractionResult> {
    const history: InteractionStage[] = [];
    const transition = (next: InteractionStage) => {
      this.currentStage = next;
      history.push(next);
    };

    if (!req.userAuthorized) {
      transition('failed');
      return {
        actionId: req.actionId,
        platform: req.platform,
        stage: 'failed',
        ok: false,
        error: 'Explicit user authorization is required before submitting a prompt.',
        stageHistory: history,
      };
    }

    // Strict idempotency safeguard: NEVER double-submit an already-dispatched actionId
    if (this.submittedActionIds.has(req.actionId)) {
      return {
        actionId: req.actionId,
        platform: req.platform,
        stage: 'completed',
        ok: false,
        duplicateSuppressed: true,
        error: `Duplicate submission suppressed for actionId=${req.actionId}.`,
        stageHistory: history,
      };
    }

    const caps = PLATFORM_REGISTRY[req.platform].capabilities;
    if (!isCapabilityAvailable(caps.receiveText)) {
      transition('failed');
      return {
        actionId: req.actionId,
        platform: req.platform,
        stage: 'failed',
        ok: false,
        error: `Platform ${req.platform} does not support interactive prompt submission.`,
        stageHistory: history,
      };
    }

    const selectors = adapter.getInteractionSelectors();

    try {
      transition('validating_session');
      if (signal?.aborted) {
        transition('cancelled');
        return { actionId: req.actionId, platform: req.platform, stage: 'cancelled', ok: false, stageHistory: history };
      }

      const errorBanner = selectors.errorBanner ? queryFirstVisible(doc, selectors.errorBanner) : null;
      if (errorBanner && /rate limit|too many requests|session expired|log in/i.test(errorBanner.textContent || '')) {
        transition('failed');
        return {
          actionId: req.actionId,
          platform: req.platform,
          stage: 'failed',
          ok: false,
          error: `Platform reported session/rate-limit error: ${(errorBanner.textContent || '').trim()}`,
          stageHistory: history,
        };
      }

      transition('preparing_conversation');
      const composer = queryFirstVisible(doc, selectors.composer);
      if (!composer) {
        transition('failed');
        return {
          actionId: req.actionId,
          platform: req.platform,
          stage: 'failed',
          ok: false,
          error: 'Prompt composer input not found in active page.',
          stageHistory: history,
        };
      }

      if ((req.attachments?.length ?? 0) > 0) {
        transition('preparing_attachments');
        const fileInput = doc.querySelector(selectors.fileInput.join(', ')) as HTMLInputElement | null;
        if (!fileInput) {
          transition('failed');
          return {
            actionId: req.actionId,
            platform: req.platform,
            stage: 'failed',
            ok: false,
            error: 'File upload input not available on this platform surface.',
            stageHistory: history,
          };
        }
        transition('uploading');
        if (typeof DataTransfer !== 'undefined') {
          const dt = new DataTransfer();
          for (const att of req.attachments ?? []) {
            dt.items.add(new File([att.bytes as BlobPart], att.filename, { type: att.mimeType }));
          }
          Object.defineProperty(fileInput, 'files', { value: dt.files, configurable: true });
        }
        fileInput.dispatchEvent(new Event('change', { bubbles: true }));
      }

      if (!populateComposerElement(composer, req.prompt)) {
        transition('failed');
        return {
          actionId: req.actionId,
          platform: req.platform,
          stage: 'failed',
          ok: false,
          error: 'Could not populate prompt composer element.',
          stageHistory: history,
        };
      }

      transition('submitting');
      const submitBtn = queryFirstVisible(doc, selectors.submitButton);
      if (!submitBtn) {
        transition('failed');
        return {
          actionId: req.actionId,
          platform: req.platform,
          stage: 'failed',
          ok: false,
          error: 'Submit button not found or disabled.',
          stageHistory: history,
        };
      }

      // Mark actionId BEFORE clicking so any timeout/retry never double-submits!
      this.submittedActionIds.add(req.actionId);
      submitBtn.click();

      transition('generating');
      transition('detecting_completion');
      const timeoutMs = req.timeoutMs ?? 5_000;
      const quiescenceMs = req.quiescenceMs ?? 50;
      const start = Date.now();

      while (Date.now() - start < timeoutMs) {
        if (signal?.aborted) {
          transition('cancelled');
          return { actionId: req.actionId, platform: req.platform, stage: 'cancelled', ok: false, stageHistory: history };
        }
        const stopBtn = queryFirstVisible(doc, selectors.stopButton);
        if (!stopBtn) break;
        await new Promise((r) => setTimeout(r, Math.min(quiescenceMs, 50)));
      }

      const stillGenerating = Boolean(queryFirstVisible(doc, selectors.stopButton));
      if (stillGenerating) {
        transition('failed');
        return {
          actionId: req.actionId,
          platform: req.platform,
          stage: 'failed',
          ok: false,
          error: 'Response generation timed out before completion indicator cleared.',
          stageHistory: history,
        };
      }

      transition('extracting_result');
      const extracted = await adapter.extractConversation({
        doc,
        url: doc.location?.href || `https://${PLATFORM_REGISTRY[req.platform].hosts[0] || 'example.com'}/`,
        stepDelayMs: 0,
      });
      const lastAssistant = [...extracted.messages].reverse().find((m) => m.role === 'assistant');
      const responseText = lastAssistant
        ? lastAssistant.blocks
            .map((b) => ('text' in b ? b.text : 'markdown' in b ? b.markdown : 'code' in b ? b.code : ''))
            .join('\n')
            .trim()
        : '';

      transition('completed');
      return {
        actionId: req.actionId,
        platform: req.platform,
        stage: 'completed',
        ok: true,
        responseText,
        stageHistory: history,
      };
    } catch (err) {
      transition('failed');
      return {
        actionId: req.actionId,
        platform: req.platform,
        stage: 'failed',
        ok: false,
        error: err instanceof Error ? err.message : String(err),
        stageHistory: history,
      };
    }
  }
}
