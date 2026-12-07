import { PLATFORM_REGISTRY, detectPlatformFromUrl } from '@/core/capabilities/registry';
import type { DiscoveredConversationSummary } from '@/core/adapters/types';
import type { AdapterDiagnosticReport, NormalizedConversation, NormalizedProject } from '@/core/schema';

import type { CapturedBlobPayload, ExpandedDiscoverResult } from '@/entrypoints/extractor';

export interface DirectExtractPayload {
  platform: string;
  surface: string;
  conversation: NormalizedConversation;
  projects: NormalizedProject[];
  capturedBlobs?: CapturedBlobPayload[];
}

export interface DirectDiscoverPayload {
  platform: string;
  surface: string;
  conversations: DiscoveredConversationSummary[];
  projects: NormalizedProject[];
}

export class TabPermissionError extends Error {
  readonly needsPermission = true;
  readonly originPattern: string | null;

  constructor(message: string, originPattern: string | null) {
    super(message);
    this.name = 'TabPermissionError';
    this.originPattern = originPattern;
  }
}

function originPatternFromUrl(url: string): string | null {
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    return `${u.origin}/*`;
  } catch {
    return null;
  }
}

function canonicalPathUrl(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    return `${u.origin}${u.pathname}`.replace(/\/+$/, '').toLowerCase();
  } catch {
    return rawUrl.trim().toLowerCase();
  }
}

function isRestrictedBrowserUrl(url: string): boolean {
  return /^(chrome|chrome-extension|edge|about|devtools|view-source):/i.test(url);
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out after ${Math.round(ms / 1000)}s`)), ms);
    p.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      }
    );
  });
}

export function canRunDirectScripting(): boolean {
  return (
    typeof chrome !== 'undefined' &&
    Boolean(chrome.tabs?.query) &&
    Boolean(chrome.scripting?.executeScript)
  );
}

export async function getActiveTabDirect(): Promise<chrome.tabs.Tab> {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  const tab = tabs[0];
  if (!tab?.id) throw new Error('No active browser tab found.');
  return tab;
}

async function resolveTab(tabId?: number): Promise<chrome.tabs.Tab> {
  if (typeof tabId === 'number') {
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (tab?.id) return tab;
  }
  return getActiveTabDirect();
}

function wrapPermissionError(err: unknown, url?: string): never {
  const raw = err instanceof Error ? err.message : String(err);
  if (/Cannot access contents of the page|Must request permission|Cannot access a chrome:/i.test(raw)) {
    const pat = url ? originPatternFromUrl(url) : null;
    const plat = url ? PLATFORM_REGISTRY[detectPlatformFromUrl(url)].name : 'this AI site';
    throw new TabPermissionError(
      `Host permission needed for ${plat}. Click "Grant Access" below to allow reading conversations on this site.`,
      pat
    );
  }
  throw err instanceof Error ? err : new Error(raw);
}

export async function ensureExtractorInjectedDirect(tabId: number): Promise<chrome.tabs.Tab> {
  const tab = await chrome.tabs.get(tabId);
  const url = tab.url ?? '';
  if (url && isRestrictedBrowserUrl(url)) {
    throw new Error('Open an AI platform tab (e.g. Gemini, ChatGPT, Claude) before extracting.');
  }
  try {
    await withTimeout(
      chrome.scripting.executeScript({
        target: { tabId },
        files: ['extractor.js'],
      }),
      10_000,
      'Injecting extractor'
    );
  } catch (err) {
    wrapPermissionError(err, url);
  }
  return tab;
}

async function execInTabDirect<T>(tabId: number, func: () => T, timeoutMs = 8000, label = 'Page call'): Promise<T> {
  const res = await withTimeout(
    chrome.scripting.executeScript({ target: { tabId }, func }),
    timeoutMs,
    label
  );
  return res[0]?.result as T;
}

export async function discoverActiveTabDirect(tabId?: number): Promise<{ tabId: number; data: DirectDiscoverPayload }> {
  const tab = await resolveTab(tabId);
  await ensureExtractorInjectedDirect(tab.id!);
  const data = await execInTabDirect(
    tab.id!,
    () => window.__AI_SESSION_BRIDGE_EXTRACTOR__?.discover() as DirectDiscoverPayload,
    8000,
    'Discover sidebar'
  );
  if (!data) throw new Error('Extractor did not return discovery results.');
  return { tabId: tab.id!, data };
}

/**
 * Full discovery across sidebars, "Show more" buttons, Claude's "View all" (/recents),
 * and ChatGPT/Claude Project pages (so chats hidden past the top 20 or inside Projects are found).
 */
export async function discoverAllChatsDirect(
  tabId: number | undefined,
  opts: {
    isAborted?: () => boolean;
    onStage?: (stage: string, detail: string) => void;
    includeProjects?: boolean;
  } = {}
): Promise<{ tabId: number; data: DirectDiscoverPayload }> {
  const tab = await resolveTab(tabId);
  const tid = tab.id!;
  await ensureExtractorInjectedDirect(tid);

  opts.onStage?.('discover', 'Scanning sidebar & expanding chat list...');
  const first = (await withTimeout(
    chrome.scripting.executeScript({
      target: { tabId: tid },
      func: () => window.__AI_SESSION_BRIDGE_EXTRACTOR__?.expandAndDiscover(),
    }),
    25_000,
    'Expand sidebar'
  ))[0]?.result as ExpandedDiscoverResult | undefined;

  if (!first) throw new Error('Extractor did not return discovery results.');

  const convMap = new Map<string, DiscoveredConversationSummary>();
  const projMap = new Map<string, NormalizedProject>();
  const merge = (res?: ExpandedDiscoverResult) => {
    if (!res) return;
    for (const c of res.conversations ?? []) {
      const k = c.id.toLowerCase();
      if (!convMap.has(k)) convMap.set(k, c);
    }
    for (const p of res.projects ?? []) {
      const existing = projMap.get(p.id);
      if (!existing || (!existing.instructions && p.instructions) || (!existing.fileRefs?.length && p.fileRefs?.length)) {
        projMap.set(p.id, p);
      }
    }
  };
  merge(first);

  // Follow Claude's "View all" (/recents) automatically so all chats beyond the sidebar's top ~20 are discovered
  if (first.viewAllUrl && !opts.isAborted?.()) {
    opts.onStage?.('view-all', `Opening "View all" (${new URL(first.viewAllUrl).pathname}) to discover remaining chats...`);
    try {
      const navDone = waitForTabCompleteDirect(tid, 15_000, opts.isAborted);
      await chrome.tabs.update(tid, { url: first.viewAllUrl });
      await navDone;
      await sleep(1100);
      if (!opts.isAborted?.()) {
        await ensureExtractorInjectedDirect(tid);
        const expanded = (await withTimeout(
          chrome.scripting.executeScript({
            target: { tabId: tid },
            func: () => window.__AI_SESSION_BRIDGE_EXTRACTOR__?.expandAndDiscover(),
          }),
          30_000,
          'Expand View all'
        ))[0]?.result as ExpandedDiscoverResult | undefined;
        merge(expanded);
        opts.onStage?.('view-all', `Discovered ${convMap.size} total chat(s) after expanding View all.`);
      }
    } catch {
      /* keep sidebar list if /recents fails */
    }
  }

  // Optionally inspect discovered ChatGPT / Claude Project pages (up to 8) to capture project instructions + project-scoped chats
  if (opts.includeProjects !== false && !opts.isAborted?.()) {
    const projectUrls = Array.from(new Set(first.projectUrls ?? [])).slice(0, 8);
    for (let i = 0; i < projectUrls.length; i += 1) {
      if (opts.isAborted?.()) break;
      const pUrl = projectUrls[i]!;
      opts.onStage?.('projects', `Scanning project ${i + 1}/${projectUrls.length} (${new URL(pUrl).pathname})...`);
      try {
        const navDone = waitForTabCompleteDirect(tid, 12_000, opts.isAborted);
        await chrome.tabs.update(tid, { url: pUrl });
        await navDone;
        await sleep(900);
        if (opts.isAborted?.()) break;
        await ensureExtractorInjectedDirect(tid);
        const projRes = (await withTimeout(
          chrome.scripting.executeScript({
            target: { tabId: tid },
            func: () => window.__AI_SESSION_BRIDGE_EXTRACTOR__?.expandAndDiscover(),
          }),
          15_000,
          'Scan project'
        ))[0]?.result as ExpandedDiscoverResult | undefined;
        merge(projRes);
      } catch {
        /* continue with remaining projects */
      }
    }
  }

  return {
    tabId: tid,
    data: {
      platform: first.platform,
      surface: first.surface,
      conversations: Array.from(convMap.values()),
      projects: Array.from(projMap.values()),
    },
  };
}

export async function diagnoseActiveTabDirect(tabId?: number): Promise<AdapterDiagnosticReport> {
  const tab = await resolveTab(tabId);
  await ensureExtractorInjectedDirect(tab.id!);
  const data = await execInTabDirect(
    tab.id!,
    () => window.__AI_SESSION_BRIDGE_EXTRACTOR__?.diagnose() as AdapterDiagnosticReport,
    8000,
    'Diagnostics'
  );
  if (!data) throw new Error('Diagnostics returned no report.');
  return data;
}

export async function cancelTabExtractionDirect(tabId?: number): Promise<void> {
  try {
    const tab = await resolveTab(tabId);
    await chrome.scripting.executeScript({
      target: { tabId: tab.id! },
      func: () => window.__AI_SESSION_BRIDGE_EXTRACTOR__?.cancel(),
    });
  } catch {
    /* ignore if tab closed or navigated */
  }
}

export async function hidePageOverlayDirect(tabId?: number): Promise<void> {
  try {
    const tab = await resolveTab(tabId);
    await chrome.scripting.executeScript({
      target: { tabId: tab.id! },
      func: () => window.__AI_SESSION_BRIDGE_EXTRACTOR__?.hideOverlay(),
    });
  } catch {
    /* ignore */
  }
}

export async function navigateTabDirect(tabId: number, url: string): Promise<void> {
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:') throw new Error('Only HTTPS URLs are permitted.');
  await chrome.tabs.update(tabId, { url: parsed.toString() });
}

async function waitForTabCompleteDirect(tabId: number, timeoutMs = 15_000, isAborted?: () => boolean): Promise<void> {
  await new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      chrome.tabs.onUpdated.removeListener(onUpdated);
      clearTimeout(timer);
      clearInterval(abortPoll);
      resolve();
    };
    const onUpdated = (id: number, info: { status?: string }) => {
      if (id === tabId && info.status === 'complete') finish();
    };
    const abortPoll = setInterval(() => {
      if (isAborted?.()) finish();
    }, 150);
    const timer = setTimeout(finish, timeoutMs);
    chrome.tabs.onUpdated.addListener(onUpdated);
  });
}

async function waitForTranscriptHydrationDirect(
  tabId: number,
  maxWaitMs = 9500,
  isAborted?: () => boolean
): Promise<void> {
  const deadline = Date.now() + maxWaitMs;
  while (Date.now() < deadline) {
    if (isAborted?.()) return;
    try {
      await ensureExtractorInjectedDirect(tabId);
      const ready = await execInTabDirect(
        tabId,
        () => {
          const nodes = document.querySelectorAll(
            'user-query, model-response, [data-testid="user-message"], .font-claude-response, .font-claude-message, [data-is-streaming], [data-message-author-role], [data-testid*="conversation-turn"], [data-testid*="message"], article'
          );
          for (const el of Array.from(nodes)) {
            if ((el.textContent || '').trim().length > 0) return true;
          }
          return false;
        },
        5000,
        'Hydration check'
      );
      if (ready) {
        await sleep(500);
        return;
      }
    } catch {
      /* page still hydrating — retry */
    }
    await sleep(450);
  }
}

/**
 * Runs extraction directly from the Side Panel (no MV3 Service Worker hop, so Chrome's 30s
 * service-worker idle kill can NEVER drop the response channel).
 */
export async function extractTabDirect(
  tabId: number,
  opts: {
    label?: string;
    maxMs?: number;
    isAborted?: () => boolean;
    onStage?: (stage: string, detail: string) => void;
    keepOverlay?: boolean;
  } = {}
): Promise<DirectExtractPayload> {
  const maxMs = opts.maxMs ?? 95_000;
  opts.onStage?.('inject', 'Injecting extractor into tab...');
  await ensureExtractorInjectedDirect(tabId);

  const label = opts.label ?? '';
  await withTimeout(
    chrome.scripting.executeScript({
      target: { tabId },
      args: [label],
      func: (lbl: string) => window.__AI_SESSION_BRIDGE_EXTRACTOR__?.startExtract(lbl || undefined),
    }),
    8000,
    'Starting extraction'
  );
  opts.onStage?.('start', 'Scrolling & collecting messages...');

  const t0 = Date.now();
  let softCancelSent = false;
  let lastSig = '';

  try {
    while (true) {
      if (opts.isAborted?.()) {
        await cancelTabExtractionDirect(tabId);
        throw new Error('__STOPPED_BY_USER__');
      }
      await sleep(550);
      if (opts.isAborted?.()) {
        await cancelTabExtractionDirect(tabId);
        throw new Error('__STOPPED_BY_USER__');
      }

      const elapsed = Date.now() - t0;
      let poll:
        | {
            status: string;
            error?: string;
            result?: DirectExtractPayload;
            progress: { collected: number; iteration: number; scrollTop: number; elapsedMs: number };
          }
        | undefined;
      try {
        poll = await execInTabDirect(
          tabId,
          () => window.__AI_SESSION_BRIDGE_EXTRACTOR__?.pollExtract() as typeof poll,
          6000,
          'Poll extraction'
        );
      } catch (e) {
        opts.onStage?.('stalled', `Page poll warning: ${e instanceof Error ? e.message : String(e)}`);
        if (elapsed > maxMs + 15_000) throw new Error('Page became unresponsive during extraction.');
        continue;
      }

      if (!poll) throw new Error('Extractor was unloaded from the page.');
      if (poll.status === 'done' && poll.result) return poll.result;
      if (poll.status === 'error') throw new Error(poll.error || 'Extraction failed in page.');

      const sig = `${poll.progress.collected}/${poll.progress.iteration}/${Math.round(poll.progress.scrollTop)}`;
      if (sig !== lastSig) {
        lastSig = sig;
        opts.onStage?.(
          'scrolling',
          `${poll.progress.collected} msgs · step ${poll.progress.iteration} · top ${Math.round(poll.progress.scrollTop)} · ${Math.round(poll.progress.elapsedMs / 1000)}s`
        );
      }

      if (elapsed > maxMs && !softCancelSent) {
        softCancelSent = true;
        opts.onStage?.('budget', 'Time budget reached — saving partial result...');
        await cancelTabExtractionDirect(tabId);
      }
      if (elapsed > maxMs + 15_000) {
        throw new Error('Extraction exceeded hard time limit.');
      }
    }
  } finally {
    if (!opts.keepOverlay) {
      await hidePageOverlayDirect(tabId);
    }
  }
}

/**
 * Opens a discovered chat in the given tab — preferring a real visible cursor + sidebar click
 * (SPA navigation with zero reload) and falling back cleanly to navigating the current tab URL —
 * then runs direct polling extraction.
 */
export async function openAndExtractChatDirect(
  tabId: number,
  item: DiscoveredConversationSummary,
  index: number,
  total: number,
  opts: {
    isAborted?: () => boolean;
    onStage?: (stage: string, detail: string) => void;
    waitMs?: number;
  } = {}
): Promise<{ data: DirectExtractPayload; method: string; openMs: number; hydrateMs: number; extractMs: number }> {
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(item.url);
  } catch {
    throw new Error(`Invalid chat URL: ${item.url}`);
  }
  if (parsedUrl.protocol !== 'https:') {
    throw new Error('Bulk navigation only allows HTTPS AI platform URLs.');
  }
  const targetPlatform = detectPlatformFromUrl(parsedUrl.toString());
  if (targetPlatform === 'generic') {
    throw new Error(`Refusing to navigate to non-AI URL ${parsedUrl.origin}.`);
  }

  const label = `[${index + 1}/${total}] ${item.title || item.id}`;
  const t0 = Date.now();
  const tab = await ensureExtractorInjectedDirect(tabId);

  // Tier 1 (Claude API-first): directly fetches full conversation tree, artifacts, reconstructed
  // workspace code files, binary attachments, Claude Code sessions & Claude Design projects without
  // reloading or losing offscreen turns (falls back to Tier 2 cursor-click + DOM scroll if unavailable).
  if (targetPlatform === 'claude' && (tab.url || '').includes('claude.ai')) {
    opts.onStage?.('api', `Fetching "${item.title || item.id}" via Claude API (messages, artifacts & files)...`);
    try {
      const apiRes = (
        await withTimeout(
          chrome.scripting.executeScript({
            target: { tabId },
            args: [item.id, parsedUrl.toString(), label],
            func: (id: string, u: string, lbl: string) =>
              window.__AI_SESSION_BRIDGE_EXTRACTOR__?.extractItemViaApi(id, u, lbl),
          }),
          45_000,
          'Claude API extract'
        )
      )[0]?.result as DirectExtractPayload | null | undefined;
      if (opts.isAborted?.()) throw new Error('__STOPPED_BY_USER__');
      if (apiRes?.conversation) {
        const tDone = Date.now();
        return {
          data: apiRes,
          method: 'claude-api',
          openMs: 0,
          hydrateMs: 0,
          extractMs: tDone - t0,
        };
      }
    } catch (e) {
      if ((e instanceof Error && e.message === '__STOPPED_BY_USER__') || opts.isAborted?.()) {
        throw new Error('__STOPPED_BY_USER__');
      }
      opts.onStage?.('fallback', 'Claude API unavailable for this item — falling back to sidebar click + scroll...');
    }
  }

  let method = 'already-open';

  if (canonicalPathUrl(tab.url || '') !== canonicalPathUrl(parsedUrl.toString())) {
    opts.onStage?.('click', `Moving cursor & clicking "${item.title || item.id}" in sidebar...`);
    let clickRes: { ok?: boolean; method?: string; reason?: string } | undefined;
    try {
      const r = await withTimeout(
        chrome.scripting.executeScript({
          target: { tabId },
          args: [item.id, parsedUrl.toString(), item.title || '', label],
          func: (id: string, u: string, title: string, lbl: string) =>
            window.__AI_SESSION_BRIDGE_EXTRACTOR__?.openConversation(id, u, title, lbl),
        }),
        16_000,
        'Sidebar click'
      );
      clickRes = r[0]?.result as typeof clickRes;
    } catch {
      clickRes = undefined;
    }

    if (clickRes?.ok) {
      method = clickRes.method || 'click';
    } else {
      opts.onStage?.(
        'navigate',
        `${clickRes?.reason || 'Sidebar item not clickable'} — navigating tab to ${parsedUrl.pathname}...`
      );
      const navDone = waitForTabCompleteDirect(tabId, 15_000, opts.isAborted);
      await chrome.tabs.update(tabId, { url: parsedUrl.toString() });
      await navDone;
      if (opts.isAborted?.()) throw new Error('__STOPPED_BY_USER__');
      await sleep(opts.waitMs ?? 700);
      method = 'tab-navigate';
    }
  } else {
    opts.onStage?.('open', 'Already open on this chat — extracting directly (no reload).');
  }

  const t1 = Date.now();
  if (opts.isAborted?.()) throw new Error('__STOPPED_BY_USER__');

  opts.onStage?.('hydrate', 'Waiting for chat messages to render...');
  await waitForTranscriptHydrationDirect(tabId, 9500, opts.isAborted);
  const t2 = Date.now();
  if (opts.isAborted?.()) throw new Error('__STOPPED_BY_USER__');

  const data = await extractTabDirect(tabId, {
    label,
    maxMs: 95_000,
    isAborted: opts.isAborted,
    onStage: opts.onStage,
    keepOverlay: true,
  });
  const t3 = Date.now();

  return {
    data,
    method,
    openMs: t1 - t0,
    hydrateMs: t2 - t1,
    extractMs: t3 - t2,
  };
}
