import React, { useEffect, useMemo, useState } from 'react';
import ReactDOM from 'react-dom/client';
import {
  Archive,
  ArrowsLeftRight,
  CheckCircle,
  DownloadSimple,
  GearSix,
  ListChecks,
  MagnifyingGlass,
  Microphone,
  PaperPlaneTilt,
  Pause,
  Play,
  Plug,
  Pulse,
  ShieldCheck,
  Stop,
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
} from '@/core/schema';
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

type TabKey = 'dashboard' | 'extract' | 'interact' | 'archive' | 'jobs';
type ExportFormat = 'zip' | 'md' | 'json' | 'jsonl' | 'html' | 'txt' | 'csv' | 'docx';

const library = new LocalKnowledgeLibrary('ai_session_bridge_v1');

function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function SidePanelApp() {
  const [activeTab, setActiveTab] = useState<TabKey>('dashboard');
  const [activePlatform, setActivePlatform] = useState<PlatformId>('generic');
  const [activeUrl, setActiveUrl] = useState<string>('');
  const [activeTabId, setActiveTabId] = useState<number | undefined>(undefined);
  const [conversations, setConversations] = useState<NormalizedConversation[]>([]);
  const [stats, setStats] = useState<LibraryStorageStats | null>(null);
  const [jobs, setJobs] = useState<ExtractionJob[]>([]);
  const [statusMessage, setStatusMessage] = useState<string>('');
  const [errorMessage, setErrorMessage] = useState<string>('');
  const [busy, setBusy] = useState<boolean>(false);
  const [diagReport, setDiagReport] = useState<AdapterDiagnosticReport | null>(null);

  // Extract controls
  const [exportFormat, setExportFormat] = useState<ExportFormat>('zip');
  const [redactSecretsEnabled, setRedactSecretsEnabled] = useState<boolean>(true);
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

  const refreshLibrary = async () => {
    setConversations(library.listConversations());
    setJobs(library.listJobs());
    setStats(await library.getStats());
  };

  useEffect(() => {
    (async () => {
      await library.open();
      await refreshLibrary();
      if (typeof chrome !== 'undefined' && chrome.storage?.local) {
        chrome.storage.local.get(['brainOsPolicy'], (res) => {
          if (res?.brainOsPolicy) {
            setBridgePolicy({ ...DEFAULT_BRAIN_OS_POLICY, ...(res.brainOsPolicy as Partial<BrainOsPermissionPolicy>) });
          }
        });
      }
      if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
        chrome.runtime.sendMessage({ type: 'GET_ACTIVE_TAB_INFO' }, (resp) => {
          if (resp?.ok) {
            setActivePlatform((resp.platform as PlatformId) || 'generic');
            setActiveUrl(String(resp.url || ''));
            setActiveTabId(typeof resp.tabId === 'number' ? resp.tabId : undefined);
          }
        });
      }
    })();
  }, []);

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

  const handleExtractActiveTab = async () => {
    setBusy(true);
    setErrorMessage('');
    setStatusMessage('Extracting conversation from active tab...');
    try {
      if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) {
        throw new Error('Active tab extraction requires running inside Chrome Extension context.');
      }
      const resp = await chrome.runtime.sendMessage({ type: 'EXTRACT_ACTIVE_TAB' });
      if (!resp?.ok || !resp.data?.conversation) {
        throw new Error(resp?.error || 'Could not extract conversation from active tab.');
      }
      const conv = resp.data.conversation as NormalizedConversation;
      await library.saveConversation(conv);
      for (const proj of resp.data.projects ?? []) {
        await library.saveProject(proj);
      }
      setSelectedConvId(conv.id);
      await refreshLibrary();
      setStatusMessage(
        `Extracted ${conv.messages.length} messages (${conv.extractionReport?.completeness ?? 'unverified'}).`
      );
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
      setStatusMessage('');
    } finally {
      setBusy(false);
    }
  };

  const handleRunDiagnostics = async () => {
    setBusy(true);
    setErrorMessage('');
    try {
      if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) {
        throw new Error('Diagnostics require Chrome Extension tab context.');
      }
      const resp = await chrome.runtime.sendMessage({ type: 'DIAGNOSE_ACTIVE_TAB' });
      if (!resp?.ok) throw new Error(resp?.error || 'Diagnostics failed.');
      setDiagReport(resp.data as AdapterDiagnosticReport);
    } catch (err) {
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
      const first = Array.isArray(parsed) ? (parsed[0] as Record<string, unknown> | undefined) : (parsed as Record<string, unknown>);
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
      if (imported[0]) setSelectedConvId(imported[0].id);
      setStatusMessage(`Imported ${imported.length} conversation(s) from ${file.name}.`);
    } catch (err) {
      setErrorMessage(`Import failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(false);
      ev.target.value = '';
    }
  };

  const handleExport = async (targets: NormalizedConversation[]) => {
    if (targets.length === 0) {
      setErrorMessage('No conversations available to export.');
      return;
    }
    setBusy(true);
    setErrorMessage('');
    try {
      const first = targets[0]!;
      if (exportFormat === 'zip') {
        const built = await buildSessionArchiveZip({
          conversations: targets,
          projects: library.listProjects(),
          blobs: library.getBlobStore(),
          redactSecretsEnabled,
        });
        downloadBlob(new Blob([built.zipBytes as BlobPart], { type: 'application/zip' }), `ai-session-archive-${Date.now()}.zip`);
        setStatusMessage(`Exported ZIP archive (${built.filesCount} files, SHA-256 verified).`);
      } else if (exportFormat === 'md') {
        downloadBlob(new Blob([formatConversationMarkdown(first)], { type: 'text/markdown' }), `${first.id}.md`);
        setStatusMessage(`Exported ${first.id}.md`);
      } else if (exportFormat === 'json') {
        downloadBlob(new Blob([JSON.stringify(targets, null, 2)], { type: 'application/json' }), `conversations-${Date.now()}.json`);
        setStatusMessage(`Exported JSON (${targets.length} conversation(s)).`);
      } else if (exportFormat === 'jsonl') {
        downloadBlob(new Blob([formatConversationJsonl(first)], { type: 'application/x-ndjson' }), `${first.id}.jsonl`);
        setStatusMessage(`Exported ${first.id}.jsonl`);
      } else if (exportFormat === 'html') {
        downloadBlob(new Blob([formatConversationHtml(first)], { type: 'text/html' }), `${first.id}.html`);
        setStatusMessage(`Exported XSS-safe ${first.id}.html`);
      } else if (exportFormat === 'txt') {
        downloadBlob(new Blob([formatConversationPlainText(first)], { type: 'text/plain' }), `${first.id}.txt`);
        setStatusMessage(`Exported ${first.id}.txt`);
      } else if (exportFormat === 'csv') {
        downloadBlob(new Blob([formatConversationsCsv(targets)], { type: 'text/csv' }), `sessions-${Date.now()}.csv`);
        setStatusMessage(`Exported summary CSV (${targets.length} rows).`);
      } else if (exportFormat === 'docx') {
        downloadBlob(new Blob([formatConversationDocxXml(first)], { type: 'application/xml' }), `${first.id}.document.xml`);
        setStatusMessage(`Exported WordprocessingML XML for ${first.id}.`);
      }
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleSubmitInteraction = async () => {
    if (!userAuthorized || !promptDraft.trim()) return;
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
            <p className="text-[11px] text-slate-400">Local-first portability workbench</p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => chrome.runtime?.openOptionsPage?.()}
          className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-2 py-1 text-xs font-medium text-slate-200 transition hover:border-slate-600 hover:bg-slate-700"
          title="Permissions & Brain OS Settings"
        >
          <GearSix size={14} />
          <span>Settings</span>
        </button>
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
              onClick={() => setActiveTab(item.id)}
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

      {/* Inline Status / Error Feedback */}
      {(statusMessage || errorMessage) && (
        <div className="px-3.5 pt-2.5">
          {statusMessage && (
            <div className="flex items-center gap-2 rounded border border-emerald-800/70 bg-emerald-950/50 px-2.5 py-1.5 text-xs text-emerald-200">
              <CheckCircle size={15} className="shrink-0 text-emerald-400" />
              <span>{statusMessage}</span>
            </div>
          )}
          {errorMessage && (
            <div className="mt-1.5 flex items-center gap-2 rounded border border-rose-800/70 bg-rose-950/50 px-2.5 py-1.5 text-xs text-rose-200">
              <WarningCircle size={15} className="shrink-0 text-rose-400" />
              <span>{errorMessage}</span>
            </div>
          )}
        </div>
      )}

      {/* Main Content */}
      <main className="flex-1 space-y-3 overflow-y-auto p-3.5">
        {activeTab === 'dashboard' && (
          <>
            <section className="rounded-lg border border-slate-800 bg-[#0f172a] p-3">
              <div className="flex items-center justify-between">
                <div>
                  <div className="text-[11px] font-medium text-slate-400">Detected Active Platform</div>
                  <div className="mt-0.5 text-sm font-semibold text-slate-100">{descriptor.name}</div>
                </div>
                <span className="rounded border border-emerald-700/60 bg-emerald-950/60 px-2 py-0.5 text-[11px] font-medium text-emerald-300">
                  {descriptor.priority > 0 ? `Priority ${descriptor.priority}` : 'Fallback'}
                </span>
              </div>
              {activeUrl && (
                <p className="mt-1 truncate text-[11px] text-slate-400" title={activeUrl}>
                  {activeUrl}
                </p>
              )}
              <div className="mt-3 flex gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleExtractActiveTab}
                  className="inline-flex flex-1 items-center justify-center gap-1.5 rounded bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white whitespace-nowrap transition hover:bg-emerald-500 active:scale-[0.98] disabled:opacity-50"
                >
                  <DownloadSimple size={15} weight="bold" />
                  <span>Extract Current Chat</span>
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
              {diagReport && (
                <div className="mt-2.5 rounded border border-slate-800 bg-slate-950 px-2.5 py-1.5 text-[11px] text-slate-300">
                  <span className={diagReport.ok ? 'text-emerald-400' : 'text-amber-400'}>
                    Adapter Diagnostics: {diagReport.ok ? 'HEALTHY' : 'DRIFT DETECTED'}
                  </span>{' '}
                  — {diagReport.message}
                </div>
              )}
            </section>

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
                <option value="current">Current Conversation</option>
                <option value="selected">Selected Library Conversations</option>
                <option value="project">Accessible Project</option>
                <option value="bulk">All Accessible Platform Conversations</option>
              </select>
            </div>

            <div>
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
              <span>Automatically redact API keys, JWTs & private keys</span>
            </label>

            <div className="flex gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => handleExport(conversations)}
                className="inline-flex flex-1 items-center justify-center gap-1.5 rounded bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white whitespace-nowrap hover:bg-emerald-500 disabled:opacity-50"
              >
                <DownloadSimple size={15} weight="bold" />
                <span>Export ({conversations.length})</span>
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
                    {listPlatformsByPriority().map((p) => (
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
                <span className="text-xs font-semibold text-slate-200">Voice & Tab Audio</span>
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
                    voiceActive ? 'bg-red-600 hover:bg-red-500' : 'bg-slate-800 border border-slate-700 hover:bg-slate-700'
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
                {listPlatformsByPriority().map((p) => (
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
                  Extract the current tab or import an official ChatGPT, Claude, or Gemini export JSON.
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
          <section className="space-y-2">
            {jobs.length === 0 ? (
              <div className="rounded-lg border border-slate-800 bg-[#0f172a] p-5 text-center">
                <p className="text-xs font-medium text-slate-300">No bulk extraction jobs running</p>
                <p className="mt-1 text-[11px] text-slate-400">
                  Bulk jobs save checkpoints continuously so pause, resume, and browser restarts never lose work.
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
                  <div className="mt-2 flex gap-1.5">
                    <button type="button" className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-2 py-1 text-[11px] text-slate-200">
                      <Pause size={12} /> Pause
                    </button>
                    <button type="button" className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-2 py-1 text-[11px] text-slate-200">
                      <Play size={12} /> Resume
                    </button>
                  </div>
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
