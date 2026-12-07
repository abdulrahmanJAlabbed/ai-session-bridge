import { describe, expect, it } from 'vitest';
import { ClaudeAdapter, importClaudeOfficialExport } from '@/core/adapters/claude';
import { GeminiAdapter, importGeminiTakeoutExport } from '@/core/adapters/gemini';
import { GrokAdapter } from '@/core/adapters/grok';
import { validateConversation } from '@/core/schema';

function makeDoc(html: string): Document {
  return new DOMParser().parseFromString(html, 'text/html');
}

describe('Priority 1 Adapters (Claude, Gemini, Grok — Strict Schema Verified)', () => {
  it('ClaudeAdapter: handles column-reverse scroll, Projects, versioned React Artifacts & official export', async () => {
    const a = new ClaudeAdapter();
    expect(a.detectPlatform('https://claude.ai/chat/abc')).toBe(true);
    expect(a.detectSurface('https://claude.ai/project/p1', makeDoc('<html></html>'))).toBe('projects');

    const doc = makeDoc(`
      <html><head><title>Claude React Session</title></head><body>
        <main style="flex-direction: column-reverse;"></main>
        <div data-testid="artifact-panel" data-artifact-type="react">
          <h2>Dashboard.tsx</h2>
          <span>v2 of 3</span>
          <pre><code class="language-tsx">export default function Dashboard() { return null; }</code></pre>
        </div>
        <h1 data-testid="project-title">Design Workbench</h1>
        <div data-testid="project-instructions">Keep WCAG AA contrast.</div>
        <div data-testid="knowledge-file">tokens.md</div>
      </body></html>
    `);
    const main = doc.querySelector('main') as HTMLElement;
    const allMsgs = Array.from({ length: 20 }, (_, i) => ({
      id: `cl_${i}`,
      user: i % 2 === 0,
      text: `Claude turn ${i}`,
    }));
    let curTop = 0; // In column-reverse, 0 is bottom (newest), negative is upward (oldest)
    const render = () => {
      const depth = Math.floor(Math.abs(curTop) / 20);
      const start = Math.max(0, allMsgs.length - 10 - depth);
      const slice = allMsgs.slice(start, start + 10);
      main.innerHTML = slice
        .map(
          (m, offset) =>
            `<div data-testid="${m.user ? 'user-message' : 'transcript-row'}" data-message-id="${m.id}" data-turn-index="${start + offset}"><p>${m.text}</p></div>`
        )
        .join('');
    };
    Object.defineProperty(main, 'scrollHeight', { get: () => 400, configurable: true });
    Object.defineProperty(main, 'clientHeight', { get: () => 200, configurable: true });
    Object.defineProperty(main, 'scrollTop', {
      get: () => curTop,
      set: (v: number) => {
        curTop = Math.max(-200, Math.min(0, v));
        render();
      },
      configurable: true,
    });
    render();

    const conv = await a.extractConversation({ doc, url: 'https://claude.ai/chat/c-1', stepDelayMs: 0 });
    expect(() => validateConversation(conv)).not.toThrow();
    expect(conv.messages.length).toBe(20);
    expect(conv.messages[0]?.id).toBe('cl_0');
    expect(conv.messages[19]?.id).toBe('cl_19');
    expect(conv.artifacts?.length).toBe(1);
    expect(conv.artifacts?.[0]?.kind).toBe('react');
    expect(conv.artifacts?.[0]?.currentRevision).toBe(2);
    expect(conv.artifacts?.[0]?.revisions.length).toBe(3);

    const projects = a.discoverProjects(doc, 'https://claude.ai/project/p1');
    expect(projects[0]?.title).toBe('Design Workbench');
    expect(projects[0]?.fileRefs).toContain('tokens.md');

    const imported = importClaudeOfficialExport([
      {
        uuid: 'c_off_1',
        name: 'Official Export',
        chat_messages: [
          { uuid: 'm1', sender: 'human', text: 'Hello' },
          { uuid: 'm2', sender: 'assistant', text: 'Hi there' },
        ],
      },
    ]);
    expect(imported[0]?.extractionReport?.completeness).toBe('complete');
    expect(imported[0]?.messages[0]?.role).toBe('user');
  });

  it('GeminiAdapter: extracts custom web components, Gems, Canvas & Google Takeout export', async () => {
    const a = new GeminiAdapter();
    expect(a.detectPlatform('https://gemini.google.com/app/abc')).toBe(true);
    const doc = makeDoc(`
      <html><head><title>Gemini Canvas</title></head><body>
        <main>
          <user-query data-message-id="g1" data-turn-index="0"><p>Build SVG icon</p></user-query>
          <model-response data-message-id="g2" data-turn-index="1"><pre><code class="language-svg">&lt;svg&gt;&lt;/svg&gt;</code></pre></model-response>
        </main>
        <gem-tile data-id="gem_ui">UI Critic Gem</gem-tile>
        <canvas-panel><h2>Icon.svg</h2><pre><code>&lt;svg/&gt;</code></pre></canvas-panel>
      </body></html>
    `);
    const conv = await a.extractConversation({ doc, url: 'https://gemini.google.com/app/g1', stepDelayMs: 0 });
    expect(() => validateConversation(conv)).not.toThrow();
    expect(conv.messages.length).toBe(2);
    expect(conv.messages[1]?.blocks.some((b) => b.type === 'code')).toBe(true);
    expect(conv.artifacts?.length).toBe(1);
    expect(a.discoverProjects(doc, 'https://gemini.google.com/gems')[0]?.title).toBe('UI Critic Gem');

    const takeout = importGeminiTakeoutExport([{ id: 't1', title: 'Takeout', messages: [{ role: 'model', parts: [{ text: 'Done' }] }] }]);
    expect(takeout[0]?.messages[0]?.role).toBe('assistant');
    expect(takeout[0]?.extractionReport?.completeness).toBe('complete');
  });

  it('GrokAdapter: detects grok.com and x.com/i/grok, captures image/video media & flags broken DOM', async () => {
    const a = new GrokAdapter();
    expect(a.detectPlatform('https://grok.com/chat/1')).toBe(true);
    expect(a.detectPlatform('https://x.com/i/grok')).toBe(true);
    expect(a.detectPlatform('https://x.com/home')).toBe(false);

    const doc = makeDoc(`
      <html><head><title>Grok Media</title></head><body>
        <main>
          <article data-testid="user-message" data-message-id="k1" data-turn-index="0"><p>Generate video</p></article>
          <article data-testid="assistant-message" data-message-id="k2" data-turn-index="1">
            <img src="https://pbs.twimg.com/media/sample.png" alt="frame" />
            <video src="https://grok.com/media/clip.mp4"></video>
          </article>
        </main>
      </body></html>
    `);
    const conv = await a.extractConversation({ doc, url: 'https://grok.com/chat/1', stepDelayMs: 0 });
    expect(() => validateConversation(conv)).not.toThrow();
    expect(conv.media?.length).toBe(2);
    expect(conv.media?.some((m) => m.kind === 'video')).toBe(true);
    expect(conv.media?.every((m) => m.recoveryStatus === 'metadata_only')).toBe(true);

    const broken = a.runDiagnostics(makeDoc('<html><body></body></html>'), 'https://grok.com/chat/1');
    expect(broken.ok).toBe(false);
    expect(broken.message).toContain('missing transcript container');
  });
});
