import { PLATFORM_REGISTRY, detectPlatformFromUrl } from '@/core/capabilities/registry';

export type BackgroundMessage =
  | { type: 'GET_ACTIVE_TAB_INFO' }
  | { type: 'EXTRACT_ACTIVE_TAB' }
  | { type: 'DISCOVER_ACTIVE_TAB' }
  | { type: 'DIAGNOSE_ACTIVE_TAB' }
  | { type: 'NAVIGATE_AND_EXTRACT_URL'; url: string; tabId?: number; waitMs?: number; conversationId?: string }
  | { type: 'CANCEL_EXTRACTION'; tabId?: number }
  | { type: 'NAVIGATE_TAB'; url: string; tabId?: number }
  | { type: 'INTERACT_ACTIVE_TAB'; payload: Record<string, unknown> }
  | { type: 'START_TAB_AUDIO_CAPTURE'; tabId: number }
  | { type: 'STOP_TAB_AUDIO_CAPTURE' };

function originPatternFromUrl(url: string): string | null {
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    return `${u.origin}/*`;
  } catch {
    return null;
  }
}

function isRestrictedBrowserUrl(url: string): boolean {
  return /^(chrome|chrome-extension|edge|about|devtools|view-source):/i.test(url);
}

async function getActiveTab(): Promise<chrome.tabs.Tab | null> {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  return tabs[0] ?? null;
}

async function hasHostPermissionForUrl(url: string): Promise<boolean> {
  const pattern = originPatternFromUrl(url);
  if (!pattern || !chrome.permissions?.contains) return false;
  try {
    return await chrome.permissions.contains({ origins: [pattern] });
  } catch {
    return false;
  }
}

async function buildActiveTabSnapshot() {
  const tab = await getActiveTab();
  const url = tab?.url ?? '';
  const platform = detectPlatformFromUrl(url);
  const originPattern = originPatternFromUrl(url);
  const hostGranted = url ? await hasHostPermissionForUrl(url) : false;
  return {
    ok: true,
    tabId: tab?.id,
    url,
    title: tab?.title ?? '',
    platform,
    originPattern,
    hostGranted,
  };
}

function broadcastActiveTabSnapshot(): void {
  buildActiveTabSnapshot()
    .then((snap) => {
      chrome.runtime.sendMessage({ type: 'ACTIVE_TAB_UPDATED', ...snap }).catch(() => {
        // Side panel may not be open — ignore cleanly
      });
    })
    .catch(() => {});
}

async function ensureExtractorInjected(tabId: number): Promise<void> {
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  const url = tab?.url ?? '';
  if (url && isRestrictedBrowserUrl(url)) {
    throw new Error('Open an AI platform tab (e.g. Gemini, ChatGPT, Claude) before extracting.');
  }
  await chrome.scripting.executeScript({
    target: { tabId },
    files: ['extractor.js'],
  });
}

async function runInTab<T>(tabId: number, fn: () => T | Promise<T>): Promise<T> {
  await ensureExtractorInjected(tabId);
  const results = await chrome.scripting.executeScript({
    target: { tabId },
    func: fn,
  });
  return results[0]?.result as T;
}

async function runInActiveTab<T>(fn: () => T | Promise<T>): Promise<T> {
  const tab = await getActiveTab();
  if (!tab?.id) throw new Error('No active browser tab found.');
  return runInTab(tab.id, fn);
}

async function waitForTabNavigationComplete(tabId: number, timeoutMs = 15000): Promise<void> {
  await new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      chrome.tabs.onUpdated.removeListener(onUpdated);
      clearTimeout(timer);
      resolve();
    };
    const onUpdated = (id: number, info: { status?: string }) => {
      if (id === tabId && info.status === 'complete') {
        finish();
      }
    };
    const timer = setTimeout(finish, timeoutMs);
    chrome.tabs.onUpdated.addListener(onUpdated);
  });
}

async function waitForTranscriptHydration(tabId: number, maxWaitMs = 9000): Promise<void> {
  const deadline = Date.now() + maxWaitMs;
  while (Date.now() < deadline) {
    try {
      const ready = await runInTab(tabId, () => {
        const diag = window.__AI_SESSION_BRIDGE_EXTRACTOR__?.diagnose() as
          | { ok?: boolean; details?: { turnCount?: number } }
          | undefined;
        if (diag?.ok) return true;
        if (typeof diag?.details?.turnCount === 'number' && diag.details.turnCount > 0) return true;
        // Generic hydration check for SPA transcript nodes
        return Boolean(
          document.querySelector(
            'user-query, model-response, [data-message-author-role], [data-testid*="conversation-turn"], [data-testid*="message"], article'
          )
        );
      });
      if (ready) {
        await new Promise((r) => setTimeout(r, 450));
        return;
      }
    } catch {
      // Page still transitioning — retry shortly
    }
    await new Promise((r) => setTimeout(r, 450));
  }
}

async function ensureOffscreenDocument(reason: chrome.offscreen.Reason, justification: string): Promise<void> {
  const existing = await chrome.runtime.getContexts?.({
    contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT],
  });
  if (existing && existing.length > 0) return;
  await chrome.offscreen.createDocument({
    url: 'offscreen.html',
    reasons: [reason],
    justification,
  });
}

function emitProgress(stage: string, detail = ''): void {
  chrome.runtime.sendMessage({ type: 'EXTRACT_PROGRESS', stage, detail }).catch(() => {});
}

function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out after ${Math.round(ms / 1000)}s`)), ms);
    p.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      }
    );
  });
}

async function execInTab<T>(tabId: number, func: () => T): Promise<T> {
  const r = await chrome.scripting.executeScript({ target: { tabId }, func });
  return r[0]?.result as T;
}

/**
 * Runs extraction in the page WITHOUT holding one long-lived executeScript promise: starts it, then polls
 * progress every 800ms (relaying live status to the side panel). Always terminates (budget + cancel + hard cap).
 */
async function extractViaPolling(tabId: number, maxMs = 95_000): Promise<unknown> {
  emitProgress('inject', 'Injecting extractor…');
  await withTimeout(ensureExtractorInjected(tabId), 8000, 'Injecting extractor');
  const started = await withTimeout(
    execInTab(tabId, () => window.__AI_SESSION_BRIDGE_EXTRACTOR__?.startExtract()),
    8000,
    'Starting extraction'
  );
  emitProgress('start', started?.started === false ? 'Joined running extraction.' : 'Extraction started in page.');
  const t0 = Date.now();
  let cancelSent = false;
  let lastSig = '';
  while (true) {
    await new Promise((r) => setTimeout(r, 800));
    const elapsed = Date.now() - t0;
    let poll:
      | {
          status: string;
          error?: string;
          result?: unknown;
          progress: { collected: number; iteration: number; scrollTop: number; elapsedMs: number };
        }
      | undefined;
    try {
      poll = await withTimeout(
        execInTab(tabId, () => window.__AI_SESSION_BRIDGE_EXTRACTOR__?.pollExtract()) as Promise<typeof poll>,
        6000,
        'Page poll'
      );
    } catch (e) {
      emitProgress('stalled', `Page not responding (${e instanceof Error ? e.message : String(e)})`);
      if (elapsed > maxMs + 15_000) throw new Error('Page became unresponsive during extraction.');
      continue;
    }
    if (!poll) throw new Error('Extractor not available in page.');
    if (poll.status === 'done') return poll.result;
    if (poll.status === 'error') throw new Error(poll.error || 'Extraction failed in page.');
    const sig = `${poll.progress.collected}/${poll.progress.iteration}/${Math.round(poll.progress.scrollTop)}`;
    if (sig !== lastSig) {
      lastSig = sig;
      emitProgress(
        'scrolling',
        `${poll.progress.collected} msgs · step ${poll.progress.iteration} · scrollTop ${Math.round(poll.progress.scrollTop)} · ${Math.round(poll.progress.elapsedMs / 1000)}s`
      );
    }
    if (elapsed > maxMs && !cancelSent) {
      cancelSent = true;
      emitProgress('cancel', 'Time budget reached — finalising partial result…');
      await execInTab(tabId, () => window.__AI_SESSION_BRIDGE_EXTRACTOR__?.cancel()).catch(() => {});
    }
    if (elapsed > maxMs + 20_000) throw new Error('Extraction exceeded hard time limit.');
  }
}

export default defineBackground(() => {
  if (chrome.sidePanel?.setPanelBehavior) {
    chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {
      // Older Chromium fallback
    });
  }

  // Keep open Side Panel synced in real time when switching tabs, navigating chats, or granting permissions!
  chrome.tabs.onActivated?.addListener(() => broadcastActiveTabSnapshot());
  chrome.tabs.onUpdated?.addListener((_tabId, changeInfo, tab) => {
    if (tab.active && (changeInfo.status === 'complete' || changeInfo.url || changeInfo.title)) {
      broadcastActiveTabSnapshot();
    }
  });
  chrome.permissions?.onAdded?.addListener(() => broadcastActiveTabSnapshot());
  chrome.permissions?.onRemoved?.addListener(() => broadcastActiveTabSnapshot());

  chrome.runtime.onMessage.addListener((msg: BackgroundMessage, _sender, sendResponse) => {
    (async () => {
      try {
        switch (msg.type) {
          case 'GET_ACTIVE_TAB_INFO': {
            const snap = await buildActiveTabSnapshot();
            sendResponse(snap);
            return;
          }
          case 'EXTRACT_ACTIVE_TAB': {
            const activeTab = await getActiveTab();
            if (!activeTab?.id) throw new Error('No active browser tab found.');
            const data = await extractViaPolling(activeTab.id);
            sendResponse({ ok: true, data });
            return;
          }
          case 'DISCOVER_ACTIVE_TAB': {
            const data = await runInActiveTab(() => window.__AI_SESSION_BRIDGE_EXTRACTOR__?.discover());
            sendResponse({ ok: true, data });
            return;
          }
          case 'DIAGNOSE_ACTIVE_TAB': {
            const data = await runInActiveTab(() => window.__AI_SESSION_BRIDGE_EXTRACTOR__?.diagnose());
            sendResponse({ ok: true, data });
            return;
          }
          case 'NAVIGATE_AND_EXTRACT_URL': {
            let parsedUrl: URL;
            try {
              parsedUrl = new URL(msg.url);
            } catch {
              throw new Error(`Invalid target URL: ${msg.url}`);
            }
            if (parsedUrl.protocol !== 'https:') {
              throw new Error('Bulk navigation only allows HTTPS AI platform URLs.');
            }
            const targetPlatform = detectPlatformFromUrl(parsedUrl.toString());
            if (targetPlatform === 'generic') {
              throw new Error(`Refusing to navigate to non-AI-platform URL ${parsedUrl.origin}.`);
            }
            if (!(await hasHostPermissionForUrl(parsedUrl.toString()))) {
              throw new Error(`Host permission required for ${parsedUrl.origin}.`);
            }
            emitProgress('open', `Opening ${parsedUrl.pathname}`);
            const t0 = Date.now();
            const tab = msg.tabId ? await chrome.tabs.get(msg.tabId) : await getActiveTab();
            if (!tab?.id) throw new Error('No active browser tab found.');
            if (tab.url !== parsedUrl.toString()) {
              // Prefer a real in-page click on the sidebar link (SPA navigation, like a user).
              let opened = false;
              try {
                await ensureExtractorInjected(tab.id);
                const r = await chrome.scripting.executeScript({
                  target: { tabId: tab.id },
                  args: [msg.conversationId ?? '', parsedUrl.toString()],
                  func: (id: string, u: string) => window.__AI_SESSION_BRIDGE_EXTRACTOR__?.openConversation(id, u),
                });
                opened = Boolean((r[0]?.result as { ok?: boolean } | undefined)?.ok);
              } catch {
                opened = false;
              }
              if (!opened) {
                const navDone = waitForTabNavigationComplete(tab.id, 15000);
                await chrome.tabs.update(tab.id, { url: parsedUrl.toString() });
                await navDone;
                await new Promise((r) => setTimeout(r, msg.waitMs ?? 700));
              }
            }
            const t1 = Date.now();
            emitProgress('hydrate', 'Waiting for chat to render…');
            await waitForTranscriptHydration(tab.id, 9000);
            const t2 = Date.now();
            const data = await extractViaPolling(tab.id);
            const t3 = Date.now();
            sendResponse({
              ok: true,
              data,
              timings: { openMs: t1 - t0, hydrateMs: t2 - t1, extractMs: t3 - t2 },
            });
            return;
          }
          case 'CANCEL_EXTRACTION': {
            const tab = msg.tabId ? await chrome.tabs.get(msg.tabId).catch(() => null) : await getActiveTab();
            if (tab?.id) {
              await chrome.scripting
                .executeScript({
                  target: { tabId: tab.id },
                  func: () => window.__AI_SESSION_BRIDGE_EXTRACTOR__?.cancel(),
                })
                .catch(() => {});
            }
            sendResponse({ ok: true });
            return;
          }
          case 'NAVIGATE_TAB': {
            const parsedUrl = new URL(msg.url);
            if (parsedUrl.protocol !== 'https:') {
              throw new Error('Only HTTPS URLs are permitted.');
            }
            const tab = msg.tabId ? await chrome.tabs.get(msg.tabId) : await getActiveTab();
            if (!tab?.id) throw new Error('No active browser tab found.');
            await chrome.tabs.update(tab.id, { url: parsedUrl.toString() });
            sendResponse({ ok: true });
            return;
          }
          case 'INTERACT_ACTIVE_TAB': {
            const tab = await getActiveTab();
            if (!tab?.id) throw new Error('No active browser tab found.');
            await ensureExtractorInjected(tab.id);
            const results = await chrome.scripting.executeScript({
              target: { tabId: tab.id },
              args: [msg.payload],
              func: async (req) => window.__AI_SESSION_BRIDGE_EXTRACTOR__?.interact(req as never),
            });
            sendResponse({ ok: true, data: results[0]?.result });
            return;
          }
          case 'START_TAB_AUDIO_CAPTURE': {
            if (!chrome.tabCapture?.getMediaStreamId) {
              sendResponse({ ok: false, error: 'tabCapture permission not granted yet.' });
              return;
            }
            const streamId = await new Promise<string>((resolve, reject) => {
              chrome.tabCapture.getMediaStreamId({ targetTabId: msg.tabId }, (id) => {
                if (chrome.runtime.lastError || !id) {
                  reject(new Error(chrome.runtime.lastError?.message || 'Failed to obtain tab streamId.'));
                } else {
                  resolve(id);
                }
              });
            });
            await ensureOffscreenDocument(
              chrome.offscreen.Reason.USER_MEDIA,
              'User-activated recording of spoken AI tab output audio with local playback passthrough.'
            );
            await chrome.runtime.sendMessage({ type: 'OFFSCREEN_START_TAB_AUDIO', streamId });
            sendResponse({ ok: true });
            return;
          }
          case 'STOP_TAB_AUDIO_CAPTURE': {
            const result = await chrome.runtime
              .sendMessage({ type: 'OFFSCREEN_STOP_TAB_AUDIO' })
              .catch(() => null);
            await chrome.offscreen?.closeDocument?.().catch(() => {});
            sendResponse({ ok: true, data: result });
            return;
          }
        }
      } catch (err) {
        const raw = err instanceof Error ? err.message : String(err);
        // Translate Chrome's raw host-permission error into an actionable guidance marker
        if (/Cannot access contents of the page|Must request permission/i.test(raw)) {
          const snap = await buildActiveTabSnapshot().catch(() => null);
          const pname = snap ? PLATFORM_REGISTRY[snap.platform].name : 'this AI site';
          sendResponse({
            ok: false,
            needsPermission: true,
            originPattern: snap?.originPattern ?? null,
            error: `Host permission needed for ${pname}. Click "Grant Access" below to allow reading conversations on this site.`,
          });
          return;
        }
        sendResponse({ ok: false, error: raw });
      }
    })();
    return true;
  });
});
