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

  it('GeminiAdapter: discoverConversations never duplicates chats (anchor+jslog items, doubled desktop/overlay sidenavs)', () => {
    const a = new GeminiAdapter();
    const item = (id: string, title: string) =>
      `<div data-test-id="conversation" jslog="1;c_${id};2"><a href="/app/${id}"><span class="conversation-title">${title}</span></a></div>`;
    const doc = makeDoc(`<html><body>
      <bard-sidenav>${item('aaaa1111bbbb', 'Greeting')}${item('cccc2222dddd', 'Roboflow Pricing')}</bard-sidenav>
      <div class="overlay"><bard-sidenav>${item('aaaa1111bbbb', 'Greeting')}${item('cccc2222dddd', 'Roboflow Pricing')}</bard-sidenav></div>
      <div data-conversation-id="eeee3333ffff">Other</div>
    </body></html>`);
    const found = a.discoverConversations(doc, 'https://gemini.google.com/app');
    expect(found.map((f) => f.id)).toEqual(['aaaa1111bbbb', 'cccc2222dddd', 'eeee3333ffff']);
    const repeated = makeDoc(`<html><body>
      <a href="/app/id_one_0001">Greeting</a><a href="/app/id_two_0002">Pricing</a>
      <a href="/app/id_three_003">Greeting</a><a href="/app/id_four_0004">Pricing</a>
    </body></html>`);
    expect(a.discoverConversations(repeated, 'https://gemini.google.com/app').length).toBe(2);
  });

  it('GeminiAdapter: ignores non-chat links that merely embed /app/<id> (Google account sign-out continue= URLs)', () => {
    const a = new GeminiAdapter();
    const doc = makeDoc(`<html><body>
      <a href="https://accounts.google.com/SignOutOptions?hl=en&continue=https://gemini.google.com/app/a9c603a510094fc1&ec=GBRAkgU">Sign out</a>
      <a href="/app/realchat_0001">Real chat</a>
    </body></html>`);
    const found = a.discoverConversations(doc, 'https://gemini.google.com/app/a9c603a510094fc1');
    expect(found.every((f) => f.url.startsWith('https://gemini.google.com/app/'))).toBe(true);
    expect(found.map((f) => f.id).sort()).toEqual(['a9c603a510094fc1', 'realchat_0001']);
  });

  it('GeminiAdapter: targets chat scroller (never left sidebar), strips UI chrome, handles repeated prompts & discovers chats', async () => {
    const a = new GeminiAdapter();
    const doc = makeDoc(`
      <html><head><title>Google Gemini</title></head><body>
        <bard-sidenav>
          <infinite-scroller id="sidebar-scroller" style="overflow-y: auto;">
            <a href="/app/chat_alpha_001"><span class="conversation-title">Alpha Architecture</span></a>
            <div data-test-id="conversation" jslog="123;c_chat_beta_002;456"><span class="conversation-title">Beta Debugging</span></div>
          </infinite-scroller>
        </bard-sidenav>
        <chat-window>
          <infinite-scroller id="chat-history" class="chat-history" style="overflow-y: auto;">
            <div class="conversation-container">
              <user-query><div class="query-text">Explain HNSW graphs</div><button>Edit</button></user-query>
              <model-response><message-content><p>HNSW builds layered proximity graphs.</p></message-content><button>Copy</button><button>Good response</button></model-response>
            </div>
            <div class="conversation-container">
              <user-query><div class="query-text">continue</div><button>Edit</button></user-query>
              <model-response><message-content><p>Layer 0 holds all vectors with dense edges.</p></message-content><button>Copy</button></model-response>
            </div>
            <div class="conversation-container">
              <user-query><div class="query-text">continue</div><button>Edit</button></user-query>
              <model-response><message-content><p>Search starts at top entry layer and descends greedily.</p></message-content><button>Copy</button></model-response>
            </div>
          </infinite-scroller>
          <rich-textarea><div class="ql-editor" contenteditable="true"></div></rich-textarea>
        </chat-window>
      </body></html>
    `);

    const sidebar = doc.querySelector('#sidebar-scroller') as HTMLElement;
    let sidebarTop = 300;
    Object.defineProperty(sidebar, 'scrollHeight', { get: () => 2000, configurable: true });
    Object.defineProperty(sidebar, 'clientHeight', { get: () => 500, configurable: true });
    Object.defineProperty(sidebar, 'scrollTop', {
      get: () => sidebarTop,
      set: (v: number) => {
        sidebarTop = v;
      },
      configurable: true,
    });

    const chatScroller = doc.querySelector('#chat-history') as HTMLElement;
    let chatTop = 1000;
    let chatScrollTouches = 0;
    Object.defineProperty(chatScroller, 'scrollHeight', { get: () => 1800, configurable: true });
    Object.defineProperty(chatScroller, 'clientHeight', { get: () => 600, configurable: true });
    Object.defineProperty(chatScroller, 'scrollTop', {
      get: () => chatTop,
      set: (v: number) => {
        chatScrollTouches += 1;
        chatTop = Math.max(0, Math.min(1200, v));
      },
      configurable: true,
    });

    const conv = await a.extractConversation({
      doc,
      url: 'https://gemini.google.com/app/a9c603a510094fc1',
      stepDelayMs: 0,
    });
    expect(() => validateConversation(conv)).not.toThrow();
    // Sidebar must NEVER be scrolled; chat scroller MUST be scrolled and restored
    expect(sidebarTop).toBe(300);
    expect(chatScrollTouches).toBeGreaterThan(0);
    expect(chatTop).toBe(1000);
    // Title must resolve beyond generic "Google Gemini"
    expect(conv.title).not.toBe('Google Gemini');
    // All 6 messages including BOTH identical "continue" user prompts must be preserved
    expect(conv.messages.length).toBe(6);
    // UI button chrome ("Copy", "Good response", "Edit") must NOT leak into extracted blocks
    const serialized = JSON.stringify(conv.messages);
    expect(serialized).toContain('Explain HNSW graphs');
    expect(serialized).toContain('Layer 0 holds all vectors');
    expect(serialized).not.toContain('Good response');
    expect(serialized).not.toContain('"Copy"');
    // Scroll debug log must be attached for troubleshooting
    expect(conv.extractionReport?.warnings?.some((w) => w.startsWith('[scroll]'))).toBe(true);

    // Discovery finds sidebar anchor, jslog item, AND current open URL
    const discovered = a.discoverConversations(doc, 'https://gemini.google.com/app/a9c603a510094fc1');
    const ids = discovered.map((d) => d.id);
    expect(ids).toContain('chat_alpha_001');
    expect(ids).toContain('chat_beta_002');
    expect(ids).toContain('a9c603a510094fc1');

    // Diagnostics reports live turnCount and sidebarCount
    const diag = a.runDiagnostics(doc, 'https://gemini.google.com/app/a9c603a510094fc1');
    expect(diag.ok).toBe(true);
    expect(diag.message).toContain('6 message turns');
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
