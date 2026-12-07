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

  it('discovers standard chats, project-scoped chats (/g/g-p-.../c/...), custom GPT chats, Codex tasks & scrolls inner container', async () => {
    const a = new ChatGptAdapter();
    const doc = makeDoc(`
      <html><head><title>Project Thread - ChatGPT</title></head><body>
        <nav>
          <a href="/c/std-111">Standard Thread</a>
          <a href="/g/g-p-proj999-vision/project">Vision Project</a>
          <a href="/g/g-p-proj999-vision/c/projchat-222">Project Thread</a>
          <a href="/g/g-gpt777/c/gptchat-333">Custom GPT Thread</a>
          <a href="/codex/tasks/task_444">Codex Refactor Task</a>
        </nav>
        <main id="outer-main">
          <div id="inner-chat" style="overflow-y: auto;">
            <div data-message-author-role="user"><p>Optimize dataset pipeline</p></div>
            <div data-message-author-role="assistant"><p>Use WebDataset shards.</p></div>
          </div>
          <div id="prompt-textarea" contenteditable="true"></div>
        </main>
      </body></html>
    `);

    const outerMain = doc.querySelector('#outer-main') as HTMLElement;
    Object.defineProperty(outerMain, 'scrollHeight', { get: () => 500, configurable: true });
    Object.defineProperty(outerMain, 'clientHeight', { get: () => 500, configurable: true });

    const inner = doc.querySelector('#inner-chat') as HTMLElement;
    let innerTop = 800;
    let innerScrollTouches = 0;
    Object.defineProperty(inner, 'scrollHeight', { get: () => 1400, configurable: true });
    Object.defineProperty(inner, 'clientHeight', { get: () => 500, configurable: true });
    Object.defineProperty(inner, 'scrollTop', {
      get: () => innerTop,
      set: (v: number) => {
        innerScrollTouches += 1;
        innerTop = Math.max(0, Math.min(900, v));
      },
      configurable: true,
    });

    const convs = a.discoverConversations(doc, 'https://chatgpt.com/g/g-p-proj999-vision/c/projchat-222');
    expect(convs.map((c) => c.id)).toEqual(['std-111', 'projchat-222', 'gptchat-333', 'codex_task_444']);
    expect(convs.find((c) => c.id === 'projchat-222')?.projectId).toBe('g-p-proj999-vision');

    const projs = a.discoverProjects(doc, 'https://chatgpt.com/g/g-p-proj999-vision/project');
    expect(projs.some((p) => p.id === 'g-p-proj999-vision' && p.title === 'Vision Project')).toBe(true);

    const extracted = await a.extractConversation({
      doc,
      url: 'https://chatgpt.com/g/g-p-proj999-vision/c/projchat-222',
      stepDelayMs: 0,
    });
    expect(innerScrollTouches).toBeGreaterThan(0);
    expect(extracted.projectId).toBe('g-p-proj999-vision');
    expect(extracted.title).toBe('Project Thread');
    expect(extracted.messages.length).toBe(2);
    expect(extracted.extractionReport?.warnings?.some((w) => w.startsWith('[scroll]'))).toBe(true);
  });
});
