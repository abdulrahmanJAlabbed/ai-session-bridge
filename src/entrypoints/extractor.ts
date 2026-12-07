import { createDefaultAdapterRegistry } from '@/core/adapters';
import {
  discoverAllClaudeViaApi,
  extractClaudeItemViaApi,
  fetchClaudeOrgId,
} from '@/core/adapters/claude-api';
import type { DiscoveredConversationSummary } from '@/core/adapters/types';
import { isAllowedAttachmentUrlForPlatform, type PlatformId } from '@/core/capabilities/registry';
import { sanitizeSafeFilename } from '@/core/extraction/dom-parser';
import { InteractionStateMachine, type InteractionRequest } from '@/core/interaction/state-machine';
import type { NormalizedArtifact, NormalizedConversation, NormalizedProject } from '@/core/schema';

export interface CapturedBlobPayload {
  mediaId?: string;
  attachmentId?: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  base64: string;
  recoveryStatus: 'original_recovered' | 'visual_capture_only';
}

export interface ExtractPoll {
  status: 'idle' | 'running' | 'done' | 'error';
  progress: { collected: number; iteration: number; scrollTop: number; elapsedMs: number };
  error?: string;
  result?: unknown;
}

export interface ExpandedDiscoverResult {
  platform: string;
  surface: string;
  conversations: DiscoveredConversationSummary[];
  projects: NormalizedProject[];
  viewAllUrl?: string;
  projectUrls: string[];
  expandedSteps: number;
}

interface OverlayState {
  cursor: HTMLElement | null;
  highlight: HTMLElement | null;
  banner: HTMLElement | null;
  highlightTimer: ReturnType<typeof setTimeout> | null;
}

declare global {
  interface Window {
    __AI_SESSION_BRIDGE_EXTRACTOR__?: {
      extract: () => Promise<unknown>;
      discover: () => unknown;
      expandAndDiscover: () => Promise<ExpandedDiscoverResult>;
      diagnose: () => unknown;
      interact: (req: InteractionRequest) => Promise<unknown>;
      cancel: () => boolean;
      hideOverlay: () => void;
      startExtract: (label?: string) => { started: boolean };
      pollExtract: () => ExtractPoll;
      extractItemViaApi: (
        id: string,
        url: string,
        label?: string
      ) => Promise<{
        platform: string;
        surface: string;
        conversation: NormalizedConversation;
        projects: NormalizedProject[];
        capturedBlobs: CapturedBlobPayload[];
      } | null>;
      openConversation: (
        id: string,
        url: string,
        title?: string,
        label?: string
      ) => Promise<{ ok: boolean; method: string; reason?: string }>;
    };
  }
}

const MAX_BLOB_BYTES = 6 * 1024 * 1024; // 6 MiB per media/attachment item
const MAX_CONV_BLOB_BYTES = 24 * 1024 * 1024; // 24 MiB total per conversation

function extFromMime(mime: string, fallback = 'bin'): string {
  const m = mime.toLowerCase().split(';')[0]!.trim();
  const map: Record<string, string> = {
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/jpg': 'jpg',
    'image/webp': 'webp',
    'image/gif': 'gif',
    'image/svg+xml': 'svg',
    'image/avif': 'avif',
    'audio/mpeg': 'mp3',
    'audio/wav': 'wav',
    'audio/ogg': 'ogg',
    'audio/webm': 'webm',
    'video/mp4': 'mp4',
    'video/webm': 'webm',
    'application/pdf': 'pdf',
    'text/plain': 'txt',
    'text/csv': 'csv',
    'application/json': 'json',
    'application/zip': 'zip',
  };
  return map[m] ?? fallback;
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

async function snapshotDomImgElement(src: string): Promise<{ bytes: Uint8Array; mimeType: string } | null> {
  const imgs = Array.from(document.querySelectorAll<HTMLImageElement>('img'));
  const img = imgs.find((el) => (el.currentSrc || el.src || el.getAttribute('src') || '') === src);
  if (!img || !img.complete || img.naturalWidth <= 0 || img.naturalHeight <= 0) return null;
  // Skip tiny UI icons / avatars
  if (img.naturalWidth < 40 && img.naturalHeight < 40) return null;
  try {
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (!blob || blob.size === 0 || blob.size > MAX_BLOB_BYTES) return null;
    return { bytes: new Uint8Array(await blob.arrayBuffer()), mimeType: blob.type || 'image/png' };
  } catch {
    return null; // tainted cross-origin canvas
  }
}

async function fetchAllowlistedBinary(
  url: string,
  platform: PlatformId
): Promise<{ bytes: Uint8Array; mimeType: string } | null> {
  if (!url) return null;
  if (!isAllowedAttachmentUrlForPlatform(platform, url)) return null;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    const resp = await fetch(url, {
      credentials: url.startsWith('http') ? 'include' : 'same-origin',
      signal: controller.signal,
    }).finally(() => clearTimeout(timer));
    if (!resp.ok) return null;
    const contentLength = Number(resp.headers.get('content-length') || '0');
    if (contentLength > MAX_BLOB_BYTES) return null;
    const buf = new Uint8Array(await resp.arrayBuffer());
    if (buf.byteLength === 0 || buf.byteLength > MAX_BLOB_BYTES) return null;
    const mimeType = (resp.headers.get('content-type') || 'application/octet-stream').split(';')[0]!.trim();
    return { bytes: buf, mimeType };
  } catch {
    return null;
  }
}

export default defineUnlistedScript(() => {
  const registry = createDefaultAdapterRegistry();
  const stateMachine = new InteractionStateMachine();

  const w = window as unknown as {
    __AISB_ABORT__?: { c: AbortController | null };
    __AISB_JOB__?: ExtractPoll & { startedAt: number };
    __AISB_UI__?: OverlayState;
    __AISB_CLAUDE_ORG__?: string | null;
  };
  const abortHolder = (w.__AISB_ABORT__ ??= { c: null });
  const ui = (w.__AISB_UI__ ??= {
    cursor: null,
    highlight: null,
    banner: null,
    highlightTimer: null,
  });

  const TURN_SELECTOR =
    'user-query, model-response, [data-testid="user-message"], .font-claude-response, .font-claude-message, [data-is-streaming], [data-message-author-role], [data-testid*="conversation-turn"], [data-testid*="message"], article';

  const turnSignature = (): string =>
    Array.from(document.querySelectorAll(TURN_SELECTOR))
      .slice(0, 3)
      .map((e) => (e.textContent || '').trim().slice(0, 60))
      .join('|');

  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  // --- On-screen cursor, highlight ring & floating status banner ---
  function ensureCursor(): HTMLElement {
    if (ui.cursor && ui.cursor.isConnected) return ui.cursor;
    document.getElementById('__aisb_cursor__')?.remove();
    const el = document.createElement('div');
    el.id = '__aisb_cursor__';
    el.setAttribute('aria-hidden', 'true');
    Object.assign(el.style, {
      position: 'fixed',
      left: '24px',
      top: '24px',
      width: '26px',
      height: '26px',
      background: 'radial-gradient(circle, #10b981 35%, rgba(16,185,129,0.22) 72%, rgba(16,185,129,0) 100%)',
      border: '2px solid #ffffff',
      borderRadius: '50%',
      pointerEvents: 'none',
      zIndex: '2147483647',
      boxShadow: '0 0 14px rgba(16,185,129,0.85), 0 2px 6px rgba(0,0,0,0.45)',
      transition: 'left 0.18s ease-out, top 0.18s ease-out, transform 0.12s ease',
      transform: 'translate(-50%, -50%) scale(1)',
    });
    document.documentElement?.appendChild(el);
    ui.cursor = el;
    return el;
  }

  function showBanner(text: string): void {
    if (!ui.banner || !ui.banner.isConnected) {
      document.getElementById('__aisb_banner__')?.remove();
      const el = document.createElement('div');
      el.id = '__aisb_banner__';
      el.setAttribute('aria-live', 'polite');
      Object.assign(el.style, {
        position: 'fixed',
        top: '14px',
        right: '16px',
        maxWidth: '340px',
        padding: '7px 12px',
        borderRadius: '999px',
        background: 'rgba(9, 13, 22, 0.92)',
        color: '#ecfdf5',
        border: '1px solid rgba(16, 185, 129, 0.65)',
        boxShadow: '0 6px 20px rgba(0, 0, 0, 0.35)',
        fontFamily: 'system-ui, -apple-system, sans-serif',
        fontSize: '12px',
        fontWeight: '600',
        lineHeight: '1.3',
        pointerEvents: 'none',
        zIndex: '2147483647',
        whiteSpace: 'nowrap',
        overflow: 'hidden',
        textOverflow: 'ellipsis',
      });
      document.documentElement?.appendChild(el);
      ui.banner = el;
    }
    ui.banner.textContent = `AI Session Bridge · ${text}`;
  }

  function moveCursorToPoint(x: number, y: number, pulse = false): void {
    const c = ensureCursor();
    c.style.left = `${Math.round(x)}px`;
    c.style.top = `${Math.round(y)}px`;
    if (pulse) {
      c.style.transform = 'translate(-50%, -50%) scale(0.75)';
      setTimeout(() => {
        if (ui.cursor) ui.cursor.style.transform = 'translate(-50%, -50%) scale(1)';
      }, 140);
    }
  }

  function highlightElement(element: Element | null, ms = 1100): void {
    if (!element) return;
    if (ui.highlightTimer) {
      clearTimeout(ui.highlightTimer);
      ui.highlightTimer = null;
    }
    ui.highlight?.remove();
    const rect = element.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const box = document.createElement('div');
    box.id = '__aisb_highlight__';
    box.setAttribute('aria-hidden', 'true');
    Object.assign(box.style, {
      position: 'fixed',
      left: `${Math.round(rect.left - 2)}px`,
      top: `${Math.round(rect.top - 2)}px`,
      width: `${Math.round(rect.width + 4)}px`,
      height: `${Math.round(rect.height + 4)}px`,
      border: '2px solid #10b981',
      borderRadius: '8px',
      background: 'rgba(16, 185, 129, 0.12)',
      pointerEvents: 'none',
      zIndex: '2147483646',
      boxShadow: '0 0 16px rgba(16, 185, 129, 0.5)',
      transition: 'opacity 0.25s ease',
      opacity: '1',
    });
    document.documentElement?.appendChild(box);
    ui.highlight = box;
    ui.highlightTimer = setTimeout(() => {
      if (ui.highlight === box) {
        box.style.opacity = '0';
        setTimeout(() => {
          box.remove();
          if (ui.highlight === box) ui.highlight = null;
        }, 250);
      }
      ui.highlightTimer = null;
    }, ms);
  }

  function hideOverlay(): void {
    if (ui.highlightTimer) {
      clearTimeout(ui.highlightTimer);
      ui.highlightTimer = null;
    }
    ui.cursor?.remove();
    ui.cursor = null;
    ui.highlight?.remove();
    ui.highlight = null;
    ui.banner?.remove();
    ui.banner = null;
    document.getElementById('__aisb_cursor__')?.remove();
    document.getElementById('__aisb_highlight__')?.remove();
    document.getElementById('__aisb_banner__')?.remove();
  }

  function normalizePath(p: string): string {
    return p.replace(/\/+$/, '').toLowerCase();
  }

  function isElementVisible(el: Element): boolean {
    const r = el.getBoundingClientRect();
    return r.width > 4 && r.height > 4;
  }

  function findConversationTarget(id: string, targetPath: string, title?: string): HTMLElement | null {
    const normTarget = normalizePath(targetPath);
    const cleanId = id.trim().replace(/^(?:c_|code_|design_|codex_)/i, '');

    // 1) Same-origin anchor links (prefer visible anchors first)
    const anchors = Array.from(document.querySelectorAll<HTMLAnchorElement>('a[href]')).filter((a) => {
      const raw = a.getAttribute('href') || '';
      if (!raw || raw.startsWith('#') || raw.startsWith('javascript:')) return false;
      try {
        const u = new URL(raw, location.href);
        if (u.hostname.toLowerCase() !== location.hostname.toLowerCase()) return false;
        const p = normalizePath(u.pathname);
        return p === normTarget || (cleanId.length >= 6 && p.endsWith(`/${cleanId.toLowerCase()}`));
      } catch {
        return false;
      }
    });
    const visibleAnchor = anchors.find(isElementVisible);
    if (visibleAnchor) return visibleAnchor;
    if (anchors[0]) return anchors[0];

    // 2) Non-anchor sidebar items carrying data-conversation-id
    if (cleanId.length >= 6) {
      const byDataId = Array.from(document.querySelectorAll<HTMLElement>('[data-conversation-id]')).filter((el) => {
        const v = (el.getAttribute('data-conversation-id') || '').trim().replace(/^c_/i, '');
        return v.toLowerCase() === cleanId.toLowerCase();
      });
      const vis = byDataId.find(isElementVisible) ?? byDataId[0];
      if (vis) return vis;

      // 3) Gemini sidebar items carrying jslog conversation IDs (e.g. "c_<hex>")
      const byJslog = Array.from(
        document.querySelectorAll<HTMLElement>(
          '[data-test-id="conversation"][jslog], conversations-list [jslog], bard-sidenav [jslog], nav [jslog]'
        )
      ).filter((el) => {
        const jslog = el.getAttribute('jslog') || '';
        return jslog.includes(`c_${cleanId}`) || jslog.includes(`"${cleanId}"`);
      });
      const visJslog = byJslog.find(isElementVisible) ?? byJslog[0];
      if (visJslog) return visJslog;
    }

    // 4) Exact visible title match inside sidebar containers
    const normTitle = (title || '').replace(/\s+/g, ' ').trim().toLowerCase();
    if (normTitle.length >= 2) {
      const candidates = Array.from(
        document.querySelectorAll<HTMLElement>(
          'bard-sidenav [data-test-id="conversation"], conversations-list [role="button"], conversations-list a, nav a, aside a, [data-test-id="conversation"]'
        )
      );
      const byTitle = candidates.find((el) => {
        if (!isElementVisible(el)) return false;
        const label = (
          el.querySelector('.conversation-title, [data-test-id="conversation-title"]')?.textContent ||
          el.textContent ||
          ''
        )
          .replace(/\s+/g, ' ')
          .trim()
          .toLowerCase();
        return label === normTitle;
      });
      if (byTitle) return byTitle;
    }

    return null;
  }

  function dispatchRealClick(target: HTMLElement): void {
    const rect = target.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    moveCursorToPoint(cx, cy, true);

    const commonInit = {
      bubbles: true,
      cancelable: true,
      composed: true,
      view: window,
      button: 0,
      buttons: 1,
      clientX: cx,
      clientY: cy,
    };

    if (typeof PointerEvent !== 'undefined') {
      target.dispatchEvent(new PointerEvent('pointerover', { ...commonInit, pointerType: 'mouse' }));
      target.dispatchEvent(new PointerEvent('pointerdown', { ...commonInit, pointerType: 'mouse' }));
    }
    target.dispatchEvent(new MouseEvent('mouseover', commonInit));
    target.dispatchEvent(new MouseEvent('mousedown', commonInit));
    if (typeof PointerEvent !== 'undefined') {
      target.dispatchEvent(new PointerEvent('pointerup', { ...commonInit, buttons: 0, pointerType: 'mouse' }));
    }
    target.dispatchEvent(new MouseEvent('mouseup', { ...commonInit, buttons: 0 }));
    target.dispatchEvent(new MouseEvent('click', { ...commonInit, buttons: 0 }));
    if (typeof target.click === 'function' && target.tagName.toLowerCase() !== 'a') {
      target.click();
    }
  }

  /**
   * Captures real binary bytes for images, audio/video, and allowlisted attachments referenced in the conversation.
   * Uses allowlisted credentialed fetch first and falls back to DOM <img> canvas snapshot if CORS blocks fetch.
   */
  async function captureConversationBlobs(
    conv: NormalizedConversation,
    platform: PlatformId,
    signal?: AbortSignal
  ): Promise<CapturedBlobPayload[]> {
    const captured: CapturedBlobPayload[] = [];
    let totalBytes = 0;

    let imgIdx = 0;
    for (const med of conv.media ?? []) {
      if (signal?.aborted) break;
      if (totalBytes >= MAX_CONV_BLOB_BYTES) break;
      const url = med.url || '';
      if (!url) continue;

      // Skip tiny icon/avatar DOM images right away
      if (med.kind === 'image') {
        const domImg = Array.from(document.querySelectorAll<HTMLImageElement>('img')).find(
          (el) => (el.currentSrc || el.src || el.getAttribute('src') || '') === url
        );
        if (domImg && domImg.complete && domImg.naturalWidth > 0 && domImg.naturalWidth < 40 && domImg.naturalHeight < 40) {
          continue;
        }
      }

      let bin = await fetchAllowlistedBinary(url, platform);
      let status: 'original_recovered' | 'visual_capture_only' = 'original_recovered';
      if (!bin && med.kind === 'image') {
        bin = await snapshotDomImgElement(url);
        status = 'visual_capture_only';
      }
      if (!bin || totalBytes + bin.bytes.byteLength > MAX_CONV_BLOB_BYTES) continue;

      imgIdx += 1;
      const ext = extFromMime(bin.mimeType, med.kind === 'image' ? 'png' : 'bin');
      const rawName = med.filename || `${platform}_${med.kind}_${imgIdx}.${ext}`;
      const safeName = sanitizeSafeFilename(rawName, `${med.kind}_${imgIdx}.${ext}`);
      med.filename = safeName;
      med.mimeType = bin.mimeType;
      med.sizeBytes = bin.bytes.byteLength;
      med.recoveryStatus = status;
      totalBytes += bin.bytes.byteLength;

      captured.push({
        mediaId: med.id,
        filename: safeName,
        mimeType: bin.mimeType,
        sizeBytes: bin.bytes.byteLength,
        base64: uint8ToBase64(bin.bytes),
        recoveryStatus: status,
      });
    }

    for (const att of conv.attachments ?? []) {
      if (signal?.aborted) break;
      if (totalBytes >= MAX_CONV_BLOB_BYTES) break;
      const url = typeof att.rawMeta?.url === 'string' ? att.rawMeta.url : '';
      if (!url || !att.sourceUrlAllowlisted) continue;

      const bin = await fetchAllowlistedBinary(url, platform);
      if (!bin || totalBytes + bin.bytes.byteLength > MAX_CONV_BLOB_BYTES) continue;

      att.mimeType = bin.mimeType;
      att.sizeBytes = bin.bytes.byteLength;
      att.recoveryStatus = 'original_recovered';
      totalBytes += bin.bytes.byteLength;

      captured.push({
        attachmentId: att.id,
        filename: att.safeFilename || att.originalFilename,
        mimeType: bin.mimeType,
        sizeBytes: bin.bytes.byteLength,
        base64: uint8ToBase64(bin.bytes),
        recoveryStatus: 'original_recovered',
      });
    }

    return captured;
  }

  /**
   * For Claude & ChatGPT chats containing collapsed inline artifact/canvas cards, gently opens
   * each visible card (up to 10 per chat), switches Preview -> Code if available, and captures the
   * actual source code / document text into conversation.artifacts.
   */
  async function harvestInteractiveArtifacts(
    conv: NormalizedConversation,
    platform: PlatformId,
    signal?: AbortSignal
  ): Promise<void> {
    if (platform !== 'claude' && platform !== 'chatgpt') return;
    const cardSelector =
      platform === 'claude'
        ? '.artifact-block-cell, button[aria-label*="Open artifact" i], button[data-testid*="artifact-card"], [data-testid*="artifact-block"] button'
        : '[data-testid*="canvas-card"], button[aria-label*="Open canvas" i]';
    const cards = Array.from(document.querySelectorAll<HTMLElement>(cardSelector))
      .filter(isElementVisible)
      .slice(0, 10);
    if (cards.length === 0) return;

    const existing = conv.artifacts ?? [];
    const seen = new Set(existing.map((a) => `${a.title}::${(a.revisions[0]?.content || '').slice(0, 100)}`));

    for (let i = 0; i < cards.length; i += 1) {
      if (signal?.aborted) break;
      const card = cards[i]!;
      showBanner(`Opening artifact ${i + 1}/${cards.length}...`);
      card.scrollIntoView({ block: 'center', behavior: 'instant' as ScrollBehavior });
      await sleep(100);
      highlightElement(card, 500);
      dispatchRealClick(card);
      await sleep(420);

      const pane = document.querySelector<HTMLElement>(
        '[data-testid*="artifact-panel"], #markdown-artifact, .artifact-panel, [data-testid*="canvas-panel"], #canvas-editor'
      );
      if (!pane) continue;

      // If in Preview mode without visible code, try clicking the "Code" tab button inside the pane
      if (!pane.querySelector('pre code, pre')) {
        const codeTab = Array.from(pane.querySelectorAll<HTMLElement>('button, [role="tab"]')).find((b) =>
          /^code$/i.test((b.textContent || b.getAttribute('aria-label') || '').trim())
        );
        if (codeTab) {
          codeTab.click();
          await sleep(260);
        }
      }

      const title =
        pane.querySelector('h1, h2, h3, [data-testid*="artifact-title"], [data-testid*="title"]')?.textContent?.trim() ||
        (card.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 80) ||
        `Artifact ${existing.length + 1}`;
      const codeEl = pane.querySelector('pre code, pre, code');
      const content = (codeEl?.textContent || pane.textContent || '').trim();
      if (!content) continue;
      const key = `${title}::${content.slice(0, 100)}`;
      if (seen.has(key)) continue;
      seen.add(key);

      let kind: NormalizedArtifact['kind'] = codeEl ? 'code' : 'document';
      if (content.includes('export default function')) kind = 'react';
      else if (content.trimStart().startsWith('<svg')) kind = 'svg';
      else if (content.trimStart().startsWith('<!doctype html')) kind = 'html';

      existing.push({
        id: `${platform}_art_live_${existing.length + 1}`,
        title,
        kind,
        language: codeEl?.className.match(/language-([a-z0-9_+-]+)/i)?.[1],
        currentRevision: 1,
        revisions: [{ revision: 1, content }],
      });
    }

    conv.artifacts = existing;
    conv.artifactIds = existing.map((a) => a.id);
    if (conv.extractionReport?.totals) {
      conv.extractionReport.totals.artifacts = existing.length;
    }
  }

  /**
   * Expands lazy-loaded sidebars & "Show more" lists (Gemini, ChatGPT, Claude /recents)
   * and detects "View all" links & Project pages.
   */
  async function expandAndDiscoverImpl(): Promise<ExpandedDiscoverResult> {
    const adapter = registry.resolveForUrl(location.href, document);
    if (!adapter) {
      return { platform: 'generic', surface: 'page', conversations: [], projects: [], projectUrls: [], expandedSteps: 0 };
    }

    // Tier 1 (Claude API-first, adapted from MIT claude-exporter):
    // Fetches ALL chats (beyond sidebar's 20), Projects + knowledge docs, Claude Code sessions, and Claude Design projects!
    if (adapter.id === 'claude') {
      try {
        showBanner('Querying Claude API for all chats, projects, code & design...');
        const apiDisc = await discoverAllClaudeViaApi(abortHolder.c?.signal, (msg) => showBanner(msg));
        if (apiDisc && (apiDisc.conversations.length > 0 || apiDisc.projects.length > 0)) {
          w.__AISB_CLAUDE_ORG__ = apiDisc.orgId;
          // Merge any visible DOM chats too (just in case) without duplicates
          const seen = new Set(apiDisc.conversations.map((c) => c.id.toLowerCase()));
          for (const domConv of adapter.discoverConversations(document, location.href)) {
            if (!seen.has(domConv.id.toLowerCase())) {
              seen.add(domConv.id.toLowerCase());
              apiDisc.conversations.push(domConv);
            }
          }
          return {
            platform: 'claude',
            surface: adapter.detectSurface(location.href, document),
            conversations: apiDisc.conversations,
            projects: apiDisc.projects,
            projectUrls: [],
            expandedSteps: 1,
          };
        }
      } catch {
        /* fall back cleanly to DOM sidebar + /recents discovery */
      }
    }

    const convMap = new Map<string, DiscoveredConversationSummary>();
    const projMap = new Map<string, NormalizedProject>();

    const collectNow = () => {
      let added = 0;
      for (const c of adapter.discoverConversations(document, location.href)) {
        const k = c.id.toLowerCase();
        if (!convMap.has(k)) {
          convMap.set(k, c);
          added += 1;
        }
      }
      for (const p of adapter.discoverProjects(document, location.href)) {
        if (!projMap.has(p.id)) projMap.set(p.id, p);
      }
      return added;
    };

    collectNow();

    // Detect Claude "View all" / "/recents" link so the Side Panel can navigate there when expanding all chats
    let viewAllUrl: string | undefined;
    if (adapter.id === 'claude' && !location.pathname.includes('/recents')) {
      const recentsLink =
        document.querySelector<HTMLAnchorElement>('a[href="/recents"], a[href*="/recents"]') ||
        Array.from(document.querySelectorAll<HTMLAnchorElement>('nav a[href], aside a[href]')).find((a) =>
          /view all|all chats|recents/i.test((a.textContent || a.getAttribute('aria-label') || '').trim())
        );
      if (recentsLink) {
        try {
          const u = new URL(recentsLink.getAttribute('href') || '/recents', location.href);
          if (u.hostname === 'claude.ai') viewAllUrl = u.toString();
        } catch {
          /* ignore */
        }
      } else {
        viewAllUrl = 'https://claude.ai/recents';
      }
    }

    // Find sidebar or recents-page scrollable container to expand lazy-loaded chat lists
    const scroller = (() => {
      if (location.pathname.includes('/recents')) {
        const mainScroll =
          (document.querySelector('main div[class*="overflow-y-auto"], main div[class*="overflow-y-scroll"]') as HTMLElement | null) ||
          (document.scrollingElement as HTMLElement | null);
        return mainScroll;
      }
      const candidates = Array.from(
        document.querySelectorAll<HTMLElement>(
          'bard-sidenav infinite-scroller, side-navigation-content infinite-scroller, conversations-list, nav div[class*="overflow-y-auto"], nav div[class*="overflow-y-scroll"], nav, aside'
        )
      );
      return candidates.find((el) => el.scrollHeight > el.clientHeight + 20) ?? null;
    })();

    let expandedSteps = 0;
    const origTop = scroller?.scrollTop ?? 0;
    let stale = 0;

    for (let step = 0; step < 14 && stale < 2; step += 1) {
      if (abortHolder.c?.signal.aborted) break;
      let clickedMore = false;

      // Click any visible "Show more" / "Load more" button inside sidebar or /recents
      const scopeRoot = location.pathname.includes('/recents')
        ? document.querySelector('main') || document.body
        : document.querySelector('bard-sidenav, nav, aside') || document.body;
      const moreBtn = Array.from(scopeRoot.querySelectorAll<HTMLElement>('button')).find(
        (b) =>
          isElementVisible(b) &&
          !b.hasAttribute('disabled') &&
          /^(show more|load more|more chats|see more)$/i.test((b.textContent || '').replace(/\s+/g, ' ').trim())
      );
      if (moreBtn) {
        moreBtn.scrollIntoView({ block: 'center', behavior: 'instant' as ScrollBehavior });
        moreBtn.click();
        clickedMore = true;
        await sleep(550);
      }

      if (scroller) {
        const prevTop = scroller.scrollTop;
        const maxTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
        const nextTop = Math.min(maxTop, prevTop + Math.max(420, Math.floor(scroller.clientHeight * 0.9)));
        if (nextTop > prevTop + 4) {
          scroller.scrollTop = nextTop;
          scroller.dispatchEvent(new Event('scroll', { bubbles: true }));
          await sleep(420);
        } else if (!clickedMore) {
          stale += 1;
        }
      } else if (!clickedMore) {
        break;
      }

      const added = collectNow();
      expandedSteps += 1;
      if (added > 0 || clickedMore) {
        stale = 0;
        showBanner(`Discovering chats... (${convMap.size} found)`);
      } else {
        stale += 1;
      }
    }

    if (scroller) {
      scroller.scrollTop = origTop;
    }

    const projectUrls = Array.from(projMap.values())
      .map((p) => (typeof p.rawMeta?.url === 'string' ? p.rawMeta.url : ''))
      .filter((u) => /^https:\/\//.test(u));

    return {
      platform: adapter.id,
      surface: adapter.detectSurface(location.href, document),
      conversations: Array.from(convMap.values()),
      projects: Array.from(projMap.values()),
      viewAllUrl,
      projectUrls,
      expandedSteps,
    };
  }

  window.__AI_SESSION_BRIDGE_EXTRACTOR__ = {
    cancel() {
      const had = Boolean(abortHolder.c);
      abortHolder.c?.abort();
      hideOverlay();
      return had;
    },
    hideOverlay() {
      hideOverlay();
    },
    async openConversation(id: string, url: string, title?: string, label?: string) {
      let targetPath = '';
      try {
        targetPath = new URL(url).pathname;
      } catch {
        return { ok: false, method: 'none', reason: 'invalid URL' };
      }

      const normTarget = normalizePath(targetPath);
      if (normalizePath(location.pathname) === normTarget) {
        showBanner(label || `Extracting current chat "${title || id}"...`);
        return { ok: true, method: 'already-open' };
      }

      const target = findConversationTarget(id, targetPath, title);
      if (!target) {
        return { ok: false, method: 'none', reason: 'sidebar item not found in DOM' };
      }

      const before = turnSignature();
      showBanner(label || `Clicking "${title || id}" in sidebar...`);
      target.scrollIntoView({ block: 'center', behavior: 'instant' as ScrollBehavior });
      await sleep(160);
      const rect = target.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        moveCursorToPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
        highlightElement(target, 1200);
      }
      await sleep(180);
      dispatchRealClick(target);

      const cleanId = id.trim().replace(/^(?:c_|code_|design_|codex_)/i, '').toLowerCase();
      const matchesUrl = () => {
        const cur = normalizePath(location.pathname);
        return cur === normTarget || (cleanId.length >= 6 && cur.endsWith(`/${cleanId}`));
      };

      const deadline = Date.now() + 7000;
      while (Date.now() < deadline && !matchesUrl()) {
        await sleep(150);
      }
      if (!matchesUrl()) {
        return { ok: false, method: 'none', reason: `click did not navigate (still on ${location.pathname})` };
      }

      showBanner(`Loading "${title || id}"...`);
      const sigDeadline = Date.now() + 6500;
      while (Date.now() < sigDeadline) {
        const sig = turnSignature();
        if (sig.length > 0 && sig !== before) break;
        await sleep(200);
      }
      await sleep(550);
      return { ok: true, method: 'click' };
    },
    async extractItemViaApi(id: string, url: string, label?: string) {
      if (location.hostname.toLowerCase() !== 'claude.ai') return null;
      abortHolder.c?.abort();
      const ac = new AbortController();
      abortHolder.c = ac;
      try {
        const orgId = w.__AISB_CLAUDE_ORG__ || (await fetchClaudeOrgId(ac.signal));
        if (!orgId) return null;
        w.__AISB_CLAUDE_ORG__ = orgId;
        showBanner(label ? `${label} (Claude API)` : `Fetching ${id} via Claude API...`);
        const apiRes = await extractClaudeItemViaApi(orgId, url, id, ac.signal);
        if (!apiRes) return null;
        return {
          platform: 'claude',
          surface: id.startsWith('code_') ? 'code' : id.startsWith('design_') ? 'design' : 'chat',
          conversation: apiRes.conversation,
          projects: [],
          capturedBlobs: apiRes.capturedBlobs,
        };
      } catch {
        return null;
      } finally {
        if (abortHolder.c === ac) abortHolder.c = null;
      }
    },
    startExtract(label?: string) {
      abortHolder.c?.abort();
      const ac = new AbortController();
      abortHolder.c = ac;

      const job: ExtractPoll & { startedAt: number } = {
        status: 'running',
        startedAt: Date.now(),
        progress: { collected: 0, iteration: 0, scrollTop: 0, elapsedMs: 0 },
      };
      w.__AISB_JOB__ = job;
      showBanner(label || 'Scrolling & extracting messages...');
      moveCursorToPoint(Math.round(window.innerWidth * 0.55), Math.round(window.innerHeight * 0.35));

      (async () => {
        const adapter = registry.resolveForUrl(location.href, document);
        if (!adapter) throw new Error('No adapter available for current page.');

        // Tier 1 (Claude API-first): full tree, thinking, artifacts, workspace code files, and binary attachments
        if (adapter.id === 'claude') {
          try {
            const orgId = w.__AISB_CLAUDE_ORG__ || (await fetchClaudeOrgId(ac.signal));
            if (orgId) {
              w.__AISB_CLAUDE_ORG__ = orgId;
              const meta = adapter.inspectMetadata(document, location.href);
              const itemId =
                meta.surface === 'code'
                  ? `code_${meta.id}`
                  : meta.surface === 'design'
                    ? `design_${meta.id}`
                    : meta.id;
              showBanner(`${label || 'Claude'} · Fetching full tree, artifacts & files...`);
              const apiRes = await extractClaudeItemViaApi(orgId, location.href, itemId, ac.signal);
              if (apiRes && apiRes.conversation.messages.length > 0) {
                if (w.__AISB_JOB__ !== job) return;
                job.result = {
                  platform: 'claude',
                  surface: meta.surface,
                  conversation: apiRes.conversation,
                  projects: adapter.discoverProjects(document, location.href),
                  capturedBlobs: apiRes.capturedBlobs,
                };
                job.status = 'done';
                return;
              }
            }
          } catch {
            /* fall back to DOM scroll + interactive artifact capture */
          }
        }

        const conversation = await adapter.extractConversation({
          doc: document,
          url: location.href,
          stepDelayMs: 140,
          signal: ac.signal,
          onProgress: (p) => {
            if (w.__AISB_JOB__ !== job) return;
            job.progress = { ...p, elapsedMs: Date.now() - job.startedAt };
            showBanner(
              `${label ? `${label} · ` : ''}${p.collected} msgs (step ${p.iteration}, top=${Math.round(p.scrollTop)})`
            );
            const y = Math.round(window.innerHeight * (0.28 + (p.iteration % 5) * 0.08));
            moveCursorToPoint(Math.round(window.innerWidth * 0.58), y);
          },
        });
        if (w.__AISB_JOB__ !== job) return;

        // Harvest interactive inline artifacts (Claude artifacts / ChatGPT canvas) & binary media blobs!
        if (!ac.signal.aborted) {
          await harvestInteractiveArtifacts(conversation, adapter.id, ac.signal);
        }
        const capturedBlobs = !ac.signal.aborted
          ? await captureConversationBlobs(conversation, adapter.id, ac.signal)
          : [];

        if (w.__AISB_JOB__ !== job) return;
        job.result = {
          platform: adapter.id,
          surface: adapter.detectSurface(location.href, document),
          conversation,
          projects: adapter.discoverProjects(document, location.href),
          capturedBlobs,
        };
        job.status = 'done';
      })().catch((e) => {
        if (w.__AISB_JOB__ !== job) return;
        job.error = e instanceof Error ? e.message : String(e);
        job.status = 'error';
      });
      return { started: true };
    },
    pollExtract() {
      const job = w.__AISB_JOB__;
      if (!job) return { status: 'idle', progress: { collected: 0, iteration: 0, scrollTop: 0, elapsedMs: 0 } };
      if (job.status === 'running') job.progress.elapsedMs = Date.now() - job.startedAt;
      return {
        status: job.status,
        progress: job.progress,
        error: job.error,
        result: job.status === 'done' ? job.result : undefined,
      };
    },
    async extract() {
      const adapter = registry.resolveForUrl(location.href, document);
      if (!adapter) throw new Error('No adapter available for current page.');
      abortHolder.c?.abort();
      abortHolder.c = new AbortController();
      const signal = abortHolder.c.signal;
      const conversation = await adapter
        .extractConversation({
          doc: document,
          url: location.href,
          stepDelayMs: 140,
          signal,
        })
        .finally(() => {
          if (abortHolder.c?.signal === signal) abortHolder.c = null;
        });
      const capturedBlobs = await captureConversationBlobs(conversation, adapter.id, signal);
      const projects = adapter.discoverProjects(document, location.href);
      return {
        platform: adapter.id,
        surface: adapter.detectSurface(location.href, document),
        conversation,
        projects,
        capturedBlobs,
      };
    },
    discover() {
      const adapter = registry.resolveForUrl(location.href, document);
      if (!adapter) return { platform: 'generic', conversations: [], projects: [] };
      return {
        platform: adapter.id,
        surface: adapter.detectSurface(location.href, document),
        conversations: adapter.discoverConversations(document, location.href),
        projects: adapter.discoverProjects(document, location.href),
      };
    },
    async expandAndDiscover() {
      return expandAndDiscoverImpl();
    },
    diagnose() {
      const adapter = registry.resolveForUrl(location.href, document);
      if (!adapter) return { platform: 'generic', ok: false, message: 'No adapter registered' };
      return adapter.runDiagnostics(document, location.href);
    },
    async interact(req: InteractionRequest) {
      const adapter = registry.resolveForUrl(location.href, document);
      if (!adapter) throw new Error('No adapter available for interaction.');
      return stateMachine.executeInDocument(document, adapter, req);
    },
  };
});
