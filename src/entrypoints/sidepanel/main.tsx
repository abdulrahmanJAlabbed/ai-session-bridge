import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import ReactDOM from 'react-dom/client';
import {
  Archive,
  ArrowsClockwise,
  ArrowsLeftRight,
  CheckCircle,
  DownloadSimple,
  GearSix,
  Key,
  ListChecks,
  MagnifyingGlass,
  Microphone,
  PaperPlaneTilt,
  Pause,
  Play,
  Plug,
  Pulse,
  ShieldCheck,
  Stack,
  Stop,
  TerminalWindow,
  UploadSimple,
  WarningCircle,
} from '@phosphor-icons/react';
import './style.css';
import {
  PLATFORM_REGISTRY,
  isCapabilityAvailable,
  listPlatformsByPriority,
  type PlatformId,
} from '@/core/capabilities/registry';
import type {
  AdapterDiagnosticReport,
  ExtractionJob,
  NormalizedConversation,
  NormalizedMessage,
} from '@/core/schema';
import type { DiscoveredConversationSummary } from '@/core/adapters/types';
import { LocalKnowledgeLibrary, type LibraryStorageStats } from '@/core/storage/library';
import { buildSessionArchiveZip } from '@/core/archive/zip-exporter';
import {
  formatConversationDocxXml,
  formatConversationHtml,
  formatConversationJsonl,
  formatConversationMarkdown,
  formatConversationPlainText,
  formatConversationsCsv,
} from '@/core/archive/formatters';
import { importChatGptOfficialExport } from '@/core/adapters/chatgpt';
import { importClaudeOfficialExport } from '@/core/adapters/claude';
import { importGeminiTakeoutExport } from '@/core/adapters/gemini';
import { migrateLegacyCaptureToConversation } from '@/core/schema/migrations';
import { buildTransferPackage, type TransferMode } from '@/core/transfer/packager';
import {
  VoiceInteropController,
  assessPlatformVoiceCapabilities,
  type SupportedVoiceLanguage,
} from '@/core/voice/controller';
import {
  DEFAULT_BRAIN_OS_POLICY,
  pushConversationToBrainOs,
  type BrainOsPermissionPolicy,
} from '@/core/bridge/brain-os-bridge';
import {
  TabPermissionError,
  canRunDirectScripting,
  cancelTabExtractionDirect,
  diagnoseActiveTabDirect,
  discoverAllChatsDirect,
  extractTabDirect,
  getActiveTabDirect,
  hidePageOverlayDirect,
  navigateTabDirect,
  openAndExtractChatDirect,
} from './tab-runner';
import type { CapturedBlobPayload } from '@/entrypoints/extractor';

declare const __BUILD_ID__: string;

type TabKey = 'dashboard' | 'extract' | 'interact' | 'archive' | 'jobs';
type ExportFormat = 'zip' | 'md' | 'json' | 'jsonl' | 'html' | 'txt' | 'csv' | 'docx';

const library = new LocalKnowledgeLibrary('ai_session_bridge_v1');

const ALL_AI_PLATFORMS = listPlatformsByPriority();
const ALL_AI_ORIGINS = Array.from(new Set(ALL_AI_PLATFORMS.flatMap((p) => p.optionalHostPermissions)));
const QUICK_GRANT_PLATFORMS: PlatformId[] = ['gemini', 'chatgpt', 'claude', 'grok'];

function slugifyForFilename(raw: string, maxLen = 48): string {
  const cleaned = raw
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\u0600-\u06ff]+/gi, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, maxLen)
    .replace(/-+$/g, '');
  return cleaned || 'session';
}

function buildExportFilename(targets: NormalizedConversation[], ext: string): string {
  const date = new Date().toISOString().slice(0, 10);
  if (targets.length === 1) {
    const c = targets[0]!;
    const slug = slugifyForFilename(c.title || c.id);
    return `${c.platform}-${slug}-${date}.${ext}`;
  }
  const platforms = Array.from(new Set(targets.map((t) => t.platform)));
  const prefix = platforms.length === 1 ? platforms[0]! : 'ai-session-bridge';
  return `${prefix}-${targets.length}-chats-${date}.${ext}`;
}

function downloadBlob(blob: Blob, filename: string, promptSaveAs = true): void {
  const url = URL.createObjectURL(blob);
  if (typeof chrome !== 'undefined' && chrome.downloads?.download) {
    chrome.downloads.download(
      { url, filename, saveAs: promptSaveAs, conflictAction: 'uniquify' },
      (downloadId) => {
        if (chrome.runtime.lastError || downloadId === undefined) {
          const a = document.createElement('a');
          a.href = url;
          a.download = filename;
          a.click();
          setTimeout(() => URL.revokeObjectURL(url), 10_000);
          return;
        }
        const onChanged = (delta: chrome.downloads.DownloadDelta) => {
          if (
            delta.id === downloadId &&
            (delta.state?.current === 'complete' || delta.state?.current === 'interrupted')
          ) {
            chrome.downloads.onChanged.removeListener(onChanged);
            URL.revokeObjectURL(url);
          }
        };
        chrome.downloads.onChanged?.addListener(onChanged);
        setTimeout(() => {
          chrome.downloads.onChanged?.removeListener(onChanged);
          URL.revokeObjectURL(url);
        }, 300_000);
      }
    );
    return;
  }
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

function base64ToUint8Array(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

async function persistCapturedBlobs(
  conv: NormalizedConversation,
  capturedBlobs: CapturedBlobPayload[] | undefined
): Promise<number> {
  if (!capturedBlobs || capturedBlobs.length === 0) return 0;
  let saved = 0;
  const mediaById = new Map((conv.media ?? []).map((m) => [m.id, m]));
  const attById = new Map((conv.attachments ?? []).map((a) => [a.id, a]));
  for (const item of capturedBlobs) {
    try {
      const bytes = base64ToUint8Array(item.base64);
      const res = await library.saveBlob(bytes, item.mimeType, item.filename);
      if (item.mediaId) {
        const med = mediaById.get(item.mediaId);
        if (med) {
          med.sha256 = res.sha256;
          med.blobPath = res.blobPath;
          med.sizeBytes = res.sizeBytes;
          med.filename = item.filename;
          med.mimeType = item.mimeType;
          med.recoveryStatus = item.recoveryStatus ?? 'original_recovered';
        }
      }
      if (item.attachmentId) {
        const att = attById.get(item.attachmentId);
        if (att) {
          att.sha256 = res.sha256;
          att.blobPath = res.blobPath;
          att.sizeBytes = res.sizeBytes;
          att.mimeType = item.mimeType;
          att.recoveryStatus = item.recoveryStatus ?? 'original_recovered';
        }
      }
      saved += 1;
    } catch {
      /* ignore malformed individual blob */
    }
  }
  return saved;
}

function previewMessageText(msg: NormalizedMessage | undefined): string {
  if (!msg) return '';
  for (const b of msg.blocks) {
    const raw =
      ('text' in b && typeof b.text === 'string' && b.text) ||
      ('markdown' in b && typeof b.markdown === 'string' && b.markdown) ||
      ('code' in b && typeof b.code === 'string' && b.code) ||
      '';
    const trimmed = raw.replace(/\s+/g, ' ').trim();
    if (trimmed) return trimmed.slice(0, 120);
  }
  return '';
}

function originFromUrl(url: string): string | null {
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    return `${u.origin}/*`;
  } catch {
    return null;
  }
}

function isOriginPatternGranted(pattern: string, granted: Set<string>): boolean {
  if (granted.has(pattern)) return true;
  try {
    const u = new URL(pattern.replace(/\*$/, ''));
    return granted.has(`${u.origin}/*`);
  } catch {
    return false;
  }
}

function SidePanelApp() {
  const [activeTab, setActiveTab] = useState<TabKey>('dashboard');
  const [activePlatform, setActivePlatform] = useState<PlatformId>('generic');
  const [activeUrl, setActiveUrl] = useState<string>('');
  const [activeTabId, setActiveTabId] = useState<number | undefined>(undefined);
  const [hostGranted, setHostGranted] = useState<boolean>(false);
  const [grantedOrigins, setGrantedOrigins] = useState<Set<string>>(new Set());
  const [needsPermissionOrigin, setNeedsPermissionOrigin] = useState<string | null>(null);
  const [showPermissionHelper, setShowPermissionHelper] = useState<boolean>(false);

  const [conversations, setConversations] = useState<NormalizedConversation[]>([]);
  const [stats, setStats] = useState<LibraryStorageStats | null>(null);
  const [jobs, setJobs] = useState<ExtractionJob[]>([]);
  const [statusMessage, setStatusMessage] = useState<string>('');
  const [errorMessage, setErrorMessage] = useState<string>('');
  const [busy, setBusy] = useState<boolean>(false);
  const [diagReport, setDiagReport] = useState<AdapterDiagnosticReport | null>(null);
  const [latestExtracted, setLatestExtracted] = useState<NormalizedConversation | null>(null);
  const [extractionLogs, setExtractionLogs] = useState<string[]>([]);
  const [showLogs, setShowLogs] = useState<boolean>(false);

  // Bulk auto-navigation state
  const [discoveredChats, setDiscoveredChats] = useState<DiscoveredConversationSummary[]>([]);
  const [bulkItemStatus, setBulkItemStatus] = useState<Record<string, string>>({});
  const [bulkRunning, setBulkRunning] = useState<boolean>(false);
  const [bulkPaused, setBulkPaused] = useState<boolean>(false);
  const [bulkCurrentLabel, setBulkCurrentLabel] = useState<string>('');
  const [bulkCompleted, setBulkCompleted] = useState<number>(0);
  const [bulkTotal, setBulkTotal] = useState<number>(0);
  const bulkAbortRef = useRef<boolean>(false);
  const bulkPausedRef = useRef<boolean>(false);
  const bulkTabIdRef = useRef<number | undefined>(undefined);

  // Extract controls
  const [exportFormat, setExportFormat] = useState<ExportFormat>('zip');
  const [redactSecretsEnabled, setRedactSecretsEnabled] = useState<boolean>(true);
  const [autoSaveZip, setAutoSaveZip] = useState<boolean>(true);
  const [extractMode, setExtractMode] = useState<'current' | 'selected' | 'project' | 'bulk'>('current');

  // Archive search controls
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [platformFilter, setPlatformFilter] = useState<string>('');
  const [artifactsOnly, setArtifactsOnly] = useState<boolean>(false);
  const [selectedConvId, setSelectedConvId] = useState<string>('');

  // Interact & Transfer controls
  const [promptDraft, setPromptDraft] = useState<string>('');
  const [userAuthorized, setUserAuthorized] = useState<boolean>(false);
  const [transferDest, setTransferDest] = useState<PlatformId>('claude');
  const [transferMode, setTransferMode] = useState<TransferMode>('context_efficient');

  // Voice controls
  const [voiceLang, setVoiceLang] = useState<SupportedVoiceLanguage>('auto-en-ar-tr');
  const [voiceActive, setVoiceActive] = useState<boolean>(false);
  const [voiceNotice, setVoiceNotice] = useState<string>('');

  // Brain OS bridge settings
  const [bridgePolicy, setBridgePolicy] = useState<BrainOsPermissionPolicy>(DEFAULT_BRAIN_OS_POLICY);

  const descriptor = PLATFORM_REGISTRY[activePlatform];
  const voiceCaps = useMemo(() => assessPlatformVoiceCapabilities(activePlatform), [activePlatform]);

  const appendLog = useCallback((line: string) => {
    const ts = new Date().toLocaleTimeString();
    setExtractionLogs((prev) => [...prev.slice(-79), `[${ts}] ${line}`]);
  }, []);

  const refreshLibrary = useCallback(async () => {
    setConversations(library.listConversations());
    setJobs(library.listJobs());
    setStats(await library.getStats());
  }, []);

  const syncPermissionsAndTab = useCallback(() => {
    if (typeof chrome === 'undefined') return;
    if (chrome.permissions?.getAll) {
      chrome.permissions.getAll((perms) => {
        setGrantedOrigins(new Set(perms.origins ?? []));
      });
    }
    if (chrome.runtime?.sendMessage) {
      chrome.runtime.sendMessage({ type: 'GET_ACTIVE_TAB_INFO' }, (resp) => {
        if (chrome.runtime.lastError) return;
        if (resp?.ok) {
          setActivePlatform((resp.platform as PlatformId) || 'generic');
          setActiveUrl(String(resp.url || ''));
          setActiveTabId(typeof resp.tabId === 'number' ? resp.tabId : undefined);
          setHostGranted(Boolean(resp.hostGranted));
          if (resp.hostGranted) {
            setShowPermissionHelper(false);
            setNeedsPermissionOrigin(null);
          }
        }
      });
    }
  }, []);

  useEffect(() => {
    (async () => {
      await library.open();
      // Any job still marked running/pending belongs to a closed panel — mark it interrupted
      for (const stale of library.listJobs()) {
        if (stale.status === 'running' || stale.status === 'pending') {
          await library.saveJob({ ...stale, status: 'cancelled', finishedAt: new Date().toISOString() });
        }
      }
      await refreshLibrary();
      if (typeof chrome !== 'undefined' && chrome.storage?.local) {
        chrome.storage.local.get(['brainOsPolicy', 'autoSaveZip'], (res) => {
          if (res?.brainOsPolicy) {
            setBridgePolicy({
              ...DEFAULT_BRAIN_OS_POLICY,
              ...(res.brainOsPolicy as Partial<BrainOsPermissionPolicy>),
            });
          }
          if (typeof res?.autoSaveZip === 'boolean') {
            setAutoSaveZip(res.autoSaveZip);
          }
        });
      }
      syncPermissionsAndTab();
    })();

    let lastStage = '';
    const onMessage = (msg: Record<string, unknown>) => {
      if (msg?.type === 'EXTRACT_PROGRESS') {
        const stage = String(msg.stage || '');
        const detail = String(msg.detail || '');
        setStatusMessage(`[${stage}] ${detail}`);
        // Log every stage change, and scroll progress lines at most every ~4th update
        if (stage !== 'scrolling' || lastStage !== 'scrolling' || Math.random() < 0.25) {
          appendLog(`  · ${stage}: ${detail}`);
        }
        lastStage = stage;
        return;
      }
      if (msg?.type === 'ACTIVE_TAB_UPDATED') {
        setActivePlatform((msg.platform as PlatformId) || 'generic');
        setActiveUrl(String(msg.url || ''));
        setActiveTabId(typeof msg.tabId === 'number' ? msg.tabId : undefined);
        setHostGranted(Boolean(msg.hostGranted));
        if (msg.hostGranted) {
          setShowPermissionHelper(false);
          setNeedsPermissionOrigin(null);
        }
      }
    };
    const onFocus = () => syncPermissionsAndTab();

    chrome.runtime?.onMessage?.addListener(onMessage);
    chrome.permissions?.onAdded?.addListener(syncPermissionsAndTab);
    chrome.permissions?.onRemoved?.addListener(syncPermissionsAndTab);
    window.addEventListener('focus', onFocus);
    return () => {
      chrome.runtime?.onMessage?.removeListener(onMessage);
      chrome.permissions?.onAdded?.removeListener(syncPermissionsAndTab);
      chrome.permissions?.onRemoved?.removeListener(syncPermissionsAndTab);
      window.removeEventListener('focus', onFocus);
    };
  }, [refreshLibrary, syncPermissionsAndTab]);

  const filteredConversations = useMemo(
    () =>
      library.searchConversations({
        query: searchQuery,
        platform: platformFilter || undefined,
        hasArtifacts: artifactsOnly || undefined,
      }),
    [conversations, searchQuery, platformFilter, artifactsOnly]
  );

  const selectedConversation = useMemo(
    () => conversations.find((c) => c.id === selectedConvId) ?? conversations[0],
    [conversations, selectedConvId]
  );

  const duplicateGroups = useMemo(() => library.findDuplicateConversations(), [conversations]);

  /**
   * Synchronous user-gesture permission request helper.
   * Must be invoked directly from a button onClick before unrelated awaits so Chrome keeps the user gesture.
   */
  const requestOriginsInline = async (
    origins: string[],
    label: string,
    includeTabs = false
  ): Promise<boolean> => {
    if (typeof chrome === 'undefined' || !chrome.permissions?.request) return false;
    setErrorMessage('');
    try {
      const granted = await chrome.permissions.request(
        includeTabs ? { origins, permissions: ['tabs'] } : { origins }
      );
      syncPermissionsAndTab();
      if (granted) {
        setShowPermissionHelper(false);
        setNeedsPermissionOrigin(null);
        setStatusMessage(`Access granted for ${label}. Ready to extract!`);
        appendLog(`Permission granted for ${label} (${origins.length} origin pattern(s)).`);
      } else {
        setErrorMessage(`Permission prompt for ${label} was dismissed.`);
      }
      return granted;
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
      return false;
    }
  };

  /**
   * Checks if we know the active tab's origin and don't have permission yet; if so, requests it
   * synchronously on the user's click before calling the background script.
   */
  const ensureKnownOriginPermissionOnGesture = async (): Promise<boolean> => {
    const knownOrigins =
      activePlatform !== 'generic' && descriptor.optionalHostPermissions.length > 0
        ? descriptor.optionalHostPermissions
        : (() => {
            const p = originFromUrl(activeUrl);
            return p ? [p] : [];
          })();
    if (knownOrigins.length === 0) return true; // activeUrl hidden — try background / show helper on failure
    if (hostGranted || knownOrigins.every((o) => isOriginPatternGranted(o, grantedOrigins))) return true;
    return requestOriginsInline(knownOrigins, descriptor.name || knownOrigins[0]!, false);
  };

  const handlePermissionErrorResponse = (resp: Record<string, unknown> | undefined) => {
    const raw = String(resp?.error || '');
    if (resp?.needsPermission || /Cannot access contents of the page|Host permission needed|request permission/i.test(raw)) {
      setShowPermissionHelper(true);
      setNeedsPermissionOrigin(
        typeof resp?.originPattern === 'string' && resp.originPattern
          ? resp.originPattern
          : originFromUrl(activeUrl)
      );
    }
  };

  const handleExtractActiveTab = async () => {
    setErrorMessage('');
    // Request permission synchronously on user gesture if we already know the active origin isn't granted
    const okPerm = await ensureKnownOriginPermissionOnGesture();
    if (!okPerm) return;

    setBusy(true);
    setStatusMessage('Scrolling up to load full chat history & extracting...');
    appendLog(`Starting current-chat extraction on ${descriptor.name} (${activeUrl || 'active tab'})...`);
    try {
      let data: {
        conversation: NormalizedConversation;
        projects?: import('@/core/schema').NormalizedProject[];
        capturedBlobs?: CapturedBlobPayload[];
      };

      if (canRunDirectScripting()) {
        const tab = await getActiveTabDirect();
        bulkTabIdRef.current = tab.id;
        let lastStage = '';
        data = await extractTabDirect(tab.id!, {
          label: `Extracting ${descriptor.name}`,
          maxMs: 95_000,
          onStage: (stage, detail) => {
            setStatusMessage(`[${stage}] ${detail}`);
            if (stage !== 'scrolling' || lastStage !== 'scrolling') {
              appendLog(`  · ${stage}: ${detail}`);
            }
            lastStage = stage;
          },
        });
      } else {
        if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) {
          throw new Error('Active tab extraction requires running inside Chrome Extension context.');
        }
        const resp = await chrome.runtime.sendMessage({ type: 'EXTRACT_ACTIVE_TAB' });
        if (!resp?.ok || !resp.data?.conversation) {
          handlePermissionErrorResponse(resp);
          throw new Error(resp?.error || 'Could not extract conversation from active tab.');
        }
        data = resp.data;
      }

      const conv = data.conversation;
      const savedBlobs = await persistCapturedBlobs(conv, data.capturedBlobs);
      const scrollLogs = (conv.extractionReport?.warnings ?? []).filter((w) => w.startsWith('[scroll]'));
      for (const l of scrollLogs) appendLog(l);

      await library.saveConversation(conv);
      for (const proj of data.projects ?? []) {
        await library.saveProject(proj);
      }
      setLatestExtracted(conv);
      setSelectedConvId(conv.id);
      await refreshLibrary();
      syncPermissionsAndTab();

      if (conv.messages.length === 0) {
        setShowLogs(true);
        setErrorMessage(
          `Connected to ${descriptor.name}, but 0 messages were detected on this page. Open a conversation with messages or click Diagnose.`
        );
        setStatusMessage('');
      } else {
        setStatusMessage(
          `Extracted "${conv.title || conv.id}" — ${conv.messages.length} msg(s), ${conv.artifacts?.length ?? 0} artifact(s), ${savedBlobs} image/file(s) (${conv.extractionReport?.completeness ?? 'unverified'}).`
        );
        appendLog(
          `Done: saved "${conv.title || conv.id}" (${conv.messages.length} msgs, ${conv.artifacts?.length ?? 0} artifacts, ${savedBlobs} blobs, completeness=${conv.extractionReport?.completeness ?? 'unverified'}).`
        );
        if (autoSaveZip) {
          const built = await buildSessionArchiveZip({
            conversations: [conv],
            projects: library.listProjects(),
            blobs: library.getBlobStore(),
            redactSecretsEnabled,
          });
          const fname = buildExportFilename([conv], 'zip');
          downloadBlob(new Blob([built.zipBytes as BlobPart], { type: 'application/zip' }), fname, true);
          appendLog(`Opened Save As dialog for ${fname} (${built.filesCount} files).`);
        }
      }
    } catch (err) {
      if (err instanceof TabPermissionError) {
        handlePermissionErrorResponse({
          needsPermission: true,
          originPattern: err.originPattern,
          error: err.message,
        });
      }
      const msg = err instanceof Error ? err.message : String(err);
      if (/Cannot access contents of the page|Host permission needed/i.test(msg)) {
        setShowPermissionHelper(true);
      }
      setErrorMessage(msg);
      setStatusMessage('');
      appendLog(`ERROR: ${msg}`);
    } finally {
      setBusy(false);
    }
  };

  /**
   * Discovers all accessible conversations in the sidebar/platform and sequentially clicks/navigates
   * through EVERY conversation directly from the Side Panel (no MV3 Service Worker sleep drops!),
   * with a visible on-screen cursor + highlight ring, live logs, IndexedDB checkpoints, Pause/Resume & Stop.
   */
  const handleDiscoverAndExtractAll = async () => {
    setErrorMessage('');
    const okPerm = await ensureKnownOriginPermissionOnGesture();
    if (!okPerm) return;

    if (!canRunDirectScripting()) {
      setErrorMessage('Bulk auto-navigation requires running inside Chrome Extension context.');
      return;
    }

    setBusy(true);
    setBulkRunning(true);
    setBulkPaused(false);
    setBulkItemStatus({});
    setShowLogs(true);
    bulkAbortRef.current = false;
    bulkPausedRef.current = false;
    setStatusMessage('Discovering conversations in sidebar...');
    appendLog(`Starting Discover & Auto-Navigate All on ${descriptor.name} (direct tab mode)...`);

    const startingTab = await getActiveTabDirect().catch(() => null);
    const targetTabId = startingTab?.id ?? activeTabId;
    bulkTabIdRef.current = targetTabId;
    const startingUrl = startingTab?.url || activeUrl;
    const jobId = `job_${Date.now()}`;
    let job: ExtractionJob = {
      id: jobId,
      platform: activePlatform,
      mode: 'bulk',
      status: 'running',
      startedAt: new Date().toISOString(),
      progress: {
        conversationsDiscovered: 0,
        conversationsCompleted: 0,
        messagesExtracted: 0,
        filesDownloaded: 0,
        failedFiles: 0,
        retryAttempts: 0,
        warnings: [],
        partialExport: false,
      },
    };

    try {
      const { tabId, data: discData } = await discoverAllChatsDirect(targetTabId, {
        isAborted: () => bulkAbortRef.current,
        includeProjects: true,
        onStage: (stage, detail) => {
          setStatusMessage(`[${stage}] ${detail}`);
          appendLog(`  · ${stage}: ${detail}`);
        },
      });
      bulkTabIdRef.current = tabId;

      const rawList = (discData.conversations ?? []) as DiscoveredConversationSummary[];
      const seenKeys = new Set<string>();
      const list = rawList.filter((c) => {
        const key = `${c.id}|${c.url}`.toLowerCase();
        const idKey = `id:${c.id}`.toLowerCase();
        if (seenKeys.has(key) || seenKeys.has(idKey)) return false;
        seenKeys.add(key);
        seenKeys.add(idKey);
        return true;
      });
      if (list.length !== rawList.length) {
        appendLog(`Removed ${rawList.length - list.length} duplicate sidebar entr(ies).`);
      }
      const discoveredProjects = discData.projects ?? [];
      for (const proj of discoveredProjects) {
        await library.saveProject(proj);
      }
      setDiscoveredChats(list);
      appendLog(`Discovered ${list.length} conversation(s) and ${discoveredProjects.length} project(s)/Gem(s).`);

      if (list.length === 0) {
        setStatusMessage('No sidebar conversations found — open the site sidebar (or extracting current chat instead).');
        setBulkRunning(false);
        setBusy(false);
        await handleExtractActiveTab();
        return;
      }

      setBulkTotal(list.length);
      setBulkCompleted(0);
      job.progress!.conversationsDiscovered = list.length;
      await library.saveJob(job);
      await refreshLibrary();
      setActiveTab('jobs');

      let totalMsgs = 0;
      let totalBlobs = 0;
      let completed = 0;
      let failed = 0;
      const extractedThisRun: NormalizedConversation[] = [];

      for (let i = 0; i < list.length; i += 1) {
        if (bulkAbortRef.current) {
          appendLog('Bulk extraction stopped by user.');
          break;
        }
        while (bulkPausedRef.current && !bulkAbortRef.current) {
          await new Promise((r) => setTimeout(r, 250));
        }
        if (bulkAbortRef.current) break;

        const item = list[i]!;
        setBulkCurrentLabel(`${i + 1}/${list.length}: ${item.title || item.id}`);
        setBulkItemStatus((prev) => ({ ...prev, [item.id]: 'running' }));
        setStatusMessage(`Opening & extracting (${i + 1}/${list.length}): ${item.title || item.id}`);
        appendLog(`[${i + 1}/${list.length}] Opening "${item.title || item.id}" (${item.url})`);

        let lastStage = '';
        let scrollTicks = 0;
        try {
          const res = await openAndExtractChatDirect(tabId, item, i, list.length, {
            isAborted: () => bulkAbortRef.current,
            waitMs: 700,
            onStage: (stage, detail) => {
              setStatusMessage(`[${i + 1}/${list.length} · ${stage}] ${detail}`);
              if (stage === 'scrolling') {
                scrollTicks += 1;
                if (scrollTicks === 1 || scrollTicks % 4 === 0) {
                  appendLog(`  · ${stage}: ${detail}`);
                }
              } else if (stage !== lastStage || stage === 'stalled' || stage === 'navigate') {
                appendLog(`  · ${stage}: ${detail}`);
              }
              lastStage = stage;
            },
          });

          const conv = res.data.conversation;
          if (!conv.title || conv.title === 'Gemini' || conv.title === 'Claude' || conv.title === 'ChatGPT') {
            conv.title = item.title || conv.title;
          }
          if (item.projectId && !conv.projectId) {
            conv.projectId = item.projectId;
          }
          const savedBlobs = await persistCapturedBlobs(conv, res.data.capturedBlobs);
          totalBlobs += savedBlobs;
          await library.saveConversation(conv);
          for (const proj of res.data.projects ?? []) {
            await library.saveProject(proj);
          }
          extractedThisRun.push(conv);
          setLatestExtracted(conv);
          completed += 1;
          totalMsgs += conv.messages.length;
          job.progress!.conversationsCompleted = completed;
          job.progress!.messagesExtracted = totalMsgs;
          job.progress!.filesDownloaded = totalBlobs;
          setBulkItemStatus((prev) => ({ ...prev, [item.id]: `ok:${conv.messages.length}` }));
          appendLog(
            `  OK (${res.method}, ${Math.round((res.openMs + res.hydrateMs + res.extractMs) / 1000)}s) "${conv.title}" -> ${conv.messages.length} msg(s), ${conv.artifacts?.length ?? 0} art, ${savedBlobs} file(s) (${conv.extractionReport?.completeness ?? 'unverified'})`
          );
          for (const w of (conv.extractionReport?.warnings ?? []).filter((x) => !x.startsWith('[scroll]'))) {
            appendLog(`  note: ${w}`);
          }
        } catch (itemErr) {
          const msg = itemErr instanceof Error ? itemErr.message : String(itemErr);
          if (msg === '__STOPPED_BY_USER__' || bulkAbortRef.current) {
            appendLog('  Stopped by user.');
            setBulkItemStatus((prev) => ({ ...prev, [item.id]: 'stopped' }));
            break;
          }
          failed += 1;
          job.progress!.failedFiles = failed;
          setBulkItemStatus((prev) => ({ ...prev, [item.id]: `err:${msg.slice(0, 60)}` }));
          appendLog(`  WARN failed "${item.title || item.id}": ${msg}`);
        }

        setBulkCompleted(completed);
        await library.saveJob(job);
        await refreshLibrary();
        if (i + 1 < list.length && !bulkAbortRef.current) {
          await new Promise((r) => setTimeout(r, 450));
        }
      }

      await hidePageOverlayDirect(tabId);

      if (job.progress) {
        job.progress.partialExport = bulkAbortRef.current || failed > 0;
      }
      job = {
        ...job,
        status: bulkAbortRef.current ? 'cancelled' : 'done',
        finishedAt: new Date().toISOString(),
      };
      await library.saveJob(job);
      await refreshLibrary();
      appendLog(
        `Job ${job.status}: ${completed}/${list.length} chats saved (${totalMsgs} msgs, ${totalBlobs} images/files), ${failed} failed.`
      );

      if (startingUrl && startingUrl.startsWith('https://') && !bulkAbortRef.current) {
        await navigateTabDirect(tabId, startingUrl).catch(() => {});
      }

      if (autoSaveZip && extractedThisRun.length > 0 && !bulkAbortRef.current) {
        try {
          setStatusMessage('Building ZIP archive & opening Save As dialog...');
          const built = await buildSessionArchiveZip({
            conversations: extractedThisRun,
            projects: library.listProjects(),
            blobs: library.getBlobStore(),
            redactSecretsEnabled,
          });
          const fname = buildExportFilename(extractedThisRun, 'zip');
          downloadBlob(new Blob([built.zipBytes as BlobPart], { type: 'application/zip' }), fname, true);
          appendLog(`Opened Save As dialog for ${fname} (${built.filesCount} files, SHA-256 verified).`);
        } catch (zipErr) {
          appendLog(`WARN auto-ZIP export failed: ${zipErr instanceof Error ? zipErr.message : String(zipErr)}`);
        }
      }

      setStatusMessage(
        bulkAbortRef.current
          ? `Stopped after extracting ${completed}/${list.length} chat(s) (${totalMsgs} messages saved).`
          : `Finished! Extracted ${completed}/${list.length} chat(s) (${totalMsgs} msgs, ${totalBlobs} images/files).`
      );
    } catch (err) {
      if (err instanceof TabPermissionError) {
        handlePermissionErrorResponse({
          needsPermission: true,
          originPattern: err.originPattern,
          error: err.message,
        });
      }
      const msg = err instanceof Error ? err.message : String(err);
      setErrorMessage(msg);
      setStatusMessage('');
      appendLog(`ERROR: ${msg}`);
      job = { ...job, status: 'failed', finishedAt: new Date().toISOString() };
      await library.saveJob(job).catch(() => {});
      await refreshLibrary();
    } finally {
      if (bulkTabIdRef.current !== undefined) {
        await hidePageOverlayDirect(bulkTabIdRef.current);
      }
      setBulkRunning(false);
      setBulkPaused(false);
      setBulkCurrentLabel('');
      setBusy(false);
    }
  };

  const handleRunDiagnostics = async () => {
    setErrorMessage('');
    const okPerm = await ensureKnownOriginPermissionOnGesture();
    if (!okPerm) return;

    setBusy(true);
    try {
      if (canRunDirectScripting()) {
        const report = await diagnoseActiveTabDirect(activeTabId);
        setDiagReport(report);
        appendLog(`Diagnostics: ${report.message}`);
      } else {
        if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) {
          throw new Error('Diagnostics require Chrome Extension tab context.');
        }
        const resp = await chrome.runtime.sendMessage({ type: 'DIAGNOSE_ACTIVE_TAB' });
        if (!resp?.ok) {
          handlePermissionErrorResponse(resp);
          throw new Error(resp?.error || 'Diagnostics failed.');
        }
        setDiagReport(resp.data as AdapterDiagnosticReport);
        appendLog(`Diagnostics: ${(resp.data as AdapterDiagnosticReport).message}`);
      }
    } catch (err) {
      if (err instanceof TabPermissionError) {
        handlePermissionErrorResponse({
          needsPermission: true,
          originPattern: err.originPattern,
          error: err.message,
        });
      }
      setErrorMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleImportOfficialJson = async (ev: React.ChangeEvent<HTMLInputElement>) => {
    const file = ev.target.files?.[0];
    if (!file) return;
    setBusy(true);
    setErrorMessage('');
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as unknown;
      let imported: NormalizedConversation[] = [];
      const first = Array.isArray(parsed)
        ? (parsed[0] as Record<string, unknown> | undefined)
        : (parsed as Record<string, unknown>);
      if (first && 'mapping' in first) {
        imported = importChatGptOfficialExport(parsed);
      } else if (first && ('chat_messages' in first || 'uuid' in first)) {
        imported = importClaudeOfficialExport(parsed);
      } else if (first && JSON.stringify(first).includes('"parts"')) {
        imported = importGeminiTakeoutExport(parsed);
      } else {
        const list = Array.isArray(parsed) ? parsed : [parsed];
        imported = list.map((item) => migrateLegacyCaptureToConversation(item as Record<string, unknown>));
      }
      for (const c of imported) {
        await library.saveConversation(c);
      }
      await refreshLibrary();
      if (imported[0]) {
        setSelectedConvId(imported[0].id);
        setLatestExtracted(imported[0]);
      }
      setStatusMessage(`Imported ${imported.length} conversation(s) from ${file.name}.`);
    } catch (err) {
      setErrorMessage(`Import failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(false);
      ev.target.value = '';
    }
  };

  const handleExport = async (targets: NormalizedConversation[], fmtOverride?: ExportFormat) => {
    if (targets.length === 0) {
      setErrorMessage('No conversations available to export.');
      return;
    }
    const fmt = fmtOverride ?? exportFormat;
    setBusy(true);
    setErrorMessage('');
    try {
      const first = targets[0]!;
      if (fmt === 'zip') {
        const built = await buildSessionArchiveZip({
          conversations: targets,
          projects: library.listProjects(),
          blobs: library.getBlobStore(),
          redactSecretsEnabled,
        });
        const fname = buildExportFilename(targets, 'zip');
        downloadBlob(new Blob([built.zipBytes as BlobPart], { type: 'application/zip' }), fname, true);
        setStatusMessage(`Exported ${fname} (${built.filesCount} files, SHA-256 verified).`);
      } else if (fmt === 'md') {
        const fname = buildExportFilename([first], 'md');
        downloadBlob(new Blob([formatConversationMarkdown(first)], { type: 'text/markdown' }), fname, true);
        setStatusMessage(`Exported ${fname}`);
      } else if (fmt === 'json') {
        const fname = buildExportFilename(targets, 'json');
        downloadBlob(new Blob([JSON.stringify(targets, null, 2)], { type: 'application/json' }), fname, true);
        setStatusMessage(`Exported ${fname} (${targets.length} conversation(s)).`);
      } else if (fmt === 'jsonl') {
        const fname = buildExportFilename([first], 'jsonl');
        downloadBlob(new Blob([formatConversationJsonl(first)], { type: 'application/x-ndjson' }), fname, true);
        setStatusMessage(`Exported ${fname}`);
      } else if (fmt === 'html') {
        const fname = buildExportFilename([first], 'html');
        downloadBlob(new Blob([formatConversationHtml(first)], { type: 'text/html' }), fname, true);
        setStatusMessage(`Exported XSS-safe ${fname}`);
      } else if (fmt === 'txt') {
        const fname = buildExportFilename([first], 'txt');
        downloadBlob(new Blob([formatConversationPlainText(first)], { type: 'text/plain' }), fname, true);
        setStatusMessage(`Exported ${fname}`);
      } else if (fmt === 'csv') {
        const fname = buildExportFilename(targets, 'csv');
        downloadBlob(new Blob([formatConversationsCsv(targets)], { type: 'text/csv' }), fname, true);
        setStatusMessage(`Exported ${fname} (${targets.length} rows).`);
      } else if (fmt === 'docx') {
        const fname = buildExportFilename([first], 'document.xml');
        downloadBlob(
          new Blob([formatConversationDocxXml(first)], { type: 'application/xml' }),
          fname,
          true
        );
        setStatusMessage(`Exported ${fname}`);
      }
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleSubmitInteraction = async () => {
    if (!userAuthorized || !promptDraft.trim()) return;
    const okPerm = await ensureKnownOriginPermissionOnGesture();
    if (!okPerm) return;

    setBusy(true);
    setErrorMessage('');
    try {
      const actionId = `act_${Date.now()}`;
      const resp = await chrome.runtime.sendMessage({
        type: 'INTERACT_ACTIVE_TAB',
        payload: {
          actionId,
          platform: activePlatform,
          prompt: promptDraft.trim(),
          userAuthorized: true,
        },
      });
      if (!resp?.ok || !resp.data?.ok) {
        handlePermissionErrorResponse(resp);
        throw new Error(resp?.data?.error || resp?.error || 'Interaction failed.');
      }
      setStatusMessage(`Interaction ${actionId} completed.`);
      setPromptDraft('');
      setUserAuthorized(false);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleToggleVoiceCapture = async () => {
    setErrorMessage('');
    if (voiceActive) {
      await chrome.runtime?.sendMessage?.({ type: 'STOP_TAB_AUDIO_CAPTURE' }).catch(() => {});
      setVoiceActive(false);
      setVoiceNotice('Stopped tab audio capture cleanly.');
      return;
    }
    const ctrl = new VoiceInteropController(activePlatform, voiceLang);
    const check = ctrl.startSession({ mode: 'tab_audio_capture', userGesture: true, permissionGranted: true });
    if (!check.ok) {
      setErrorMessage(check.error || 'Voice capture unavailable on this platform.');
      return;
    }
    if (!activeTabId) {
      setErrorMessage('No active tab ID available for tab audio capture.');
      return;
    }
    const resp = await chrome.runtime?.sendMessage?.({
      type: 'START_TAB_AUDIO_CAPTURE',
      tabId: activeTabId,
    });
    if (resp?.ok) {
      setVoiceActive(true);
      setVoiceNotice('Recording active tab output audio (platform_native, local only).');
    } else {
      setErrorMessage(resp?.error || 'Grant optional tabCapture permission in Settings first.');
    }
  };

  const handlePushToBrainOs = async (conv: NormalizedConversation) => {
    setBusy(true);
    setErrorMessage('');
    const res = await pushConversationToBrainOs(bridgePolicy, conv);
    setBusy(false);
    if (res.ok) {
      setStatusMessage(`Synced '${conv.title ?? conv.id}' to local Brain OS.`);
    } else {
      setErrorMessage(res.error || 'Brain OS bridge refused push.');
    }
  };

  const transferPreview = useMemo(() => {
    if (!selectedConversation) return null;
    return buildTransferPackage({
      mode: transferMode,
      destinationPlatform: transferDest,
      conversation: selectedConversation,
      redactSecretsBeforeTransfer: redactSecretsEnabled,
    });
  }, [selectedConversation, transferMode, transferDest, redactSecretsEnabled]);

  const navItems: Array<{ id: TabKey; label: string; icon: React.ReactNode }> = [
    { id: 'dashboard', label: 'Home', icon: <Pulse size={15} weight="regular" /> },
    { id: 'extract', label: 'Extract', icon: <DownloadSimple size={15} weight="regular" /> },
    { id: 'interact', label: 'Bridge', icon: <ArrowsLeftRight size={15} weight="regular" /> },
    { id: 'archive', label: 'Library', icon: <Archive size={15} weight="regular" /> },
    { id: 'jobs', label: 'Jobs', icon: <ListChecks size={15} weight="regular" /> },
  ];

  const activeOriginPattern = originFromUrl(activeUrl);
  const currentSiteHasAccess =
    hostGranted ||
    (activePlatform !== 'generic' &&
      descriptor.optionalHostPermissions.length > 0 &&
      descriptor.optionalHostPermissions.every((o) => isOriginPatternGranted(o, grantedOrigins))) ||
    (activeOriginPattern ? isOriginPatternGranted(activeOriginPattern, grantedOrigins) : false);

  return (
    <div className="flex min-h-[100dvh] flex-col bg-[#090d16] text-slate-100">
      {/* Header */}
      <header className="flex items-center justify-between border-b border-slate-800 bg-[#0f172a] px-3.5 py-2.5">
        <div className="flex items-center gap-2">
          <div className="flex h-6 w-6 items-center justify-center rounded bg-emerald-500/15 text-emerald-400">
            <Plug size={15} weight="bold" />
          </div>
          <div>
            <h1 className="text-sm font-semibold tracking-tight text-slate-100">AI Session Bridge</h1>
            <p className="truncate text-[11px] text-slate-400">Local-first portability workbench · build {typeof __BUILD_ID__ === 'string' ? __BUILD_ID__ : 'dev'}</p>
          </div>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={syncPermissionsAndTab}
            aria-label="Refresh active tab status"
            title="Refresh active tab status"
            className="inline-flex items-center justify-center rounded border border-slate-700 bg-slate-800 p-1 text-slate-300 transition hover:bg-slate-700"
          >
            <ArrowsClockwise size={14} />
          </button>
          <button
            type="button"
            onClick={() => chrome.runtime?.openOptionsPage?.()}
            className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-2 py-1 text-xs font-medium text-slate-200 transition hover:border-slate-600 hover:bg-slate-700"
            title="Permissions & Brain OS Settings"
          >
            <GearSix size={14} />
            <span>Settings</span>
          </button>
        </div>
      </header>

      {/* Mandatory Visible Recording Indicator (Never Silent!) */}
      {voiceActive && (
        <div
          role="status"
          className="flex items-center justify-between border-b border-red-900/60 bg-red-950/80 px-3.5 py-2 text-xs text-red-100"
        >
          <span className="flex items-center gap-2 font-medium">
            <span className="inline-block h-2 w-2 rounded-full bg-red-500" />
            Recording tab audio (local only)
          </span>
          <button
            type="button"
            onClick={handleToggleVoiceCapture}
            className="rounded bg-red-600 px-2 py-0.5 text-xs font-semibold text-white hover:bg-red-500"
          >
            Stop
          </button>
        </div>
      )}

      {/* Single-line Navigation */}
      <nav aria-label="Workspace views" className="grid grid-cols-5 border-b border-slate-800 bg-[#0f172a]">
        {navItems.map((item) => {
          const active = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              aria-current={active ? 'page' : undefined}
              onClick={() => {
                setActiveTab(item.id);
                syncPermissionsAndTab();
              }}
              className={`flex items-center justify-center gap-1.5 border-b-2 py-2 text-xs font-medium whitespace-nowrap transition ${
                active
                  ? 'border-emerald-500 text-emerald-400'
                  : 'border-transparent text-slate-400 hover:text-slate-200'
              }`}
            >
              {item.icon}
              <span>{item.label}</span>
            </button>
          );
        })}
      </nav>

      {/* Inline Status / Error Feedback + Instant 1-Click Permission Grant */}
      {(statusMessage || errorMessage || showPermissionHelper) && (
        <div className="space-y-1.5 px-3.5 pt-2.5">
          {statusMessage && (
            <div className="flex items-center gap-2 rounded border border-emerald-800/70 bg-emerald-950/50 px-2.5 py-1.5 text-xs text-emerald-200">
              <CheckCircle size={15} className="shrink-0 text-emerald-400" />
              <span>{statusMessage}</span>
            </div>
          )}
          {errorMessage && (
            <div className="flex items-start gap-2 rounded border border-rose-800/70 bg-rose-950/50 px-2.5 py-1.5 text-xs text-rose-200">
              <WarningCircle size={15} className="mt-0.5 shrink-0 text-rose-400" />
              <span>{errorMessage}</span>
            </div>
          )}
          {showPermissionHelper && (
            <div className="space-y-2 rounded-lg border border-amber-700/70 bg-amber-950/40 p-2.5 text-xs text-amber-100">
              <div className="flex items-center gap-1.5 font-semibold text-amber-200">
                <Key size={14} weight="bold" />
                <span>Grant Site Permission in 1 Click</span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {needsPermissionOrigin && (
                  <button
                    type="button"
                    onClick={async () => {
                      const ok = await requestOriginsInline([needsPermissionOrigin], descriptor.name, false);
                      if (ok) await handleExtractActiveTab();
                    }}
                    className="rounded bg-emerald-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-emerald-500"
                  >
                    Grant {descriptor.name} & Retry
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => requestOriginsInline(ALL_AI_ORIGINS, 'all supported AI sites', true)}
                  className="rounded bg-amber-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-amber-500"
                >
                  Allow All Supported AI Sites
                </button>
                {QUICK_GRANT_PLATFORMS.map((pid) => {
                  const p = PLATFORM_REGISTRY[pid];
                  return (
                    <button
                      key={pid}
                      type="button"
                      onClick={() => requestOriginsInline(p.optionalHostPermissions, p.name, true)}
                      className="rounded border border-slate-700 bg-slate-800 px-2 py-1 text-[11px] font-medium text-slate-200 hover:bg-slate-700"
                    >
                      Grant {p.name.replace(/^Google\s+/, '')}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Main Content */}
      <main className="flex-1 space-y-3 overflow-y-auto p-3.5">
        {activeTab === 'dashboard' && (
          <>
            <section className="rounded-lg border border-slate-800 bg-[#0f172a] p-3">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-[11px] font-medium text-slate-400">Detected Active Platform</div>
                  <div className="mt-0.5 text-sm font-semibold text-slate-100">{descriptor.name}</div>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  {currentSiteHasAccess ? (
                    <span className="rounded border border-emerald-700/60 bg-emerald-950/60 px-2 py-0.5 text-[11px] font-medium text-emerald-300">
                      Access Granted
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        if (activeOriginPattern) {
                          requestOriginsInline([activeOriginPattern], descriptor.name, true);
                        } else {
                          requestOriginsInline(ALL_AI_ORIGINS, 'all supported AI sites', true);
                        }
                      }}
                      className="rounded border border-amber-600/70 bg-amber-950/70 px-2 py-0.5 text-[11px] font-semibold text-amber-200 hover:bg-amber-900/70"
                    >
                      Grant Access
                    </button>
                  )}
                </div>
              </div>
              {activeUrl ? (
                <p className="mt-1 truncate text-[11px] text-slate-400" title={activeUrl}>
                  {activeUrl}
                </p>
              ) : (
                <p className="mt-1 text-[11px] text-slate-400">
                  Click &ldquo;Grant Access&rdquo; or &ldquo;Extract Current Chat&rdquo; on an AI tab to connect.
                </p>
              )}

              <div className="mt-3 space-y-2">
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={handleExtractActiveTab}
                    className="inline-flex flex-1 items-center justify-center gap-1.5 rounded bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white whitespace-nowrap transition hover:bg-emerald-500 active:scale-[0.98] disabled:opacity-50"
                  >
                    <DownloadSimple size={15} weight="bold" />
                    <span>{busy && !bulkRunning ? 'Scrolling & Extracting...' : 'Extract Current Chat'}</span>
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={handleRunDiagnostics}
                    className="inline-flex items-center justify-center gap-1 rounded border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs font-medium text-slate-200 whitespace-nowrap hover:bg-slate-700 disabled:opacity-50"
                  >
                    <ShieldCheck size={15} />
                    <span>Diagnose</span>
                  </button>
                </div>

                {/* One-Click Auto-Navigate & Extract ALL Sidebar Chats */}
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleDiscoverAndExtractAll}
                  className="inline-flex w-full items-center justify-center gap-1.5 rounded border border-emerald-700/70 bg-emerald-950/50 px-3 py-1.5 text-xs font-semibold text-emerald-200 whitespace-nowrap transition hover:bg-emerald-900/60 active:scale-[0.98] disabled:opacity-50"
                >
                  <Stack size={15} weight="bold" />
                  <span>Extract All Chats (View All + Projects)</span>
                </button>

                <label className="flex items-center gap-2 pt-0.5 text-[11px] text-slate-300">
                  <input
                    type="checkbox"
                    checked={autoSaveZip}
                    onChange={(e) => {
                      const next = e.target.checked;
                      setAutoSaveZip(next);
                      chrome.storage?.local?.set({ autoSaveZip: next });
                    }}
                    className="accent-emerald-500"
                  />
                  <span>Auto-prompt Save As ZIP with proper name on finish</span>
                </label>
              </div>

              {diagReport && (
                <div className="mt-2.5 rounded border border-slate-800 bg-slate-950 px-2.5 py-1.5 text-[11px] text-slate-300">
                  <span className={diagReport.ok ? 'text-emerald-400' : 'text-amber-400'}>
                    Adapter Diagnostics: {diagReport.ok ? 'HEALTHY' : 'DRIFT DETECTED'}
                  </span>{' '}
                  — {diagReport.message}
                </div>
              )}
            </section>

            {/* Unmistakable Latest Extracted Chat Proof Card */}
            {latestExtracted && (
              <section className="space-y-2 rounded-lg border border-emerald-800/60 bg-[#0f172a] p-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-[11px] font-medium text-emerald-400">Latest Extracted Chat</div>
                    <div className="truncate text-xs font-semibold text-slate-100">
                      {latestExtracted.title || latestExtracted.id}
                    </div>
                  </div>
                  <span className="shrink-0 rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-medium uppercase text-emerald-300">
                    {latestExtracted.messages.length} msgs
                  </span>
                </div>
                {latestExtracted.messages.length > 0 && (
                  <div className="space-y-1 rounded border border-slate-800 bg-slate-950 p-2 text-[11px] text-slate-300">
                    <div className="truncate">
                      <span className="font-semibold text-slate-400">First:</span>{' '}
                      {previewMessageText(latestExtracted.messages[0]) || '(non-text block)'}
                    </div>
                    {latestExtracted.messages.length > 1 && (
                      <div className="truncate">
                        <span className="font-semibold text-slate-400">Latest:</span>{' '}
                        {previewMessageText(
                          latestExtracted.messages[latestExtracted.messages.length - 1]
                        ) || '(non-text block)'}
                      </div>
                    )}
                  </div>
                )}
                <div className="flex gap-1.5">
                  <button
                    type="button"
                    onClick={() => handleExport([latestExtracted], 'zip')}
                    className="flex-1 rounded bg-emerald-600 px-2 py-1 text-[11px] font-semibold text-white hover:bg-emerald-500"
                  >
                    Download ZIP
                  </button>
                  <button
                    type="button"
                    onClick={() => handleExport([latestExtracted], 'md')}
                    className="rounded border border-slate-700 bg-slate-800 px-2 py-1 text-[11px] font-medium text-slate-200 hover:bg-slate-700"
                  >
                    .md
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveTab('archive')}
                    className="rounded border border-slate-700 bg-slate-800 px-2 py-1 text-[11px] font-medium text-slate-200 hover:bg-slate-700"
                  >
                    Library
                  </button>
                </div>
              </section>
            )}

            <section className="grid grid-cols-3 gap-2">
              <div className="rounded-lg border border-slate-800 bg-[#0f172a] p-2.5">
                <div className="text-[11px] text-slate-400">Saved Chats</div>
                <div className="tabular-nums mt-0.5 text-lg font-semibold text-slate-100">
                  {stats?.conversationCount ?? 0}
                </div>
              </div>
              <div className="rounded-lg border border-slate-800 bg-[#0f172a] p-2.5">
                <div className="text-[11px] text-slate-400">Messages</div>
                <div className="tabular-nums mt-0.5 text-lg font-semibold text-slate-100">
                  {stats?.messageCount ?? 0}
                </div>
              </div>
              <div className="rounded-lg border border-slate-800 bg-[#0f172a] p-2.5">
                <div className="text-[11px] text-slate-400">Dedup Blobs</div>
                <div className="tabular-nums mt-0.5 text-lg font-semibold text-slate-100">
                  {stats?.blobCount ?? 0}
                </div>
              </div>
            </section>

            {/* Collapsible Live Extraction & Scroll Debug Log */}
            {extractionLogs.length > 0 && (
              <section className="rounded-lg border border-slate-800 bg-[#0f172a] p-2.5">
                <button
                  type="button"
                  onClick={() => setShowLogs((v) => !v)}
                  className="flex w-full items-center justify-between text-xs font-medium text-slate-300"
                >
                  <span className="inline-flex items-center gap-1.5">
                    <TerminalWindow size={14} className="text-emerald-400" />
                    <span>Extraction &amp; Scroll Log ({extractionLogs.length})</span>
                  </span>
                  <span className="text-[11px] text-slate-400">{showLogs ? 'Hide' : 'Show'}</span>
                </button>
                {showLogs && (
                  <pre className="mt-2 max-h-40 overflow-auto rounded bg-slate-950 p-2 font-mono text-[10px] leading-relaxed text-slate-300">
                    {extractionLogs.join('\n')}
                  </pre>
                )}
              </section>
            )}

            <section className="rounded-lg border border-slate-800 bg-[#0f172a] p-3">
              <div className="text-xs font-semibold text-slate-200">Platform Capabilities ({descriptor.name})</div>
              <div className="mt-2 grid grid-cols-2 gap-1.5 text-[11px]">
                <div className="flex justify-between rounded bg-slate-950 px-2 py-1">
                  <span className="text-slate-400">Artifacts</span>
                  <span className={isCapabilityAvailable(descriptor.capabilities.createArtifacts) ? 'text-emerald-400' : 'text-slate-500'}>
                    {descriptor.capabilities.createArtifacts.replace(/_/g, ' ')}
                  </span>
                </div>
                <div className="flex justify-between rounded bg-slate-950 px-2 py-1">
                  <span className="text-slate-400">Projects</span>
                  <span className={isCapabilityAvailable(descriptor.capabilities.projectKnowledge) ? 'text-emerald-400' : 'text-slate-500'}>
                    {descriptor.capabilities.projectKnowledge.replace(/_/g, ' ')}
                  </span>
                </div>
                <div className="flex justify-between rounded bg-slate-950 px-2 py-1">
                  <span className="text-slate-400">Tab Voice</span>
                  <span className={voiceCaps.canCaptureTabOutputAudio ? 'text-emerald-400' : 'text-slate-500'}>
                    {voiceCaps.canCaptureTabOutputAudio ? 'capture only' : 'unsupported'}
                  </span>
                </div>
                <div className="flex justify-between rounded bg-slate-950 px-2 py-1">
                  <span className="text-slate-400">Brain OS</span>
                  <span className={bridgePolicy.enabled ? 'text-emerald-400' : 'text-slate-400'}>
                    {bridgePolicy.enabled ? 'enabled' : 'standalone'}
                  </span>
                </div>
              </div>
            </section>
          </>
        )}

        {activeTab === 'extract' && (
          <section className="space-y-3 rounded-lg border border-slate-800 bg-[#0f172a] p-3">
            <div>
              <label htmlFor="extract-mode" className="block text-xs font-medium text-slate-300">
                Extraction Scope
              </label>
              <select
                id="extract-mode"
                value={extractMode}
                onChange={(e) => setExtractMode(e.target.value as typeof extractMode)}
                className="mt-1 w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100"
              >
                <option value="current">Current Conversation (Scroll Up + Extract)</option>
                <option value="bulk">All Accessible Platform Conversations (Auto-Navigate)</option>
                <option value="project">Accessible Project / Gems + Conversations</option>
                <option value="selected">Selected Library Conversation</option>
              </select>
            </div>

            <div className="flex gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  if (extractMode === 'bulk' || extractMode === 'project') {
                    handleDiscoverAndExtractAll();
                  } else if (extractMode === 'selected' && selectedConversation) {
                    handleExport([selectedConversation]);
                  } else {
                    handleExtractActiveTab();
                  }
                }}
                className="inline-flex flex-1 items-center justify-center gap-1.5 rounded bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white whitespace-nowrap hover:bg-emerald-500 disabled:opacity-50"
              >
                <Stack size={15} weight="bold" />
                <span>
                  {extractMode === 'bulk' || extractMode === 'project'
                    ? 'Auto-Navigate & Extract All'
                    : extractMode === 'selected'
                      ? 'Export Selected'
                      : 'Extract Current Chat'}
                </span>
              </button>
            </div>

            <div className="border-t border-slate-800 pt-3">
              <label htmlFor="export-fmt" className="block text-xs font-medium text-slate-300">
                Output Archive Format
              </label>
              <select
                id="export-fmt"
                value={exportFormat}
                onChange={(e) => setExportFormat(e.target.value as ExportFormat)}
                className="mt-1 w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100"
              >
                <option value="zip">Complete Archive (.zip + SHA-256 + blobs)</option>
                <option value="md">Markdown (.md with frontmatter)</option>
                <option value="json">Normalized JSON (.json v1.0.0)</option>
                <option value="jsonl">Streaming Messages (.jsonl)</option>
                <option value="html">XSS-Safe Standalone HTML (.html)</option>
                <option value="docx">WordprocessingML (.document.xml)</option>
                <option value="csv">Summary Table (.csv)</option>
                <option value="txt">Plain Text (.txt)</option>
              </select>
            </div>

            <label className="flex items-center gap-2 text-xs text-slate-300">
              <input
                type="checkbox"
                checked={redactSecretsEnabled}
                onChange={(e) => setRedactSecretsEnabled(e.target.checked)}
                className="accent-emerald-500"
              />
              <span>Automatically redact API keys, JWTs &amp; private keys</span>
            </label>

            <div className="flex gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => handleExport(conversations)}
                className="inline-flex flex-1 items-center justify-center gap-1.5 rounded border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-semibold text-slate-100 whitespace-nowrap hover:bg-slate-700 disabled:opacity-50"
              >
                <DownloadSimple size={15} weight="bold" />
                <span>Download Saved Archive ({conversations.length})</span>
              </button>
            </div>

            <div className="border-t border-slate-800 pt-3">
              <label htmlFor="official-import" className="block text-xs font-medium text-slate-300">
                Import Official Platform Export (ChatGPT / Claude / Gemini JSON)
              </label>
              <p className="mt-0.5 text-[11px] text-slate-400">
                Zero-DOM lossless import directly from official provider export archives.
              </p>
              <label
                htmlFor="official-import"
                className="mt-2 flex cursor-pointer items-center justify-center gap-1.5 rounded border border-dashed border-slate-700 bg-slate-950 px-3 py-2 text-xs font-medium text-slate-200 hover:border-emerald-600"
              >
                <UploadSimple size={15} />
                <span>Choose Official Export JSON</span>
              </label>
              <input
                id="official-import"
                type="file"
                accept=".json,.jsonl"
                onChange={handleImportOfficialJson}
                className="sr-only"
              />
            </div>
          </section>
        )}

        {activeTab === 'interact' && (
          <div className="space-y-3">
            {/* Cross-Platform Prompt Submission */}
            <section className="space-y-2.5 rounded-lg border border-slate-800 bg-[#0f172a] p-3">
              <div className="text-xs font-semibold text-slate-200">
                User-Authorized Interaction ({descriptor.name})
              </div>
              {!isCapabilityAvailable(descriptor.capabilities.receiveText) ? (
                <p className="text-xs text-slate-400">
                  Interactive submission is disabled for generic/unsupported surfaces.
                </p>
              ) : (
                <>
                  <label htmlFor="prompt-draft" className="block text-xs text-slate-300">
                    Prompt Text
                  </label>
                  <textarea
                    id="prompt-draft"
                    rows={3}
                    value={promptDraft}
                    onChange={(e) => setPromptDraft(e.target.value)}
                    placeholder="Enter prompt or load a prepared transfer package below..."
                    className="w-full rounded border border-slate-700 bg-slate-950 p-2 text-xs text-slate-100 placeholder:text-slate-500"
                  />
                  <label className="flex items-start gap-2 text-[11px] text-slate-300">
                    <input
                      type="checkbox"
                      checked={userAuthorized}
                      onChange={(e) => setUserAuthorized(e.target.checked)}
                      className="mt-0.5 accent-emerald-500"
                    />
                    <span>I explicitly authorize submitting this prompt to {descriptor.name} in my active tab.</span>
                  </label>
                  <button
                    type="button"
                    disabled={busy || !userAuthorized || !promptDraft.trim()}
                    onClick={handleSubmitInteraction}
                    className="inline-flex w-full items-center justify-center gap-1.5 rounded bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white whitespace-nowrap hover:bg-emerald-500 disabled:opacity-40"
                  >
                    <PaperPlaneTilt size={15} weight="bold" />
                    <span>Submit Authorized Prompt</span>
                  </button>
                </>
              )}
            </section>

            {/* Universal Conversation Transfer */}
            <section className="space-y-2 rounded-lg border border-slate-800 bg-[#0f172a] p-3">
              <div className="text-xs font-semibold text-slate-200">Cross-Platform Transfer Packager</div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label htmlFor="xfer-dest" className="block text-[11px] text-slate-400">Destination</label>
                  <select
                    id="xfer-dest"
                    value={transferDest}
                    onChange={(e) => setTransferDest(e.target.value as PlatformId)}
                    className="mt-1 w-full rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-100"
                  >
                    {ALL_AI_PLATFORMS.map((p) => (
                      <option key={p.id} value={p.id}>{p.name}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="xfer-mode" className="block text-[11px] text-slate-400">Transfer Mode</label>
                  <select
                    id="xfer-mode"
                    value={transferMode}
                    onChange={(e) => setTransferMode(e.target.value as TransferMode)}
                    className="mt-1 w-full rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-100"
                  >
                    <option value="context_efficient">Context-Efficient</option>
                    <option value="full">Full Verbatim</option>
                    <option value="selected">Selected Items</option>
                    <option value="project">Project Package</option>
                  </select>
                </div>
              </div>
              {transferPreview && (
                <div className="rounded border border-slate-800 bg-slate-950 p-2 text-[11px] text-slate-300">
                  <div>
                    Disclosure: <span className="tabular-nums font-medium">{transferPreview.disclosure.messageCountIncluded}</span> msgs ·{' '}
                    <span className="tabular-nums font-medium">{transferPreview.disclosure.artifactCountIncluded}</span> artifacts ·{' '}
                    <span className="tabular-nums text-emerald-400">{transferPreview.disclosure.secretsRedactedCount}</span> secrets scrubbed
                  </div>
                  <button
                    type="button"
                    onClick={() => setPromptDraft(transferPreview.promptText)}
                    className="mt-2 rounded border border-slate-700 bg-slate-800 px-2.5 py-1 text-xs font-medium text-slate-100 hover:bg-slate-700"
                  >
                    Load into Prompt Editor
                  </button>
                </div>
              )}
            </section>

            {/* Honest Voice Interop */}
            <section className="space-y-2 rounded-lg border border-slate-800 bg-[#0f172a] p-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-200">Voice &amp; Tab Audio</span>
                <select
                  aria-label="Voice language"
                  value={voiceLang}
                  onChange={(e) => setVoiceLang(e.target.value as SupportedVoiceLanguage)}
                  className="rounded border border-slate-700 bg-slate-950 px-2 py-0.5 text-[11px] text-slate-200"
                >
                  <option value="auto-en-ar-tr">EN / AR / TR</option>
                  <option value="en">English</option>
                  <option value="ar">Arabic</option>
                  <option value="tr">Turkish</option>
                </select>
              </div>
              <p className="text-[11px] leading-relaxed text-slate-400">{voiceCaps.honestNotice}</p>
              {voiceCaps.canCaptureTabOutputAudio && (
                <button
                  type="button"
                  onClick={handleToggleVoiceCapture}
                  className={`inline-flex w-full items-center justify-center gap-1.5 rounded px-3 py-1.5 text-xs font-semibold text-white whitespace-nowrap ${
                    voiceActive ? 'bg-red-600 hover:bg-red-500' : 'border border-slate-700 bg-slate-800 hover:bg-slate-700'
                  }`}
                >
                  {voiceActive ? <Stop size={15} weight="bold" /> : <Microphone size={15} weight="bold" />}
                  <span>{voiceActive ? 'Stop Tab Audio Capture' : 'Capture Active Tab Output Audio'}</span>
                </button>
              )}
              {voiceNotice && <p className="text-[11px] text-emerald-300">{voiceNotice}</p>}
            </section>
          </div>
        )}

        {activeTab === 'archive' && (
          <section className="space-y-2.5">
            <div className="flex gap-1.5">
              <div className="relative flex-1">
                <MagnifyingGlass size={14} className="pointer-events-none absolute top-2 left-2.5 text-slate-500" />
                <input
                  type="search"
                  aria-label="Search saved conversations"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search conversations, code, artifacts..."
                  className="w-full rounded border border-slate-700 bg-slate-950 py-1.5 pr-2 pl-8 text-xs text-slate-100 placeholder:text-slate-500"
                />
              </div>
              <select
                aria-label="Filter by platform"
                value={platformFilter}
                onChange={(e) => setPlatformFilter(e.target.value)}
                className="rounded border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs text-slate-100"
              >
                <option value="">All</option>
                {ALL_AI_PLATFORMS.map((p) => (
                  <option key={p.id} value={p.id}>{p.name}</option>
                ))}
              </select>
            </div>

            <div className="flex items-center justify-between text-[11px] text-slate-400">
              <label className="flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={artifactsOnly}
                  onChange={(e) => setArtifactsOnly(e.target.checked)}
                  className="accent-emerald-500"
                />
                <span>Artifacts only</span>
              </label>
              <span className="tabular-nums">
                {filteredConversations.length} result(s) · {duplicateGroups.length} duplicate group(s)
              </span>
            </div>

            {filteredConversations.length === 0 ? (
              <div className="rounded-lg border border-slate-800 bg-[#0f172a] p-5 text-center">
                <p className="text-xs font-medium text-slate-300">No archived sessions yet</p>
                <p className="mt-1 text-[11px] text-slate-400">
                  Extract the current tab, auto-navigate all sidebar chats, or import an official ChatGPT, Claude, or Gemini export JSON.
                </p>
              </div>
            ) : (
              <ul className="space-y-2">
                {filteredConversations.map((c) => (
                  <li
                    key={c.id}
                    className={`rounded-lg border p-2.5 transition ${
                      selectedConversation?.id === c.id
                        ? 'border-emerald-600 bg-[#0f172a]'
                        : 'border-slate-800 bg-[#0f172a] hover:border-slate-700'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => setSelectedConvId(c.id)}
                        className="text-left text-xs font-semibold text-slate-100 hover:text-emerald-400"
                      >
                        {c.title || c.id}
                      </button>
                      <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-medium uppercase text-slate-300">
                        {c.platform}
                      </span>
                    </div>
                    <div className="tabular-nums mt-1 text-[11px] text-slate-400">
                      {c.messages.length} msgs · {c.artifacts?.length ?? 0} artifacts ·{' '}
                      {c.extractionReport?.completeness ?? 'unverified'}
                    </div>
                    <div className="mt-2 flex gap-1.5">
                      <button
                        type="button"
                        onClick={() => handleExport([c])}
                        className="rounded border border-slate-700 bg-slate-800 px-2 py-1 text-[11px] font-medium text-slate-200 hover:bg-slate-700"
                      >
                        Export
                      </button>
                      {bridgePolicy.enabled && (
                        <button
                          type="button"
                          onClick={() => handlePushToBrainOs(c)}
                          className="rounded border border-emerald-700/70 bg-emerald-950/60 px-2 py-1 text-[11px] font-medium text-emerald-300 hover:bg-emerald-900/60"
                        >
                          Send to Brain OS
                        </button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}

        {activeTab === 'jobs' && (
          <section className="space-y-2.5">
            {bulkRunning && (
              <div className="space-y-2 rounded-lg border border-emerald-700/70 bg-emerald-950/30 p-3 text-xs">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-emerald-300">
                    {bulkPaused ? 'Bulk Auto-Navigate Paused' : 'Auto-Navigating & Extracting...'}
                  </span>
                  <span className="tabular-nums text-[11px] text-slate-200">
                    {bulkCompleted}/{bulkTotal}
                  </span>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded bg-slate-800">
                  <div
                    className="h-full bg-emerald-500 transition-all"
                    style={{ width: `${bulkTotal > 0 ? Math.round((bulkCompleted / bulkTotal) * 100) : 0}%` }}
                  />
                </div>
                {bulkCurrentLabel && (
                  <p className="truncate text-[11px] text-slate-300">{bulkCurrentLabel}</p>
                )}
                <div className="flex gap-1.5">
                  {!bulkPaused ? (
                    <button
                      type="button"
                      onClick={() => {
                        bulkPausedRef.current = true;
                        setBulkPaused(true);
                      }}
                      className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-2.5 py-1 text-[11px] text-slate-200 hover:bg-slate-700"
                    >
                      <Pause size={12} /> Pause
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        bulkPausedRef.current = false;
                        setBulkPaused(false);
                      }}
                      className="inline-flex items-center gap-1 rounded bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-emerald-500"
                    >
                      <Play size={12} /> Resume
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      bulkAbortRef.current = true;
                      bulkPausedRef.current = false;
                      setBulkPaused(false);
                      setStatusMessage('Stopping…');
                      cancelTabExtractionDirect(bulkTabIdRef.current ?? activeTabId).catch(() => {});
                    }}
                    className="inline-flex items-center gap-1 rounded bg-rose-700 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-rose-600"
                  >
                    <Stop size={12} /> Stop
                  </button>
                </div>
              </div>
            )}

            <button
              type="button"
              disabled={busy}
              onClick={handleDiscoverAndExtractAll}
              className="inline-flex w-full items-center justify-center gap-1.5 rounded bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white whitespace-nowrap hover:bg-emerald-500 disabled:opacity-50"
            >
              <Stack size={15} weight="bold" />
              <span>Discover &amp; Auto-Navigate All Sidebar Chats</span>
            </button>

            {discoveredChats.length > 0 && (
              <div className="rounded-lg border border-slate-800 bg-[#0f172a] p-2.5 text-[11px] text-slate-300">
                <div className="font-semibold text-slate-200">
                  Last Discovered Sidebar List ({discoveredChats.length})
                </div>
                <ul className="mt-1.5 max-h-36 space-y-1 overflow-auto text-slate-400">
                  {discoveredChats.slice(0, 30).map((d) => {
                    const st = bulkItemStatus[d.id];
                    return (
                      <li key={d.id} title={d.url} className="flex items-center justify-between gap-2">
                        <span className="truncate">• {d.title || d.id}</span>
                        {st && (
                          <span
                            className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium ${
                              st.startsWith('ok:')
                                ? 'bg-emerald-950 text-emerald-300'
                                : st === 'running'
                                  ? 'bg-amber-950 text-amber-300'
                                  : 'bg-rose-950 text-rose-300'
                            }`}
                          >
                            {st.startsWith('ok:')
                              ? `${st.slice(3)} msgs`
                              : st.startsWith('err:')
                                ? 'failed'
                                : st}
                          </span>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}

            {extractionLogs.length > 0 && (
              <div className="rounded-lg border border-slate-800 bg-[#0f172a] p-2.5 text-[11px]">
                <div className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 font-semibold text-slate-200">
                    <TerminalWindow size={14} className="text-emerald-400" />
                    <span>Live Run Log ({extractionLogs.length})</span>
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        navigator.clipboard?.writeText(extractionLogs.join('\n')).catch(() => {});
                        setStatusMessage('Copied run log to clipboard.');
                      }}
                      className="rounded border border-slate-700 bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300 hover:bg-slate-700"
                    >
                      Copy
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowLogs((v) => !v)}
                      className="text-[10px] text-slate-400 hover:text-slate-200"
                    >
                      {showLogs ? 'Hide' : 'Show'}
                    </button>
                  </div>
                </div>
                {showLogs && (
                  <pre className="mt-1.5 max-h-44 overflow-auto rounded border border-slate-800 bg-slate-950 p-2 font-mono text-[10px] leading-relaxed text-slate-300">
                    {extractionLogs.join('\n')}
                  </pre>
                )}
              </div>
            )}

            {jobs.length === 0 ? (
              <div className="rounded-lg border border-slate-800 bg-[#0f172a] p-5 text-center">
                <p className="text-xs font-medium text-slate-300">No bulk extraction jobs yet</p>
                <p className="mt-1 text-[11px] text-slate-400">
                  Open the left sidebar on Gemini, ChatGPT, or Claude and click &ldquo;Discover &amp; Auto-Navigate All Sidebar Chats&rdquo; above.
                </p>
              </div>
            ) : (
              jobs.map((job) => (
                <div key={job.id} className="rounded-lg border border-slate-800 bg-[#0f172a] p-3 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-slate-100">
                      {job.platform} ({job.id})
                    </span>
                    <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] uppercase text-emerald-300">
                      {job.status}
                    </span>
                  </div>
                  {job.progress && (
                    <div className="tabular-nums mt-1.5 grid grid-cols-2 gap-1 text-[11px] text-slate-400">
                      <span>Completed: {job.progress.conversationsCompleted}/{job.progress.conversationsDiscovered}</span>
                      <span>Messages: {job.progress.messagesExtracted}</span>
                      <span>Files OK: {job.progress.filesDownloaded}</span>
                      <span>Failed / Retries: {job.progress.failedFiles} / {job.progress.retryAttempts}</span>
                    </div>
                  )}
                </div>
              ))
            )}
          </section>
        )}
      </main>
    </div>
  );
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <SidePanelApp />
  </React.StrictMode>
);
