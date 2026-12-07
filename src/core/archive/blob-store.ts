import { computeSha256Hex } from './security';

export interface BlobMeta { sha256: string; sizeBytes: number; mimeType: string; filename: string; blobPath: string; }

export class ContentAddressableBlobStore {
  private blobs = new Map<string, { bytes: Uint8Array; meta: BlobMeta }>();
  addBlob(bytes: Uint8Array, mimeType: string, filename: string): Promise<{ sha256: string; sizeBytes: number; deduplicated: boolean; blobPath: string }> {
    return (async () => {
      const sha256 = await computeSha256Hex(bytes);
      const dedup = this.blobs.has(sha256);
      if (!dedup) {
        this.blobs.set(sha256, { bytes, meta: { sha256, sizeBytes: bytes.byteLength, mimeType, filename, blobPath: `blobs/${sha256.slice(0,2)}/${sha256}` } });
      }
      const meta = this.blobs.get(sha256)!.meta;
      return { sha256, sizeBytes: meta.sizeBytes, deduplicated: dedup, blobPath: meta.blobPath };
    })();
  }
  getBlob(sha256: string): Uint8Array | undefined { return this.blobs.get(sha256)?.bytes; }
  listBlobs(): BlobMeta[] { return Array.from(this.blobs.values()).map((b) => b.meta); }
  totalBytes(): number { return Array.from(this.blobs.values()).reduce((a,b)=>a+b.meta.sizeBytes,0); }
  async verifyIntegrity(): Promise<boolean> {
    for (const [k,v] of this.blobs) {
      const h = await computeSha256Hex(v.bytes);
      if (h !== k) return false;
    }
    return true;
  }
}