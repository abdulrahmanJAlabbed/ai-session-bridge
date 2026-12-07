import { describe, expect, it } from 'vitest';
import { unzipSync } from 'fflate';
import { harvestVirtualizedConversation } from '@/core/extraction/virtual-scroller';
import { ContentAddressableBlobStore } from '@/core/archive/blob-store';
import { buildSessionArchiveZip } from '@/core/archive/zip-exporter';
import { LocalKnowledgeLibrary } from '@/core/storage/library';
import { BulkExtractionQueue } from '@/core/jobs/queue';
import type { NormalizedConversation, NormalizedMessage } from '@/core/schema';

function makeSyntheticConversation(index: number, msgCount: number): NormalizedConversation {
  const messages: NormalizedMessage[] = [];
  for (let i = 0; i < msgCount; i++) {
    messages.push({
      id: `c${index}_m${i}`,
      role: i % 2 === 0 ? 'user' : 'assistant',
      createdAt: new Date(1_733_500_000_000 + i * 1000).toISOString(),
      blocks:
        i % 2 === 0
          ? [{ type: 'text', text: `User turn ${i} discussing architecture decision #${index}-${i}.` }]
          : [
              { type: 'text', text: `Assistant technical summary for conversation ${index}, turn ${i}.` },
              {
                type: 'code',
                language: 'typescript',
                code: `export function step_${index}_${i}(x: number): number { return x * 2 + ${i}; }`,
              },
            ],
    });
  }
  return {
    id: `conv_stress_${String(index).padStart(3, '0')}`,
    platform: index % 4 === 0 ? 'chatgpt' : index % 4 === 1 ? 'claude' : index % 4 === 2 ? 'gemini' : 'grok',
    title: `Stress Conversation #${index}`,
    projectId: `proj_${index % 5}`,
    createdAt: '2026-12-07T08:00:00Z',
    updatedAt: '2026-12-07T09:00:00Z',
    messages,
    extractionReport: { completeness: 'complete', warnings: [] },
  };
}

describe('Phase 9: Stress & Performance Benchmarks', () => {
  it('harvests a 500-message virtualized viewport window with zero duplicates and restores scroll', async () => {
    const TOTAL = 500;
    const WINDOW = 25;
    const ROW_HEIGHT = 100;
    const allMessages: NormalizedMessage[] = Array.from({ length: TOTAL }, (_, i) => ({
      id: `virt_msg_${String(i).padStart(4, '0')}`,
      role: i % 2 === 0 ? 'user' : 'assistant',
      blocks: [{ type: 'text', text: `Virtualized message content #${i}` }],
    }));

    const container = document.createElement('div');
    let scrollTopVal = (TOTAL - WINDOW) * ROW_HEIGHT;
    Object.defineProperty(container, 'scrollHeight', { get: () => TOTAL * ROW_HEIGHT, configurable: true });
    Object.defineProperty(container, 'clientHeight', { get: () => WINDOW * ROW_HEIGHT, configurable: true });
    Object.defineProperty(container, 'scrollTop', {
      get: () => scrollTopVal,
      set: (v: number) => {
        scrollTopVal = Math.max(0, Math.min(v, (TOTAL - WINDOW) * ROW_HEIGHT));
      },
      configurable: true,
    });

    const t0 = performance.now();
    const res = await harvestVirtualizedConversation<NormalizedMessage>({
      scrollContainer: container,
      stepDelayMs: 0,
      maxIterations: 150,
      isAtBeginning: () => scrollTopVal <= 0,
      collectVisible: () => {
        const start = Math.max(0, Math.floor(scrollTopVal / ROW_HEIGHT));
        const end = Math.min(TOTAL, start + WINDOW);
        return allMessages.slice(start, end).map((msg, offset) => ({
          stableKey: msg.id,
          orderHint: start + offset,
          data: msg,
        }));
      },
    });
    const elapsedMs = performance.now() - t0;

    expect(res.completeness).toBe('complete');
    expect(res.items).toHaveLength(TOTAL);
    expect(new Set(res.items.map((m) => m.id)).size).toBe(TOTAL);
    expect(res.items[0]?.id).toBe('virt_msg_0000');
    expect(res.items[TOTAL - 1]?.id).toBe('virt_msg_0499');
    expect(container.scrollTop).toBe((TOTAL - WINDOW) * ROW_HEIGHT);
    expect(elapsedMs).toBeLessThan(2000);
    console.info(`[PERF] 500-message virtualized harvest: ${elapsedMs.toFixed(1)}ms, iterations=${res.iterations}`);
  });

  it('archives 50 conversations (1,000 messages) + 100 deduplicated binary blobs into a valid ZIP with SHA-256 manifest', async () => {
    const convs = Array.from({ length: 50 }, (_, i) => makeSyntheticConversation(i, 20));
    const blobs = new ContentAddressableBlobStore();

    // 100 attachment puts across 10 unique 16 KiB binary payloads -> 10x deduplication
    const uniquePayloads = Array.from({ length: 10 }, (_, idx) => {
      const buf = new Uint8Array(16 * 1024);
      for (let j = 0; j < buf.length; j++) buf[j] = (idx * 31 + j * 17) & 0xff;
      return buf;
    });
    for (let i = 0; i < 100; i++) {
      await blobs.addBlob(uniquePayloads[i % 10]!, 'application/pdf', `report_${i}.pdf`);
    }
    expect(blobs.listBlobs()).toHaveLength(10);

    const t0 = performance.now();
    const archive = await buildSessionArchiveZip({
      conversations: convs,
      blobs,
      redactSecretsEnabled: true,
    });
    const elapsedMs = performance.now() - t0;

    expect(archive.manifest.stats?.conversations).toBe(50);
    expect(archive.manifest.stats?.blobs).toBe(10);
    expect(archive.zipBytes.byteLength).toBeGreaterThan(100_000);

    const unzipped = unzipSync(archive.zipBytes);
    expect(Object.keys(unzipped)).toContain('manifest.json');
    expect(Object.keys(unzipped)).toContain('checksums.sha256');
    expect(Object.keys(unzipped).filter((k) => k.endsWith('/conversation.json'))).toHaveLength(50);
    expect(Object.keys(unzipped).filter((k) => k.startsWith('blobs/'))).toHaveLength(10);
    expect(elapsedMs).toBeLessThan(5000);
    console.info(
      `[PERF] 50-conv (1,000 msgs) + 100->10 dedup blobs ZIP: ${elapsedMs.toFixed(1)}ms, files=${archive.filesCount}, zipKB=${(archive.zipBytes.byteLength / 1024).toFixed(1)}KB`
    );
  });

  it('executes a 50-item resumable bulk queue with bounded concurrency=3 and zero dropped tasks', async () => {
    const library = new LocalKnowledgeLibrary('stress_test_lib');
    await library.open();
    let active = 0;
    let maxConcurrent = 0;
    const processed = new Set<string>();
    const queue = new BulkExtractionQueue(library, {
      maxConcurrency: 3,
      maxRetries: 2,
      retryBaseDelayMs: 0,
    });

    const items = Array.from({ length: 50 }, (_, i) => ({
      id: `conv_bulk_${i}`,
      platform: 'chatgpt' as const,
      title: `Bulk Conv ${i}`,
      url: `https://chatgpt.com/c/bulk-${i}`,
    }));

    const t0 = performance.now();
    const done = await queue.runBulkJob('job_stress_50', 'chatgpt', items, {
      extractOne: async (item) => {
        active += 1;
        maxConcurrent = Math.max(maxConcurrent, active);
        await new Promise((r) => setTimeout(r, 2));
        processed.add(item.id);
        active -= 1;
        return makeSyntheticConversation(Number(item.id.replace('conv_bulk_', '')), 12);
      },
    });
    const elapsedMs = performance.now() - t0;

    expect(done.status).toBe('done');
    expect(done.progress?.conversationsCompleted).toBe(50);
    expect(done.progress?.messagesExtracted).toBe(600);
    expect(processed.size).toBe(50);
    expect(maxConcurrent).toBeLessThanOrEqual(3);
    expect(library.listConversations()).toHaveLength(50);
    console.info(`[PERF] 50-conv bulk queue (concurrency=3): ${elapsedMs.toFixed(1)}ms, maxConcurrent=${maxConcurrent}`);
  });
});
