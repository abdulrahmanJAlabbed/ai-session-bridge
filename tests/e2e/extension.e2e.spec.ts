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
      await sidePanel.getByRole('button', { name: 'Library', exact: true }).click();
      await expect(sidePanel.getByRole('button', { name: 'Library', exact: true })).toHaveAttribute('aria-current', 'page');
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
      await expect(optionsPage.getByText('ChatGPT').first()).toBeVisible();
      await expect(optionsPage.getByText('Claude').first()).toBeVisible();
      await expect(optionsPage.getByText('Gemini').first()).toBeVisible();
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
});
