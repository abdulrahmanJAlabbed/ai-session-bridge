import { createDefaultAdapterRegistry } from '@/core/adapters';
import { InteractionStateMachine, type InteractionRequest } from '@/core/interaction/state-machine';

export interface ExtractPoll {
  status: 'idle' | 'running' | 'done' | 'error';
  progress: { collected: number; iteration: number; scrollTop: number; elapsedMs: number };
  error?: string;
  result?: unknown;
}

interface OverlayState {
  cursor: HTMLElement | null;
  highlight: HTMLElement | null;
  banner: HTMLElement | null;
  highlightTimer: ReturnType<typeof setTimeout> | null;
}

declare global {
  interface Window {
    __AI_SESSION_BRIDGE_EXTRACTOR__?: {
      extract: () => Promise<unknown>;
      discover: () => unknown;
      diagnose: () => unknown;
      interact: (req: InteractionRequest) => Promise<unknown>;
      cancel: () => boolean;
      hideOverlay: () => void;
      startExtract: (label?: string) => { started: boolean };
      pollExtract: () => ExtractPoll;
      openConversation: (
        id: string,
        url: string,
        title?: string,
        label?: string
      ) => Promise<{ ok: boolean; method: string; reason?: string }>;
    };
  }
}

export default defineUnlistedScript(() => {
  const registry = createDefaultAdapterRegistry();
  const stateMachine = new InteractionStateMachine();

  const w = window as unknown as {
    __AISB_ABORT__?: { c: AbortController | null };
    __AISB_JOB__?: ExtractPoll & { startedAt: number };
    __AISB_UI__?: OverlayState;
  };
  const abortHolder = (w.__AISB_ABORT__ ??= { c: null });
  const ui = (w.__AISB_UI__ ??= {
    cursor: null,
    highlight: null,
    banner: null,
    highlightTimer: null,
  });

  const TURN_SELECTOR =
    'user-query, model-response, [data-message-author-role], [data-testid*="conversation-turn"], [data-testid*="message"], article';

  const turnSignature = (): string =>
    Array.from(document.querySelectorAll(TURN_SELECTOR))
      .slice(0, 3)
      .map((e) => (e.textContent || '').trim().slice(0, 60))
      .join('|');

  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  // --- On-screen cursor, highlight ring & floating status banner (inspired by Brain OS's UI design) ---
  function ensureCursor(): HTMLElement {
    if (ui.cursor && ui.cursor.isConnected) return ui.cursor;
    document.getElementById('__aisb_cursor__')?.remove();
    const el = document.createElement('div');
    el.id = '__aisb_cursor__';
    el.setAttribute('aria-hidden', 'true');
    Object.assign(el.style, {
      position: 'fixed',
      left: '24px',
      top: '24px',
      width: '26px',
      height: '26px',
      background: 'radial-gradient(circle, #10b981 35%, rgba(16,185,129,0.22) 72%, rgba(16,185,129,0) 100%)',
      border: '2px solid #ffffff',
      borderRadius: '50%',
      pointerEvents: 'none',
      zIndex: '2147483647',
      boxShadow: '0 0 14px rgba(16,185,129,0.85), 0 2px 6px rgba(0,0,0,0.45)',
      transition: 'left 0.18s ease-out, top 0.18s ease-out, transform 0.12s ease',
      transform: 'translate(-50%, -50%) scale(1)',
    });
    document.documentElement?.appendChild(el);
    ui.cursor = el;
    return el;
  }

  function showBanner(text: string): void {
    if (!ui.banner || !ui.banner.isConnected) {
      document.getElementById('__aisb_banner__')?.remove();
      const el = document.createElement('div');
      el.id = '__aisb_banner__';
      el.setAttribute('aria-live', 'polite');
      Object.assign(el.style, {
        position: 'fixed',
        top: '14px',
        right: '16px',
        maxWidth: '340px',
        padding: '7px 12px',
        borderRadius: '999px',
        background: 'rgba(9, 13, 22, 0.92)',
        color: '#ecfdf5',
        border: '1px solid rgba(16, 185, 129, 0.65)',
        boxShadow: '0 6px 20px rgba(0, 0, 0, 0.35)',
        fontFamily: 'system-ui, -apple-system, sans-serif',
        fontSize: '12px',
        fontWeight: '600',
        lineHeight: '1.3',
        pointerEvents: 'none',
        zIndex: '2147483647',
        whiteSpace: 'nowrap',
        overflow: 'hidden',
        textOverflow: 'ellipsis',
      });
      document.documentElement?.appendChild(el);
      ui.banner = el;
    }
    ui.banner.textContent = `AI Session Bridge · ${text}`;
  }

  function moveCursorToPoint(x: number, y: number, pulse = false): void {
    const c = ensureCursor();
    c.style.left = `${Math.round(x)}px`;
    c.style.top = `${Math.round(y)}px`;
    if (pulse) {
      c.style.transform = 'translate(-50%, -50%) scale(0.75)';
      setTimeout(() => {
        if (ui.cursor) ui.cursor.style.transform = 'translate(-50%, -50%) scale(1)';
      }, 140);
    }
  }

  function highlightElement(element: Element | null, ms = 1100): void {
    if (!element) return;
    if (ui.highlightTimer) {
      clearTimeout(ui.highlightTimer);
      ui.highlightTimer = null;
    }
    ui.highlight?.remove();
    const rect = element.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const box = document.createElement('div');
    box.id = '__aisb_highlight__';
    box.setAttribute('aria-hidden', 'true');
    Object.assign(box.style, {
      position: 'fixed',
      left: `${Math.round(rect.left - 2)}px`,
      top: `${Math.round(rect.top - 2)}px`,
      width: `${Math.round(rect.width + 4)}px`,
      height: `${Math.round(rect.height + 4)}px`,
      border: '2px solid #10b981',
      borderRadius: '8px',
      background: 'rgba(16, 185, 129, 0.12)',
      pointerEvents: 'none',
      zIndex: '2147483646',
      boxShadow: '0 0 16px rgba(16, 185, 129, 0.5)',
      transition: 'opacity 0.25s ease',
      opacity: '1',
    });
    document.documentElement?.appendChild(box);
    ui.highlight = box;
    ui.highlightTimer = setTimeout(() => {
      if (ui.highlight === box) {
        box.style.opacity = '0';
        setTimeout(() => {
          box.remove();
          if (ui.highlight === box) ui.highlight = null;
        }, 250);
      }
      ui.highlightTimer = null;
    }, ms);
  }

  function hideOverlay(): void {
    if (ui.highlightTimer) {
      clearTimeout(ui.highlightTimer);
      ui.highlightTimer = null;
    }
    ui.cursor?.remove();
    ui.cursor = null;
    ui.highlight?.remove();
    ui.highlight = null;
    ui.banner?.remove();
    ui.banner = null;
    document.getElementById('__aisb_cursor__')?.remove();
    document.getElementById('__aisb_highlight__')?.remove();
    document.getElementById('__aisb_banner__')?.remove();
  }

  function normalizePath(p: string): string {
    return p.replace(/\/+$/, '').toLowerCase();
  }

  function isElementVisible(el: Element): boolean {
    const r = el.getBoundingClientRect();
    return r.width > 4 && r.height > 4;
  }

  /**
   * Finds the clickable sidebar element for a conversation across anchor links,
   * data-conversation-id attributes, jslog metadata, and visible sidebar titles.
   * Strictly verifies same-origin on anchor hrefs so Google SignOutOptions links are NEVER clicked.
   */
  function findConversationTarget(id: string, targetPath: string, title?: string): HTMLElement | null {
    const normTarget = normalizePath(targetPath);
    const cleanId = id.trim().replace(/^c_/i, '');

    // 1) Same-origin anchor links (prefer visible anchors first)
    const anchors = Array.from(document.querySelectorAll<HTMLAnchorElement>('a[href]')).filter((a) => {
      const raw = a.getAttribute('href') || '';
      if (!raw || raw.startsWith('#') || raw.startsWith('javascript:')) return false;
      try {
        const u = new URL(raw, location.href);
        if (u.hostname.toLowerCase() !== location.hostname.toLowerCase()) return false;
        const p = normalizePath(u.pathname);
        return p === normTarget || (cleanId.length >= 6 && p.endsWith(`/${cleanId.toLowerCase()}`));
      } catch {
        return false;
      }
    });
    const visibleAnchor = anchors.find(isElementVisible);
    if (visibleAnchor) return visibleAnchor;
    if (anchors[0]) return anchors[0];

    // 2) Non-anchor sidebar items carrying data-conversation-id
    if (cleanId.length >= 6) {
      const byDataId = Array.from(document.querySelectorAll<HTMLElement>('[data-conversation-id]')).filter((el) => {
        const v = (el.getAttribute('data-conversation-id') || '').trim().replace(/^c_/i, '');
        return v.toLowerCase() === cleanId.toLowerCase();
      });
      const vis = byDataId.find(isElementVisible) ?? byDataId[0];
      if (vis) return vis;

      // 3) Gemini sidebar items carrying jslog conversation IDs (e.g. "c_<hex>")
      const byJslog = Array.from(
        document.querySelectorAll<HTMLElement>(
          '[data-test-id="conversation"][jslog], conversations-list [jslog], bard-sidenav [jslog], nav [jslog]'
        )
      ).filter((el) => {
        const jslog = el.getAttribute('jslog') || '';
        return jslog.includes(`c_${cleanId}`) || jslog.includes(`"${cleanId}"`);
      });
      const visJslog = byJslog.find(isElementVisible) ?? byJslog[0];
      if (visJslog) return visJslog;
    }

    // 4) Exact visible title match inside sidebar containers
    const normTitle = (title || '').replace(/\s+/g, ' ').trim().toLowerCase();
    if (normTitle.length >= 2) {
      const candidates = Array.from(
        document.querySelectorAll<HTMLElement>(
          'bard-sidenav [data-test-id="conversation"], conversations-list [role="button"], conversations-list a, nav a, aside a, [data-test-id="conversation"]'
        )
      );
      const byTitle = candidates.find((el) => {
        if (!isElementVisible(el)) return false;
        const label = (
          el.querySelector('.conversation-title, [data-test-id="conversation-title"]')?.textContent ||
          el.textContent ||
          ''
        )
          .replace(/\s+/g, ' ')
          .trim()
          .toLowerCase();
        return label === normTitle;
      });
      if (byTitle) return byTitle;
    }

    return null;
  }

  function dispatchRealClick(target: HTMLElement): void {
    const rect = target.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    moveCursorToPoint(cx, cy, true);

    const commonInit = {
      bubbles: true,
      cancelable: true,
      composed: true,
      view: window,
      button: 0,
      buttons: 1,
      clientX: cx,
      clientY: cy,
    };

    if (typeof PointerEvent !== 'undefined') {
      target.dispatchEvent(new PointerEvent('pointerover', { ...commonInit, pointerType: 'mouse' }));
      target.dispatchEvent(new PointerEvent('pointerdown', { ...commonInit, pointerType: 'mouse' }));
    }
    target.dispatchEvent(new MouseEvent('mouseover', commonInit));
    target.dispatchEvent(new MouseEvent('mousedown', commonInit));
    if (typeof PointerEvent !== 'undefined') {
      target.dispatchEvent(new PointerEvent('pointerup', { ...commonInit, buttons: 0, pointerType: 'mouse' }));
    }
    target.dispatchEvent(new MouseEvent('mouseup', { ...commonInit, buttons: 0 }));
    target.dispatchEvent(new MouseEvent('click', { ...commonInit, buttons: 0 }));
    // Trigger native Angular/SPA click handlers as well when safe
    if (typeof target.click === 'function' && target.tagName.toLowerCase() !== 'a') {
      target.click();
    }
  }

  window.__AI_SESSION_BRIDGE_EXTRACTOR__ = {
    cancel() {
      const had = Boolean(abortHolder.c);
      abortHolder.c?.abort();
      hideOverlay();
      return had;
    },
    hideOverlay() {
      hideOverlay();
    },
    /**
     * Opens a conversation like a real user: locates the sidebar item, scrolls it into view,
     * moves the visible on-screen cursor onto it, highlights it, and clicks it for SPA navigation.
     */
    async openConversation(id: string, url: string, title?: string, label?: string) {
      let targetPath = '';
      try {
        targetPath = new URL(url).pathname;
      } catch {
        return { ok: false, method: 'none', reason: 'invalid URL' };
      }

      const normTarget = normalizePath(targetPath);
      if (normalizePath(location.pathname) === normTarget) {
        showBanner(label || `Extracting current chat "${title || id}"...`);
        return { ok: true, method: 'already-open' };
      }

      const target = findConversationTarget(id, targetPath, title);
      if (!target) {
        return { ok: false, method: 'none', reason: 'sidebar item not found in DOM' };
      }

      const before = turnSignature();
      showBanner(label || `Clicking "${title || id}" in sidebar...`);
      target.scrollIntoView({ block: 'center', behavior: 'instant' as ScrollBehavior });
      await sleep(160);
      const rect = target.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        moveCursorToPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
        highlightElement(target, 1200);
      }
      await sleep(180);
      dispatchRealClick(target);

      const cleanId = id.trim().replace(/^c_/i, '').toLowerCase();
      const matchesUrl = () => {
        const cur = normalizePath(location.pathname);
        return cur === normTarget || (cleanId.length >= 6 && cur.endsWith(`/${cleanId}`));
      };

      const deadline = Date.now() + 7000;
      while (Date.now() < deadline && !matchesUrl()) {
        await sleep(150);
      }
      if (!matchesUrl()) {
        return { ok: false, method: 'none', reason: `click did not navigate (still on ${location.pathname})` };
      }

      showBanner(`Loading "${title || id}"...`);
      const sigDeadline = Date.now() + 6500;
      while (Date.now() < sigDeadline) {
        const sig = turnSignature();
        if (sig.length > 0 && sig !== before) break;
        await sleep(200);
      }
      await sleep(550);
      return { ok: true, method: 'click' };
    },
    /** Starts extraction asynchronously so caller can poll pollExtract() with live progress & instant cancel. */
    startExtract(label?: string) {
      // Abort any previous lingering run cleanly before starting a fresh job
      abortHolder.c?.abort();
      const ac = new AbortController();
      abortHolder.c = ac;

      const job: ExtractPoll & { startedAt: number } = {
        status: 'running',
        startedAt: Date.now(),
        progress: { collected: 0, iteration: 0, scrollTop: 0, elapsedMs: 0 },
      };
      w.__AISB_JOB__ = job;
      showBanner(label || 'Scrolling & extracting messages...');
      moveCursorToPoint(Math.round(window.innerWidth * 0.55), Math.round(window.innerHeight * 0.35));

      (async () => {
        const adapter = registry.resolveForUrl(location.href, document);
        if (!adapter) throw new Error('No adapter available for current page.');
        const conversation = await adapter.extractConversation({
          doc: document,
          url: location.href,
          stepDelayMs: 140,
          signal: ac.signal,
          onProgress: (p) => {
            if (w.__AISB_JOB__ !== job) return;
            job.progress = { ...p, elapsedMs: Date.now() - job.startedAt };
            showBanner(
              `${label ? `${label} · ` : ''}${p.collected} msgs (step ${p.iteration}, top=${Math.round(p.scrollTop)})`
            );
            // Gently glide the visible cursor vertically in the transcript area so scroll activity is unmistakable
            const y = Math.round(window.innerHeight * (0.28 + ((p.iteration % 5) * 0.08)));
            moveCursorToPoint(Math.round(window.innerWidth * 0.58), y);
          },
        });
        if (w.__AISB_JOB__ !== job) return;
        job.result = {
          platform: adapter.id,
          surface: adapter.detectSurface(location.href, document),
          conversation,
          projects: adapter.discoverProjects(document, location.href),
        };
        job.status = 'done';
      })().catch((e) => {
        if (w.__AISB_JOB__ !== job) return;
        job.error = e instanceof Error ? e.message : String(e);
        job.status = 'error';
      });
      return { started: true };
    },
    pollExtract() {
      const job = w.__AISB_JOB__;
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
