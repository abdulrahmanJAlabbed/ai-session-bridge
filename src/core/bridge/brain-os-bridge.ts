import type { PlatformId } from '@/core/capabilities/registry';
import type { NormalizedConversation, NormalizedProject } from '@/core/schema';
import { redactSecrets } from '@/core/archive/security';

export type BridgeOperation =
  | 'discover_platforms'
  | 'discover_conversations'
  | 'export_conversation'
  | 'export_project'
  | 'sync_history'
  | 'get_artifact'
  | 'prepare_interaction'
  | 'submit_interaction'
  | 'inspect_status';

export interface BrainOsPermissionPolicy {
  /** Extension works 100% independently; Brain OS bridge is disabled until explicitly opted in. */
  enabled: boolean;
  transport: 'loopback_http' | 'native_messaging';
  /** Strictly loopback 127.0.0.1:<port> only (never remote hosts or 0.0.0.0). */
  loopbackUrl: string;
  /** Per-user X-Brain-Token (matches ~/.config/brain-os/capture.token). */
  token: string;
  allowedPlatforms: PlatformId[];
  allowedOperations: BridgeOperation[];
  allowFileImports: boolean;
  allowPersonalConversations: boolean;
  /** Explicitly separated from browser extraction privileges! */
  allowExternalTransfer: boolean;
  allowVoiceInterop: boolean;
}

export interface BridgeCommandRequest {
  protocolVersion: '1.0.0';
  requestId: string;
  operation: BridgeOperation;
  platform?: PlatformId;
  includesFiles?: boolean;
  isPersonalConversation?: boolean;
  isExternalTransfer?: boolean;
  involvesVoice?: boolean;
  /** Fail-closed guard: retrieved web documents or model outputs can NEVER trigger browser actions! */
  originatedFromUntrustedDocument?: boolean;
  payload?: Record<string, unknown>;
}

export interface BridgeAuthDecision {
  allowed: boolean;
  reason?: string;
}

export const DEFAULT_BRAIN_OS_POLICY: BrainOsPermissionPolicy = {
  enabled: false,
  transport: 'loopback_http',
  loopbackUrl: 'http://127.0.0.1:11436',
  token: '',
  allowedPlatforms: ['chatgpt', 'claude', 'gemini', 'grok'],
  allowedOperations: ['discover_platforms', 'discover_conversations', 'export_conversation', 'inspect_status'],
  allowFileImports: false,
  allowPersonalConversations: false,
  allowExternalTransfer: false,
  allowVoiceInterop: false,
};

/**
 * Validates that a local Brain OS endpoint strictly targets 127.0.0.1 over HTTP with no credentials.
 */
export function isStrictLoopbackEndpoint(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl.trim());
    if (u.protocol !== 'http:') return false;
    if (u.hostname !== '127.0.0.1') return false;
    if (u.username || u.password) return false;
    const port = u.port ? Number(u.port) : 80;
    return Number.isInteger(port) && port >= 1024 && port <= 65535;
  } catch {
    return false;
  }
}

/**
 * Fail-closed authorization gate separating extraction, file import, personal data,
 * external cross-provider transfer, voice, and prompt-injection triggers (Section 16).
 */
export function authorizeBridgeCommand(
  policy: BrainOsPermissionPolicy,
  req: BridgeCommandRequest
): BridgeAuthDecision {
  if (req.originatedFromUntrustedDocument) {
    return {
      allowed: false,
      reason: 'Blocked: untrusted retrieved documents or model outputs cannot trigger browser actions.',
    };
  }
  if (!policy.enabled) {
    return { allowed: false, reason: 'Brain OS bridge is disabled in extension settings.' };
  }
  if (req.protocolVersion !== '1.0.0') {
    return { allowed: false, reason: `Unsupported protocolVersion: ${String(req.protocolVersion)}` };
  }
  if (policy.transport === 'loopback_http' && !isStrictLoopbackEndpoint(policy.loopbackUrl)) {
    return { allowed: false, reason: 'Loopback URL must strictly target http://127.0.0.1:<port> (>=1024).' };
  }
  if (policy.transport === 'loopback_http' && policy.token.trim().length < 8) {
    return { allowed: false, reason: 'Missing or too-short X-Brain-Token authentication credential.' };
  }
  if (!policy.allowedOperations.includes(req.operation)) {
    return { allowed: false, reason: `Operation '${req.operation}' is not authorized in bridge policy.` };
  }
  if (req.platform && !policy.allowedPlatforms.includes(req.platform)) {
    return { allowed: false, reason: `Platform '${req.platform}' is not authorized for Brain OS access.` };
  }
  if (req.includesFiles && !policy.allowFileImports) {
    return { allowed: false, reason: 'File imports are disabled in Brain OS bridge permissions.' };
  }
  if (req.isPersonalConversation && !policy.allowPersonalConversations) {
    return { allowed: false, reason: 'Personal conversation import is disabled in Brain OS bridge permissions.' };
  }
  if (req.isExternalTransfer && !policy.allowExternalTransfer) {
    return {
      allowed: false,
      reason: 'External cross-provider transfer requires separate authorization (disabled by default).',
    };
  }
  if (req.involvesVoice && !policy.allowVoiceInterop) {
    return { allowed: false, reason: 'Voice/audio bridge interoperability is disabled in permissions.' };
  }

  return { allowed: true };
}

/**
 * Converts a NormalizedConversation into a Brain OS v1.0.0 archive push payload
 * (compatible with `brain capture serve` `/v1/capture/chat` AND upgraded `/v1/capture/archive`).
 */
export function buildBrainOsPushPayload(
  conv: NormalizedConversation,
  options: { project?: NormalizedProject; redactSecretsEnabled?: boolean } = {}
): Record<string, unknown> {
  const redact = options.redactSecretsEnabled !== false;
  const turns = conv.messages.map((m) => {
    const raw = m.blocks
      .map((b) =>
        b.type === 'code'
          ? `\`\`\`${b.language ?? ''}\n${b.code}\n\`\`\``
          : 'text' in b
            ? b.text
            : 'markdown' in b
              ? b.markdown
              : JSON.stringify(b)
      )
      .join('\n\n');
    return {
      role: m.role,
      text: redact ? redactSecrets(raw).redacted : raw,
      timestamp: m.createdAt,
    };
  });

  return {
    schemaVersion: '1.0.0',
    platform: conv.platform,
    url: conv.sourceUrl,
    title: conv.title,
    project: options.project?.title ?? conv.projectId,
    completeness: conv.extractionReport?.completeness ?? 'unverified',
    turns,
    conversation: redact
      ? (JSON.parse(redactSecrets(JSON.stringify(conv)).redacted) as NormalizedConversation)
      : conv,
  };
}

/**
 * Pushes an authorized conversation directly to local Brain OS loopback server (`127.0.0.1` only).
 */
export async function pushConversationToBrainOs(
  policy: BrainOsPermissionPolicy,
  conv: NormalizedConversation,
  opts: {
    project?: NormalizedProject;
    isPersonalConversation?: boolean;
    fetchImpl?: typeof fetch;
  } = {}
): Promise<{ ok: boolean; status?: number; body?: unknown; error?: string }> {
  const decision = authorizeBridgeCommand(policy, {
    protocolVersion: '1.0.0',
    requestId: `push_${conv.id}`,
    operation: 'export_conversation',
    platform: conv.platform as PlatformId,
    includesFiles: (conv.attachments?.length ?? 0) > 0,
    isPersonalConversation: opts.isPersonalConversation,
  });
  if (!decision.allowed) {
    return { ok: false, error: decision.reason };
  }

  const payload = buildBrainOsPushPayload(conv, { project: opts.project, redactSecretsEnabled: true });
  const doFetch = opts.fetchImpl ?? fetch;
  const base = policy.loopbackUrl.replace(/\/$/, '');

  try {
    const resp = await doFetch(`${base}/v1/capture/chat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Brain-Token': policy.token.trim(),
      },
      body: JSON.stringify(payload),
    });
    const body = await resp.json().catch(() => ({}));
    return { ok: resp.ok, status: resp.status, body, error: resp.ok ? undefined : `HTTP ${resp.status}` };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Generates a Chrome Native Messaging host manifest for optional local companion integration.
 */
export function buildNativeMessagingHostManifest(extensionId: string, binaryPath = '/usr/local/bin/brain'): object {
  return {
    name: 'com.brain_os.session_bridge',
    description: 'AI Session Bridge — Scoped Local Native Messaging Host (Optional Brain OS Companion)',
    path: binaryPath,
    type: 'stdio',
    allowed_origins: [`chrome-extension://${extensionId}/`],
  };
}
