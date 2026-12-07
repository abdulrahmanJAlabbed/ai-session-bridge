export type RecoveryStatus =
  | 'original_recovered'
  | 'reconstructed_from_text'
  | 'visual_capture_only'
  | 'metadata_only'
  | 'file_unavailable'
  | 'access_denied'
  | 'download_failed';

export type CompletenessStatus = 'complete' | 'partial' | 'unverified';

export type ContentBlockType =
  | 'text' | 'markdown' | 'code' | 'table' | 'math' | 'heading' | 'list' | 'quote'
  | 'thinking' | 'tool_call' | 'tool_result' | 'citation_ref' | 'image_ref'
  | 'media_ref' | 'artifact_ref' | 'attachment_ref';

export interface TextBlock { type: 'text'; text: string; }
export interface MarkdownBlock { type: 'markdown'; markdown: string; }
export interface CodeBlock { type: 'code'; language?: string; code: string; }
export interface TableBlock { type: 'table'; headers: string[]; rows: string[][]; }
export interface MathBlock { type: 'math'; latex: string; display?: boolean; }
export interface HeadingBlock { type: 'heading'; level: number; text: string; }
export interface ListBlock { type: 'list'; ordered: boolean; items: string[]; }
export interface QuoteBlock { type: 'quote'; text: string; }
export interface ThinkingBlock { type: 'thinking'; text: string; }
export interface ToolCallBlock { type: 'tool_call'; name: string; args: unknown; }
export interface ToolResultBlock { type: 'tool_result'; name: string; result: unknown; }
export interface CitationRefBlock { type: 'citation_ref'; citationId: string; }
export interface ImageRefBlock { type: 'image_ref'; mediaId: string; }
export interface MediaRefBlock { type: 'media_ref'; mediaId: string; }
export interface ArtifactRefBlock { type: 'artifact_ref'; artifactId: string; }
export interface AttachmentRefBlock { type: 'attachment_ref'; attachmentId: string; }

export type ContentBlock =
  | TextBlock | MarkdownBlock | CodeBlock | TableBlock | MathBlock | HeadingBlock
  | ListBlock | QuoteBlock | ThinkingBlock | ToolCallBlock | ToolResultBlock
  | CitationRefBlock | ImageRefBlock | MediaRefBlock | ArtifactRefBlock | AttachmentRefBlock;

export interface NormalizedMessage {
  id: string;
  parentId?: string;
  branchId?: string;
  siblingIndex?: number;
  revisionOf?: string;
  role: 'user' | 'assistant' | 'system' | 'tool';
  authorModel?: string;
  createdAt?: string;
  blocks: ContentBlock[];
  attachmentIds?: string[];
  artifactIds?: string[];
  citationIds?: string[];
  toolOutputs?: unknown[];
  visibleTaskProgress?: unknown;
  rawMeta?: Record<string, unknown>;
}

export interface BranchNode {
  id: string;
  parentId?: string;
  messageId: string;
  children: string[];
  active?: boolean;
}

export interface ConversationBranchGraph {
  rootId?: string;
  activeBranchId?: string;
  nodes: BranchNode[];
  edges?: { from: string; to: string }[];
}

export interface NormalizedAttachment {
  id: string;
  sha256?: string;
  originalFilename: string;
  safeFilename: string;
  extension?: string;
  mimeType?: string;
  sizeBytes?: number;
  sourceConversationId?: string;
  sourceMessageId?: string;
  origin: 'uploaded' | 'generated';
  recoveryStatus: RecoveryStatus;
  version?: number;
  sourceUrlAllowlisted?: boolean;
  blobPath?: string;
  rawMeta?: Record<string, unknown>;
}

export interface ArtifactRevision {
  revision: number;
  createdAt?: string;
  sha256?: string;
  content?: string;
  rawMeta?: Record<string, unknown>;
}

export interface NormalizedArtifact {
  id: string;
  title: string;
  kind: 'react' | 'html' | 'svg' | 'code' | 'document' | 'spreadsheet' | 'presentation' | 'diagram' | 'canvas' | 'other';
  language?: string;
  mimeType?: string;
  currentRevision: number;
  revisions: ArtifactRevision[];
  rawMeta?: Record<string, unknown>;
}

export interface NormalizedMedia {
  id: string;
  kind: 'image' | 'audio' | 'video';
  filename?: string;
  mimeType?: string;
  sizeBytes?: number;
  sha256?: string;
  blobPath?: string;
  url?: string;
  voiceOrigin?: 'platform_native' | 'local_tts' | 'user_mic';
  recoveryStatus?: RecoveryStatus;
  rawMeta?: Record<string, unknown>;
}

export interface NormalizedCitation {
  id: string;
  url: string;
  title?: string;
  snippet?: string;
  rawMeta?: Record<string, unknown>;
}

export interface NormalizedProject {
  id: string;
  platform: string;
  title: string;
  instructions?: string;
  fileRefs?: string[];
  rawMeta?: Record<string, unknown>;
}

export interface NormalizedConversation {
  id: string;
  platform: string;
  title?: string;
  sourceUrl?: string;
  projectId?: string;
  sourceId?: string;
  accountScope?: string;
  createdAt?: string;
  updatedAt?: string;
  messages: NormalizedMessage[];
  branchGraph?: ConversationBranchGraph;
  attachmentIds?: string[];
  artifactIds?: string[];
  citationIds?: string[];
  mediaIds?: string[];
  attachments?: NormalizedAttachment[];
  artifacts?: NormalizedArtifact[];
  citations?: NormalizedCitation[];
  media?: NormalizedMedia[];
  extractionReport?: ExtractionReport;
  rawMeta?: Record<string, unknown>;
}

export interface SourceDescriptor {
  id: string;
  platform: string;
  surface?: string;
  origin?: string;
  extractionMode?: string;
  rawMeta?: Record<string, unknown>;
}

export interface AccountScope {
  hash: string;
  rawMeta?: Record<string, unknown>;
}

export interface ArchiveManifest {
  schemaVersion: string;
  exporterVersion?: string;
  createdAt: string;
  stats?: Record<string, unknown>;
  platforms?: string[];
  rawMeta?: Record<string, unknown>;
}

export interface ExtractionJob {
  id: string;
  platform: string;
  mode?: 'current' | 'selected' | 'project' | 'bulk' | 'incremental';
  status: 'pending' | 'running' | 'paused' | 'done' | 'failed' | 'cancelled';
  startedAt?: string;
  finishedAt?: string;
  progress?: {
    conversationsDiscovered: number;
    conversationsCompleted: number;
    messagesExtracted: number;
    filesDownloaded: number;
    failedFiles: number;
    retryAttempts: number;
    warnings: string[];
    partialExport: boolean;
  };
  rawMeta?: Record<string, unknown>;
}

export interface SyncCheckpoint {
  id: string;
  cursor?: string;
  updatedAt?: string;
  rawMeta?: Record<string, unknown>;
}

export interface ExtractionReport {
  completeness: CompletenessStatus;
  warnings?: string[];
  totals?: Record<string, unknown>;
  rawMeta?: Record<string, unknown>;
}

export interface AdapterDiagnosticReport {
  platform: string;
  ok: boolean;
  message?: string;
  details?: Record<string, unknown>;
  rawMeta?: Record<string, unknown>;
}
