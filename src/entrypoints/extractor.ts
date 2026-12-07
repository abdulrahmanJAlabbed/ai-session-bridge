import { createDefaultAdapterRegistry } from '@/core/adapters';
import { InteractionStateMachine, type InteractionRequest } from '@/core/interaction/state-machine';

export interface ExtractPoll {
  status: 'idle' | 'running' | 'done' | 'error';
  progress: { collected: number; iteration: number; scrollTop: number; elapsedMs: number };
  error?: string;
  result?: unknown;
}

declare global {
  interface Window {
    __AI_SESSION_BRIDGE_EXTRACTOR__?: {
      extract: () => Promise<unknown>;
      discover: () => unknown;
      diagnose: () => unknown;
      interact: (req: InteractionRequest) => Promise<unknown>;
      cancel: () => boolean;
      startExtract: () => { started: boolean };
      pollExtract: () => ExtractPoll;
      openConversation: (id: string, url: string) => Promise<{ ok: boolean; method: string }>;
    };
  }
}

export default defineUnlistedScript(() => {
  const registry = createDefaultAdapterRegistry();
  const stateMachine = new InteractionStateMachine();

  // Shared on window so a re-injected extractor.js can still cancel an in-flight extraction
  const abortHolder = ((window as unknown as { __AISB_ABORT__?: { c: AbortController | null } }).__AISB_ABORT__ ??= { c: null });
  const TURN_SELECTOR =
    'user-query, model-response, [data-message-author-role], [data-testid*="conversation-turn"], article';
  const turnSignature = () =>
    Array.from(document.querySelectorAll(TURN_SELECTOR))
      .slice(0, 3)
      .map((e) => (e.textContent || '').trim().slice(0, 60))
      .join('|');
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  window.__AI_SESSION_BRIDGE_EXTRACTOR__ = {
    cancel() {
      const had = Boolean(abortHolder.c);
      abortHolder.c?.abort();
      return had;
    },
    /**
     * Opens a conversation like a real user: finds the sidebar link and clicks it (SPA navigation,
     * no page reload). Returns method 'click' on success, or 'none' so the caller can fall back.
     */
    async openConversation(id: string, url: string) {
      let targetPath = '';
      try {
        targetPath = new URL(url).pathname;
      } catch {
        return { ok: false, method: 'none' };
      }
      if (location.pathname === targetPath) return { ok: true, method: 'already-open' };
      const anchor = Array.from(document.querySelectorAll<HTMLAnchorElement>('a[href]')).find((a) => {
        const h = a.getAttribute('href') || '';
        return h === targetPath || h.endsWith(targetPath) || (id.length >= 6 && h.includes(id));
      });
      if (!anchor) return { ok: false, method: 'none' };
      const before = turnSignature();
      anchor.scrollIntoView({ block: 'center' });
      for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
        anchor.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window, button: 0 }));
      }
      const deadline = Date.now() + 8000;
      while (Date.now() < deadline && location.pathname !== targetPath) await sleep(150);
      if (location.pathname !== targetPath) return { ok: false, method: 'none' };
      const sigDeadline = Date.now() + 6000;
      while (Date.now() < sigDeadline && turnSignature() === before) await sleep(200);
      await sleep(600);
      return { ok: true, method: 'click' };
    },
    /** Starts extraction without holding an open promise; the caller polls pollExtract() for live progress. */
    startExtract() {
      const w = window as unknown as { __AISB_JOB__?: ExtractPoll & { startedAt: number } };
      if (w.__AISB_JOB__?.status === 'running') return { started: false };
      const job: ExtractPoll & { startedAt: number } = {
        status: 'running',
        startedAt: Date.now(),
        progress: { collected: 0, iteration: 0, scrollTop: 0, elapsedMs: 0 },
      };
      w.__AISB_JOB__ = job;
      (async () => {
        const adapter = registry.resolveForUrl(location.href, document);
        if (!adapter) throw new Error('No adapter available for current page.');
        abortHolder.c?.abort();
        abortHolder.c = new AbortController();
        const signal = abortHolder.c.signal;
        const conversation = await adapter.extractConversation({
          doc: document,
          url: location.href,
          stepDelayMs: 140,
          signal,
          onProgress: (p) => {
            job.progress = { ...p, elapsedMs: Date.now() - job.startedAt };
          },
        });
        job.result = {
          platform: adapter.id,
          surface: adapter.detectSurface(location.href, document),
          conversation,
          projects: adapter.discoverProjects(document, location.href),
        };
        job.status = 'done';
      })().catch((e) => {
        job.error = e instanceof Error ? e.message : String(e);
        job.status = 'error';
      });
      return { started: true };
    },
    pollExtract() {
      const job = (window as unknown as { __AISB_JOB__?: ExtractPoll & { startedAt: number } }).__AISB_JOB__;
      if (!job) return { status: 'idle', progress: { collected: 0, iteration: 0, scrollTop: 0, elapsedMs: 0 } };
      if (job.status === 'running') job.progress.elapsedMs = Date.now() - job.startedAt;
      return {
        status: job.status,
        progress: job.progress,
        error: job.error,
        result: job.status === 'done' ? job.result : undefined,
      };
    },
    async extract() {
      const adapter = registry.resolveForUrl(location.href, document);
      if (!adapter) throw new Error('No adapter available for current page.');
      abortHolder.c?.abort();
      abortHolder.c = new AbortController();
      const signal = abortHolder.c.signal;
      const conversation = await adapter
        .extractConversation({
          doc: document,
          url: location.href,
          stepDelayMs: 140,
          signal,
        })
        .finally(() => {
          if (abortHolder.c?.signal === signal) abortHolder.c = null;
        });
      const projects = adapter.discoverProjects(document, location.href);
      return {
        platform: adapter.id,
        surface: adapter.detectSurface(location.href, document),
        conversation,
        projects,
      };
    },
    discover() {
      const adapter = registry.resolveForUrl(location.href, document);
      if (!adapter) return { platform: 'generic', conversations: [], projects: [] };
      return {
        platform: adapter.id,
        surface: adapter.detectSurface(location.href, document),
        conversations: adapter.discoverConversations(document, location.href),
        projects: adapter.discoverProjects(document, location.href),
      };
    },
    diagnose() {
      const adapter = registry.resolveForUrl(location.href, document);
      if (!adapter) return { platform: 'generic', ok: false, message: 'No adapter registered' };
      return adapter.runDiagnostics(document, location.href);
    },
    async interact(req: InteractionRequest) {
      const adapter = registry.resolveForUrl(location.href, document);
      if (!adapter) throw new Error('No adapter available for interaction.');
      return stateMachine.executeInDocument(document, adapter, req);
    },
  };
});
