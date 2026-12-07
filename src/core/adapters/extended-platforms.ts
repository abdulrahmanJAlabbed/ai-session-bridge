import { DeclarativePlatformAdapter } from './declarative-adapter';
import type { PlatformAdapter } from './types';

function roleFromAttrsOrParity(el: Element, idx: number): 'user' | 'assistant' {
  const roleAttr = (
    el.getAttribute('data-role') ||
    el.getAttribute('data-author') ||
    el.getAttribute('data-message-author-role') ||
    ''
  ).toLowerCase();
  if (roleAttr === 'user' || roleAttr === 'human') return 'user';
  if (roleAttr === 'assistant' || roleAttr === 'model' || roleAttr === 'bot') return 'assistant';
  const cls = `${el.className || ''} ${el.getAttribute('data-testid') || ''}`.toLowerCase();
  if (cls.includes('user') || cls.includes('query') || cls.includes('prompt')) return 'user';
  if (cls.includes('assistant') || cls.includes('answer') || cls.includes('response') || cls.includes('markdown')) {
    return 'assistant';
  }
  return idx % 2 === 0 ? 'user' : 'assistant';
}

/**
 * Instantiates all Priority 2 (9), Priority 3 (6), and Generic Fallback adapters (16 total).
 */
export function createExtendedPlatformAdapters(): PlatformAdapter[] {
  return [
    // === PRIORITY 2 ===
    new DeclarativePlatformAdapter({
      id: 'deepseek',
      containerSelectors: ['main', '.ds-scroll-area'],
      messageSelectors: ['[data-role]', '.ds-message', '.ds-markdown', 'article'],
      userRoleMatcher: (el, idx) =>
        el.classList.contains('ds-markdown') ? 'assistant' : roleFromAttrsOrParity(el, idx),
      conversationLinkPattern: /\/a\/chat\/s\/([A-Za-z0-9_-]+)/,
      interactionSelectors: {
        composer: ['textarea[placeholder*="DeepSeek"]', 'form textarea', 'textarea'],
        submitButton: ['button[type="submit"]', 'div[role="button"][aria-label*="Send"]'],
        fileInput: ['input[type="file"]'],
        stopButton: ['button[aria-label*="Stop"]'],
        errorBanner: ['[role="alert"]'],
      },
    }),

    new DeclarativePlatformAdapter({
      id: 'perplexity',
      containerSelectors: ['main'],
      messageSelectors: ['[data-testid="query-text"]', 'h1', '.prose', 'article'],
      userRoleMatcher: (el, idx) =>
        el.tagName.toLowerCase() === 'h1' || el.matches('[data-testid="query-text"]')
          ? 'user'
          : el.classList.contains('prose')
            ? 'assistant'
            : roleFromAttrsOrParity(el, idx),
      conversationLinkPattern: /\/search\/([A-Za-z0-9._-]+)/,
      projectSelector: 'a[href*="/spaces/"], [data-testid*="space-title"]',
      surfaceDetector: (url) => (url.includes('/spaces/') ? 'spaces' : 'search'),
      interactionSelectors: {
        composer: ['#ask-input[data-lexical-editor="true"]', '[data-ask-input-container] [contenteditable="true"]', 'textarea'],
        submitButton: ['button[aria-label*="Submit"]', 'button[aria-label*="Send"]'],
        fileInput: ['input[type="file"]'],
        stopButton: ['button[aria-label*="Stop"]'],
        errorBanner: ['[role="alert"]'],
      },
    }),

    new DeclarativePlatformAdapter({
      id: 'copilot',
      containerSelectors: ['main', '[role="main"]'],
      messageSelectors: ['[data-content="user-message"]', '[data-content="ai-message"]', 'article'],
      userRoleMatcher: roleFromAttrsOrParity,
      interactionSelectors: {
        composer: ['#m365-chat-editor-target-element[contenteditable="true"]', '[data-lexical-editor="true"]', 'textarea'],
        submitButton: ['button[aria-label*="Submit"]', 'button[aria-label*="Send"]'],
        fileInput: ['input[type="file"]'],
        stopButton: ['button[aria-label*="Stop"]'],
        errorBanner: ['[role="alert"]'],
      },
    }),

    new DeclarativePlatformAdapter({
      id: 'qwen',
      containerSelectors: ['main', '.chat-container'],
      messageSelectors: ['[data-role]', '.chat-message', '.message-item', 'article'],
      userRoleMatcher: roleFromAttrsOrParity,
      conversationLinkPattern: /\/c\/([A-Za-z0-9_-]+)/,
      artifactSelector: '[data-testid*="artifact"], .artifact-container',
      interactionSelectors: {
        composer: ['textarea.message-input-textarea', 'textarea[placeholder*="Qwen"]', 'textarea'],
        submitButton: ['button[type="submit"]', 'button[aria-label*="Send"]'],
        fileInput: ['input[type="file"]'],
        stopButton: ['button[aria-label*="Stop"]'],
        errorBanner: ['[role="alert"]'],
      },
    }),

    new DeclarativePlatformAdapter({
      id: 'kimi',
      containerSelectors: ['main', '.chat-content'],
      messageSelectors: ['[data-role]', '.segment-user', '.segment-assistant', 'article'],
      userRoleMatcher: roleFromAttrsOrParity,
      conversationLinkPattern: /\/chat\/([A-Za-z0-9_-]+)/,
      interactionSelectors: {
        composer: ['[contenteditable="true"]', 'textarea'],
        submitButton: ['button[aria-label*="Send"]', 'button[type="submit"]'],
        fileInput: ['input[type="file"]'],
        stopButton: ['button[aria-label*="Stop"]'],
        errorBanner: ['[role="alert"]'],
      },
    }),

    new DeclarativePlatformAdapter({
      id: 'mistral',
      containerSelectors: ['main'],
      messageSelectors: ['[data-message-author-role]', '[data-testid*="message"]', 'article'],
      userRoleMatcher: roleFromAttrsOrParity,
      conversationLinkPattern: /\/chat\/([A-Za-z0-9_-]+)/,
      artifactSelector: '[data-testid*="canvas"], .canvas-container',
      interactionSelectors: {
        composer: ['div.ProseMirror[contenteditable="true"]', 'textarea'],
        submitButton: ['button[type="submit"]', 'button[aria-label*="Send"]'],
        fileInput: ['input[type="file"]'],
        stopButton: ['button[aria-label*="Stop"]'],
        errorBanner: ['[role="alert"]'],
      },
    }),

    new DeclarativePlatformAdapter({
      id: 'poe',
      containerSelectors: ['main', '[class*="ChatMessagesView"]'],
      messageSelectors: ['[class*="Message_row"]', '[data-role]', 'article'],
      userRoleMatcher: roleFromAttrsOrParity,
      modelSelector: (el) => el.querySelector('[class*="BotName"], [data-bot-name]')?.textContent?.trim() || undefined,
      conversationLinkPattern: /\/chat\/([A-Za-z0-9_-]+)/,
      interactionSelectors: {
        composer: ['textarea[class*="GrowingTextArea"]', 'textarea'],
        submitButton: ['button[aria-label*="Send"]'],
        fileInput: ['input[type="file"]'],
        stopButton: ['button[aria-label*="Stop"]'],
        errorBanner: ['[role="alert"]'],
      },
    }),

    new DeclarativePlatformAdapter({
      id: 'aistudio',
      containerSelectors: ['main', 'ms-autoscroll-container'],
      messageSelectors: ['ms-chat-turn', '[data-turn-role]', 'article'],
      userRoleMatcher: (el, idx) =>
        (el.getAttribute('data-turn-role') || '').toLowerCase() === 'user'
          ? 'user'
          : (el.getAttribute('data-turn-role') || '').toLowerCase() === 'model'
            ? 'assistant'
            : roleFromAttrsOrParity(el, idx),
      conversationLinkPattern: /\/prompts\/([A-Za-z0-9_-]+)/,
      projectSelector: '[data-testid="system-instructions"], ms-system-instructions',
      interactionSelectors: {
        composer: ['ms-prompt-box textarea', 'textarea[aria-label*="prompt"]', 'textarea'],
        submitButton: ['button[aria-label*="Run"]', 'button[type="submit"]'],
        fileInput: ['input[type="file"]'],
        stopButton: ['button[aria-label*="Stop"]'],
        errorBanner: ['[role="alert"]'],
      },
    }),

    new DeclarativePlatformAdapter({
      id: 'notebooklm',
      containerSelectors: ['main', '.chat-panel'],
      messageSelectors: ['chat-message', '[data-testid*="chat-message"]', 'article'],
      userRoleMatcher: roleFromAttrsOrParity,
      conversationLinkPattern: /\/notebook\/([A-Za-z0-9_-]+)/,
      projectSelector: '.notebook-title, [data-testid="source-item"]',
      artifactSelector: '.studio-note, [data-testid*="studio-artifact"]',
      interactionSelectors: {
        composer: ['textarea[aria-label*="query"]', 'textarea'],
        submitButton: ['button[aria-label*="Submit"]', 'button[aria-label*="Send"]'],
        fileInput: ['input[type="file"]'],
        stopButton: ['button[aria-label*="Stop"]'],
        errorBanner: ['[role="alert"]'],
      },
    }),

    // === PRIORITY 3 ===
    new DeclarativePlatformAdapter({
      id: 'meta',
      containerSelectors: ['main'],
      messageSelectors: ['[data-testid*="message"]', 'article'],
      userRoleMatcher: roleFromAttrsOrParity,
      interactionSelectors: {
        composer: ['[data-testid="composer-input"][contenteditable="true"]', '[data-lexical-editor="true"]'],
        submitButton: ['button[aria-label*="Send"]'],
        fileInput: ['input[type="file"]'],
        stopButton: ['button[aria-label*="Stop"]'],
        errorBanner: ['[role="alert"]'],
      },
    }),

    new DeclarativePlatformAdapter({
      id: 'zai',
      containerSelectors: ['main'],
      messageSelectors: ['[data-role]', '.chat-message', 'article'],
      userRoleMatcher: roleFromAttrsOrParity,
      artifactSelector: '[data-testid*="artifact"]',
      interactionSelectors: {
        composer: ['textarea#chat-input', 'form textarea'],
        submitButton: ['button[type="submit"]'],
        fileInput: ['input[type="file"]'],
        stopButton: ['button[aria-label*="Stop"]'],
        errorBanner: ['[role="alert"]'],
      },
    }),

    new DeclarativePlatformAdapter({
      id: 'huggingchat',
      containerSelectors: ['main'],
      messageSelectors: ['[data-message-id]', '[data-role]', 'article'],
      userRoleMatcher: roleFromAttrsOrParity,
      conversationLinkPattern: /\/chat\/conversation\/([A-Za-z0-9_-]+)/,
      interactionSelectors: {
        composer: ['textarea[placeholder*="Ask"]', 'textarea'],
        submitButton: ['button[type="submit"]'],
        fileInput: ['input[type="file"]'],
        stopButton: ['button[aria-label*="Stop"]'],
        errorBanner: ['[role="alert"]'],
      },
    }),

    new DeclarativePlatformAdapter({
      id: 'openrouter',
      containerSelectors: ['main'],
      messageSelectors: ['[data-message-id]', '[data-model-id]', 'article'],
      userRoleMatcher: roleFromAttrsOrParity,
      modelSelector: (el) => el.getAttribute('data-model-id') || undefined,
      interactionSelectors: {
        composer: ['textarea', '[contenteditable="true"]'],
        submitButton: ['button[type="submit"]', 'button[aria-label*="Send"]'],
        fileInput: ['input[type="file"]'],
        stopButton: ['button[aria-label*="Stop"]'],
        errorBanner: ['[role="alert"]'],
      },
    }),

    new DeclarativePlatformAdapter({
      id: 'you',
      containerSelectors: ['main'],
      messageSelectors: ['[data-testid*="chat-turn"]', '[data-role]', 'article'],
      userRoleMatcher: roleFromAttrsOrParity,
      interactionSelectors: {
        composer: ['textarea[name="query"]', 'textarea'],
        submitButton: ['button[type="submit"]'],
        fileInput: ['input[type="file"]'],
        stopButton: ['button[aria-label*="Stop"]'],
        errorBanner: ['[role="alert"]'],
      },
    }),

    new DeclarativePlatformAdapter({
      id: 'phind',
      containerSelectors: ['main'],
      messageSelectors: ['[data-testid*="message"]', '.answer-block', 'article'],
      userRoleMatcher: roleFromAttrsOrParity,
      interactionSelectors: {
        composer: ['textarea', '[contenteditable="true"]'],
        submitButton: ['button[type="submit"]'],
        fileInput: ['input[type="file"]'],
        stopButton: ['button[aria-label*="Stop"]'],
        errorBanner: ['[role="alert"]'],
      },
    }),

    // === GENERIC FALLBACK ===
    new DeclarativePlatformAdapter({
      id: 'generic',
      containerSelectors: ['main', 'body'],
      messageSelectors: ['main article', '[role="article"]', '[data-message-id]'],
      userRoleMatcher: roleFromAttrsOrParity,
      interactionSelectors: {
        composer: [],
        submitButton: [],
        fileInput: [],
        stopButton: [],
      },
    }),
  ];
}
