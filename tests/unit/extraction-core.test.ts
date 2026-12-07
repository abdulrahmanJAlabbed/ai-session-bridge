import { describe, expect, it } from 'vitest';
import { unzipSync } from 'fflate';
import {
  inferMimeTypeFromFilename,
  parseDomElementToBlocks,
  sanitizeSafeFilename,
} from '@/core/extraction/dom-parser';
import { findScrollableAncestor, harvestVirtualizedConversation } from '@/core/extraction/virtual-scroller';
import { ContentAddressableBlobStore } from '@/core/archive/blob-store';
import { buildSessionArchiveZip } from '@/core/archive/zip-exporter';
import { formatConversationMarkdown } from '@/core/archive/formatters';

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

  it('waits for async lazy-load prepends at top (Gemini infinite-scroller pattern) and sweeps downward in live mode', async () => {
    const allMsgs = Array.from({ length: 18 }, (_, i) => ({
      id: `lazy_${i}`,
      text: `Turn #${i}`,
    }));
    // Start with only the newest 6 turns mounted (indices 12..17)
    let loadedStart = 12;
    const itemHeight = 200;
    let curTop = (18 - loadedStart) * itemHeight - 400; // bottom = 800
    let pendingLoad = false;

    const container = document.createElement('div');
    Object.defineProperty(container, 'scrollHeight', {
      get: () => (18 - loadedStart) * itemHeight,
      configurable: true,
    });
    Object.defineProperty(container, 'clientHeight', { get: () => 400, configurable: true });
    Object.defineProperty(container, 'scrollTop', {
      get: () => curTop,
      set: (v: number) => {
        const maxTop = Math.max(0, (18 - loadedStart) * itemHeight - 400);
        curTop = Math.max(0, Math.min(maxTop, v));
        // Simulate Gemini's async history RPC firing ~40ms after hitting top
        if (curTop <= 2 && loadedStart > 0 && !pendingLoad) {
          pendingLoad = true;
          setTimeout(() => {
            const added = Math.min(6, loadedStart);
            loadedStart -= added;
            curTop += added * itemHeight; // Browser keeps anchor offset when older turns prepend
            pendingLoad = false;
          }, 40);
        }
      },
      configurable: true,
    });

    const result = await harvestVirtualizedConversation({
      scrollContainer: container,
      stepDelayMs: 20, // Live mode (> 0) triggers top settle wait + downward sweep
      maxStaleIterations: 2,
      collectVisible: () => {
        const loadedCount = 18 - loadedStart;
        const firstVis = Math.max(0, Math.floor(curTop / itemHeight));
        const lastVis = Math.min(loadedCount, firstVis + 3);
        return allMsgs.slice(loadedStart + firstVis, loadedStart + lastVis).map((m, offset) => ({
          stableKey: m.id,
          orderHint: loadedStart + firstVis + offset,
          data: m,
        }));
      },
    });

    expect(result.completeness).toBe('complete');
    expect(result.items.length).toBe(18);
    expect(result.items[0]?.id).toBe('lazy_0');
    expect(result.items[17]?.id).toBe('lazy_17');
    expect(result.debugLog.length).toBeGreaterThan(2);
    expect(result.debugLog.some((l) => l.includes('up-done'))).toBe(true);
    expect(result.debugLog.some((l) => l.includes('down-done'))).toBe(true);
  });

  it('stops with partial result when the page keeps growing forever (time budget)', async () => {
    const container = document.createElement('div');
    let h = 2000;
    let top = 1500;
    Object.defineProperty(container, 'scrollHeight', { get: () => h, configurable: true });
    Object.defineProperty(container, 'clientHeight', { get: () => 400, configurable: true });
    Object.defineProperty(container, 'scrollTop', {
      get: () => top,
      set: (v: number) => {
        top = Math.max(0, v);
        h += 50; // every scroll "loads" more
      },
      configurable: true,
    });
    const t0 = Date.now();
    const result = await harvestVirtualizedConversation({
      scrollContainer: container,
      stepDelayMs: 10,
      maxDurationMs: 250,
      collectVisible: () => [{ stableKey: 'x', orderHint: 0, data: 'x' }],
    });
    expect(Date.now() - t0).toBeLessThan(30_000);
    expect(result.completeness).toBe('partial');
    expect(result.warnings.some((w) => w.includes('budget'))).toBe(true);
  }, 40_000);

  it('findScrollableAncestor prefers true transcript scroller over tiny overflow wrappers and crosses Shadow DOM', () => {
    const outer = document.createElement('div');
    outer.style.overflowY = 'auto';
    Object.defineProperty(outer, 'scrollHeight', { get: () => 5000, configurable: true });
    Object.defineProperty(outer, 'clientHeight', { get: () => 600, configurable: true });

    const tinyWrapper = document.createElement('div');
    tinyWrapper.style.overflowY = 'auto';
    Object.defineProperty(tinyWrapper, 'scrollHeight', { get: () => 210, configurable: true });
    Object.defineProperty(tinyWrapper, 'clientHeight', { get: () => 200, configurable: true });

    const host = document.createElement('div');
    const shadow = host.attachShadow({ mode: 'open' });
    const leaf = document.createElement('div');
    shadow.appendChild(leaf);

    tinyWrapper.appendChild(host);
    outer.appendChild(tinyWrapper);
    document.body.appendChild(outer);
    try {
      expect(findScrollableAncestor(leaf)).toBe(outer);
    } finally {
      outer.remove();
    }
  });

  it('embeds downloaded images into both blobs/ and per-conversation media/ and links them in conversation.md', async () => {
    const blobs = new ContentAddressableBlobStore();
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02]);
    const saved = await blobs.addBlob(pngBytes, 'image/png', 'gemini_image_1.png');

    const conv = {
      id: 'conv_img_01',
      platform: 'gemini' as const,
      title: 'Photographic Scene Remix',
      messages: [
        {
          id: 'm1',
          role: 'assistant' as const,
          blocks: [
            { type: 'text' as const, text: 'Here is the generated image:' },
            { type: 'image_ref' as const, mediaId: 'img_1' },
          ],
        },
      ],
      media: [
        {
          id: 'img_1',
          kind: 'image' as const,
          filename: 'gemini_image_1.png',
          mimeType: 'image/png',
          sizeBytes: pngBytes.byteLength,
          sha256: saved.sha256,
          blobPath: saved.blobPath,
          recoveryStatus: 'original_recovered' as const,
          rawMeta: { alt: 'Remixed sunset photo' },
        },
      ],
      extractionReport: { completeness: 'complete' as const },
    };

    const md = formatConversationMarkdown(conv);
    expect(md).toContain('![Remixed sunset photo](media/gemini_image_1.png)');
    expect(md).toContain('## Media & Images');

    const zip = await buildSessionArchiveZip({ conversations: [conv], blobs });
    const files = unzipSync(zip.zipBytes);
    expect(files[saved.blobPath]).toBeDefined();
    expect(files['projects/default/conversations/conv_img_01/media/gemini_image_1.png']).toBeDefined();
    expect(files['projects/default/conversations/conv_img_01/media/index.json']).toBeDefined();
    expect(zip.manifest.stats?.blobs).toBe(1);
  });
});
