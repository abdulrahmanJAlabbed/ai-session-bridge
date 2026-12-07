import { z } from 'zod';
import type {
  ArchiveManifest, NormalizedConversation, RecoveryStatus,
} from './types';

export const RecoveryStatusSchema = z.enum([
  'original_recovered','reconstructed_from_text','visual_capture_only','metadata_only',
  'file_unavailable','access_denied','download_failed',
]);

export const CompletenessStatusSchema = z.enum(['complete','partial','unverified']);

const ContentBlockSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('text'), text: z.string() }),
  z.object({ type: z.literal('markdown'), markdown: z.string() }),
  z.object({ type: z.literal('code'), language: z.string().optional(), code: z.string() }),
  z.object({ type: z.literal('table'), headers: z.array(z.string()), rows: z.array(z.array(z.string())) }),
  z.object({ type: z.literal('math'), latex: z.string(), display: z.boolean().optional() }),
  z.object({ type: z.literal('heading'), level: z.number(), text: z.string() }),
  z.object({ type: z.literal('list'), ordered: z.boolean(), items: z.array(z.string()) }),
  z.object({ type: z.literal('quote'), text: z.string() }),
  z.object({ type: z.literal('thinking'), text: z.string() }),
  z.object({ type: z.literal('tool_call'), name: z.string(), args: z.unknown() }),
  z.object({ type: z.literal('tool_result'), name: z.string(), result: z.unknown() }),
  z.object({ type: z.literal('citation_ref'), citationId: z.string() }),
  z.object({ type: z.literal('image_ref'), mediaId: z.string() }),
  z.object({ type: z.literal('media_ref'), mediaId: z.string() }),
  z.object({ type: z.literal('artifact_ref'), artifactId: z.string() }),
  z.object({ type: z.literal('attachment_ref'), attachmentId: z.string() }),
]);

export const NormalizedMessageSchema = z.object({
  id: z.string(),
  parentId: z.string().optional(),
  branchId: z.string().optional(),
  siblingIndex: z.number().optional(),
  revisionOf: z.string().optional(),
  role: z.enum(['user','assistant','system','tool']),
  authorModel: z.string().optional(),
  createdAt: z.string().optional(),
  blocks: z.array(ContentBlockSchema),
  attachmentIds: z.array(z.string()).optional(),
  artifactIds: z.array(z.string()).optional(),
  citationIds: z.array(z.string()).optional(),
  toolOutputs: z.array(z.unknown()).optional(),
  visibleTaskProgress: z.unknown().optional(),
  rawMeta: z.record(z.unknown()).optional(),
});

export const BranchNodeSchema = z.object({
  id: z.string(),
  parentId: z.string().optional(),
  messageId: z.string(),
  children: z.array(z.string()),
  active: z.boolean().optional(),
});

export const ConversationBranchGraphSchema = z.object({
  rootId: z.string().optional(),
  activeBranchId: z.string().optional(),
  nodes: z.array(BranchNodeSchema),
  edges: z.array(z.object({ from: z.string(), to: z.string() })).optional(),
});

const Sha256Schema = z.string().regex(/^[a-f0-9]{64}$/i, 'Invalid SHA-256 hex digest');
const SemverSchema = z.string().regex(/^\d+\.\d+\.\d+(-[a-zA-Z0-9.-]+)?$/, 'Invalid semantic version');

export function isSafeArchiveRelativePath(p: string): boolean {
  if (typeof p !== 'string' || p.length === 0) return false;
  if (p.includes('\0')) return false;
  if (p.startsWith('/') || p.startsWith('\\')) return false;
  if (/^[a-zA-Z]:/.test(p)) return false;
  const parts = p.split(/[\\/]/);
  if (parts.some((seg) => seg === '..' || seg === '.')) return false;
  return true;
}

export const NormalizedAttachmentSchema = z.object({
  id: z.string(),
  sha256: Sha256Schema.optional(),
  originalFilename: z.string(),
  safeFilename: z.string().refine(isSafeArchiveRelativePath, 'Unsafe archive filename'),
  extension: z.string().optional(),
  mimeType: z.string().optional(),
  sizeBytes: z.number().nonnegative().optional(),
  sourceConversationId: z.string().optional(),
  sourceMessageId: z.string().optional(),
  origin: z.enum(['uploaded','generated']),
  recoveryStatus: RecoveryStatusSchema,
  version: z.number().optional(),
  sourceUrlAllowlisted: z.boolean().optional(),
  blobPath: z.string().optional(),
  rawMeta: z.record(z.unknown()).optional(),
});

export const ArtifactRevisionSchema = z.object({
  revision: z.number(),
  createdAt: z.string().optional(),
  sha256: z.string().optional(),
  content: z.string().optional(),
  rawMeta: z.record(z.unknown()).optional(),
});

export const NormalizedArtifactSchema = z.object({
  id: z.string(),
  title: z.string(),
  kind: z.enum(['react','html','svg','code','document','spreadsheet','presentation','diagram','canvas','other']),
  language: z.string().optional(),
  mimeType: z.string().optional(),
  currentRevision: z.number(),
  revisions: z.array(ArtifactRevisionSchema),
  rawMeta: z.record(z.unknown()).optional(),
});

export const NormalizedMediaSchema = z.object({
  id: z.string(),
  kind: z.enum(['image','audio','video']),
  filename: z.string().optional(),
  mimeType: z.string().optional(),
  sizeBytes: z.number().nonnegative().optional(),
  sha256: z.string().optional(),
  blobPath: z.string().optional(),
  url: z.string().optional(),
  voiceOrigin: z.enum(['platform_native','local_tts','user_mic']).optional(),
  recoveryStatus: RecoveryStatusSchema.optional(),
  rawMeta: z.record(z.unknown()).optional(),
});

export const NormalizedCitationSchema = z.object({
  id: z.string(),
  url: z.string(),
  title: z.string().optional(),
  snippet: z.string().optional(),
  rawMeta: z.record(z.unknown()).optional(),
});

export const NormalizedProjectSchema = z.object({
  id: z.string(),
  platform: z.string(),
  title: z.string(),
  instructions: z.string().optional(),
  fileRefs: z.array(z.string()).optional(),
  rawMeta: z.record(z.unknown()).optional(),
});

export const SourceDescriptorSchema = z.object({
  id: z.string(),
  platform: z.string(),
  surface: z.string().optional(),
  origin: z.string().optional(),
  extractionMode: z.string().optional(),
  rawMeta: z.record(z.unknown()).optional(),
});

export const AccountScopeSchema = z.object({
  hash: z.string(),
  rawMeta: z.record(z.unknown()).optional(),
});

export const ExtractionReportSchema = z.object({
  completeness: CompletenessStatusSchema,
  warnings: z.array(z.string()).optional(),
  totals: z.record(z.unknown()).optional(),
  rawMeta: z.record(z.unknown()).optional(),
});

export const NormalizedConversationSchema = z.object({
  id: z.string(),
  platform: z.string(),
  title: z.string().optional(),
  sourceUrl: z.string().optional(),
  projectId: z.string().optional(),
  sourceId: z.string().optional(),
  accountScope: z.string().optional(),
  createdAt: z.string().optional(),
  updatedAt: z.string().optional(),
  messages: z.array(NormalizedMessageSchema),
  branchGraph: ConversationBranchGraphSchema.optional(),
  attachmentIds: z.array(z.string()).optional(),
  artifactIds: z.array(z.string()).optional(),
  citationIds: z.array(z.string()).optional(),
  mediaIds: z.array(z.string()).optional(),
  attachments: z.array(NormalizedAttachmentSchema).optional(),
  artifacts: z.array(NormalizedArtifactSchema).optional(),
  citations: z.array(NormalizedCitationSchema).optional(),
  media: z.array(NormalizedMediaSchema).optional(),
  extractionReport: ExtractionReportSchema.optional(),
  rawMeta: z.record(z.unknown()).optional(),
});

export const ArchiveManifestSchema = z.object({
  schemaVersion: SemverSchema,
  exporterVersion: z.string().optional(),
  createdAt: z.string(),
  stats: z.record(z.unknown()).optional(),
  platforms: z.array(z.string()).optional(),
  rawMeta: z.record(z.unknown()).optional(),
});

export const ExtractionJobSchema = z.object({
  id: z.string(),
  platform: z.string(),
  mode: z.enum(['current', 'selected', 'project', 'bulk', 'incremental']).optional(),
  status: z.enum(['pending','running','paused','done','failed','cancelled']),
  startedAt: z.string().optional(),
  finishedAt: z.string().optional(),
  progress: z.object({
    conversationsDiscovered: z.number().nonnegative(),
    conversationsCompleted: z.number().nonnegative(),
    messagesExtracted: z.number().nonnegative(),
    filesDownloaded: z.number().nonnegative(),
    failedFiles: z.number().nonnegative(),
    retryAttempts: z.number().nonnegative(),
    warnings: z.array(z.string()),
    partialExport: z.boolean(),
  }).optional(),
  rawMeta: z.record(z.unknown()).optional(),
});

export const SyncCheckpointSchema = z.object({
  id: z.string(),
  cursor: z.string().optional(),
  updatedAt: z.string().optional(),
  rawMeta: z.record(z.unknown()).optional(),
});

export const AdapterDiagnosticReportSchema = z.object({
  platform: z.string(),
  ok: z.boolean(),
  message: z.string().optional(),
  details: z.record(z.unknown()).optional(),
  rawMeta: z.record(z.unknown()).optional(),
});

export function validateConversation(input: unknown): NormalizedConversation {
  return NormalizedConversationSchema.parse(input) as NormalizedConversation;
}

export function validateArchiveManifest(input: unknown): ArchiveManifest {
  return ArchiveManifestSchema.parse(input) as ArchiveManifest;
}
