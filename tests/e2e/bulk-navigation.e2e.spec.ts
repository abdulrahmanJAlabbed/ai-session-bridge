import { test, expect, chromium } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Drives the REAL background service worker (NAVIGATE_AND_EXTRACT_URL) against a Gemini-like SPA fixture served
 * for https://gemini.google.com/**. Uses the dist-e2e build (AISB_E2E_HOSTS=1) that has static host permissions.
 */
function resolveChromiumExecutable(): string | undefined {
  if (process.env.CHROME_EXECUTABLE_PATH && fs.existsSync(process.env.CHROME_EXECUTABLE_PATH)) {
    return process.env.CHROME_EXECUTABLE_PATH;
  }
  const pwCache = path.join(os.homedir(), '.cache', 'ms-playwright');
  if (fs.existsSync(pwCache)) {
    for (const dir of fs.readdirSync(pwCache).filter((d) => d.startsWith('chromium-')).sort().reverse()) {
      for (const rel of ['chrome-linux64/chrome', 'chrome-linux/chrome']) {
        const c = path.join(pwCache, dir, rel);
        if (fs.existsSync(c)) return c;
      }
    }
  }
  return undefined;
}

const EXT = path.resolve(process.cwd(), 'dist-e2e/chrome-mv3');

function turns(prefix: string, n: number): string {
  return Array.from({ length: n }, (_, i) =>
    `<div class="conversation-container" id="${prefix}_${i}">
       <user-query><div class="query-text">${prefix} question ${i}</div></user-query>
       <model-response><message-content><p>${prefix} answer ${i}</p></message-content></model-response>
     </div>`
  ).join('');
}

const PAGE = (activeId: string) => `<!doctype html><html><head><meta charset="utf-8"><title>Google Gemini</title>
<style>body{margin:0;display:flex;height:600px;overflow:hidden}
#side{width:240px;height:600px;overflow-y:auto}
#chat{flex:1;height:600px;overflow-y:auto;display:block}
.conversation-container{min-height:200px;padding:12px;border-bottom:1px solid #333}</style></head><body>
<bard-sidenav><div id="side">
  <a href="/app/chatone0001">Chat One</a><a href="/app/chattwo0002">Chat Two</a>
  <div data-test-id="conversation" jslog='186014;track:generic_click;["c_chatthree003"]' style="padding:8px;cursor:pointer;"><span class="conversation-title">Chat Three Div</span></div>
  <a href="https://accounts.google.com/SignOutOptions?continue=https://gemini.google.com/app/chatone0001">Sign out</a>
</div></bard-sidenav>
<chat-window><infinite-scroller id="chat" class="chat-history">${turns(activeId, 6)}</infinite-scroller>
<rich-textarea><div class="ql-editor" contenteditable="true"></div></rich-textarea></chat-window>
<script>
  const chat=document.getElementById('chat'); chat.scrollTop=chat.scrollHeight;
  const openId = (id) => {
    history.pushState({},'', '/app/' + id);
    setTimeout(()=>{ chat.innerHTML=${JSON.stringify('')}+ (${turns.toString()})(id,5); chat.scrollTop=chat.scrollHeight; },250);
  };
  document.querySelectorAll('#side a[href^="/app/"]').forEach(a=>a.addEventListener('click',e=>{
    e.preventDefault(); openId(a.getAttribute('href').split('/').pop());
  }));
  document.querySelectorAll('#side [data-test-id="conversation"]').forEach(d=>d.addEventListener('click',()=>{
    openId('chatthree003');
  }));
</script></body></html>`;

test('background NAVIGATE_AND_EXTRACT_URL: current chat, then SPA click-navigation to another chat', async () => {
  test.skip(!fs.existsSync(path.join(EXT, 'manifest.json')), 'run: AISB_E2E_HOSTS=1 pnpm build');
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aisb-bulk-'));
  const context = await chromium.launchPersistentContext(userDataDir, {
    headless: false,
    ...(resolveChromiumExecutable() ? { executablePath: resolveChromiumExecutable() } : {}),
    args: ['--headless=new', `--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, '--no-sandbox', '--disable-gpu'],
  });
  try {
    let sw = context.serviceWorkers()[0];
    if (!sw) sw = await context.waitForEvent('serviceworker', { timeout: 15000 });
    const extId = sw.url().match(/^chrome-extension:\/\/([a-z]{32})\//)![1]!;

    const gem = await context.newPage();
    await gem.route('https://gemini.google.com/**', async (route) => {
      const u = new URL(route.request().url());
      const id = u.pathname.split('/').pop() || 'home';
      await route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: PAGE(id) });
    });
    await gem.setViewportSize({ width: 1100, height: 600 });
    await gem.goto('https://gemini.google.com/app/chatone0001');
    await gem.waitForSelector('user-query');

    const panel = await context.newPage();
    await panel.goto(`chrome-extension://${extId}/sidepanel.html`);
    await gem.bringToFront();

    const run = (url: string) =>
      panel.evaluate(
        async ({ url }) => {
          const tabs = await chrome.tabs.query({ url: 'https://gemini.google.com/*' });
          const tabId = tabs[0]!.id;
          const t0 = Date.now();
          const resp = await Promise.race([
            chrome.runtime.sendMessage({ type: 'NAVIGATE_AND_EXTRACT_URL', url, tabId, waitMs: 300, conversationId: url.split('/').pop() }),
            new Promise((r) => setTimeout(() => r({ ok: false, error: 'HARNESS TIMEOUT 60s' }), 60000)),
          ]);
          return { resp, ms: Date.now() - t0 };
        },
        { url }
      );

    const first = (await run('https://gemini.google.com/app/chatone0001')) as { resp: any; ms: number };
    console.log('chat1', first.ms, 'ms', first.resp.ok, first.resp.error, first.resp.data?.conversation?.messages?.length);
    expect(first.resp.ok, String(first.resp.error)).toBe(true);
    expect(first.resp.data.conversation.messages.length).toBe(12);

    const second = (await run('https://gemini.google.com/app/chattwo0002')) as { resp: any; ms: number };
    console.log('chat2', second.ms, 'ms', second.resp.ok, second.resp.error, second.resp.data?.conversation?.messages?.length);
    expect(second.resp.ok, String(second.resp.error)).toBe(true);
    expect(JSON.stringify(second.resp.data.conversation.messages[0])).toContain('chattwo0002 question 0');

    // Direct side-panel scripting path (no service worker hop!) clicks a non-anchor Gemini div with visible cursor + banner
    const third = await panel.evaluate(async () => {
      const tabs = await chrome.tabs.query({ url: 'https://gemini.google.com/*' });
      const tabId = tabs[0]!.id!;
      await chrome.scripting.executeScript({ target: { tabId }, files: ['extractor.js'] });
      const opened = await chrome.scripting.executeScript({
        target: { tabId },
        func: () =>
          (window as any).__AI_SESSION_BRIDGE_EXTRACTOR__?.openConversation(
            'chatthree003',
            'https://gemini.google.com/app/chatthree003',
            'Chat Three Div',
            '[3/3] Opening Chat Three Div'
          ),
      });
      const overlayCheck = await chrome.scripting.executeScript({
        target: { tabId },
        func: () => ({
          hasCursor: Boolean(document.getElementById('__aisb_cursor__')),
          hasBanner: Boolean(document.getElementById('__aisb_banner__')),
          path: location.pathname,
        }),
      });
      await chrome.scripting.executeScript({
        target: { tabId },
        func: () => (window as any).__AI_SESSION_BRIDGE_EXTRACTOR__?.startExtract('[3/3] Chat Three Div'),
      });
      let res: any = null;
      for (let i = 0; i < 60; i += 1) {
        await new Promise((r) => setTimeout(r, 300));
        const p = await chrome.scripting.executeScript({
          target: { tabId },
          func: () => (window as any).__AI_SESSION_BRIDGE_EXTRACTOR__?.pollExtract(),
        });
        const poll = p[0]?.result as any;
        if (poll?.status === 'done') {
          res = poll.result;
          break;
        }
        if (poll?.status === 'error') throw new Error(poll.error);
      }
      await chrome.scripting.executeScript({
        target: { tabId },
        func: () => (window as any).__AI_SESSION_BRIDGE_EXTRACTOR__?.hideOverlay(),
      });
      const afterClean = await chrome.scripting.executeScript({
        target: { tabId },
        func: () => Boolean(document.getElementById('__aisb_cursor__') || document.getElementById('__aisb_banner__')),
      });
      return {
        opened: opened[0]?.result,
        overlay: overlayCheck[0]?.result,
        msgCount: res?.conversation?.messages?.length ?? 0,
        firstMsg: JSON.stringify(res?.conversation?.messages?.[0] ?? ''),
        overlayLeftOver: afterClean[0]?.result,
      };
    });
    expect(third.opened).toMatchObject({ ok: true, method: 'click' });
    expect(third.overlay).toMatchObject({ hasCursor: true, hasBanner: true, path: '/app/chatthree003' });
    expect(third.msgCount).toBe(10);
    expect(third.firstMsg).toContain('chatthree003 question 0');
    expect(third.overlayLeftOver).toBe(false);

    await gem.bringToFront();
    const disc = await panel.evaluate(async () => {
      const tabs = await chrome.tabs.query({ url: 'https://gemini.google.com/*' });
      const r = await chrome.scripting.executeScript({
        target: { tabId: tabs[0]!.id! },
        func: () => (window as any).__AI_SESSION_BRIDGE_EXTRACTOR__?.discover(),
      });
      return r[0]?.result;
    });
    expect(JSON.stringify(disc)).not.toContain('accounts.google.com');
    expect(JSON.stringify(disc)).toContain('chattwo0002');
  } finally {
    await context.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});
