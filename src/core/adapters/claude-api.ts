/**
 * Same-origin authenticated Claude.ai API extraction helper (Tier 1 API-first,
 * with automatic fallback to Tier 2 DOM extraction in ClaudeAdapter).
 *
 * Techniques adapted from MIT-licensed `claude-exporter` (workspace file reconstruction
 * from Write/Edit/create_file/str_replace tool calls, active-branch tree reconstruction,
 * artifact display_content parsing, and paginated Claude Chats / Projects / Code / Design
 * same-origin endpoints using `credentials: 'include'`).
 *
 * Security invariants:
 * - Strictly same-origin on `claude.ai` (never sends credentials to third-party hosts).
 * - Zero hardcoded account/project UUIDs; every ID is discovered dynamically at runtime.
 * - Strict per-file and per-conversation byte ceilings to prevent browser tab OOM.
 */

import type { DiscoveredConversationSummary } from '@/core/adapters/types';
import { sanitizeSafeFilename } from '@/core/extraction/dom-parser';
import type {
  BranchNode,
  ContentBlock,
  NormalizedArtifact,
  NormalizedAttachment,
  NormalizedConversation,
  NormalizedMedia,
  NormalizedMessage,
  NormalizedProject,
} from '@/core/schema';
import { validateConversation } from '@/core/schema';

export interface ApiCapturedBlob {
  mediaId?: string;
  attachmentId?: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  base64: string;
  recoveryStatus: 'original_recovered' | 'visual_capture_only';
}

export interface ClaudeApiExtractResult {
  conversation: NormalizedConversation;
  capturedBlobs: ApiCapturedBlob[];
}

export interface ClaudeApiDiscoveryResult {
  orgId: string;
  conversations: DiscoveredConversationSummary[];
  projects: NormalizedProject[];
  counts: { chats: number; projects: number; codeSessions: number; designProjects: number };
}

const MAX_API_FILE_BYTES = 6 * 1024 * 1024;
const MAX_API_CONV_BYTES = 24 * 1024 * 1024;

function toArray(d: unknown): Array<Record<string, unknown>> {
  if (Array.isArray(d)) return d as Array<Record<string, unknown>>;
  if (d && typeof d === 'object') {
    const obj = d as Record<string, unknown>;
    for (const key of ['data', 'items', 'results', 'conversations', 'projects', 'docs', 'files', 'events', 'sessions']) {
      if (Array.isArray(obj[key])) return obj[key] as Array<Record<string, unknown>>;
    }
  }
  return [];
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function claudeHeaders(orgId?: string): Record<string, string> {
  return {
    Accept: 'application/json',
    'anthropic-version': '2023-06-01',
    'anthropic-client-platform': 'web_claude_ai',
    ...(orgId ? { 'x-organization-uuid': orgId } : {}),
  };
}

async function claudeApiJson(path: string, orgId?: string, signal?: AbortSignal): Promise<unknown | null> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 25_000);
    const onAbort = () => controller.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      const resp = await fetch(path, {
        credentials: 'include',
        headers: claudeHeaders(orgId),
        signal: controller.signal,
      });
      if (!resp.ok) return null;
      return await resp.json();
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  } catch {
    return null;
  }
}

async function claudeApiBytes(
  path: string,
  signal?: AbortSignal
): Promise<{ bytes: Uint8Array; mimeType: string; contentDisposition?: string } | null> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30_000);
    const onAbort = () => controller.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      const resp = await fetch(path, { credentials: 'include', signal: controller.signal });
      if (!resp.ok) return null;
      const cl = Number(resp.headers.get('content-length') || '0');
      if (cl > MAX_API_FILE_BYTES) return null;
      const bytes = new Uint8Array(await resp.arrayBuffer());
      if (bytes.byteLength === 0 || bytes.byteLength > MAX_API_FILE_BYTES) return null;
      const mimeType = (resp.headers.get('content-type') || 'application/octet-stream').split(';')[0]!.trim();
      return {
        bytes,
        mimeType,
        contentDisposition: resp.headers.get('content-disposition') || undefined,
      };
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  } catch {
    return null;
  }
}

export async function fetchClaudeOrgId(signal?: AbortSignal): Promise<string | null> {
  const raw = await claudeApiJson('/api/organizations', undefined, signal);
  const orgs = toArray(raw);
  const chatOrg = orgs.find((o) => Array.isArray(o.capabilities) && (o.capabilities as string[]).includes('chat'));
  const picked = chatOrg ?? orgs[0];
  const uuid = picked?.uuid;
  return typeof uuid === 'string' && uuid.length >= 8 ? uuid : null;
}

/**
 * Reconstructs active branch from Claude's `chat_messages` parent-pointer tree
 * (falls back cleanly to chronological order when leaf pointer is absent).
 */
export function resolveClaudeActiveBranch(raw: Record<string, unknown>): Array<Record<string, unknown>> {
  const all = Array.isArray(raw.chat_messages) ? (raw.chat_messages as Array<Record<string, unknown>>) : [];
  if (all.length === 0) return [];
  const leaf = typeof raw.current_leaf_message_uuid === 'string' ? raw.current_leaf_message_uuid : '';
  if (!leaf) return all;

  const byId = new Map<string, Record<string, unknown>>();
  for (const m of all) {
    if (typeof m.uuid === 'string') byId.set(m.uuid, m);
  }
  if (!byId.has(leaf)) return all;

  const branch: Array<Record<string, unknown>> = [];
  const visited = new Set<string>();
  let cur: string | undefined = leaf;
  while (cur && byId.has(cur) && !visited.has(cur)) {
    visited.add(cur);
    const msg: Record<string, unknown> = byId.get(cur)!;
    branch.unshift(msg);
    cur = typeof msg.parent_message_uuid === 'string' ? msg.parent_message_uuid : undefined;
  }
  return branch.length > 0 ? branch : all;
}

/**
 * Replays Claude Code / skills-runner `Write`, `create_file`, `Edit`, and `str_replace`
 * tool invocations across a conversation to reconstruct complete source files.
 */
export function reconstructClaudeWorkspaceFiles(
  messages: Array<Record<string, unknown>>
): Map<string, string> {
  const files = new Map<string, string>();
  const norm = (p: string) =>
    p
      .replace(/^\/home\/claude\//, '')
      .replace(/^\/mnt\/user-data\/(outputs|uploads)\//, '$1/')
      .replace(/^\/+/, '');

  for (const m of messages) {
    const blocks = Array.isArray(m.content) ? (m.content as Array<Record<string, unknown>>) : [];
    for (const c of blocks) {
      if (c.type !== 'tool_use' || !c.input || typeof c.input !== 'object') continue;
      const inp = c.input as Record<string, unknown>;
      const rawPath = (typeof inp.file_path === 'string' && inp.file_path) || (typeof inp.path === 'string' && inp.path) || '';
      if (!rawPath) continue;
      const key = norm(rawPath);
      const name = String(c.name || '');
      if (name === 'Write' || name === 'create_file') {
        const text =
          typeof inp.content === 'string'
            ? inp.content
            : typeof inp.file_text === 'string'
              ? inp.file_text
              : '';
        files.set(key, text);
      } else if ((name === 'Edit' || name === 'str_replace') && files.has(key)) {
        const oldStr =
          typeof inp.old_string === 'string'
            ? inp.old_string
            : typeof inp.old_str === 'string'
              ? inp.old_str
              : null;
        const newStr =
          typeof inp.new_string === 'string'
            ? inp.new_string
            : typeof inp.new_str === 'string'
              ? inp.new_str
              : '';
        if (oldStr !== null) {
          const cur = files.get(key)!;
          files.set(key, inp.replace_all ? cur.split(oldStr).join(newStr) : cur.replace(oldStr, () => newStr));
        }
      }
    }
  }
  return files;
}

function inferArtifactKind(language?: string, content = ''): NormalizedArtifact['kind'] {
  const lang = (language || '').toLowerCase();
  if (lang === 'tsx' || lang === 'jsx' || content.includes('export default function')) return 'react';
  if (lang === 'svg' || content.trimStart().startsWith('<svg')) return 'svg';
  if (lang === 'html' || content.trimStart().startsWith('<!doctype html')) return 'html';
  if (lang === 'mermaid') return 'diagram';
  if (lang === 'csv') return 'spreadsheet';
  if (lang && lang !== 'markdown' && lang !== 'md' && lang !== 'text' && lang !== 'txt') return 'code';
  return 'document';
}

function extractLegacyAntArtifacts(text: string): Array<{ title: string; language?: string; content: string }> {
  const out: Array<{ title: string; language?: string; content: string }> = [];
  const re = /<antArtifact([^>]*)>([\s\S]*?)<\/antArtifact>/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    const attrs = match[1] || '';
    const body = (match[2] || '').trim();
    if (!body) continue;
    const title = attrs.match(/title="([^"]+)"/i)?.[1] || `Artifact ${out.length + 1}`;
    const lang = attrs.match(/language="([^"]+)"/i)?.[1] || attrs.match(/type="([^"]+)"/i)?.[1];
    out.push({ title, language: lang, content: body });
  }
  return out;
}

/**
 * Pure converter from Claude's `/api/organizations/<org>/chat_conversations/<uuid>?tree=True&...`
 * JSON response into a strictly validated `NormalizedConversation` (unit-testable offline!).
 */
export function convertClaudeApiConversation(
  raw: Record<string, unknown>,
  sourceUrl?: string
): {
  conversation: NormalizedConversation;
  fileRefs: Array<{ uuid: string; name: string; path?: string; urls: string[] }>;
} {
  const convId = String(raw.uuid || raw.id || 'current');
  const title = typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : 'Claude Conversation';
  const projectId = typeof raw.project_uuid === 'string' ? raw.project_uuid : undefined;
  const createdAt = typeof raw.created_at === 'string' ? raw.created_at : undefined;
  const updatedAt = typeof raw.updated_at === 'string' ? raw.updated_at : undefined;
  const model = typeof raw.model === 'string' ? raw.model : undefined;

  const allRawMsgs = Array.isArray(raw.chat_messages) ? (raw.chat_messages as Array<Record<string, unknown>>) : [];
  const activeBranch = resolveClaudeActiveBranch(raw);

  const messages: NormalizedMessage[] = [];
  const artifacts: NormalizedArtifact[] = [];
  const attachments: NormalizedAttachment[] = [];
  const seenArtKeys = new Set<string>();
  const fileRefMap = new Map<string, { uuid: string; name: string; path?: string; urls: string[] }>();

  const pushArtifact = (artTitle: string, content: string, language?: string) => {
    const trimmed = content.trim();
    if (!trimmed) return;
    const dedupeKey = `${artTitle}::${trimmed.slice(0, 120)}`;
    if (seenArtKeys.has(dedupeKey)) return;
    seenArtKeys.add(dedupeKey);
    artifacts.push({
      id: `claude_api_art_${artifacts.length + 1}`,
      title: artTitle,
      kind: inferArtifactKind(language, trimmed),
      language,
      currentRevision: 1,
      revisions: [{ revision: 1, content: trimmed }],
    });
  };

  // Collect file_uuid / file_deliveries anywhere inside the message payloads
  const walkFiles = (o: unknown) => {
    if (!o || typeof o !== 'object') return;
    if (Array.isArray(o)) {
      o.forEach(walkFiles);
      return;
    }
    const obj = o as Record<string, unknown>;
    if (typeof obj.file_uuid === 'string' && (typeof obj.file_name === 'string' || typeof obj.name === 'string')) {
      const name = String(obj.file_name || obj.name);
      const urls = [obj.preview_url, obj.file_url].filter((u): u is string => typeof u === 'string' && u.length > 0);
      fileRefMap.set(obj.file_uuid, { uuid: obj.file_uuid, name: sanitizeSafeFilename(name, obj.file_uuid), urls });
    }
    if (Array.isArray(obj.file_deliveries)) {
      for (const f of obj.file_deliveries as Array<Record<string, unknown>>) {
        if (typeof f.file_uuid === 'string') {
          const p = typeof f.path === 'string' ? f.path : f.file_uuid;
          const baseName = p.split('/').pop() || f.file_uuid;
          fileRefMap.set(f.file_uuid, {
            uuid: f.file_uuid,
            path: typeof f.path === 'string' ? f.path : undefined,
            name: sanitizeSafeFilename(baseName, f.file_uuid),
            urls: [],
          });
        }
      }
    }
    Object.values(obj).forEach(walkFiles);
  };
  walkFiles(raw);

  for (let i = 0; i < activeBranch.length; i += 1) {
    const m = activeBranch[i]!;
    const msgId = String(m.uuid || `claude_m_${i}`);
    const sender = String(m.sender || m.role || 'assistant').toLowerCase();
    const role: NormalizedMessage['role'] = sender === 'human' || sender === 'user' ? 'user' : 'assistant';
    const blocks: ContentBlock[] = [];
    const msgAttIds: string[] = [];

    if (Array.isArray(m.content)) {
      for (const c of m.content as Array<Record<string, unknown>>) {
        const ctype = String(c.type || '');
        if (ctype === 'thinking') {
          const sums = Array.isArray(c.summaries)
            ? (c.summaries as Array<Record<string, unknown>>)
                .map((s) => String(s.summary || ''))
                .filter(Boolean)
                .join('\n')
            : '';
          const thought = [typeof c.thinking === 'string' ? c.thinking : '', sums].filter(Boolean).join('\n\n');
          if (thought.trim()) blocks.push({ type: 'thinking', text: thought.trim() });
        } else if (ctype === 'text' && typeof c.text === 'string') {
          for (const legacy of extractLegacyAntArtifacts(c.text)) {
            pushArtifact(legacy.title, legacy.content, legacy.language);
          }
          const cleanText = c.text.replace(/<antArtifact[^>]*>[\s\S]*?<\/antArtifact>/gi, '').trim();
          if (cleanText) blocks.push({ type: 'markdown', markdown: cleanText });
        } else if (ctype === 'tool_use') {
          const tName = String(c.name || '');
          const dc = c.display_content && typeof c.display_content === 'object'
            ? (c.display_content as Record<string, unknown>)
            : null;
          if ((tName === 'artifacts' || tName === 'create_file') && dc) {
            if (dc.type === 'code_block' && typeof dc.code === 'string') {
              const fn = String(dc.filename || 'artifact');
              const lang = typeof dc.language === 'string' ? dc.language : fn.split('.').pop();
              pushArtifact(fn.split('/').pop() || fn, dc.code, lang);
            } else if (dc.type === 'json_block' && typeof dc.json_block === 'string') {
              try {
                const parsed = JSON.parse(dc.json_block) as Record<string, unknown>;
                if (typeof parsed.filename === 'string' && typeof parsed.code === 'string') {
                  pushArtifact(
                    parsed.filename.split('/').pop() || parsed.filename,
                    parsed.code,
                    typeof parsed.language === 'string' ? parsed.language : undefined
                  );
                }
              } catch {
                /* ignore malformed display json */
              }
            }
          }
          // Capture artifacts passed directly in tool_use.input (`artifacts` tool)
          if (tName === 'artifacts' && c.input && typeof c.input === 'object') {
            const inp = c.input as Record<string, unknown>;
            if (typeof inp.content === 'string' && inp.content.trim()) {
              pushArtifact(
                String(inp.title || inp.id || 'Artifact'),
                inp.content,
                typeof inp.language === 'string' ? inp.language : undefined
              );
            }
          }
          blocks.push({ type: 'tool_call', name: tName || 'tool', args: c.input ?? {} });
        } else if (ctype === 'tool_result') {
          blocks.push({ type: 'tool_result', name: String(c.name || 'tool'), result: c.content ?? '' });
        }
      }
    } else if (typeof m.text === 'string' && m.text.trim()) {
      for (const legacy of extractLegacyAntArtifacts(m.text)) {
        pushArtifact(legacy.title, legacy.content, legacy.language);
      }
      const clean = m.text.replace(/<antArtifact[^>]*>[\s\S]*?<\/antArtifact>/gi, '').trim();
      if (clean) blocks.push({ type: 'markdown', markdown: clean });
    }

    // Uploaded/pasted text attachments (`extracted_content` embedded in API JSON!)
    if (Array.isArray(m.attachments)) {
      for (const att of m.attachments as Array<Record<string, unknown>>) {
        const rawName = typeof att.file_name === 'string' && att.file_name ? att.file_name : `pasted_${attachments.length + 1}.txt`;
        const extracted = typeof att.extracted_content === 'string' ? att.extracted_content : '';
        const attId = `claude_api_att_${attachments.length + 1}`;
        attachments.push({
          id: attId,
          originalFilename: rawName,
          safeFilename: sanitizeSafeFilename(rawName, attId),
          mimeType: typeof att.file_type === 'string' ? att.file_type : undefined,
          sizeBytes: typeof att.file_size === 'number' ? att.file_size : extracted ? extracted.length : undefined,
          sourceConversationId: convId,
          sourceMessageId: msgId,
          origin: 'uploaded',
          recoveryStatus: extracted ? 'reconstructed_from_text' : 'metadata_only',
          sourceUrlAllowlisted: true,
        });
        msgAttIds.push(attId);
        if (extracted) {
          pushArtifact(rawName, extracted, rawName.split('.').pop());
          blocks.push({ type: 'attachment_ref', attachmentId: attId });
        }
      }
    }

    messages.push({
      id: msgId,
      parentId: typeof m.parent_message_uuid === 'string' ? m.parent_message_uuid : undefined,
      role,
      authorModel: role === 'assistant' ? model : undefined,
      createdAt: typeof m.created_at === 'string' ? m.created_at : undefined,
      blocks: blocks.length > 0 ? blocks : [{ type: 'text', text: '' }],
      attachmentIds: msgAttIds.length > 0 ? msgAttIds : undefined,
    });
  }

  // Replay Write / create_file / Edit / str_replace tool calls to recover complete workspace files
  const workspaceFiles = reconstructClaudeWorkspaceFiles(activeBranch);
  for (const [filePath, fileContent] of workspaceFiles.entries()) {
    const ext = filePath.split('.').pop();
    pushArtifact(filePath, fileContent, ext);
  }

  // Register file refs discovered anywhere in the conversation JSON as attachments to download
  for (const ref of fileRefMap.values()) {
    attachments.push({
      id: `claude_file_${ref.uuid}`,
      originalFilename: ref.name,
      safeFilename: sanitizeSafeFilename(ref.name, ref.uuid),
      sourceConversationId: convId,
      origin: ref.path ? 'generated' : 'uploaded',
      recoveryStatus: 'metadata_only',
      sourceUrlAllowlisted: true,
      rawMeta: { file_uuid: ref.uuid, path: ref.path, urls: ref.urls },
    });
  }

  // Preserve full branch graph when multiple branches exist
  const branchNodes: BranchNode[] = allRawMsgs
    .filter((m) => typeof m.uuid === 'string')
    .map((m) => ({
      id: String(m.uuid),
      parentId: typeof m.parent_message_uuid === 'string' ? m.parent_message_uuid : undefined,
      messageId: String(m.uuid),
      children: [],
    }));
  const nodeMap = new Map(branchNodes.map((n) => [n.id, n]));
  for (const n of branchNodes) {
    if (n.parentId && nodeMap.has(n.parentId)) {
      nodeMap.get(n.parentId)!.children.push(n.id);
    }
  }

  const conversation = validateConversation({
    id: convId,
    platform: 'claude',
    title,
    sourceUrl: sourceUrl || `https://claude.ai/chat/${convId}`,
    projectId,
    createdAt,
    updatedAt,
    messages,
    branchGraph:
      branchNodes.length > 0
        ? {
            activeBranchId: typeof raw.current_leaf_message_uuid === 'string' ? raw.current_leaf_message_uuid : undefined,
            nodes: branchNodes,
          }
        : undefined,
    artifacts,
    attachments,
    artifactIds: artifacts.map((a) => a.id),
    attachmentIds: attachments.map((a) => a.id),
    extractionReport: {
      completeness: 'complete',
      warnings: [],
      totals: {
        messages: messages.length,
        artifacts: artifacts.length,
        attachments: attachments.length,
        workspaceFiles: workspaceFiles.size,
      },
      rawMeta: { mode: 'claude_same_origin_api' },
    },
  });

  return { conversation, fileRefs: Array.from(fileRefMap.values()) };
}

/**
 * Discovers ALL Claude chats, projects (with instructions & knowledge docs),
 * Claude Code sessions, and Claude Design projects via same-origin authenticated API.
 */
export async function discoverAllClaudeViaApi(
  signal?: AbortSignal,
  onProgress?: (msg: string) => void
): Promise<ClaudeApiDiscoveryResult | null> {
  const orgId = await fetchClaudeOrgId(signal);
  if (!orgId) return null;

  const conversations: DiscoveredConversationSummary[] = [];
  const projects: NormalizedProject[] = [];
  const seenIds = new Set<string>();

  // 1) All standard chats (not limited to top 20 sidebar!)
  onProgress?.('Fetching full Claude conversation index...');
  const rawChats = toArray(await claudeApiJson(`/api/organizations/${orgId}/chat_conversations`, orgId, signal));
  for (const c of rawChats) {
    const uuid = typeof c.uuid === 'string' ? c.uuid : '';
    if (!uuid || seenIds.has(uuid)) continue;
    seenIds.add(uuid);
    conversations.push({
      id: uuid,
      platform: 'claude',
      title: typeof c.name === 'string' && c.name.trim() ? c.name.trim() : uuid,
      url: `https://claude.ai/chat/${uuid}`,
      projectId: typeof c.project_uuid === 'string' ? c.project_uuid : undefined,
    });
  }
  const chatCount = conversations.length;

  // 2) All Projects + instructions + knowledge docs
  onProgress?.(`Found ${chatCount} chats. Fetching Claude Projects...`);
  const rawProjects = toArray(await claudeApiJson(`/api/organizations/${orgId}/projects`, orgId, signal));
  for (const p of rawProjects) {
    if (signal?.aborted) break;
    const pid = typeof p.uuid === 'string' ? p.uuid : '';
    if (!pid) continue;
    const docs = toArray(await claudeApiJson(`/api/organizations/${orgId}/projects/${pid}/docs`, orgId, signal));
    const docNames = docs
      .map((d) => (typeof d.file_name === 'string' ? d.file_name : typeof d.uuid === 'string' ? d.uuid : ''))
      .filter(Boolean);
    projects.push({
      id: pid,
      platform: 'claude',
      title: typeof p.name === 'string' && p.name.trim() ? p.name.trim() : pid,
      instructions: typeof p.prompt_template === 'string' ? p.prompt_template : undefined,
      fileRefs: docNames.length > 0 ? docNames : undefined,
      rawMeta: {
        url: `https://claude.ai/project/${pid}`,
        docs: docs.map((d) => ({
          name: String(d.file_name || d.uuid || 'doc.txt'),
          content: typeof d.content === 'string' ? d.content : '',
        })),
      },
    });
  }

  // 3) Claude Code web sessions (paginated)
  let codeCount = 0;
  for (const base of ['/v1/code/sessions', '/v1/sessions']) {
    if (signal?.aborted) break;
    let after: string | null = null;
    let gotAny = 0;
    for (let page = 0; page < 15; page += 1) {
      if (signal?.aborted) break;
      const d = (await claudeApiJson(
        `${base}?limit=100${after ? `&after_id=${encodeURIComponent(after)}` : ''}`,
        orgId,
        signal
      )) as Record<string, unknown> | null;
      const items = toArray(d);
      if (items.length === 0) break;
      let added = 0;
      for (const s of items) {
        const sid = String(s.id || s.session_id || '');
        const key = `code_${sid}`;
        if (!sid || seenIds.has(key)) continue;
        seenIds.add(key);
        added += 1;
        codeCount += 1;
        conversations.push({
          id: key,
          platform: 'claude',
          title: `[Code] ${typeof s.title === 'string' && s.title ? s.title : typeof s.name === 'string' && s.name ? s.name : sid}`,
          url: `https://claude.ai/code/${sid}`,
        });
      }
      gotAny += items.length;
      const lastItem = items[items.length - 1]!;
      after = String(lastItem.id || lastItem.session_id || '');
      if (!added || !(d?.has_more || d?.next_page || d?.next_page_token)) break;
    }
    if (gotAny > 0) break;
  }

  // 4) Claude Design projects (dynamic paginated — zero hardcoded UUIDs)
  let designCount = 0;
  if (!signal?.aborted) {
    let after: string | null = null;
    for (let page = 0; page < 10; page += 1) {
      if (signal?.aborted) break;
      const d = (await claudeApiJson(
        `/v1/design/projects?limit=100${after ? `&after_id=${encodeURIComponent(after)}` : ''}`,
        orgId,
        signal
      )) as Record<string, unknown> | null;
      const items = toArray(d);
      if (items.length === 0) break;
      let added = 0;
      for (const dp of items) {
        const did = String(dp.id || dp.uuid || dp.project_id || '');
        const key = `design_${did}`;
        if (!did || seenIds.has(key)) continue;
        seenIds.add(key);
        added += 1;
        designCount += 1;
        conversations.push({
          id: key,
          platform: 'claude',
          title: `[Design] ${typeof dp.name === 'string' && dp.name ? dp.name : typeof dp.title === 'string' && dp.title ? dp.title : did}`,
          url: `https://claude.ai/design/p/${did}`,
        });
      }
      const lastItem = items[items.length - 1]!;
      after = String(lastItem.id || lastItem.uuid || '');
      if (!added || !(d?.has_more || d?.next_page_token)) break;
    }
  }

  return {
    orgId,
    conversations,
    projects,
    counts: {
      chats: chatCount,
      projects: projects.length,
      codeSessions: codeCount,
      designProjects: designCount,
    },
  };
}

/**
 * Extracts a single Claude chat, Claude Code session, or Claude Design project cleanly
 * via same-origin authenticated API, including binary files & reconstructed workspace code!
 */
export async function extractClaudeItemViaApi(
  orgId: string,
  itemUrl: string,
  itemId: string,
  signal?: AbortSignal
): Promise<ClaudeApiExtractResult | null> {
  // 1) Claude Code session (`/code/<id>`)
  if (itemId.startsWith('code_') || /\/code\/([A-Za-z0-9_-]+)/.test(itemUrl)) {
    const rawSid = itemId.replace(/^code_/, '') || itemUrl.match(/\/code\/([A-Za-z0-9_-]+)/)?.[1] || '';
    if (!rawSid) return null;
    const apiId = rawSid.startsWith('cse_') ? rawSid.replace(/^cse_/, 'session_') : rawSid;
    const detail = (await claudeApiJson(`/v1/code/sessions/${apiId}`, orgId, signal)) as Record<string, unknown> | null;
    const events: Array<Record<string, unknown>> = [];
    let after: string | null = null;
    for (let page = 0; page < 40; page += 1) {
      if (signal?.aborted) break;
      const d = (await claudeApiJson(
        `/v1/sessions/${apiId}/events?limit=500${after ? `&after_id=${encodeURIComponent(after)}` : ''}`,
        orgId,
        signal
      )) as Record<string, unknown> | null;
      const items = toArray(d);
      if (items.length === 0) break;
      events.push(...items);
      const last = String(d?.last_id || items[items.length - 1]?.id || items[items.length - 1]?.uuid || '');
      if (!last || last === after || (items.length < 500 && !d?.has_more)) break;
      after = last;
    }
    if (!detail && events.length === 0) return null;

    const messages: NormalizedMessage[] = [];
    const media: NormalizedMedia[] = [];
    const capturedBlobs: ApiCapturedBlob[] = [];
    const workspaceFiles = new Map<string, string>();
    let totalBlobBytes = 0;

    for (let i = 0; i < events.length; i += 1) {
      const ev = events[i]!;
      if (ev.type !== 'user' && ev.type !== 'assistant') continue;
      const msgObj = (ev.message && typeof ev.message === 'object' ? ev.message : ev) as Record<string, unknown>;
      const contentArr = Array.isArray(msgObj.content)
        ? (msgObj.content as Array<Record<string, unknown>>)
        : typeof msgObj.content === 'string'
          ? [{ type: 'text', text: msgObj.content }]
          : [];
      const blocks: ContentBlock[] = [];
      for (const c of contentArr) {
        if (c.type === 'text' && typeof c.text === 'string' && c.text.trim()) {
          blocks.push({ type: 'markdown', markdown: c.text.trim() });
        } else if (c.type === 'thinking') {
          const t = typeof c.thinking === 'string' ? c.thinking : '';
          if (t.trim()) blocks.push({ type: 'thinking', text: t.trim() });
        } else if (c.type === 'image' && c.source && typeof c.source === 'object') {
          const src = c.source as Record<string, unknown>;
          if (typeof src.data === 'string' && src.data.length > 0 && totalBlobBytes < MAX_API_CONV_BYTES) {
            const mt = typeof src.media_type === 'string' ? src.media_type : 'image/png';
            const ext = mt.includes('jpeg') ? 'jpg' : mt.split('/')[1] || 'png';
            const medId = `code_img_${media.length + 1}`;
            const fname = `${medId}.${ext}`;
            const estBytes = Math.floor((src.data.length * 3) / 4);
            if (estBytes <= MAX_API_FILE_BYTES && totalBlobBytes + estBytes <= MAX_API_CONV_BYTES) {
              totalBlobBytes += estBytes;
              media.push({
                id: medId,
                kind: 'image',
                filename: fname,
                mimeType: mt,
                sizeBytes: estBytes,
                recoveryStatus: 'original_recovered',
              });
              capturedBlobs.push({
                mediaId: medId,
                filename: fname,
                mimeType: mt,
                sizeBytes: estBytes,
                base64: src.data,
                recoveryStatus: 'original_recovered',
              });
              blocks.push({ type: 'image_ref', mediaId: medId });
            }
          }
        } else if (c.type === 'tool_use') {
          const tName = String(c.name || '');
          const inp = (c.input && typeof c.input === 'object' ? c.input : {}) as Record<string, unknown>;
          blocks.push({ type: 'tool_call', name: tName || 'tool', args: inp });
          const fp = String(inp.file_path || inp.path || '');
          if (fp) {
            const normPath = fp.replace(/^\/+/, '');
            if (tName === 'Write' && typeof inp.content === 'string') {
              workspaceFiles.set(normPath, inp.content);
            } else if (tName === 'Edit' && workspaceFiles.has(normPath) && typeof inp.old_string === 'string') {
              const cur = workspaceFiles.get(normPath)!;
              const rep = typeof inp.new_string === 'string' ? inp.new_string : '';
              workspaceFiles.set(
                normPath,
                inp.replace_all ? cur.split(inp.old_string).join(rep) : cur.replace(inp.old_string, () => rep)
              );
            }
          }
        } else if (c.type === 'tool_result') {
          blocks.push({ type: 'tool_result', name: 'tool_result', result: c.content ?? '' });
        }
      }
      if (blocks.length > 0) {
        messages.push({
          id: String(ev.id || ev.uuid || `code_ev_${i}`),
          role: ev.type === 'user' ? 'user' : 'assistant',
          createdAt: typeof ev.created_at === 'string' ? ev.created_at : undefined,
          blocks,
        });
      }
    }

    const artifacts: NormalizedArtifact[] = [];
    for (const [p, content] of workspaceFiles.entries()) {
      artifacts.push({
        id: `code_ws_${artifacts.length + 1}`,
        title: p,
        kind: inferArtifactKind(p.split('.').pop(), content),
        language: p.split('.').pop(),
        currentRevision: 1,
        revisions: [{ revision: 1, content }],
      });
    }

    const conv = validateConversation({
      id: `code_${rawSid}`,
      platform: 'claude',
      title: `[Code] ${String(detail?.title || detail?.name || rawSid)}`,
      sourceUrl: itemUrl,
      messages,
      artifacts,
      media,
      artifactIds: artifacts.map((a) => a.id),
      mediaIds: media.map((m) => m.id),
      extractionReport: {
        completeness: 'complete',
        totals: { messages: messages.length, artifacts: artifacts.length, media: media.length },
        rawMeta: { mode: 'claude_code_api' },
      },
    });
    return { conversation: conv, capturedBlobs };
  }

  // 2) Claude Design project (`/design/p/<id>`)
  if (itemId.startsWith('design_') || /\/design\/(?:p\/)?([0-9a-f-]{8,})/i.test(itemUrl)) {
    const did = itemId.replace(/^design_/, '') || itemUrl.match(/\/design\/(?:p\/)?([0-9a-f-]{8,})/i)?.[1] || '';
    if (!did) return null;
    const capturedBlobs: ApiCapturedBlob[] = [];
    const attachments: NormalizedAttachment[] = [];
    for (const suffix of ['?parts=files', '']) {
      const bin = await claudeApiBytes(`/v1/design/projects/${did}/download${suffix}`, signal);
      if (bin) {
        const fnFromHeader = bin.contentDisposition?.match(/filename="?([^";]+)/i)?.[1];
        const rawName = fnFromHeader || `claude-design-${did.slice(0, 8)}.zip`;
        const safeName = sanitizeSafeFilename(rawName, `design_${did.slice(0, 8)}.zip`);
        const attId = `design_zip_${did.slice(0, 8)}`;
        attachments.push({
          id: attId,
          originalFilename: rawName,
          safeFilename: safeName,
          mimeType: bin.mimeType || 'application/zip',
          sizeBytes: bin.bytes.byteLength,
          sourceConversationId: `design_${did}`,
          origin: 'generated',
          recoveryStatus: 'original_recovered',
          sourceUrlAllowlisted: true,
        });
        capturedBlobs.push({
          attachmentId: attId,
          filename: safeName,
          mimeType: bin.mimeType || 'application/zip',
          sizeBytes: bin.bytes.byteLength,
          base64: uint8ToBase64(bin.bytes),
          recoveryStatus: 'original_recovered',
        });
        break;
      }
    }
    const conv = validateConversation({
      id: `design_${did}`,
      platform: 'claude',
      title: `[Design] ${did}`,
      sourceUrl: itemUrl,
      messages: [
        {
          id: `design_summary_${did}`,
          role: 'assistant',
          blocks: [
            {
              type: 'markdown',
              markdown:
                attachments.length > 0
                  ? `Exported Claude Design project archive: **${attachments[0]!.originalFilename}** (${Math.round((attachments[0]!.sizeBytes || 0) / 1024)} KB).`
                  : `Claude Design project \`${did}\` metadata recorded (download bundle not available via API).`,
            },
            ...(attachments[0] ? [{ type: 'attachment_ref' as const, attachmentId: attachments[0].id }] : []),
          ],
          attachmentIds: attachments.map((a) => a.id),
        },
      ],
      attachments,
      attachmentIds: attachments.map((a) => a.id),
      extractionReport: {
        completeness: attachments.length > 0 ? 'complete' : 'partial',
        rawMeta: { mode: 'claude_design_api' },
      },
    });
    return { conversation: conv, capturedBlobs };
  }

  // 3) Standard Claude Chat (`/chat/<uuid>`)
  const uuid = itemUrl.match(/\/chat\/([A-Za-z0-9_-]+)/)?.[1] || itemId;
  if (!uuid || uuid === 'current') return null;

  const raw = (await claudeApiJson(
    `/api/organizations/${orgId}/chat_conversations/${uuid}?tree=True&rendering_mode=messages&render_all_tools=true`,
    orgId,
    signal
  )) as Record<string, unknown> | null;
  if (!raw) return null;

  const { conversation, fileRefs } = convertClaudeApiConversation(raw, itemUrl);
  const capturedBlobs: ApiCapturedBlob[] = [];
  let totalBytes = 0;

  // Download real binary files/images referenced by file_uuid or wiggle container path
  for (const ref of fileRefs) {
    if (signal?.aborted || totalBytes >= MAX_API_CONV_BYTES) break;
    const candidates: string[] = [];
    for (const u of ref.urls) {
      if (u.startsWith('/') || u.startsWith('https://claude.ai/')) candidates.push(u);
    }
    candidates.push(
      `/api/organizations/${orgId}/files/${ref.uuid}/contents`,
      `/api/organizations/${orgId}/files/${ref.uuid}/preview`
    );
    if (ref.path) {
      candidates.push(
        `/api/organizations/${orgId}/conversations/${uuid}/wiggle/download-file?path=${encodeURIComponent(ref.path)}`
      );
    }
    for (const cand of candidates) {
      const bin = await claudeApiBytes(cand, signal);
      if (!bin || totalBytes + bin.bytes.byteLength > MAX_API_CONV_BYTES) continue;
      totalBytes += bin.bytes.byteLength;
      const attId = `claude_file_${ref.uuid}`;
      const att = conversation.attachments?.find((a) => a.id === attId);
      if (att) {
        att.mimeType = bin.mimeType;
        att.sizeBytes = bin.bytes.byteLength;
        att.recoveryStatus = 'original_recovered';
      }
      capturedBlobs.push({
        attachmentId: attId,
        filename: ref.name,
        mimeType: bin.mimeType,
        sizeBytes: bin.bytes.byteLength,
        base64: uint8ToBase64(bin.bytes),
        recoveryStatus: 'original_recovered',
      });
      break;
    }
  }

  return { conversation, capturedBlobs };
}
