import { zipSync, type Zippable } from 'fflate';
import { isSafeArchiveRelativePath, validateArchiveManifest } from '@/core/schema/validators';
import type {
  ArchiveManifest,
  NormalizedArtifact,
  NormalizedConversation,
  NormalizedProject,
  SourceDescriptor,
} from '@/core/schema';
import { sanitizeSafeFilename } from '@/core/extraction/dom-parser';
import { formatConversationJsonl, formatConversationMarkdown } from './formatters';
import { ContentAddressableBlobStore } from './blob-store';
import { computeSha256Hex, redactSecrets } from './security';

export interface ZipInput {
  conversations: NormalizedConversation[];
  projects?: NormalizedProject[];
  sources?: SourceDescriptor[];
  blobs?: ContentAddressableBlobStore;
  redactSecretsEnabled?: boolean;
}

export interface BuiltArchiveResult {
  zipBytes: Uint8Array;
  manifest: ArchiveManifest;
  checksumsText: string;
  filesCount: number;
}

const STORED_EXT = new Set([
  'png', 'jpg', 'jpeg', 'webp', 'gif', 'avif',
  'mp4', 'webm', 'mov', 'mp3', 'ogg', 'm4a', 'flac',
  'pdf', 'zip', 'gz', '7z', 'docx', 'pptx', 'xlsx', 'epub',
]);

function compressionLevelFor(path: string): 0 | 6 {
  const ext = path.split('.').pop()?.toLowerCase() ?? '';
  return STORED_EXT.has(ext) ? 0 : 6;
}

function artifactExtension(art: NormalizedArtifact): string {
  if (art.language && /^[a-z0-9]{1,8}$/i.test(art.language)) return art.language.toLowerCase();
  switch (art.kind) {
    case 'react':
      return 'tsx';
    case 'html':
      return 'html';
    case 'svg':
      return 'svg';
    case 'diagram':
      return 'mmd';
    case 'spreadsheet':
      return 'csv';
    default:
      return 'txt';
  }
}

function assertSafePath(p: string): void {
  if (!isSafeArchiveRelativePath(p)) {
    throw new Error(`Unsafe archive path rejected (Zip-Slip guard): ${p}`);
  }
}

export async function buildSessionArchiveZip(input: ZipInput): Promise<BuiltArchiveResult> {
  const conversations = input.conversations;
  const projects = input.projects ?? [];
  const blobs = input.blobs ?? new ContentAddressableBlobStore();
  const redact = Boolean(input.redactSecretsEnabled);
  const files = new Map<string, Uint8Array>();
  const enc = new TextEncoder();

  const addText = (path: string, rawText: string) => {
    assertSafePath(path);
    const finalText = redact ? redactSecrets(rawText).redacted : rawText;
    files.set(path, enc.encode(finalText));
  };

  const addBytes = (path: string, bytes: Uint8Array) => {
    assertSafePath(path);
    files.set(path, bytes);
  };

  const manifest: ArchiveManifest = validateArchiveManifest({
    schemaVersion: '1.0.0',
    exporterVersion: '0.1.0',
    createdAt: new Date().toISOString(),
    stats: {
      conversations: conversations.length,
      projects: projects.length,
      blobs: blobs.listBlobs().length,
      blobTotalBytes: blobs.totalBytes(),
      secretsRedacted: redact,
    },
    platforms: Array.from(new Set(conversations.map((c) => c.platform))).sort(),
  });

  const sources: SourceDescriptor[] =
    input.sources ??
    Array.from(new Set(conversations.map((c) => c.platform))).map((p) => ({
      id: `src_${p}`,
      platform: p,
      extractionMode: 'normalized-archive',
    }));

  const completenessCounts = { complete: 0, partial: 0, unverified: 0 };
  for (const c of conversations) {
    const st = c.extractionReport?.completeness ?? 'unverified';
    completenessCounts[st] += 1;
  }

  addText('manifest.json', JSON.stringify(manifest, null, 2));
  addText('sources.json', JSON.stringify(sources, null, 2));
  addText(
    'export-report.json',
    JSON.stringify(
      {
        schemaVersion: '1.0.0',
        generatedAt: manifest.createdAt,
        totals: {
          conversations: conversations.length,
          projects: projects.length,
          blobs: blobs.listBlobs().length,
          blobTotalBytes: blobs.totalBytes(),
        },
        completeness: completenessCounts,
      },
      null,
      2
    )
  );

  // Content-addressable deduplicated binary blobs
  for (const b of blobs.listBlobs()) {
    const bytes = blobs.getBlob(b.sha256);
    if (bytes) {
      addBytes(b.blobPath, bytes);
    }
  }

  // Projects
  for (const proj of projects) {
    assertSafePath(proj.id);
    const slug = sanitizeSafeFilename(proj.id, 'project');
    addText(`projects/${slug}/project.json`, JSON.stringify(proj, null, 2));
    if (proj.instructions) {
      addText(`projects/${slug}/instructions.md`, proj.instructions);
    }
    if (Array.isArray(proj.rawMeta?.docs)) {
      const seenDocNames = new Set<string>();
      for (let i = 0; i < (proj.rawMeta!.docs as Array<Record<string, unknown>>).length; i += 1) {
        const d = (proj.rawMeta!.docs as Array<Record<string, unknown>>)[i]!;
        const content = typeof d.content === 'string' ? d.content : '';
        if (!content) continue;
        let docName = sanitizeSafeFilename(typeof d.name === 'string' ? d.name : `doc_${i + 1}.txt`, `doc_${i + 1}.txt`);
        if (seenDocNames.has(docName)) docName = `${i + 1}_${docName}`;
        seenDocNames.add(docName);
        addText(`projects/${slug}/knowledge/${docName}`, content);
      }
    }
  }

  // Conversations
  for (const conv of conversations) {
    assertSafePath(conv.id);
    if (conv.projectId) assertSafePath(conv.projectId);
    const projSlug = conv.projectId ? sanitizeSafeFilename(conv.projectId, 'default') : 'default';
    const convSlug = sanitizeSafeFilename(conv.id, 'conversation');
    const base = `projects/${projSlug}/conversations/${convSlug}`;

    addText(`${base}/conversation.json`, JSON.stringify(conv, null, 2));
    addText(`${base}/conversation.md`, formatConversationMarkdown(conv));
    addText(`${base}/messages.jsonl`, formatConversationJsonl(conv));
    addText(`${base}/branches.json`, JSON.stringify(conv.branchGraph ?? { nodes: [] }, null, 2));
    addText(`${base}/citations.json`, JSON.stringify(conv.citations ?? [], null, 2));
    addText(
      `${base}/extraction-report.json`,
      JSON.stringify(conv.extractionReport ?? { completeness: 'unverified' }, null, 2)
    );

    if ((conv.artifacts?.length ?? 0) > 0) {
      addText(`${base}/artifacts/index.json`, JSON.stringify(conv.artifacts, null, 2));
      for (const art of conv.artifacts ?? []) {
        const ext = artifactExtension(art);
        const safeTitle = sanitizeSafeFilename(art.title, art.id);
        for (const rev of art.revisions) {
          if (rev.content !== undefined) {
            addText(`${base}/artifacts/${safeTitle}_r${rev.revision}.${ext}`, rev.content);
          }
        }
      }
    }

    // Write human-readable copies of downloaded media & attachments inside each conversation folder
    if ((conv.media?.length ?? 0) > 0) {
      const savedMediaNames = new Set<string>();
      let exportedMediaCount = 0;
      for (const med of conv.media ?? []) {
        if (!med.sha256) continue;
        const raw = blobs.getBlob(med.sha256);
        if (!raw) continue;
        let safeName = sanitizeSafeFilename(med.filename || `${med.id}.png`, `${med.id}.png`);
        if (savedMediaNames.has(safeName)) {
          const dot = safeName.lastIndexOf('.');
          safeName =
            dot > 0
              ? `${safeName.slice(0, dot)}_${med.sha256.slice(0, 6)}${safeName.slice(dot)}`
              : `${safeName}_${med.sha256.slice(0, 6)}`;
        }
        savedMediaNames.add(safeName);
        addBytes(`${base}/media/${safeName}`, raw);
        exportedMediaCount += 1;
      }
      if (exportedMediaCount > 0) {
        addText(`${base}/media/index.json`, JSON.stringify(conv.media, null, 2));
      }
    }

    if ((conv.attachments?.length ?? 0) > 0) {
      const savedAttNames = new Set<string>();
      for (const att of conv.attachments ?? []) {
        if (!att.sha256) continue;
        const raw = blobs.getBlob(att.sha256);
        if (!raw) continue;
        let safeName = sanitizeSafeFilename(att.safeFilename || att.originalFilename, att.id);
        if (savedAttNames.has(safeName)) {
          safeName = `${att.sha256.slice(0, 6)}_${safeName}`;
        }
        savedAttNames.add(safeName);
        addBytes(`${base}/attachments/${safeName}`, raw);
      }
    }
  }

  // Standard SHA-256 checksum manifest over all archive entries
  const sortedPaths = Array.from(files.keys()).sort();
  const checksumLines: string[] = [];
  for (const p of sortedPaths) {
    const data = files.get(p);
    if (!data) continue;
    const digest = await computeSha256Hex(data);
    checksumLines.push(`${digest}  ${p}`);
  }
  const checksumsText = `${checksumLines.join('\n')}\n`;
  addText('checksums.sha256', checksumsText);

  const zippable: Zippable = {};
  for (const [p, bytes] of files.entries()) {
    zippable[p] = [bytes, { level: compressionLevelFor(p) }];
  }

  const zipBytes = zipSync(zippable);
  return {
    zipBytes,
    manifest,
    checksumsText,
    filesCount: files.size,
  };
}
