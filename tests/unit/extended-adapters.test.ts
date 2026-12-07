import { describe, expect, it } from 'vitest';
import { createDefaultAdapterRegistry } from '@/core/adapters';
import { validateConversation } from '@/core/schema';

function makeDoc(html: string): Document {
  return new DOMParser().parseFromString(html, 'text/html');
}

describe('Unified 20-Adapter Registry (Priority 1, 2, 3 + Generic)', () => {
  it('registers all 20 adapters and resolves URLs cleanly without collisions', () => {
    const reg = createDefaultAdapterRegistry();
    expect(reg.list().length).toBe(20);
    expect(reg.resolveForUrl('https://chatgpt.com/c/1')?.id).toBe('chatgpt');
    expect(reg.resolveForUrl('https://claude.ai/chat/1')?.id).toBe('claude');
    expect(reg.resolveForUrl('https://gemini.google.com/app/1')?.id).toBe('gemini');
    expect(reg.resolveForUrl('https://grok.com/chat/1')?.id).toBe('grok');
    expect(reg.resolveForUrl('https://chat.deepseek.com/a/chat/s/1')?.id).toBe('deepseek');
    expect(reg.resolveForUrl('https://www.perplexity.ai/search/1')?.id).toBe('perplexity');
    expect(reg.resolveForUrl('https://copilot.microsoft.com/')?.id).toBe('copilot');
    expect(reg.resolveForUrl('https://chat.qwen.ai/c/1')?.id).toBe('qwen');
    expect(reg.resolveForUrl('https://kimi.com/chat/1')?.id).toBe('kimi');
    expect(reg.resolveForUrl('https://chat.mistral.ai/chat/1')?.id).toBe('mistral');
    expect(reg.resolveForUrl('https://poe.com/chat/1')?.id).toBe('poe');
    expect(reg.resolveForUrl('https://aistudio.google.com/prompts/p1')?.id).toBe('aistudio');
    expect(reg.resolveForUrl('https://notebooklm.google.com/notebook/n1')?.id).toBe('notebooklm');
    expect(reg.resolveForUrl('https://meta.ai/')?.id).toBe('meta');
    expect(reg.resolveForUrl('https://chat.z.ai/')?.id).toBe('zai');
    expect(reg.resolveForUrl('https://huggingface.co/chat/conversation/1')?.id).toBe('huggingchat');
    expect(reg.resolveForUrl('https://openrouter.ai/chat')?.id).toBe('openrouter');
    expect(reg.resolveForUrl('https://you.com/search?q=ai')?.id).toBe('you');
    expect(reg.resolveForUrl('https://www.phind.com/search')?.id).toBe('phind');
    expect(reg.resolveForUrl('https://example.org/unknown')?.id).toBe('generic');
  });

  it('extracts valid Zod conversations for DeepSeek (with DeepThink), Perplexity (citations), OpenRouter (models) & Generic (unverified)', async () => {
    const reg = createDefaultAdapterRegistry();

    const dsDoc = makeDoc(`
      <main>
        <div data-role="user"><p>Explain MV3</p></div>
        <div class="ds-markdown">
          <div class="ds-think-content">Planning concise answer</div>
          <p>Manifest V3 uses service workers.</p>
        </div>
      </main>
    `);
    const dsConv = await reg.get('deepseek')!.extractConversation({
      doc: dsDoc,
      url: 'https://chat.deepseek.com/a/chat/s/ds1',
      stepDelayMs: 0,
    });
    expect(() => validateConversation(dsConv)).not.toThrow();
    expect(dsConv.messages[1]?.blocks.some((b) => b.type === 'thinking')).toBe(true);

    const pxDoc = makeDoc(`
      <main>
        <h1>Compare fflate vs JSZip</h1>
        <div class="prose"><p>See <a href="https://github.com/101arrowz/fflate">fflate</a>.</p></div>
      </main>
    `);
    const pxConv = await reg.get('perplexity')!.extractConversation({
      doc: pxDoc,
      url: 'https://www.perplexity.ai/search/fflate-1',
      stepDelayMs: 0,
    });
    expect(() => validateConversation(pxConv)).not.toThrow();
    expect(pxConv.citations?.length).toBe(1);

    const orDoc = makeDoc(`
      <main>
        <article data-message-id="o1" data-role="user"><p>Hello</p></article>
        <article data-message-id="o2" data-role="assistant" data-model-id="google/gemma-4-26b-a4b"><p>Hi!</p></article>
      </main>
    `);
    const orConv = await reg.get('openrouter')!.extractConversation({
      doc: orDoc,
      url: 'https://openrouter.ai/chat',
      stepDelayMs: 0,
    });
    expect(orConv.messages[1]?.authorModel).toBe('google/gemma-4-26b-a4b');

    const genDoc = makeDoc(`<main><article><p>Fallback capture</p></article></main>`);
    const genConv = await reg.get('generic')!.extractConversation({
      doc: genDoc,
      url: 'https://example.org/thread',
      stepDelayMs: 0,
    });
    expect(genConv.extractionReport?.completeness).toBe('unverified');
  });
});
