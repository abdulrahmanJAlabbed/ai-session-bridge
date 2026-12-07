import { describe, it, expect } from 'vitest';
import { ChatGptAdapter, importChatGptOfficialExport } from '@/core/adapters/chatgpt';

function makeDoc(html: string): Document {
  return new DOMParser().parseFromString(html, 'text/html');
}

describe('ChatGptAdapter', () => {
  it('detects platform and surfaces accurately', () => {
    const a = new ChatGptAdapter();
    expect(a.detectPlatform('https://chatgpt.com/c/123')).toBe(true);
    expect(a.detectPlatform('https://chat.openai.com/c/123')).toBe(true);
    expect(a.detectPlatform('https://claude.ai/chat/123')).toBe(false);

    expect(a.detectSurface('https://chatgpt.com/g/g-p-foo', makeDoc('<html></html>'))).toBe('projects');
    expect(a.detectSurface('https://chatgpt.com/codex', makeDoc('<html></html>'))).toBe('codex');
    expect(a.detectSurface('https://chatgpt.com/share/x', makeDoc('<html></html>'))).toBe('share');
    expect(
      a.detectSurface('https://chatgpt.com/c/x', makeDoc('<div data-testid="canvas-panel"></div>'))
    ).toBe('canvas');
  });

  it('harvests 60 virtualized ChatGPT messages in chronological order across scroll windows', async () => {
    const a = new ChatGptAdapter();
    const doc = makeDoc(`
      <html><head><title>Virtualized Session</title></head><body>
        <main id="transcript"></main>
        <div data-testid="canvas-panel"><h2>Spec.ts</h2><pre><code class="language-ts">export const v = 1;</code></pre></div>
      </body></html>
    `);
    const main = doc.querySelector('main') as HTMLElement;
    const allMsgs = Array.from({ length: 60 }, (_, i) => ({
      id: `m_${i}`,
      role: i % 2 === 0 ? 'user' : 'assistant',
      text: `Turn ${i} content`,
    }));

    let curTop = 1000;
    const renderWindow = () => {
      const start = Math.floor(curTop / 20);
      const slice = allMsgs.slice(start, start + 15);
      main.innerHTML = slice
        .map(
          (m, offset) =>
            `<div data-message-id="${m.id}" data-message-author-role="${m.role}" data-message-model-slug="gpt-4o" data-turn-index="${start + offset}">
               <p>${m.text}</p>
               ${start + offset === 3 ? '<button aria-label="branch">2 / 3</button>' : ''}
             </div>`
        )
        .join('');
    };

    Object.defineProperty(main, 'scrollHeight', { get: () => 1200, configurable: true });
    Object.defineProperty(main, 'clientHeight', { get: () => 200, configurable: true });
    Object.defineProperty(main, 'scrollTop', {
      get: () => curTop,
      set: (v: number) => {
        curTop = Math.max(0, Math.min(1000, v));
        renderWindow();
      },
      configurable: true,
    });
    renderWindow();

    const conv = await a.extractConversation({
      doc,
      url: 'https://chatgpt.com/c/virt-60',
      stepDelayMs: 0,
    });

    expect(conv.messages.length).toBe(60);
    expect(conv.messages[0]?.id).toBe('m_0');
    expect(conv.messages[59]?.id).toBe('m_59');
    expect(conv.messages[3]?.siblingIndex).toBe(2);
    expect(conv.branchGraph?.nodes.length).toBe(60);
    expect(conv.artifacts?.length).toBe(1);
    expect(conv.artifacts?.[0]?.kind).toBe('code');
    expect(conv.extractionReport?.completeness).toBe('complete');
  });

  it('reports broken DOM diagnostics cleanly', () => {
    const a = new ChatGptAdapter();
    const r = a.runDiagnostics(makeDoc('<html><body></body></html>'), 'https://chatgpt.com/c/x');
    expect(r.ok).toBe(false);
    expect(r.message).toContain('missing transcript container');
  });

  it('imports official ChatGPT conversations.json tree preserving branches', () => {
    const raw = [
      {
        id: 'conv1',
        title: 'Branched Architecture Chat',
        mapping: {
          root: {
            id: 'root',
            parent: null,
            children: ['a', 'b'],
            message: { id: 'm1', author: { role: 'user' }, content: { parts: ['Compare WXT vs Plasmo'] }, create_time: 1 },
          },
          a: {
            id: 'a',
            parent: 'root',
            children: [],
            message: { id: 'm2a', author: { role: 'assistant' }, content: { parts: ['Use WXT.'] }, create_time: 2 },
          },
          b: {
            id: 'b',
            parent: 'root',
            children: [],
            message: { id: 'm2b', author: { role: 'assistant' }, content: { parts: ['WXT is MIT and active.'] }, create_time: 3 },
          },
        },
      },
    ];
    const out = importChatGptOfficialExport(raw);
    expect(out.length).toBe(1);
    expect(out[0]?.extractionReport?.completeness).toBe('complete');
    expect(out[0]?.messages.length).toBe(3);
    expect(out[0]?.branchGraph?.edges?.length).toBe(2);
  });
});
