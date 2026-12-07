import React, { useEffect, useState } from 'react';
import ReactDOM from 'react-dom/client';
import { CheckCircle, Plug, ShieldCheck, Trash } from '@phosphor-icons/react';
import '../sidepanel/style.css';
import { listPlatformsByPriority, type PlatformId } from '@/core/capabilities/registry';
import {
  DEFAULT_BRAIN_OS_POLICY,
  buildNativeMessagingHostManifest,
  isStrictLoopbackEndpoint,
  type BrainOsPermissionPolicy,
} from '@/core/bridge/brain-os-bridge';
import { LocalKnowledgeLibrary } from '@/core/storage/library';

function isOriginPatternGranted(pattern: string, granted: Set<string>): boolean {
  if (granted.has(pattern)) return true;
  try {
    const clean = pattern.replace(/\*$/, '');
    const u = new URL(clean);
    return granted.has(`${u.origin}/*`);
  } catch {
    return false;
  }
}

function OptionsApp() {
  const [policy, setPolicy] = useState<BrainOsPermissionPolicy>(DEFAULT_BRAIN_OS_POLICY);
  const [savedNotice, setSavedNotice] = useState<string>('');
  const [errorNotice, setErrorNotice] = useState<string>('');
  const [grantedOrigins, setGrantedOrigins] = useState<Set<string>>(new Set());

  const platforms = listPlatformsByPriority();
  const allPlatformOrigins = Array.from(
    new Set(platforms.flatMap((p) => p.optionalHostPermissions))
  );
  const grantedPlatformCount = platforms.filter((p) =>
    p.optionalHostPermissions.every((o) => isOriginPatternGranted(o, grantedOrigins))
  ).length;

  useEffect(() => {
    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      chrome.storage.local.get(['brainOsPolicy'], (res) => {
        if (res?.brainOsPolicy) {
          setPolicy({ ...DEFAULT_BRAIN_OS_POLICY, ...(res.brainOsPolicy as Partial<BrainOsPermissionPolicy>) });
        }
      });
    }
    const syncPerms = () => {
      if (typeof chrome !== 'undefined' && chrome.permissions?.getAll) {
        chrome.permissions.getAll((perms) => {
          setGrantedOrigins(new Set(perms.origins ?? []));
        });
      }
    };
    syncPerms();
    chrome.permissions?.onAdded?.addListener(syncPerms);
    chrome.permissions?.onRemoved?.addListener(syncPerms);
    return () => {
      chrome.permissions?.onAdded?.removeListener(syncPerms);
      chrome.permissions?.onRemoved?.removeListener(syncPerms);
    };
  }, []);

  const toggleHostPermission = async (origins: string[], currentlyGranted: boolean) => {
    if (typeof chrome === 'undefined' || !chrome.permissions) return;
    setErrorNotice('');
    try {
      if (currentlyGranted) {
        await chrome.permissions.remove({ origins });
        setSavedNotice(`Revoked access for ${origins.join(', ')}.`);
      } else {
        const ok = await chrome.permissions.request({ origins });
        setSavedNotice(
          ok
            ? `Granted access for ${origins.join(', ')}.`
            : 'Permission request was dismissed.'
        );
      }
      chrome.permissions.getAll((perms) => setGrantedOrigins(new Set(perms.origins ?? [])));
    } catch (err) {
      setErrorNotice(err instanceof Error ? err.message : String(err));
    }
  };

  const handleAllowAllPlatforms = async () => {
    if (typeof chrome === 'undefined' || !chrome.permissions) return;
    setErrorNotice('');
    try {
      const ok = await chrome.permissions.request({
        origins: allPlatformOrigins,
        permissions: ['tabs'],
      });
      chrome.permissions.getAll((perms) => setGrantedOrigins(new Set(perms.origins ?? [])));
      setSavedNotice(
        ok
          ? `Granted access to all ${platforms.length} supported AI platforms and automatic tab detection.`
          : 'Permission prompt was dismissed — no new sites were granted.'
      );
    } catch (err) {
      setErrorNotice(err instanceof Error ? err.message : String(err));
    }
  };

  const handleRevokeAllPlatforms = async () => {
    if (typeof chrome === 'undefined' || !chrome.permissions) return;
    setErrorNotice('');
    try {
      await chrome.permissions.remove({ origins: allPlatformOrigins });
      chrome.permissions.getAll((perms) => setGrantedOrigins(new Set(perms.origins ?? [])));
      setSavedNotice('Revoked all optional AI platform host permissions.');
    } catch (err) {
      setErrorNotice(err instanceof Error ? err.message : String(err));
    }
  };

  const toggleBridgePlatform = (id: PlatformId) => {
    setPolicy((prev) => {
      const has = prev.allowedPlatforms.includes(id);
      return {
        ...prev,
        allowedPlatforms: has
          ? prev.allowedPlatforms.filter((p) => p !== id)
          : [...prev.allowedPlatforms, id],
      };
    });
  };

  const handleSave = () => {
    setErrorNotice('');
    if (policy.enabled && policy.transport === 'loopback_http' && !isStrictLoopbackEndpoint(policy.loopbackUrl)) {
      setErrorNotice('Loopback URL must strictly target http://127.0.0.1:<port> (>= 1024).');
      return;
    }
    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      chrome.storage.local.set({ brainOsPolicy: policy }, () => {
        setSavedNotice('Permissions and Brain OS bridge policy saved locally.');
      });
    } else {
      setSavedNotice('Policy validated.');
    }
  };

  const handleClearLibrary = async () => {
    const lib = new LocalKnowledgeLibrary('ai_session_bridge_v1');
    await lib.open();
    await lib.clearAll();
    setSavedNotice('All local archived conversations and checkpoints cleared.');
  };

  const extId = typeof chrome !== 'undefined' && chrome.runtime?.id ? chrome.runtime.id : '<EXTENSION_ID>';

  return (
    <main className="mx-auto min-h-[100dvh] max-w-3xl space-y-6 bg-[#090d16] p-6 text-slate-100">
      <header className="border-b border-slate-800 pb-4">
        <div className="flex items-center gap-2 text-emerald-400">
          <ShieldCheck size={20} weight="bold" />
          <h1 className="text-lg font-semibold tracking-tight text-slate-100">
            AI Session Bridge — Privacy, Permissions & Brain OS Bridge
          </h1>
        </div>
        <p className="mt-1 text-sm text-slate-400">
          100% local-first. Zero telemetry, zero credential collection, and least-privilege optional host permissions.
        </p>
      </header>

      {savedNotice && (
        <div className="flex items-center gap-2 rounded border border-emerald-800 bg-emerald-950/60 px-3 py-2 text-xs text-emerald-200">
          <CheckCircle size={15} className="text-emerald-400" />
          <span>{savedNotice}</span>
        </div>
      )}
      {errorNotice && (
        <div className="rounded border border-rose-800 bg-rose-950/60 px-3 py-2 text-xs text-rose-200">
          {errorNotice}
        </div>
      )}

      {/* Per-Platform Optional Host Permissions */}
      <section className="rounded-lg border border-slate-800 bg-[#0f172a] p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-100">
              Optional Platform Host Permissions ({grantedPlatformCount}/{platforms.length} granted)
            </h2>
            <p className="mt-0.5 text-xs text-slate-400">
              Grant individual AI platforms below or enable all supported AI sites in one click for seamless extraction, scroll loading, and multi-chat sync.
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={handleAllowAllPlatforms}
              className="rounded bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-emerald-500 active:scale-[0.98]"
            >
              Allow All Supported AI Sites
            </button>
            {grantedPlatformCount > 0 && (
              <button
                type="button"
                onClick={handleRevokeAllPlatforms}
                className="rounded border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs font-medium text-slate-300 hover:bg-slate-700"
              >
                Revoke All
              </button>
            )}
          </div>
        </div>
        <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
          {platforms.map((p) => {
            const granted = p.optionalHostPermissions.every((o) => isOriginPatternGranted(o, grantedOrigins));
            return (
              <div
                key={p.id}
                className="flex items-center justify-between rounded border border-slate-800 bg-slate-950 px-3 py-2 text-xs"
              >
                <div>
                  <div className="font-medium text-slate-100">{p.name}</div>
                  <div className="text-[11px] text-slate-400">Priority {p.priority} · {p.hosts[0]}</div>
                </div>
                <button
                  type="button"
                  onClick={() => toggleHostPermission(p.optionalHostPermissions, granted)}
                  className={`rounded px-2.5 py-1 text-xs font-medium ${
                    granted
                      ? 'border border-emerald-700 bg-emerald-950 text-emerald-300'
                      : 'border border-slate-700 bg-slate-800 text-slate-200 hover:bg-slate-700'
                  }`}
                >
                  {granted ? 'Granted' : 'Grant'}
                </button>
              </div>
            );
          })}
        </div>
      </section>

      {/* Optional Brain OS Bridge Boundary */}
      <section className="space-y-3 rounded-lg border border-slate-800 bg-[#0f172a] p-4">
        <div className="flex items-center gap-2">
          <Plug size={16} className="text-emerald-400" />
          <h2 className="text-sm font-semibold text-slate-100">Optional Brain OS Local Bridge</h2>
        </div>
        <p className="text-xs text-slate-400">
          Disabled by default. Browser extraction privileges are strictly separated from external provider transfer, personal conversations, file imports, and voice access.
        </p>

        <label className="flex items-center gap-2 text-xs font-medium text-slate-200">
          <input
            type="checkbox"
            checked={policy.enabled}
            onChange={(e) => setPolicy({ ...policy, enabled: e.target.checked })}
            className="accent-emerald-500"
          />
          <span>Enable authenticated local Brain OS bridge (127.0.0.1 / Native Messaging only)</span>
        </label>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor="loopback-url" className="block text-xs text-slate-300">Loopback Endpoint</label>
            <input
              id="loopback-url"
              type="text"
              value={policy.loopbackUrl}
              onChange={(e) => setPolicy({ ...policy, loopbackUrl: e.target.value })}
              className="mt-1 w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100"
            />
          </div>
          <div>
            <label htmlFor="brain-token" className="block text-xs text-slate-300">X-Brain-Token</label>
            <input
              id="brain-token"
              type="password"
              value={policy.token}
              onChange={(e) => setPolicy({ ...policy, token: e.target.value })}
              placeholder="Paste token from ~/.config/brain-os/capture.token"
              className="mt-1 w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 gap-2 pt-1 text-xs sm:grid-cols-2">
          <label className="flex items-center gap-2 text-slate-300">
            <input
              type="checkbox"
              checked={policy.allowFileImports}
              onChange={(e) => setPolicy({ ...policy, allowFileImports: e.target.checked })}
              className="accent-emerald-500"
            />
            <span>Allow file & artifact imports</span>
          </label>
          <label className="flex items-center gap-2 text-slate-300">
            <input
              type="checkbox"
              checked={policy.allowPersonalConversations}
              onChange={(e) => setPolicy({ ...policy, allowPersonalConversations: e.target.checked })}
              className="accent-emerald-500"
            />
            <span>Allow personal conversations</span>
          </label>
          <label className="flex items-center gap-2 text-slate-300">
            <input
              type="checkbox"
              checked={policy.allowExternalTransfer}
              onChange={(e) => setPolicy({ ...policy, allowExternalTransfer: e.target.checked })}
              className="accent-emerald-500"
            />
            <span>Allow cross-provider transfers (separate privilege)</span>
          </label>
          <label className="flex items-center gap-2 text-slate-300">
            <input
              type="checkbox"
              checked={policy.allowVoiceInterop}
              onChange={(e) => setPolicy({ ...policy, allowVoiceInterop: e.target.checked })}
              className="accent-emerald-500"
            />
            <span>Allow voice/audio bridge interoperability</span>
          </label>
        </div>

        <div>
          <div className="text-xs font-medium text-slate-300">Authorized Platforms for Brain OS</div>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {platforms.slice(0, 8).map((p) => {
              const on = policy.allowedPlatforms.includes(p.id);
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => toggleBridgePlatform(p.id)}
                  className={`rounded border px-2 py-1 text-xs ${
                    on
                      ? 'border-emerald-600 bg-emerald-950/60 text-emerald-300'
                      : 'border-slate-700 bg-slate-950 text-slate-400'
                  }`}
                >
                  {p.name}
                </button>
              );
            })}
          </div>
        </div>

        <details className="rounded border border-slate-800 bg-slate-950 p-2.5 text-xs">
          <summary className="cursor-pointer font-medium text-slate-300">
            Chrome Native Messaging Host Manifest (`com.brain_os.session_bridge`)
          </summary>
          <pre className="mt-2 overflow-x-auto text-[11px] text-slate-400">
            {JSON.stringify(buildNativeMessagingHostManifest(extId), null, 2)}
          </pre>
        </details>

        <div className="flex items-center justify-between pt-2">
          <button
            type="button"
            onClick={handleSave}
            className="rounded bg-emerald-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500"
          >
            Save Settings
          </button>
          <button
            type="button"
            onClick={handleClearLibrary}
            className="inline-flex items-center gap-1.5 rounded border border-rose-800/70 bg-rose-950/40 px-3 py-1.5 text-xs font-medium text-rose-300 hover:bg-rose-900/50"
          >
            <Trash size={14} />
            <span>Clear Local Archive</span>
          </button>
        </div>
      </section>
    </main>
  );
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <OptionsApp />
  </React.StrictMode>
);
