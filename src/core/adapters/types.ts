import type { PlatformId } from '@/core/capabilities/registry';
import type {
  AdapterDiagnosticReport,
  NormalizedArtifact,
  NormalizedAttachment,
  NormalizedConversation,
  NormalizedProject,
} from '@/core/schema';

export interface DiscoveredConversationSummary {
  id: string;
  platform: PlatformId;
  title: string;
  url: string;
  projectId?: string;
  updatedAt?: string;
  pinned?: boolean;
  archived?: boolean;
}

export interface ConversationMetadata {
  id: string;
  platform: PlatformId;
  surface: string;
  title: string;
  url: string;
  projectId?: string;
  modelName?: string;
}

export interface ExtractionContext {
  doc: Document;
  url: string;
  signal?: AbortSignal;
  stepDelayMs?: number;
  onProgress?: (state: { collected: number; iteration: number; scrollTop: number }) => void;
}

export interface InteractionSelectors {
  composer: string[];
  submitButton: string[];
  fileInput: string[];
  stopButton: string[];
  modelPicker?: string[];
  errorBanner?: string[];
}

export interface PlatformAdapter {
  readonly id: PlatformId;
  readonly name: string;
  readonly version: string;

  /** Returns true if this adapter handles the given URL/document. */
  detectPlatform(url: string, doc?: Document): boolean;

  /** Identifies the active product surface (e.g., 'chat', 'projects', 'canvas', 'artifacts'). */
  detectSurface(url: string, doc: Document): string;

  /** Discovers accessible conversations listed in the visible sidebar/history. */
  discoverConversations(doc: Document, url: string): DiscoveredConversationSummary[];

  /** Discovers accessible projects/spaces/gems metadata visible on the page. */
  discoverProjects(doc: Document, url: string): NormalizedProject[];

  /** Extracts lightweight metadata for the currently open conversation. */
  inspectMetadata(doc: Document, url: string): ConversationMetadata;

  /** Full conversation extraction (handling virtualization, branches, edits, citations & media). */
  extractConversation(ctx: ExtractionContext): Promise<NormalizedConversation>;

  /** Extracts visible platform artifacts (Canvas, Claude Artifacts, generated apps/docs). */
  extractArtifacts(doc: Document, conversationId: string): NormalizedArtifact[];

  /** Collects visible attachments from the DOM (never fabricating missing binaries). */
  collectAttachments(doc: Document, conversationId: string): NormalizedAttachment[];

  /** Selector chains for user-authorized interaction state machine (Phase 5). */
  getInteractionSelectors(): InteractionSelectors;

  /** Inspects DOM health to detect upstream platform UI drift cleanly (Section 22). */
  runDiagnostics(doc: Document, url: string): AdapterDiagnosticReport;
}

export class AdapterRegistry {
  private readonly adapters = new Map<PlatformId, PlatformAdapter>();

  register(adapter: PlatformAdapter): void {
    this.adapters.set(adapter.id, adapter);
  }

  get(id: PlatformId): PlatformAdapter | undefined {
    return this.adapters.get(id);
  }

  list(): PlatformAdapter[] {
    return Array.from(this.adapters.values());
  }

  resolveForUrl(url: string, doc?: Document): PlatformAdapter | undefined {
    for (const adapter of this.adapters.values()) {
      if (adapter.id !== 'generic' && adapter.detectPlatform(url, doc)) {
        return adapter;
      }
    }
    return this.adapters.get('generic');
  }
}
