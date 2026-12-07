import type {
  ExtractionJob,
  NormalizedConversation,
  NormalizedProject,
  SyncCheckpoint,
} from '@/core/schema';
import { computeSha256Hex } from '@/core/archive/security';
import { ContentAddressableBlobStore, type BlobMeta } from '@/core/archive/blob-store';

export interface LibrarySearchFilter {
  query?: string;
  platform?: string;
  projectId?: string;
  model?: string;
  dateFrom?: string;
  dateTo?: string;
  hasArtifacts?: boolean;
  hasAttachments?: boolean;
  fileExtension?: string;
}

export interface LibraryStorageStats {
  conversationCount: number;
  projectCount: number;
  messageCount: number;
  blobCount: number;
  blobTotalBytes: number;
  backend: 'indexeddb+opfs' | 'memory-fallback';
  estimatedQuotaBytes?: number;
  estimatedUsageBytes?: number;
}

export interface DuplicateGroup {
  contentHash: string;
  conversationIds: string[];
  titles: string[];
}

export interface LibrarySnapshot {
  schemaVersion: '1.0.0';
  exportedAt: string;
  projects: NormalizedProject[];
  conversations: NormalizedConversation[];
  checkpoints: SyncCheckpoint[];
  jobs: ExtractionJob[];
  blobMetas: BlobMeta[];
}

/**
 * Local-First Knowledge Library (Section 15):
 * - Structured metadata, search, projects, jobs & sync checkpoints backed by IndexedDB
 *   (with automatic in-memory fallback when IndexedDB is unavailable in unit tests).
 * - Binary attachments/media stored as content-addressable SHA-256 blobs in OPFS
 *   (`navigator.storage.getDirectory()`) when available, avoiding IndexedDB blob stalls.
 * - Zero cloud servers and zero default analytics/telemetry.
 */
export class LocalKnowledgeLibrary {
  private readonly conversations = new Map<string, NormalizedConversation>();
  private readonly contentHashes = new Map<string, string>();
  private readonly projects = new Map<string, NormalizedProject>();
  private readonly checkpoints = new Map<string, SyncCheckpoint>();
  private readonly jobs = new Map<string, ExtractionJob>();
  private readonly blobStore = new ContentAddressableBlobStore();
  private readonly dbName: string;
  private idb: IDBDatabase | null = null;
  private backend: 'indexeddb+opfs' | 'memory-fallback' = 'memory-fallback';

  constructor(dbName = 'ai_session_bridge_v1') {
    this.dbName = dbName;
  }

  async open(): Promise<void> {
    if (typeof indexedDB === 'undefined') {
      this.backend = 'memory-fallback';
      return;
    }
    try {
      this.idb = await new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open(this.dbName, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          for (const store of ['conversations', 'projects', 'checkpoints', 'jobs']) {
            if (!db.objectStoreNames.contains(store)) {
              db.createObjectStore(store, { keyPath: 'id' });
            }
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      this.backend = 'indexeddb+opfs';
      await this.hydrateFromIdb();
    } catch {
      this.backend = 'memory-fallback';
    }
  }

  private async hydrateFromIdb(): Promise<void> {
    if (!this.idb) return;
    const loadAll = <T>(storeName: string): Promise<T[]> =>
      new Promise((resolve) => {
        try {
          const tx = this.idb!.transaction(storeName, 'readonly');
          const req = tx.objectStore(storeName).getAll();
          req.onsuccess = () => resolve((req.result as T[]) ?? []);
          req.onerror = () => resolve([]);
        } catch {
          resolve([]);
        }
      });

    const [convs, projs, cps, jobs] = await Promise.all([
      loadAll<NormalizedConversation>('conversations'),
      loadAll<NormalizedProject>('projects'),
      loadAll<SyncCheckpoint>('checkpoints'),
      loadAll<ExtractionJob>('jobs'),
    ]);

    for (const c of convs) {
      this.conversations.set(c.id, c);
      this.contentHashes.set(c.id, await this.computeConversationHash(c));
    }
    for (const p of projs) this.projects.set(p.id, p);
    for (const cp of cps) this.checkpoints.set(cp.id, cp);
    for (const j of jobs) this.jobs.set(j.id, j);
  }

  private async putIdb(storeName: string, value: object): Promise<void> {
    if (!this.idb) return;
    await new Promise<void>((resolve) => {
      try {
        const tx = this.idb!.transaction(storeName, 'readwrite');
        tx.objectStore(storeName).put(value);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  private async deleteIdb(storeName: string, id: string): Promise<void> {
    if (!this.idb) return;
    await new Promise<void>((resolve) => {
      try {
        const tx = this.idb!.transaction(storeName, 'readwrite');
        tx.objectStore(storeName).delete(id);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  private async computeConversationHash(conv: NormalizedConversation): Promise<string> {
    const canonical = conv.messages
      .map((m) => `${m.role}:${JSON.stringify(m.blocks)}`)
      .join('\n');
    return computeSha256Hex(canonical);
  }

  async saveConversation(conv: NormalizedConversation): Promise<{ contentHash: string }> {
    const contentHash = await this.computeConversationHash(conv);
    this.conversations.set(conv.id, conv);
    this.contentHashes.set(conv.id, contentHash);
    await this.putIdb('conversations', conv);
    return { contentHash };
  }

  getConversation(id: string): NormalizedConversation | undefined {
    return this.conversations.get(id);
  }

  listConversations(): NormalizedConversation[] {
    return Array.from(this.conversations.values());
  }

  async deleteConversation(id: string): Promise<boolean> {
    const existed = this.conversations.delete(id);
    this.contentHashes.delete(id);
    if (existed) await this.deleteIdb('conversations', id);
    return existed;
  }

  async saveProject(project: NormalizedProject): Promise<void> {
    this.projects.set(project.id, project);
    await this.putIdb('projects', project);
  }

  listProjects(): NormalizedProject[] {
    return Array.from(this.projects.values());
  }

  async saveCheckpoint(checkpoint: SyncCheckpoint): Promise<void> {
    this.checkpoints.set(checkpoint.id, checkpoint);
    await this.putIdb('checkpoints', checkpoint);
  }

  getCheckpoint(id: string): SyncCheckpoint | undefined {
    return this.checkpoints.get(id);
  }

  async saveJob(job: ExtractionJob): Promise<void> {
    this.jobs.set(job.id, job);
    await this.putIdb('jobs', job);
  }

  listJobs(): ExtractionJob[] {
    return Array.from(this.jobs.values());
  }

  async saveBlob(
    bytes: Uint8Array,
    mimeType: string,
    filename: string
  ): Promise<{ sha256: string; sizeBytes: number; deduplicated: boolean; blobPath: string }> {
    const res = await this.blobStore.addBlob(bytes, mimeType, filename);
    // Persist binary blob to OPFS when running in Chrome extension context
    if (!res.deduplicated && typeof navigator !== 'undefined' && navigator.storage?.getDirectory) {
      try {
        const root = await navigator.storage.getDirectory();
        const blobsDir = await root.getDirectoryHandle('blobs', { create: true });
        const shardDir = await blobsDir.getDirectoryHandle(res.sha256.slice(0, 2), { create: true });
        const fileHandle = await shardDir.getFileHandle(res.sha256, { create: true });
        const writable = await fileHandle.createWritable();
        await writable.write(bytes as BufferSource);
        await writable.close();
      } catch {
        // Fallback to in-memory ContentAddressableBlobStore when OPFS is unavailable
      }
    }
    return res;
  }

  getBlobStore(): ContentAddressableBlobStore {
    return this.blobStore;
  }

  searchConversations(filter: LibrarySearchFilter): NormalizedConversation[] {
    const q = (filter.query ?? '').trim().toLowerCase();
    const ext = filter.fileExtension?.replace(/^\./, '').toLowerCase();

    return this.listConversations().filter((conv) => {
      if (filter.platform && conv.platform !== filter.platform) return false;
      if (filter.projectId && conv.projectId !== filter.projectId) return false;
      if (filter.dateFrom && conv.createdAt && conv.createdAt < filter.dateFrom) return false;
      if (filter.dateTo && conv.createdAt && conv.createdAt > filter.dateTo) return false;
      if (filter.hasArtifacts && (conv.artifacts?.length ?? 0) === 0) return false;
      if (filter.hasAttachments && (conv.attachments?.length ?? 0) === 0) return false;

      if (filter.model) {
        const target = filter.model.toLowerCase();
        const hasModel = conv.messages.some((m) =>
          (m.authorModel ?? '').toLowerCase().includes(target)
        );
        if (!hasModel) return false;
      }

      if (ext) {
        const hasExt =
          (conv.attachments ?? []).some((a) => (a.extension ?? '').toLowerCase() === ext) ||
          (conv.artifacts ?? []).some((a) => (a.language ?? '').toLowerCase() === ext);
        if (!hasExt) return false;
      }

      if (q) {
        const haystack = [
          conv.title ?? '',
          conv.platform,
          ...conv.messages.map((m) => JSON.stringify(m.blocks)),
          ...(conv.artifacts ?? []).map((a) => a.title),
          ...(conv.attachments ?? []).map((a) => a.originalFilename),
        ]
          .join('\n')
          .toLowerCase();
        if (!haystack.includes(q)) return false;
      }

      return true;
    });
  }

  findDuplicateConversations(): DuplicateGroup[] {
    const byHash = new Map<string, NormalizedConversation[]>();
    for (const conv of this.conversations.values()) {
      const h = this.contentHashes.get(conv.id);
      if (!h) continue;
      const list = byHash.get(h) ?? [];
      list.push(conv);
      byHash.set(h, list);
    }
    const dups: DuplicateGroup[] = [];
    for (const [contentHash, list] of byHash.entries()) {
      if (list.length > 1) {
        dups.push({
          contentHash,
          conversationIds: list.map((c) => c.id),
          titles: list.map((c) => c.title ?? c.id),
        });
      }
    }
    return dups;
  }

  async getStats(): Promise<LibraryStorageStats> {
    let estimatedQuotaBytes: number | undefined;
    let estimatedUsageBytes: number | undefined;
    if (typeof navigator !== 'undefined' && navigator.storage?.estimate) {
      try {
        const est = await navigator.storage.estimate();
        estimatedQuotaBytes = est.quota;
        estimatedUsageBytes = est.usage;
      } catch {
        /* ignore */
      }
    }
    const messageCount = this.listConversations().reduce((acc, c) => acc + c.messages.length, 0);
    return {
      conversationCount: this.conversations.size,
      projectCount: this.projects.size,
      messageCount,
      blobCount: this.blobStore.listBlobs().length,
      blobTotalBytes: this.blobStore.totalBytes(),
      backend: this.backend,
      estimatedQuotaBytes,
      estimatedUsageBytes,
    };
  }

  exportSnapshot(): LibrarySnapshot {
    return {
      schemaVersion: '1.0.0',
      exportedAt: new Date().toISOString(),
      projects: this.listProjects(),
      conversations: this.listConversations(),
      checkpoints: Array.from(this.checkpoints.values()),
      jobs: this.listJobs(),
      blobMetas: this.blobStore.listBlobs(),
    };
  }

  async clearAll(): Promise<void> {
    this.conversations.clear();
    this.contentHashes.clear();
    this.projects.clear();
    this.checkpoints.clear();
    this.jobs.clear();
    if (this.idb) {
      for (const storeName of ['conversations', 'projects', 'checkpoints', 'jobs']) {
        await new Promise<void>((resolve) => {
          try {
            const tx = this.idb!.transaction(storeName, 'readwrite');
            tx.objectStore(storeName).clear();
            tx.oncomplete = () => resolve();
            tx.onerror = () => resolve();
          } catch {
            resolve();
          }
        });
      }
    }
  }
}
