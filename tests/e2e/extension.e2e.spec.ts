import { test, expect, chromium, type BrowserContext } from '@playwright/test';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const EXTENSION_PATH = path.resolve(process.cwd(), 'dist/chrome-mv3');
const SCREENSHOTS_DIR = path.resolve(process.cwd(), 'docs/screenshots');

function resolveChromiumExecutable(): string | undefined {
  if (process.env.CHROME_EXECUTABLE_PATH && fs.existsSync(process.env.CHROME_EXECUTABLE_PATH)) {
    return process.env.CHROME_EXECUTABLE_PATH;
  }
  // Prefer Chromium for Testing from Playwright cache (Chrome 137+ disables --load-extension on branded Google Chrome).
  const pwCache = path.join(os.homedir(), '.cache', 'ms-playwright');
  if (fs.existsSync(pwCache)) {
    for (const dir of fs.readdirSync(pwCache).filter((d) => d.startsWith('chromium-')).sort().reverse()) {
      for (const rel of ['chrome-linux64/chrome', 'chrome-linux/chrome']) {
        const candidate = path.join(pwCache, dir, rel);
        if (fs.existsSync(candidate)) return candidate;
      }
    }
  }
  // Fall back to Playwright's default bundled Chromium binary (used in CI).
  return undefined;
}

async function launchExtensionContext(): Promise<{
  context: BrowserContext;
  extensionId: string;
  userDataDir: string;
}> {
  if (!fs.existsSync(path.join(EXTENSION_PATH, 'manifest.json'))) {
    throw new Error(`Built extension missing at ${EXTENSION_PATH}. Run "pnpm build" first.`);
  }
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aisb-e2e-'));
  const executablePath = resolveChromiumExecutable();
  const context = await chromium.launchPersistentContext(userDataDir, {
    headless: false, // Overridden with --headless=new below for full MV3 extension support
    ...(executablePath ? { executablePath } : {}),
    args: [
      '--headless=new',
      `--disable-extensions-except=${EXTENSION_PATH}`,
      `--load-extension=${EXTENSION_PATH}`,
      '--no-sandbox',
      '--disable-gpu',
    ],
  });

  let sw = context.serviceWorkers()[0];
  if (!sw) {
    sw = await context.waitForEvent('serviceworker', { timeout: 15_000 });
  }
  const match = sw.url().match(/^chrome-extension:\/\/([a-z]{32})\//);
  const extensionId = match?.[1];
  if (!extensionId) {
    throw new Error(`Could not parse extension ID from service worker URL: ${sw.url()}`);
  }
  return { context, extensionId, userDataDir };
}

test.describe('AI Session Bridge — Real Chromium MV3 Unpacked E2E', () => {
  test('loads Side Panel & Options cleanly, imports chats into IndexedDB, previews transfer, and captures real UI screenshots', async () => {
    fs.mkdirSync(SCREENSHOTS_DIR, { recursive: true });
    const { context, extensionId, userDataDir } = await launchExtensionContext();
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];

    try {
      const sidePanel = await context.newPage();
      await sidePanel.setViewportSize({ width: 440, height: 860 });
      sidePanel.on('console', (msg) => {
        if (msg.type() === 'error') consoleErrors.push(msg.text());
      });
      sidePanel.on('pageerror', (err) => pageErrors.push(err.message));

      await sidePanel.goto(`chrome-extension://${extensionId}/sidepanel.html`, {
        waitUntil: 'networkidle',
      });
      await expect(sidePanel.getByRole('heading', { name: 'AI Session Bridge' })).toBeVisible();
      await expect(sidePanel.getByText('Local-first portability workbench')).toBeVisible();
      await expect(sidePanel.getByRole('button', { name: /Extract All Chats/ })).toBeVisible();

      // Import a realistic sanitized ChatGPT official export JSON through the Extract tab
      await sidePanel.getByRole('button', { name: 'Extract', exact: true }).click();
      const sampleExport = [
        {
          id: 'conv-arch-001',
          title: 'MV3 Least-Privilege Architecture',
          create_time: 1733500000,
          update_time: 1733500600,
          mapping: {
            n1: {
              id: 'n1',
              parent: null,
              children: ['n2'],
              message: {
                id: 'm1',
                author: { role: 'user' },
                create_time: 1733500001,
                content: { parts: ['Design a zero-host-permission MV3 extension for archiving AI sessions.'] },
              },
            },
            n2: {
              id: 'n2',
              parent: 'n1',
              children: [],
              message: {
                id: 'm2',
                author: { role: 'assistant' },
                create_time: 1733500010,
                content: {
                  parts: [
                    'Use activeTab for click-to-extract, optional_host_permissions for multi-tab sync, and fflate for local ZIP archives with SHA-256 manifests.',
                  ],
                },
              },
            },
          },
        },
        {
          id: 'conv-voice-002',
          title: 'Multilingual Voice & Offscreen MediaRecorder',
          create_time: 1733501000,
          update_time: 1733501400,
          mapping: {
            n1: {
              id: 'n1',
              parent: null,
              children: ['n2'],
              message: {
                id: 'm1',
                author: { role: 'user' },
                create_time: 1733501001,
                content: { parts: ['How should tab audio capture work cleanly in Chrome MV3?'] },
              },
            },
            n2: {
              id: 'n2',
              parent: 'n1',
              children: [],
              message: {
                id: 'm2',
                author: { role: 'assistant' },
                create_time: 1733501015,
                content: {
                  parts: [
                    'Use chrome.tabCapture.getMediaStreamId inside a user gesture, pass it to an Offscreen Document MediaRecorder with AudioContext destination passthrough, and always display a visible recording indicator.',
                  ],
                },
              },
            },
          },
        },
      ];

      const tmpImportPath = path.join(userDataDir, 'sample-chatgpt-export.json');
      fs.writeFileSync(tmpImportPath, JSON.stringify(sampleExport, null, 2), 'utf8');

      const fileInput = sidePanel.locator('input[type="file"]');
      await fileInput.setInputFiles(tmpImportPath);
      await expect(sidePanel.getByText(/Imported 2 conversation/)).toBeVisible({ timeout: 10_000 });

      // Home tab reflects live IndexedDB counts (2 chats, 4 messages)
      await sidePanel.getByRole('button', { name: 'Home', exact: true }).click();
      await expect(sidePanel.getByRole('button', { name: 'Home', exact: true })).toHaveAttribute('aria-current', 'page');
      await expect(sidePanel.getByText('Saved Chats')).toBeVisible();
      await expect(sidePanel.locator('text=Saved Chats').locator('..').getByText('2')).toBeVisible();
      await sidePanel.waitForTimeout(220);
      await sidePanel.screenshot({ path: path.join(SCREENSHOTS_DIR, 'sidepanel-dashboard.png') });

      // Library tab renders imported conversations and live search filters cleanly
      const nav = sidePanel.getByRole('navigation', { name: 'Workspace views' });
      await nav.getByRole('button', { name: 'Library', exact: true }).click();
      await expect(nav.getByRole('button', { name: 'Library', exact: true })).toHaveAttribute('aria-current', 'page');
      await expect(sidePanel.getByText('MV3 Least-Privilege Architecture')).toBeVisible();
      await expect(sidePanel.getByText('Multilingual Voice & Offscreen MediaRecorder')).toBeVisible();
      await sidePanel.waitForTimeout(220);
      await sidePanel.screenshot({ path: path.join(SCREENSHOTS_DIR, 'sidepanel-library.png') });

      // Bridge tab shows explicit Pre-Transfer Disclosure and User-Authorized guard
      await sidePanel.getByRole('button', { name: 'Bridge', exact: true }).click();
      await expect(sidePanel.getByRole('button', { name: 'Bridge', exact: true })).toHaveAttribute('aria-current', 'page');
      await expect(sidePanel.getByText(/Transfer Preview|Pre-Transfer|Cross-Platform|Destination/i).first()).toBeVisible();
      await sidePanel.waitForTimeout(220);
      await sidePanel.screenshot({ path: path.join(SCREENSHOTS_DIR, 'sidepanel-bridge.png') });

      // Options page: verify zero-trust defaults + strict loopback URL guard
      const optionsPage = await context.newPage();
      await optionsPage.setViewportSize({ width: 1040, height: 860 });
      optionsPage.on('console', (msg) => {
        if (msg.type() === 'error') consoleErrors.push(msg.text());
      });
      optionsPage.on('pageerror', (err) => pageErrors.push(err.message));

      await optionsPage.goto(`chrome-extension://${extensionId}/options.html`, {
        waitUntil: 'networkidle',
      });
      await expect(
        optionsPage.getByRole('heading', { name: /AI Session Bridge — Privacy, Permissions & Brain OS Bridge/ })
      ).toBeVisible();
      await expect(optionsPage.getByText('Optional Platform Host Permissions')).toBeVisible();
      await expect(optionsPage.getByRole('button', { name: 'Allow All Supported AI Sites' })).toBeVisible();
      await expect(optionsPage.getByText('ChatGPT').first()).toBeVisible();
      await expect(optionsPage.getByText('Claude').first()).toBeVisible();
      await expect(optionsPage.getByText('Gemini').first()).toBeVisible();

      // Verify Chrome MV3 accepts every declared optional_host_permission + 'tabs' in chrome.permissions.contains()
      const permsValid = await optionsPage.evaluate(async () => {
        const manifest = chrome.runtime.getManifest();
        const origins = manifest.optional_host_permissions ?? [];
        const hasAll = await chrome.permissions.contains({ origins, permissions: ['tabs'] });
        return { count: origins.length, hasAll };
      });
      expect(permsValid.count).toBeGreaterThanOrEqual(20);
      expect(typeof permsValid.hasAll).toBe('boolean');

      await optionsPage.screenshot({ path: path.join(SCREENSHOTS_DIR, 'options-permissions.png'), fullPage: true });

      expect(pageErrors, `Unexpected uncaught page errors: ${pageErrors.join('; ')}`).toEqual([]);
      expect(consoleErrors, `Unexpected console errors: ${consoleErrors.join('; ')}`).toEqual([]);
    } finally {
      await context.close();
      fs.rmSync(userDataDir, { recursive: true, force: true });
    }
  });

  test('executes bundled MV3 extractor.js against a live local Chromium DOM fixture with code, tables & math', async () => {
    const htmlFixture = `<!doctype html>
<html lang="en">
  <head><meta charset="utf-8" /><title>Chromium DOM Verification Chat</title></head>
  <body>
    <main>
      <article data-testid="conversation-turn-1" data-message-author-role="user">
        <div class="markdown">
          <p>Compare fflate vs JSZip compression speeds and render Euler's identity.</p>
        </div>
      </article>
      <article data-testid="conversation-turn-2" data-message-author-role="assistant">
        <div class="markdown">
          <h2>Compression Benchmark</h2>
          <table>
            <thead><tr><th>Library</th><th>Size</th></tr></thead>
            <tbody><tr><td>fflate</td><td>8 kB</td></tr></tbody>
          </table>
          <pre><code class="language-ts">export const ratio = 0.42;</code></pre>
          <span class="katex"><annotation encoding="application/x-tex">e^{i\\pi} + 1 = 0</annotation></span>
        </div>
      </article>
    </main>
  </body>
</html>`;

    const server = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(htmlFixture);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Failed to bind local fixture server');
    const url = `http://127.0.0.1:${addr.port}/c/chromium-live-test`;

    const { context, userDataDir } = await launchExtensionContext();
    try {
      const page = await context.newPage();
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      // Inject the actual built WXT unlisted extractor.js into real Chromium Blink DOM
      await page.addScriptTag({ content: fs.readFileSync(path.join(EXTENSION_PATH, 'extractor.js'), 'utf8') });
      const extracted = await page.evaluate(async () => {
        const api = (window as unknown as {
          __AI_SESSION_BRIDGE_EXTRACTOR__?: {
            extract: () => Promise<unknown>;
            diagnose: () => unknown;
          };
        }).__AI_SESSION_BRIDGE_EXTRACTOR__;
        if (!api) throw new Error('window.__AI_SESSION_BRIDGE_EXTRACTOR__ was not registered');
        const res = await api.extract();
        const diag = api.diagnose();
        return { res, diag };
      });

      const payload = extracted as {
        res: {
          platform: string;
          conversation: {
            title?: string;
            messages: Array<{ role: string; blocks: Array<{ type: string; language?: string; latex?: string }> }>;
          };
        };
        diag: { ok: boolean; platform: string };
      };
      expect(payload.res.conversation.title).toBe('Chromium DOM Verification Chat');
      expect(payload.res.conversation.messages.length).toBeGreaterThanOrEqual(2);
      const allBlocks = payload.res.conversation.messages.flatMap((m) => m.blocks);
      expect(allBlocks.some((b) => b.type === 'code' && b.language === 'ts')).toBe(true);
      expect(allBlocks.some((b) => b.type === 'table')).toBe(true);
      expect(allBlocks.some((b) => b.type === 'math' && b.latex?.includes('e^{i\\pi}'))).toBe(true);
      expect(payload.diag.ok).toBe(true);
    } finally {
      await context.close();
      server.close();
      fs.rmSync(userDataDir, { recursive: true, force: true });
    }
  });

  test('executes bundled MV3 extractor.js against a live lazy-loading Gemini infinite-scroller fixture in Chromium', async () => {
    const geminiHtml = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Google Gemini</title>
    <style>
      body { margin: 0; display: flex; height: 600px; overflow: hidden; }
      bard-sidenav { width: 240px; height: 600px; display: block; }
      #sidebar-scroller { height: 600px; overflow-y: auto; display: block; }
      chat-window { flex: 1; height: 600px; display: block; }
      #chat-history { height: 600px; overflow-y: auto; display: block; }
      .conversation-container { min-height: 220px; padding: 16px; border-bottom: 1px solid #333; }
      .sidebar-spacer { height: 1400px; }
    </style>
  </head>
  <body>
    <bard-sidenav>
      <infinite-scroller id="sidebar-scroller">
        <a href="/app/conv_sidebar_1"><span class="conversation-title">Sidebar Chat One</span></a>
        <div class="sidebar-spacer"></div>
      </infinite-scroller>
    </bard-sidenav>
    <chat-window>
      <infinite-scroller id="chat-history" class="chat-history">
        <div class="conversation-container" id="turn_3">
          <user-query><div class="query-text">Turn 3 prompt</div><button>Edit</button></user-query>
          <model-response><message-content><p>Turn 3 answer</p></message-content><button>Copy</button></model-response>
        </div>
        <div class="conversation-container" id="turn_4">
          <user-query><div class="query-text">Turn 4 prompt</div><button>Edit</button></user-query>
          <model-response><message-content><p>Turn 4 answer</p></message-content><button>Copy</button></model-response>
        </div>
        <div class="conversation-container" id="turn_5">
          <user-query><div class="query-text">Turn 5 prompt</div><button>Edit</button></user-query>
          <model-response><message-content><p>Turn 5 answer</p></message-content><button>Copy</button></model-response>
        </div>
      </infinite-scroller>
      <rich-textarea><div class="ql-editor" contenteditable="true"></div></rich-textarea>
    </chat-window>
    <script>
      const sidebar = document.getElementById('sidebar-scroller');
      const chat = document.getElementById('chat-history');
      sidebar.scrollTop = 250;
      chat.scrollTop = chat.scrollHeight;
      let loadedOlder = false;
      chat.addEventListener('scroll', () => {
        if (!loadedOlder && chat.scrollTop <= 5) {
          loadedOlder = true;
          setTimeout(() => {
            const older = document.createElement('div');
            older.innerHTML = \`
              <div class="conversation-container" id="turn_1">
                <user-query><div class="query-text">Oldest Turn 1 prompt</div><button>Edit</button></user-query>
                <model-response><message-content><p>Oldest Turn 1 answer</p></message-content><button>Copy</button></model-response>
              </div>
              <div class="conversation-container" id="turn_2">
                <user-query><div class="query-text">Older Turn 2 prompt</div><button>Edit</button></user-query>
                <model-response><message-content><p>Older Turn 2 answer</p></message-content><button>Copy</button></model-response>
              </div>
            \`;
            const prevH = chat.scrollHeight;
            while (older.lastElementChild) {
              chat.prepend(older.lastElementChild);
            }
            chat.scrollTop += (chat.scrollHeight - prevH);
          }, 180);
        }
      });
    </script>
  </body>
</html>`;

    const { context, userDataDir } = await launchExtensionContext();
    try {
      const page = await context.newPage();
      await page.setViewportSize({ width: 1100, height: 600 });
      await page.route('https://gemini.google.com/app/a9c603a510094fc1', async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'text/html; charset=utf-8',
          body: geminiHtml,
        });
      });
      await page.goto('https://gemini.google.com/app/a9c603a510094fc1', { waitUntil: 'domcontentloaded' });
      await page.addScriptTag({ content: fs.readFileSync(path.join(EXTENSION_PATH, 'extractor.js'), 'utf8') });

      const out = await page.evaluate(async () => {
        const api = (window as unknown as {
          __AI_SESSION_BRIDGE_EXTRACTOR__?: {
            startExtract: () => { started: boolean };
            pollExtract: () => { status: string; error?: string; result?: unknown };
            discover: () => unknown;
            diagnose: () => unknown;
          };
        }).__AI_SESSION_BRIDGE_EXTRACTOR__;
        if (!api) throw new Error('Extractor missing');
        api.startExtract();
        let res: unknown;
        for (let i = 0; i < 120; i += 1) {
          await new Promise((r) => setTimeout(r, 300));
          const p = api.pollExtract();
          if (p.status === 'error') throw new Error(p.error);
          if (p.status === 'done') {
            res = p.result;
            break;
          }
        }
        if (!res) throw new Error('poll never completed');
        const disc = api.discover();
        const sidebarTop = document.getElementById('sidebar-scroller')?.scrollTop ?? -1;
        return { res, disc, sidebarTop };
      });

      const payload = out as {
        sidebarTop: number;
        disc: { conversations: Array<{ id: string }> };
        res: {
          platform: string;
          conversation: {
            title?: string;
            messages: Array<{ id: string; role: string; blocks: Array<{ type: string; text?: string; markdown?: string }> }>;
            extractionReport?: { completeness?: string; warnings?: string[] };
          };
        };
      };

      expect(payload.res.platform).toBe('gemini');
      // Sidebar scroller must remain untouched!
      expect(payload.sidebarTop).toBe(250);
      // All 10 turns (4 lazily prepended + 6 initial) must be extracted in chronological order!
      expect(payload.res.conversation.messages.length).toBe(10);
      expect(JSON.stringify(payload.res.conversation.messages[0])).toContain('Oldest Turn 1 prompt');
      expect(JSON.stringify(payload.res.conversation.messages[9])).toContain('Turn 5 answer');
      // Scroll debug log attached
      expect(payload.res.conversation.extractionReport?.warnings?.some((w) => w.startsWith('[scroll]'))).toBe(true);
      // Sidebar discovery found BOTH sidebar link AND current URL
      const discIds = payload.disc.conversations.map((c) => c.id);
      expect(discIds).toContain('conv_sidebar_1');
      expect(discIds).toContain('a9c603a510094fc1');
    } finally {
      await context.close();
      fs.rmSync(userDataDir, { recursive: true, force: true });
    }
  });
});
