import { detectPlatformFromUrl } from '@/core/capabilities/registry';

export type BackgroundMessage =
  | { type: 'GET_ACTIVE_TAB_INFO' }
  | { type: 'EXTRACT_ACTIVE_TAB' }
  | { type: 'DISCOVER_ACTIVE_TAB' }
  | { type: 'DIAGNOSE_ACTIVE_TAB' }
  | { type: 'INTERACT_ACTIVE_TAB'; payload: Record<string, unknown> }
  | { type: 'START_TAB_AUDIO_CAPTURE'; tabId: number }
  | { type: 'STOP_TAB_AUDIO_CAPTURE' };

async function getActiveTab(): Promise<chrome.tabs.Tab | null> {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  return tabs[0] ?? null;
}

async function ensureExtractorInjected(tabId: number): Promise<void> {
  await chrome.scripting.executeScript({
    target: { tabId },
    files: ['extractor.js'],
  });
}

async function runInActiveTab<T>(fn: () => T | Promise<T>): Promise<T> {
  const tab = await getActiveTab();
  if (!tab?.id) throw new Error('No active browser tab found.');
  await ensureExtractorInjected(tab.id);
  const results = await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    func: fn,
  });
  return results[0]?.result as T;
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

export default defineBackground(() => {
  if (chrome.sidePanel?.setPanelBehavior) {
    chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {
      // Older Chromium fallback
    });
  }

  chrome.runtime.onMessage.addListener((msg: BackgroundMessage, _sender, sendResponse) => {
    (async () => {
      try {
        switch (msg.type) {
          case 'GET_ACTIVE_TAB_INFO': {
            const tab = await getActiveTab();
            const url = tab?.url ?? '';
            sendResponse({
              ok: true,
              tabId: tab?.id,
              url,
              title: tab?.title ?? '',
              platform: detectPlatformFromUrl(url),
            });
            return;
          }
          case 'EXTRACT_ACTIVE_TAB': {
            const data = await runInActiveTab(async () => {
              return window.__AI_SESSION_BRIDGE_EXTRACTOR__?.extract();
            });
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
        sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    })();
    return true;
  });
});
