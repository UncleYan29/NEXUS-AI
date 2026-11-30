import React, { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, Cpu, Download, FolderOpen, Loader2, RefreshCw, Trash2, XCircle } from 'lucide-react';
import type {
  LlamaRuntimeCandidate,
  LlamaRuntimeInfo,
  LlamaRuntimeInstallProgress,
  LlamaServerStatus,
} from '../types/nexus';
import { cleanIpcError, formatBytes } from '../utils/nexusLogic';
import {
  desktopRuntimeCancelInstall,
  desktopRuntimeCandidates,
  desktopRuntimeInstall,
  desktopRuntimeList,
  desktopRuntimePickCustom,
  desktopRuntimeRemove,
  desktopRuntimeSetActive,
  isDesktopRuntime,
} from '@desktop-bridge';

interface EngineRuntimeCardProps {
  llamaStatus: LlamaServerStatus | null;
  onChanged: () => void;
}

/** Same id the main process gives an installed build (see runtimeIdFor in electron/core). */
function candidateId(c: Pick<LlamaRuntimeCandidate, 'tag' | 'variant' | 'cudaVersion'>): string {
  return `${c.tag}-${c.variant}${c.cudaVersion ? `-${c.cudaVersion}` : ''}`.replace(/[^a-zA-Z0-9._-]/g, '_');
}

const VARIANT_LABEL: Record<string, string> = {
  cuda: 'NVIDIA CUDA',
  vulkan: 'Vulkan GPU',
  cpu: 'CPU only',
  custom: 'Custom binary',
};

/**
 * The built-in AI engine: NEXUS downloads and manages its own llama.cpp, so no other AI app is needed.
 */
export const EngineRuntimeCard: React.FC<EngineRuntimeCardProps> = ({ llamaStatus, onChanged }) => {
  const [installed, setInstalled] = useState<LlamaRuntimeInfo[]>([]);
  const [active, setActive] = useState<LlamaRuntimeInfo | null>(null);
  const [candidates, setCandidates] = useState<LlamaRuntimeCandidate[]>([]);
  const [selectedAsset, setSelectedAsset] = useState<string>('');
  const [progress, setProgress] = useState<LlamaRuntimeInstallProgress | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const res = await desktopRuntimeList();
    setInstalled(res.installed);
    setActive(res.active);
  }, []);

  const [checking, setChecking] = useState(false);
  const [checkResult, setCheckResult] = useState<string | null>(null);
  const loadCandidates = useCallback(async (force: boolean) => {
    setError(null);
    if (force) {
      setChecking(true);
      setCheckResult(null);
    }
    try {
      const list = await desktopRuntimeCandidates(force);
      setCandidates(list);
      const rec = list.find((c) => c.recommended) ?? list[0];
      if (rec) setSelectedAsset((prev) => (force ? rec.assetName : prev || rec.assetName));
      if (force) {
        const time = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        setCheckResult(
          rec
            ? `Checked at ${time}: latest build is ${rec.tag} (${list.length} Windows build${list.length === 1 ? '' : 's'} found).`
            : `Checked at ${time}: no Windows builds found.`,
        );
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? cleanIpcError(err.message) : 'Could not list engine builds.');
    } finally {
      if (force) setChecking(false);
    }
  }, []);

  useEffect(() => {
    if (!isDesktopRuntime()) return;
    void refresh();
    void loadCandidates(false);
  }, [refresh, loadCandidates]);

  if (!isDesktopRuntime()) return null;

  const install = async () => {
    if (!selectedAsset) return;
    setBusy(true);
    setError(null);
    try {
      await desktopRuntimeInstall(selectedAsset, setProgress);
      await refresh();
      onChanged();
    } catch (err: unknown) {
      setError(err instanceof Error ? cleanIpcError(err.message) : 'Engine installation failed.');
    } finally {
      setBusy(false);
    }
  };

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      await refresh();
      onChanged();
    } catch (err: unknown) {
      setError(err instanceof Error ? cleanIpcError(err.message) : 'Action failed.');
    } finally {
      setBusy(false);
    }
  };

  const selected = candidates.find((c) => c.assetName === selectedAsset);
  const selectedId = selected ? candidateId(selected) : null;
  const selectedIsActive = Boolean(active && selectedId === active.id);
  const selectedInstalled = installed.find((r) => r.id === selectedId) ?? null;
  const recommended = candidates.find((c) => c.recommended);
  const updateAvailable = Boolean(
    active && active.variant !== 'custom' && recommended && candidateId(recommended) !== active.id &&
      recommended.tag !== active.tag,
  );
  const totalSize = selected ? selected.assetSize + (selected.cudartSize || 0) : 0;
  const installing = busy && progress && progress.stage !== 'ready' && progress.stage !== 'error';

  return (
    <div data-testid="engine-runtime-card" className="nexus-card space-y-3 rounded-xl border border-[#1d3f70]/85 p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <Cpu className="h-5 w-5 text-sky-400" />
          <div>
            <div className="text-[11px] font-semibold tracking-[0.14em] text-sky-300">BUILT-IN AI ENGINE</div>
            <div className="mt-0.5 text-[12px] text-slate-200">
              {active ? (
                <>
                  <span className="mr-2 inline-flex items-center gap-1 rounded bg-emerald-500/20 px-1.5 py-0.5 text-[10.5px] font-semibold tracking-wider text-emerald-300">
                    <CheckCircle2 className="h-3 w-3" /> INSTALLED · READY
                  </span>
                  {active.tag} · {VARIANT_LABEL[active.variant]}
                  {active.cudaVersion ? ` ${active.cudaVersion}` : ''}
                  {updateAvailable && recommended ? (
                    <span className="ml-2 text-amber-300">Update available: {recommended.tag}</span>
                  ) : (
                    <span className="ml-2 text-slate-400">No need to install again. Load a model below to start.</span>
                  )}
                </>
              ) : llamaStatus?.binaryFound ? (
                'Using a llama-server found on this PC. Install the built-in engine to let NEXUS manage updates.'
              ) : (
                'Not installed yet. Install it once; after that NEXUS runs models fully offline.'
              )}
            </div>
          </div>
        </div>
        <button
          type="button"
          disabled={busy || checking}
          data-testid="check-builds"
          onClick={() => void loadCandidates(true)}
          className="inline-flex items-center gap-1 rounded-lg border border-[#1e4074] bg-[#08152b] px-2.5 py-1 text-[11px] font-medium text-sky-300 hover:border-sky-400 disabled:opacity-50"
        >
          <RefreshCw className={`h-3 w-3 ${checking ? 'animate-spin' : ''}`} />
          <span>{checking ? 'Checking…' : 'Check for builds'}</span>
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <select
          aria-label="Engine build"
          value={selectedAsset}
          disabled={busy || candidates.length === 0}
          onChange={(e) => setSelectedAsset(e.target.value)}
          className="min-w-0 flex-1 rounded-lg border border-[#1b3863] bg-[#040a16]/80 px-2.5 py-1.5 text-[11.5px] text-white focus:border-sky-400 focus:outline-none"
        >
          {candidates.length === 0 && <option value="">No builds listed yet</option>}
          {candidates.map((c) => (
            <option key={c.assetName} value={c.assetName}>
              {c.tag} · {VARIANT_LABEL[c.variant]}
              {c.cudaVersion ? ` ${c.cudaVersion}` : ''} · {formatBytes(c.assetSize + (c.cudartSize || 0))}
              {c.recommended ? ' (recommended for this PC)' : ''}
            </option>
          ))}
        </select>
        {installing ? (
          <button
            type="button"
            onClick={() => void desktopRuntimeCancelInstall()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/45 bg-rose-950/50 px-3 py-1.5 text-[11.5px] font-semibold text-rose-200"
          >
            <XCircle className="h-3.5 w-3.5" />
            <span>Cancel</span>
          </button>
        ) : (
          selectedIsActive ? (
            <span
              data-testid="engine-installed"
              className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-400/50 bg-emerald-500/15 px-3 py-1.5 text-[11.5px] font-semibold text-emerald-200"
            >
              <CheckCircle2 className="h-3.5 w-3.5" />
              <span>Installed (in use)</span>
            </span>
          ) : selectedInstalled ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => void run(() => desktopRuntimeSetActive(selectedInstalled.id))}
              className="inline-flex items-center gap-1.5 rounded-lg border border-sky-400/50 bg-sky-500/15 px-3 py-1.5 text-[11.5px] font-semibold text-sky-200 disabled:opacity-50"
            >
              <CheckCircle2 className="h-3.5 w-3.5" />
              <span>Installed · use this build</span>
            </button>
          ) : (
            <button
              type="button"
              data-testid="install-engine"
              disabled={busy || !selectedAsset}
              onClick={() => void install()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#0b5ed7] px-3 py-1.5 text-[11.5px] font-semibold text-white hover:bg-[#1974f5] disabled:opacity-50"
            >
              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
              <span>{active ? (updateAvailable ? 'Update engine' : 'Install this build') : 'Install engine'}</span>
              {totalSize > 0 && <span className="font-mono-tabular opacity-80">{formatBytes(totalSize)}</span>}
            </button>
          )
        )}
        <button
          type="button"
          disabled={busy}
          onClick={() => void run(desktopRuntimePickCustom)}
          title="Use a llama-server.exe you already have"
          className="inline-flex items-center gap-1 rounded-lg border border-[#1e4074] bg-[#08152b] px-2.5 py-1.5 text-[11px] font-medium text-slate-200 hover:border-sky-400 disabled:opacity-50"
        >
          <FolderOpen className="h-3.5 w-3.5" />
          <span>Use existing…</span>
        </button>
      </div>

      {progress && busy && (
        <div className="space-y-1">
          <div className="flex justify-between font-mono-tabular text-[10.5px] text-slate-300">
            <span>
              {progress.stage === 'downloading'
                ? `Downloading ${progress.file ?? ''}`
                : progress.stage === 'verifying'
                  ? 'Verifying checksum…'
                  : progress.stage === 'extracting'
                    ? 'Extracting…'
                    : progress.stage === 'checking'
                      ? 'Testing engine…'
                      : progress.stage}
            </span>
            <span>
              {progress.totalBytes > 0
                ? `${formatBytes(progress.downloadedBytes)} / ${formatBytes(progress.totalBytes)}`
                : ''}
            </span>
          </div>
          <div className="h-1.5 overflow-hidden rounded-full bg-[#0d1c36]">
            <div
              className="h-full rounded-full bg-gradient-to-r from-[#22d3ee] via-[#3b82f6] to-[#a855f7] transition-all"
              style={{ width: `${progress.percent}%` }}
            />
          </div>
        </div>
      )}

      {installed.length > 0 && (
        <div className="space-y-1.5">
          {installed.map((r) => (
            <div
              key={r.id}
              className="flex items-center justify-between gap-2 rounded-lg border border-[#152d52] bg-[#050d1e]/60 px-2.5 py-1.5 text-[11px]"
            >
              <span className="min-w-0 truncate text-slate-200" title={r.serverPath}>
                {r.id === active?.id ? '● ' : ''}
                {r.tag} · {VARIANT_LABEL[r.variant]}
                {r.cudaVersion ? ` ${r.cudaVersion}` : ''}
              </span>
              <span className="flex shrink-0 gap-1.5">
                {r.id !== active?.id && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void run(() => desktopRuntimeSetActive(r.id))}
                    className="rounded border border-sky-400/45 px-2 py-0.5 text-sky-200 hover:bg-sky-500/15"
                  >
                    Use
                  </button>
                )}
                <button
                  type="button"
                  disabled={busy}
                  aria-label={`Remove ${r.tag}`}
                  onClick={() => void run(() => desktopRuntimeRemove(r.id))}
                  className="rounded border border-rose-500/40 px-1.5 py-0.5 text-rose-300 hover:bg-rose-950/60"
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              </span>
            </div>
          ))}
        </div>
      )}

      {checkResult && !error && (
        <div data-testid="check-builds-result" className="text-[11px] text-emerald-300">
          {checkResult}
          {active && updateAvailable && recommended ? ` Update available: ${recommended.tag}.` : active ? ' You are up to date.' : ''}
        </div>
      )}
      {error && (
        <div className="rounded-lg border border-rose-500/45 bg-rose-950/45 px-3 py-1.5 text-[11.5px] text-rose-200">
          {error}
        </div>
      )}
      <p className="text-[10.5px] text-slate-400">
        Official llama.cpp builds from github.com/ggml-org/llama.cpp, checked against GitHub's SHA-256 digests and
        stored in your NEXUS data folder. Internet is needed only to install or update the engine and to download models.
      </p>
    </div>
  );
};
