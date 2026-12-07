import { defineConfig } from 'wxt';
import tailwindcss from '@tailwindcss/vite';

/**
 * Least-privilege Chrome Manifest V3 configuration for AI Session Bridge.
 * - Static permissions are kept minimal for Chrome Web Store single-purpose review.
 * - Platform host permissions, tabCapture (voice), and nativeMessaging (local bridge)
 *   are requested strictly on explicit user opt-in via chrome.permissions.request().
 */
export default defineConfig({
  modules: ['@wxt-dev/module-react'],
  srcDir: 'src',
  // AISB_E2E_HOSTS=1 builds a TEST-ONLY variant (dist-e2e) with static host permissions so Playwright can
  // exercise the real background service worker; the shipped build keeps zero static host permissions.
  outDir: process.env.AISB_E2E_HOSTS ? 'dist-e2e' : 'dist',
  vite: () => ({
    plugins: [tailwindcss()],
    define: { __BUILD_ID__: JSON.stringify(new Date().toISOString().slice(5, 16).replace('T', ' ')) },
    build: {
      sourcemap: false,
    },
  }),
  manifest: {
    name: 'AI Session Bridge',
    short_name: 'SessionBridge',
    description:
      'Local-first universal AI conversation, project, and artifact archiver, cross-platform transfer workbench, and optional Brain OS bridge.',
    permissions: [
      'sidePanel',
      'storage',
      'downloads',
      'activeTab',
      'scripting',
      'alarms',
      'offscreen',
    ],
    ...(process.env.AISB_E2E_HOSTS ? { host_permissions: ['https://gemini.google.com/*'] } : {}),
    optional_permissions: ['tabs', 'tabCapture', 'nativeMessaging'],
    optional_host_permissions: [
      'https://chatgpt.com/*',
      'https://chat.openai.com/*',
      'https://*.oaiusercontent.com/*',
      'https://claude.ai/*',
      'https://gemini.google.com/*',
      'https://grok.com/*',
      'https://x.com/i/grok*',
      'https://chat.deepseek.com/*',
      'https://perplexity.ai/*',
      'https://www.perplexity.ai/*',
      'https://copilot.microsoft.com/*',
      'https://m365.cloud.microsoft/*',
      'https://chat.qwen.ai/*',
      'https://kimi.moonshot.cn/*',
      'https://kimi.com/*',
      'https://chat.mistral.ai/*',
      'https://poe.com/*',
      'https://aistudio.google.com/*',
      'https://notebooklm.google.com/*',
      'https://www.meta.ai/*',
      'https://meta.ai/*',
      'https://chat.z.ai/*',
      'https://huggingface.co/chat/*',
      'https://openrouter.ai/chat*',
      'https://you.com/*',
      'https://www.phind.com/*',
      'https://phind.com/*',
      'http://127.0.0.1/*',
    ],
    action: {
      default_title: 'Open AI Session Bridge',
    },
    side_panel: {
      default_path: 'sidepanel.html',
    },
    content_security_policy: {
      extension_pages: "script-src 'self'; object-src 'self';",
    },
  },
});
