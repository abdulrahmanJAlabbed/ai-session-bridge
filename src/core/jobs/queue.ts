import type { ExtractionJob, NormalizedConversation } from '@/core/schema';
import type { DiscoveredConversationSummary } from '@/core/adapters/types';
import type { LocalKnowledgeLibrary } from '@/core/storage/library';

export interface BulkQueueConfig {
  /** Max concurrent extractions (default: 2 — prevents opening hundreds of tabs / freezing Chrome). */
  maxConcurrency?: number;
  /** Max retry attempts per conversation on transient/rate-limit failure (default: 2). */
  maxRetries?: number;
  /** Base retry delay in ms (default: 250; 0 in unit tests). */
  retryBaseDelayMs?: number;
}

export interface BulkJobCheckpointState {
  jobId: string;
  platform: string;
  completedIds: string[];
  failedItems: Array<{ id: string; error: string; attempts: number }>;
  updatedAt: string;
}

export interface BulkRunCallbacks {
  extractOne: (item: DiscoveredConversationSummary, signal: AbortSignal) => Promise<NormalizedConversation>;
  onJobUpdate?: (job: ExtractionJob) => void;
}

/**
 * Resumable Bulk Conversation Extraction Queue (Section 5 & 23):
 * - Controlled concurrency (never opens hundreds of tabs simultaneously).
 * - Continuous checkpoint persistence into LocalKnowledgeLibrary after EVERY item so
 *   Chrome restarts, service worker termination, or cancellations never lose progress.
 * - Supports pause, resume, cancel, retryFailed, and honest partial-export reporting.
 */
export class BulkExtractionQueue {
  private readonly library: LocalKnowledgeLibrary;
  private readonly maxConcurrency: number;
  private readonly maxRetries: number;
  private readonly retryBaseDelayMs: number;
  private paused = false;
  private pauseResolvers: Array<() => void> = [];
  private abortController = new AbortController();

  constructor(library: LocalKnowledgeLibrary, cfg: BulkQueueConfig = {}) {
    this.library = library;
    this.maxConcurrency = Math.max(1, Math.min(cfg.maxConcurrency ?? 2, 4));
    this.maxRetries = Math.max(0, Math.min(cfg.maxRetries ?? 2, 5));
    this.retryBaseDelayMs = Math.max(0, cfg.retryBaseDelayMs ?? 250);
  }

  pause(): void {
    this.paused = true;
  }

  resume(): void {
    if (!this.paused) return;
    this.paused = false;
    const resolvers = this.pauseResolvers.splice(0);
    resolvers.forEach((r) => r());
  }

  cancel(): void {
    this.abortController.abort();
    this.resume();
  }

  private async waitIfPaused(): Promise<void> {
    if (!this.paused) return;
    await new Promise<void>((resolve) => {
      this.pauseResolvers.push(resolve);
    });
  }

  async runBulkJob(
    jobId: string,
    platform: string,
    items: DiscoveredConversationSummary[],
    callbacks: BulkRunCallbacks
  ): Promise<ExtractionJob> {
    this.abortController = new AbortController();
    this.paused = false;

    // Resume from any previously persisted checkpoint for this jobId (SW restart safe!)
    const existingCp = this.library.getCheckpoint(`bulk:${jobId}`);
    const priorState: BulkJobCheckpointState = existingCp?.cursor
      ? (JSON.parse(existingCp.cursor) as BulkJobCheckpointState)
      : { jobId, platform, completedIds: [], failedItems: [], updatedAt: new Date().toISOString() };

    const completedSet = new Set(priorState.completedIds);
    const failedMap = new Map<string, { id: string; error: string; attempts: number }>();

    const job: ExtractionJob = {
      id: jobId,
      platform,
      mode: 'bulk',
      status: 'running',
      startedAt: new Date().toISOString(),
      progress: {
        conversationsDiscovered: items.length,
        conversationsCompleted: completedSet.size,
        messagesExtracted: 0,
        filesDownloaded: 0,
        failedFiles: 0,
        retryAttempts: 0,
        warnings: [],
        partialExport: false,
      },
    };

    const persistState = async () => {
      const cpState: BulkJobCheckpointState = {
        jobId,
        platform,
        completedIds: Array.from(completedSet),
        failedItems: Array.from(failedMap.values()),
        updatedAt: new Date().toISOString(),
      };
      await this.library.saveCheckpoint({
        id: `bulk:${jobId}`,
        cursor: JSON.stringify(cpState),
        updatedAt: cpState.updatedAt,
      });
      await this.library.saveJob({ ...job, progress: { ...job.progress! } });
      callbacks.onJobUpdate?.({ ...job, progress: { ...job.progress! } });
    };

    await persistState();

    const pending = items.filter((it) => !completedSet.has(it.id));
    let nextIdx = 0;

    const worker = async () => {
      while (true) {
        if (this.abortController.signal.aborted) break;
        await this.waitIfPaused();
        if (this.abortController.signal.aborted) break;

        const idx = nextIdx++;
        if (idx >= pending.length) break;
        const item = pending[idx]!;

        let succeeded = false;
        let lastError = 'Unknown error';

        for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
          if (this.abortController.signal.aborted) break;
          if (attempt > 0) {
            job.progress!.retryAttempts += 1;
            const waitMs = this.retryBaseDelayMs * Math.pow(2, attempt - 1);
            if (waitMs > 0) await new Promise((r) => setTimeout(r, waitMs));
          }

          try {
            const conv = await callbacks.extractOne(item, this.abortController.signal);
            await this.library.saveConversation(conv);
            completedSet.add(item.id);
            failedMap.delete(item.id);
            job.progress!.conversationsCompleted = completedSet.size;
            job.progress!.messagesExtracted += conv.messages.length;
            job.progress!.filesDownloaded += (conv.attachments ?? []).filter(
              (a) => a.recoveryStatus === 'original_recovered'
            ).length;
            job.progress!.failedFiles += (conv.attachments ?? []).filter(
              (a) => a.recoveryStatus === 'download_failed' || a.recoveryStatus === 'file_unavailable'
            ).length;
            succeeded = true;
            break;
          } catch (err) {
            lastError = err instanceof Error ? err.message : String(err);
          }
        }

        if (!succeeded && !this.abortController.signal.aborted) {
          failedMap.set(item.id, {
            id: item.id,
            error: lastError,
            attempts: this.maxRetries + 1,
          });
          job.progress!.warnings.push(`Failed ${item.id}: ${lastError}`);
        }

        await persistState();
      }
    };

    const workers = Array.from({ length: Math.min(this.maxConcurrency, Math.max(1, pending.length)) }, () =>
      worker()
    );
    await Promise.all(workers);

    job.finishedAt = new Date().toISOString();
    if (this.abortController.signal.aborted) {
      job.status = 'cancelled';
      job.progress!.partialExport = completedSet.size < items.length;
    } else if (failedMap.size > 0) {
      job.status = completedSet.size > 0 ? 'done' : 'failed';
      job.progress!.partialExport = true;
    } else {
      job.status = 'done';
      job.progress!.partialExport = false;
    }

    await persistState();
    return job;
  }
}
