import { describe, expect, it } from 'vitest';
import {
  inferMimeTypeFromFilename,
  parseDomElementToBlocks,
  sanitizeSafeFilename,
} from '@/core/extraction/dom-parser';
import { harvestVirtualizedConversation } from '@/core/extraction/virtual-scroller';

describe('DOM Parser & Filename Security', () => {
  it('sanitizes filenames safely while preserving Unicode Arabic/Turkish characters', () => {
    expect(sanitizeSafeFilename('../../etc/passwd')).toBe('etc_passwd');
    expect(sanitizeSafeFilename('CON.txt')).toBe('_CON.txt');
    expect(sanitizeSafeFilename('تقرير_الأداء_şğü.pdf')).toBe('تقرير_الأداء_şğü.pdf');
    expect(inferMimeTypeFromFilename('slides.pptx')).toContain('presentation');
    expect(inferMimeTypeFromFilename('archive.7z')).toBe('application/x-7z-compressed');
  });

  it('preserves code blocks with language, tables, math, thinking, citations, and allowlisted attachments', () => {
    const div = document.createElement('div');
    div.innerHTML = `
      <div class="ds-think-content">Checking edge cases first.</div>
      <h2>Architecture Summary</h2>
      <p>Read <a href="https://example.org/spec">Spec</a> with <code>inline()</code>.</p>
      <pre><code class="language-typescript">export const ok = true;\n</code></pre>
      <table><thead><tr><th>Engine</th><th>License</th></tr></thead><tbody><tr><td>WXT</td><td>MIT</td></tr></tbody></table>
      <span class="katex"><annotation encoding="application/x-tex">E = mc^2</annotation></span>
      <a href="https://files.oaiusercontent.com/report.pdf" download="Q4 Report.pdf">Q4 Report.pdf</a>
      <a href="https://evil.invalid/leak.pdf" download="leak.pdf">leak.pdf</a>
      <script>alert('xss')</script>
    `;

    const parsed = parseDomElementToBlocks(div, {
      platform: 'chatgpt',
      conversationId: 'c1',
      messageId: 'm1',
    });

    expect(parsed.blocks.some((b) => b.type === 'thinking')).toBe(true);
    expect(parsed.blocks.some((b) => b.type === 'heading' && b.level === 2)).toBe(true);
    expect(parsed.blocks.some((b) => b.type === 'code' && b.language === 'typescript')).toBe(true);
    expect(parsed.blocks.some((b) => b.type === 'table' && b.rows[0]?.[0] === 'WXT')).toBe(true);
    expect(parsed.blocks.some((b) => b.type === 'math' && b.latex === 'E = mc^2')).toBe(true);
    expect(parsed.citations.length).toBe(1);
    expect(parsed.attachments.length).toBe(2);
    expect(parsed.attachments[0]?.sourceUrlAllowlisted).toBe(true);
    expect(parsed.attachments[0]?.recoveryStatus).toBe('metadata_only');
    expect(parsed.attachments[1]?.sourceUrlAllowlisted).toBe(false);
    expect(parsed.attachments[1]?.recoveryStatus).toBe('access_denied');
    // Script tags must never appear in extracted text
    expect(JSON.stringify(parsed.blocks)).not.toContain('alert(');
  });
});

describe('Progressive Virtualized Conversation Harvester', () => {
  it('harvests 100 virtualized messages across rolling viewport windows in chronological order', async () => {
    // Simulate a virtualized container of 100 messages (20px each = 2000px total, 400px viewport showing 20 msgs)
    const allMsgs = Array.from({ length: 100 }, (_, i) => ({
      id: `msg_${i}`,
      text: `Message #${i}`,
    }));
    const container = document.createElement('div');
    let curTop = 1600; // Start at bottom of conversation
    Object.defineProperty(container, 'scrollHeight', { get: () => 2000, configurable: true });
    Object.defineProperty(container, 'clientHeight', { get: () => 400, configurable: true });
    Object.defineProperty(container, 'scrollTop', {
      get: () => curTop,
      set: (v: number) => {
        curTop = Math.max(0, Math.min(1600, v));
      },
      configurable: true,
    });

    const result = await harvestVirtualizedConversation({
      scrollContainer: container,
      stepDelayMs: 0,
      isAtBeginning: () => curTop === 0,
      collectVisible: () => {
        const startIdx = Math.floor(curTop / 20);
        const endIdx = Math.min(allMsgs.length, startIdx + 20);
        return allMsgs.slice(startIdx, endIdx).map((m, offset) => ({
          stableKey: m.id,
          orderHint: startIdx + offset,
          data: m,
        }));
      },
    });

    expect(result.completeness).toBe('complete');
    expect(result.items.length).toBe(100);
    expect(result.items[0]?.id).toBe('msg_0');
    expect(result.items[99]?.id).toBe('msg_99');
    expect(curTop).toBe(1600); // Restored original scroll position!
  });

  it('marks export as partial on AbortSignal cancellation rather than claiming complete', async () => {
    const ac = new AbortController();
    const container = document.createElement('div');
    let curTop = 1000;
    Object.defineProperty(container, 'scrollHeight', { get: () => 2000, configurable: true });
    Object.defineProperty(container, 'clientHeight', { get: () => 400, configurable: true });
    Object.defineProperty(container, 'scrollTop', {
      get: () => curTop,
      set: (v: number) => {
        curTop = Math.max(0, v);
      },
      configurable: true,
    });

    ac.abort();
    const result = await harvestVirtualizedConversation({
      scrollContainer: container,
      signal: ac.signal,
      stepDelayMs: 0,
      collectVisible: () => [{ stableKey: 'm1', orderHint: 1, data: 'm1' }],
    });

    expect(result.cancelled).toBe(true);
    expect(result.completeness).toBe('partial');
  });
});
