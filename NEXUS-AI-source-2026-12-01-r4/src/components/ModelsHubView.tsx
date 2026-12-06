import { CloudProvidersPanel } from './CloudProvidersPanel';
import { CivitaiKeyCard } from './CivitaiKeyCard';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  CheckCircle2,
  Cpu,
  Download,
  ExternalLink,
  FolderOpen,
  HardDriveDownload,
  Loader2,
  Play,
  Power,
  RefreshCw,
  Search,
  Server,
  Sparkles,
  Square,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { EngineRuntimeCard } from './EngineRuntimeCard';
import {
  ExternalModelCatalogItem,
  InstalledExternalModel,
  LlamaRuntimeConfig,
  LlamaServerStatus,
  ModelDownloadProgress,
  NexusModelId,
} from '../types/nexus';
import { cleanIpcError, formatBytes, formatCompactCount, recommendLlamaOffload } from '../utils/nexusLogic';
import {
  desktopCancelModelDownload,
  desktopPickGgufPath,
  desktopSearchModelsCatalog,
  isDesktopRuntime,
} from '@desktop-bridge';

type HubTab = 'nexus' | 'huggingface' | 'civitai' | 'civitai_red' | 'installed' | 'cloud';

interface ModelsHubViewProps {
  activeModel: NexusModelId;
  installedModels: InstalledExternalModel[];
  modelsDir: string;
  llamaConfig: LlamaRuntimeConfig;
  llamaStatus: LlamaServerStatus | null;
  downloadProgress: Record<string, ModelDownloadProgress>;
  onSelectModel: (modelId: NexusModelId) => void;
  onDownloadModel: (item: ExternalModelCatalogItem) => Promise<void>;
  onImportGgufPath: (filePath: string, name?: string) => Promise<void>;
  onImportGgufFile: (file: File, name?: string) => Promise<void>;
  onSaveModelsDir: (dir: string) => Promise<void>;
  onRemoveInstalledModel: (id: string) => Promise<void>;
  onOpenChatWithModel: (modelId: NexusModelId) => void;
  onUpdateLlamaConfig: (cfg: LlamaRuntimeConfig) => Promise<void>;
  onStartLlamaModel: (model: InstalledExternalModel) => Promise<void>;
  onStopLlamaServer: () => Promise<void>;
  onDetectLlamaServer: () => Promise<void>;
  onCloudChanged?: () => void;
}

const TAB_CONFIG: { id: HubTab; label: string }[] = [
  { id: 'installed', label: 'My Models (GGUF)' },
  { id: 'huggingface', label: 'Hugging Face' },
  { id: 'civitai', label: 'Civitai' },
  { id: 'civitai_red', label: 'Civitai.red' },
  { id: 'cloud', label: 'Cloud APIs' },
];


/** Image models (Civitai / HF checkpoints and LoRAs) are used in Create Studio, not in chat. */
const isImageModelEntry = (m: { format?: string; fileName?: string; localFilePath?: string; isLocalGguf?: boolean }) =>
  !m.isLocalGguf && m.format !== 'gguf' && /\.(safetensors|sft|ckpt|pt)$/i.test(m.localFilePath || m.fileName || '');
const openInStudio = (m: { id: string; modelType?: string }) => {
  try {
    localStorage.setItem(/lora|locon|lycoris|dora/i.test(m.modelType || '') ? 'nexus_studio_lora' : 'nexus_studio_image_model', m.id);
  } catch {
    // ignore
  }
  window.dispatchEvent(new CustomEvent('nexus-open-studio'));
};

export const ModelsHubView: React.FC<ModelsHubViewProps> = ({
  activeModel,
  installedModels,
  modelsDir,
  llamaConfig,
  llamaStatus,
  downloadProgress,
  onSelectModel,
  onCloudChanged,
  onDownloadModel,
  onImportGgufPath,
  onImportGgufFile,
  onSaveModelsDir,
  onRemoveInstalledModel,
  onOpenChatWithModel,
  onUpdateLlamaConfig,
  onStartLlamaModel,
  onStopLlamaServer,
  onDetectLlamaServer,
}) => {
  const [activeTab, setActiveTab] = useState<HubTab>('installed');
  const [query, setQuery] = useState('');
  const [ggufOnly, setGgufOnly] = useState(true);
  const [results, setResults] = useState<ExternalModelCatalogItem[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);

  // Storage Dir & GGUF Import
  const [draftModelsDir, setDraftModelsDir] = useState(modelsDir);
  const [importPath, setImportPath] = useState('');
  const [importName, setImportName] = useState('');
  const [importing, setImporting] = useState(false);
  const fileUploadRef = useRef<HTMLInputElement | null>(null);

  // llama.cpp Config Form
  const [showRuntimePanel, setShowRuntimePanel] = useState(false);
  const [draftCfg, setDraftCfg] = useState<LlamaRuntimeConfig>(llamaConfig);
  const [runtimeBusy, setRuntimeBusy] = useState(false);

  useEffect(() => {
    setDraftModelsDir(modelsDir);
  }, [modelsDir]);

  useEffect(() => {
    setDraftCfg(llamaConfig);
  }, [llamaConfig]);

  const runSearch = useCallback(
    async (
      provider: 'huggingface' | 'civitai' | 'civitai_red',
      searchText: string,
      onlyGguf: boolean,
    ) => {
      setIsSearching(true);
      setSearchError(null);
      try {
        if (isDesktopRuntime()) {
          const items = await desktopSearchModelsCatalog(provider, searchText, onlyGguf);
          setResults(items);
          return;
        }
        const resp = await fetch(
          `/api/models/search?provider=${encodeURIComponent(provider)}&q=${encodeURIComponent(
            searchText,
          )}${provider === 'huggingface' && onlyGguf ? '&gguf=1' : ''}`,
        );
        const data = (await resp.json()) as {
          models?: ExternalModelCatalogItem[];
          error?: string;
        };
        if (!resp.ok) {
          throw new Error(data.error || 'Failed to load models.');
        }
        setResults(Array.isArray(data.models) ? data.models : []);
      } catch (err: unknown) {
        setSearchError(err instanceof Error ? cleanIpcError(err.message) : 'Unable to reach provider.');
        setResults([]);
      } finally {
        setIsSearching(false);
      }
    },
    [],
  );

  useEffect(() => {
    if (
      activeTab === 'huggingface' ||
      activeTab === 'civitai' ||
      activeTab === 'civitai_red'
    ) {
      void runSearch(activeTab, query, ggufOnly);
    }
  }, [activeTab, ggufOnly, runSearch]);

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (
      activeTab === 'huggingface' ||
      activeTab === 'civitai' ||
      activeTab === 'civitai_red'
    ) {
      void runSearch(activeTab, query, ggufOnly);
    }
  };

  const handleDownloadClick = async (item: ExternalModelCatalogItem) => {
    setDownloadingId(item.id);
    setActionNotice(null);
    setSearchError(null);
    try {
      await onDownloadModel(item);
      setActionNotice(`Downloaded "${item.name}" to ${modelsDir} and registered it in Local Vault.`);
    } catch (err: unknown) {
      const msg = err instanceof Error ? cleanIpcError(err.message) : 'Download failed.';
      if (/cancelled/i.test(msg)) setActionNotice(`Download of "${item.name}" cancelled; the partial file was deleted.`);
      else setSearchError(msg);
    } finally {
      setDownloadingId(null);
    }
  };

  const handleRemoveClick = async (id: string, name: string) => {
    setRemovingId(id);
    setActionNotice(null);
    try {
      await onRemoveInstalledModel(id);
      setActionNotice(`Removed "${name}" from local storage.`);
    } catch (err: unknown) {
      setSearchError(err instanceof Error ? cleanIpcError(err.message) : 'Remove failed.');
    } finally {
      setRemovingId(null);
    }
  };

  const handleImportByPath = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!importPath.trim()) return;
    setImporting(true);
    setSearchError(null);
    setActionNotice(null);
    try {
      await onImportGgufPath(importPath.trim(), importName.trim() || undefined);
      setImportPath('');
      setImportName('');
      setActionNotice('GGUF model verified and added to Local Vault.');
    } catch (err: unknown) {
      setSearchError(err instanceof Error ? cleanIpcError(err.message) : 'GGUF import failed.');
    } finally {
      setImporting(false);
    }
  };

  const handleUploadGguf = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setImporting(true);
    setSearchError(null);
    setActionNotice(null);
    try {
      await onImportGgufFile(file, importName.trim() || undefined);
      setImportName('');
      setActionNotice(`Imported "${file.name}" into Local Vault.`);
    } catch (err: unknown) {
      setSearchError(err instanceof Error ? cleanIpcError(err.message) : 'GGUF upload failed.');
    } finally {
      setImporting(false);
    }
  };

  const handleBrowseGgufClick = async () => {
    if (isDesktopRuntime()) {
      try {
        const pickedPath = await desktopPickGgufPath();
        if (pickedPath) {
          setImporting(true);
          setSearchError(null);
          setActionNotice(null);
          try {
            await onImportGgufPath(pickedPath, importName.trim() || undefined);
            setImportName('');
            setActionNotice('GGUF model verified and added to Local Vault.');
          } finally {
            setImporting(false);
          }
          return;
        }
      } catch (err: unknown) {
        setSearchError(err instanceof Error ? cleanIpcError(err.message) : 'Unable to open GGUF file picker.');
        return;
      }
    }
    fileUploadRef.current?.click();
  };

  const handleSaveDir = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draftModelsDir.trim()) return;
    setSearchError(null);
    try {
      await onSaveModelsDir(draftModelsDir.trim());
      setActionNotice(`Updated model storage directory to ${draftModelsDir.trim()}.`);
    } catch (err: unknown) {
      setSearchError(err instanceof Error ? cleanIpcError(err.message) : 'Failed to update storage directory.');
    }
  };

  const handleSaveLlama = async (e: React.FormEvent) => {
    e.preventDefault();
    setRuntimeBusy(true);
    setSearchError(null);
    try {
      await onUpdateLlamaConfig(draftCfg);
      setActionNotice('Saved llama.cpp server and generation parameters.');
    } catch (err: unknown) {
      setSearchError(err instanceof Error ? cleanIpcError(err.message) : 'Failed saving llama.cpp config.');
    } finally {
      setRuntimeBusy(false);
    }
  };

  const handleLoadModel = async (model: InstalledExternalModel) => {
    setRuntimeBusy(true);
    setSearchError(null);
    setActionNotice(null);
    try {
      await onStartLlamaModel(model);
      setActionNotice(`Loaded "${model.name}" into llama-server on ${llamaConfig.host}:${llamaConfig.port}.`);
    } catch (err: unknown) {
      setSearchError(err instanceof Error ? cleanIpcError(err.message) : 'Failed starting llama-server.');
    } finally {
      setRuntimeBusy(false);
    }
  };

  const installedIds = new Set(installedModels.map((m) => m.id));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#1b3863]/70 pb-3">
        <div className="flex items-center gap-2.5">
          <Cpu className="h-5 w-5 text-sky-400" />
          <div>
            <h1 className="text-[18px] font-semibold text-white">
              Models Hub &amp; Local llama.cpp
            </h1>
            <p className="text-[12px] text-slate-300">
              Install the built-in engine once, then download or import GGUF models and run them locally.
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => setShowRuntimePanel((v) => !v)}
          data-testid="toggle-llama-runtime"
          className={`inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-[11.5px] font-semibold transition-colors ${
            llamaStatus?.running
              ? 'border-emerald-400/60 bg-emerald-500/15 text-emerald-200'
              : 'border-[#1d3f70] bg-[#071327]/75 text-sky-200 hover:border-sky-400'
          }`}
        >
          <Server className="h-3.5 w-3.5" />
          <span>
            Engine: {llamaStatus?.running ? 'ONLINE' : llamaStatus?.phase === 'loading' ? 'LOADING' : 'STANDBY'} · settings
          </span>
        </button>
      </div>

      <EngineRuntimeCard llamaStatus={llamaStatus} onChanged={() => void onDetectLlamaServer()} />

      {/* Collapsible Local llama.cpp Runtime & Hardware Panel */}
      {showRuntimePanel && (
        <div
          data-testid="llama-runtime-panel"
          className="nexus-card space-y-3 rounded-xl border border-[#1d3f70]/85 p-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#152d52] pb-2.5">
            <div>
              <div className="text-[11px] font-semibold tracking-[0.14em] text-sky-300">
                LLAMA.CPP SERVER &amp; HARDWARE ACCELERATION
              </div>
              <div className="mt-0.5 font-mono-tabular text-[11px] text-slate-200">
                {llamaStatus?.cudaAvailable
                  ? `CUDA GPU: ${llamaStatus.gpuName} (${llamaStatus.vramMb ?? '?'} MB VRAM)`
                  : `CPU Fallback Mode (${llamaStatus?.cpuThreads ?? '?'} threads · ${Math.round((llamaStatus?.totalRamMb ?? 0) / 1024)} GB RAM)`}
                {' · '}
                {llamaStatus?.binaryFound ? 'engine installed' : 'engine not installed'}
              </div>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  const activeLocal = installedModels.find((m) => m.id === activeModel && m.isLocalGguf);
                  const rec = recommendLlamaOffload({
                    modelSizeBytes: activeLocal?.sizeBytes,
                    vramMb: llamaStatus?.vramMb,
                    totalRamMb: llamaStatus?.totalRamMb,
                    cudaAvailable: Boolean(llamaStatus?.cudaAvailable),
                    defaultGpuLayers: draftCfg.gpuLayers,
                    defaultContextSize: draftCfg.contextSize,
                  });
                  setDraftCfg((prev) => ({
                    ...prev,
                    gpuLayers: rec.gpuLayers,
                    contextSize: rec.contextSize,
                  }));
                  setActionNotice(rec.note);
                }}
                className="inline-flex items-center gap-1 rounded-lg border border-sky-400/45 bg-sky-500/15 px-2.5 py-1 text-[11px] font-medium text-sky-200 hover:bg-sky-500/25"
              >
                <Sparkles className="h-3 w-3" />
                <span>Auto-Tune Offload</span>
              </button>

              <button
                type="button"
                disabled={runtimeBusy}
                onClick={() => {
                  setRuntimeBusy(true);
                  void onDetectLlamaServer().finally(() => setRuntimeBusy(false));
                }}
                className="inline-flex items-center gap-1 rounded-lg border border-[#1e4074] bg-[#08152b] px-2.5 py-1 text-[11px] font-medium text-sky-300 hover:border-sky-400"
              >
                <RefreshCw className={`h-3 w-3 ${runtimeBusy ? 'animate-spin' : ''}`} />
                <span>Detect Server</span>
              </button>

              {llamaStatus?.running && (
                <button
                  type="button"
                  disabled={runtimeBusy}
                  onClick={() => {
                    setRuntimeBusy(true);
                    void onStopLlamaServer().finally(() => setRuntimeBusy(false));
                  }}
                  className="inline-flex items-center gap-1 rounded-lg border border-rose-500/45 bg-rose-950/50 px-2.5 py-1 text-[11px] font-semibold text-rose-200 hover:bg-rose-900/60"
                >
                  <Square className="h-3 w-3" />
                  <span>Unload / Stop</span>
                </button>
              )}
            </div>
          </div>

          <form onSubmit={handleSaveLlama} className="grid gap-2.5 sm:grid-cols-3 lg:grid-cols-4">
            <label className="space-y-1 text-[11px]">
              <span className="text-slate-300">Host</span>
              <input
                type="text"
                value={draftCfg.host}
                onChange={(e) => setDraftCfg({ ...draftCfg, host: e.target.value })}
                className="w-full rounded border border-[#1b3863] bg-[#040a16]/80 px-2.5 py-1.5 font-mono-tabular text-white"
              />
            </label>
            <label className="space-y-1 text-[11px]">
              <span className="text-slate-300">Port</span>
              <input
                type="number"
                value={draftCfg.port}
                onChange={(e) => setDraftCfg({ ...draftCfg, port: Number(e.target.value) })}
                className="w-full rounded border border-[#1b3863] bg-[#040a16]/80 px-2.5 py-1.5 font-mono-tabular text-white"
              />
            </label>
            <label className="space-y-1 text-[11px]">
              <span className="text-slate-300">GPU Layers (-1 = auto fit)</span>
              <input
                type="number"
                min={-1}
                value={draftCfg.gpuLayers}
                onChange={(e) => setDraftCfg({ ...draftCfg, gpuLayers: Number(e.target.value) })}
                className="w-full rounded border border-[#1b3863] bg-[#040a16]/80 px-2.5 py-1.5 font-mono-tabular text-white"
              />
            </label>
            <label className="space-y-1 text-[11px]">
              <span className="text-slate-300">Context Size (-c)</span>
              <input
                type="number"
                value={draftCfg.contextSize}
                onChange={(e) => setDraftCfg({ ...draftCfg, contextSize: Number(e.target.value) })}
                className="w-full rounded border border-[#1b3863] bg-[#040a16]/80 px-2.5 py-1.5 font-mono-tabular text-white"
              />
            </label>
            <label className="space-y-1 text-[11px]">
              <span className="text-slate-300">Temperature</span>
              <input
                type="number"
                step="0.05"
                value={draftCfg.temperature}
                onChange={(e) => setDraftCfg({ ...draftCfg, temperature: Number(e.target.value) })}
                className="w-full rounded border border-[#1b3863] bg-[#040a16]/80 px-2.5 py-1.5 font-mono-tabular text-white"
              />
            </label>
            <label className="space-y-1 text-[11px]">
              <span className="text-slate-300">Top-P</span>
              <input
                type="number"
                step="0.05"
                value={draftCfg.topP}
                onChange={(e) => setDraftCfg({ ...draftCfg, topP: Number(e.target.value) })}
                className="w-full rounded border border-[#1b3863] bg-[#040a16]/80 px-2.5 py-1.5 font-mono-tabular text-white"
              />
            </label>
            <label className="space-y-1 text-[11px]">
              <span className="text-slate-300">Threads (-t)</span>
              <input
                type="number"
                value={draftCfg.threads}
                onChange={(e) => setDraftCfg({ ...draftCfg, threads: Number(e.target.value) })}
                className="w-full rounded border border-[#1b3863] bg-[#040a16]/80 px-2.5 py-1.5 font-mono-tabular text-white"
              />
            </label>
            <label className="space-y-1 text-[11px]">
              <span className="text-slate-300">Max Tokens</span>
              <input
                type="number"
                value={draftCfg.maxTokens}
                onChange={(e) => setDraftCfg({ ...draftCfg, maxTokens: Number(e.target.value) })}
                className="w-full rounded border border-[#1b3863] bg-[#040a16]/80 px-2.5 py-1.5 font-mono-tabular text-white"
              />
            </label>

            <label className="space-y-1 text-[11px] sm:col-span-2 lg:col-span-3">
              <span className="text-slate-300">llama-server path (advanced override)</span>
              <input
                type="text"
                value={draftCfg.binaryPath}
                onChange={(e) => setDraftCfg({ ...draftCfg, binaryPath: e.target.value })}
                placeholder="Leave empty to use the built-in engine"
                className="w-full rounded border border-[#1b3863] bg-[#040a16]/80 px-2.5 py-1.5 font-mono-tabular text-white placeholder:text-slate-500"
              />
            </label>

            <div className="flex items-end justify-between gap-2">
              <label className="flex cursor-pointer items-center gap-1.5 pb-1.5 text-[11px] text-slate-200">
                <input
                  type="checkbox"
                  checked={draftCfg.flashAttention}
                  onChange={(e) => setDraftCfg({ ...draftCfg, flashAttention: e.target.checked })}
                  className="accent-sky-400"
                />
                <span>FlashAttn</span>
              </label>
              <button
                type="submit"
                disabled={runtimeBusy}
                className="rounded-lg bg-[#0b5ed7] px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-[#1974f5]"
              >
                Save Config
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Provider Tabs */}
      <div role="tablist" aria-label="Model providers" className="flex flex-wrap gap-1.5">
        {TAB_CONFIG.map((tab) => {
          const isCurrent = activeTab === tab.id;
          const badgeCount = tab.id === 'installed' ? ` (${installedModels.length})` : '';
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={isCurrent}
              onClick={() => {
                setActiveTab(tab.id);
                setActionNotice(null);
              }}
              className={`rounded-lg border px-3 py-1.5 text-[12px] font-medium transition-all ${
                isCurrent
                  ? 'border-sky-400 bg-sky-500/20 text-white shadow-[0_0_14px_rgba(14,165,233,0.25)]'
                  : 'border-[#18325a]/80 bg-[#050d1e]/55 text-slate-300 hover:border-sky-400/50 hover:text-white'
              }`}
            >
              {tab.label}
              {badgeCount}
            </button>
          );
        })}
      </div>

      {actionNotice && (
        <div className="rounded-xl border border-emerald-400/45 bg-emerald-950/45 px-3.5 py-2 text-[12px] text-emerald-200 backdrop-blur-md">
          {actionNotice}
        </div>
      )}

      {searchError && (
        <div className="rounded-xl border border-rose-500/45 bg-rose-950/45 px-3.5 py-2 text-[12px] text-rose-200 backdrop-blur-md">
          {searchError}
        </div>
      )}

      {/* Local Vault, GGUF Import & Storage Directory */}
      {activeTab === 'cloud' && (
        <CloudProvidersPanel onChanged={() => onCloudChanged?.()} onUseModel={(id) => onSelectModel(id)} />
      )}

      {activeTab === 'installed' && (
        <div className="space-y-3">
          {/* Storage Dir & GGUF Importer */}
          <div className="nexus-card grid gap-3 rounded-xl border border-[#1a3763]/80 p-4 md:grid-cols-2">
            <form onSubmit={handleSaveDir} className="space-y-2">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold tracking-wider text-sky-300">
                <FolderOpen className="h-3.5 w-3.5" />
                <span>MODEL STORAGE DIRECTORY</span>
              </div>
              <div className="flex gap-1.5">
                <input
                  type="text"
                  value={draftModelsDir}
                  onChange={(e) => setDraftModelsDir(e.target.value)}
                  aria-label="Model storage directory"
                  className="min-w-0 flex-1 rounded-lg border border-[#1b3863] bg-[#040a16]/80 px-2.5 py-1.5 font-mono-tabular text-[11.5px] text-white focus:border-sky-400 focus:outline-none"
                />
                <button
                  type="submit"
                  className="rounded-lg border border-[#1f4478] bg-[#0a1a36] px-3 py-1.5 text-[11px] font-semibold text-sky-200 hover:border-sky-400"
                >
                  Apply
                </button>
              </div>
            </form>

            <form onSubmit={handleImportByPath} className="space-y-2">
              <div className="flex items-center justify-between text-[11px] font-semibold tracking-wider text-emerald-300">
                <span className="flex items-center gap-1.5">
                  <Upload className="h-3.5 w-3.5" />
                  <span>IMPORT EXISTING .GGUF MODEL</span>
                </span>
                <button
                  type="button"
                  onClick={() => void handleBrowseGgufClick()}
                  className="text-[10.5px] font-medium text-sky-300 underline hover:text-sky-200"
                >
                  Browse File
                </button>
                <input
                  ref={fileUploadRef}
                  type="file"
                  accept=".gguf"
                  onChange={(e) => void handleUploadGguf(e)}
                  className="sr-only"
                />
              </div>
              <div className="flex gap-1.5">
                <input
                  type="text"
                  value={importPath}
                  onChange={(e) => setImportPath(e.target.value)}
                  placeholder="/path/to/model.gguf (or click Browse File)"
                  aria-label="Local GGUF file path"
                  className="min-w-0 flex-1 rounded-lg border border-[#1b3863] bg-[#040a16]/80 px-2.5 py-1.5 font-mono-tabular text-[11.5px] text-white placeholder:text-slate-500 focus:border-sky-400 focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={importing || !importPath.trim()}
                  className="rounded-lg bg-emerald-600 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                >
                  {importing ? 'Verifying...' : 'Import'}
                </button>
              </div>
            </form>
          </div>

          {installedModels.length === 0 ? (
            <div className="nexus-card rounded-xl border border-[#18325a]/80 p-6 text-center">
              <HardDriveDownload className="mx-auto h-7 w-7 text-sky-400/80" />
              <div className="mt-2 text-[13px] font-medium text-white">
                No downloaded or imported models yet
              </div>
              <p className="mt-1 text-[12px] text-slate-300">
                Download GGUF weights from Hugging Face or import an existing .gguf file above.
              </p>
            </div>
          ) : (
            installedModels.map((model) => {
              const selected = activeModel === model.id;
              const isGguf = Boolean(
                model.isLocalGguf ||
                  model.format === 'gguf' ||
                  model.fileName.toLowerCase().endsWith('.gguf'),
              );
              const isLoadedInLlama =
                llamaStatus?.running &&
                (llamaStatus.activeModelId === model.id ||
                  (model.localFilePath && llamaStatus.activeModelPath === model.localFilePath));

              return (
                <div
                  key={model.id}
                  className={`nexus-card flex flex-col justify-between gap-3 rounded-xl border p-4 sm:flex-row sm:items-center ${
                    selected
                      ? 'border-sky-400 shadow-[0_0_18px_rgba(14,165,233,0.2)]'
                      : 'border-[#18325a]/80'
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate text-[14px] font-semibold text-white">
                        {model.name}
                      </span>
                      <span className="rounded bg-sky-500/20 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-sky-300">
                        {isGguf ? 'GGUF' : model.provider.replace('_', '.')}
                      </span>
                      {(model.splitMissing?.length ?? 0) > 0 && (
                        <span
                          data-testid="split-missing"
                          title={model.splitMissing!.join(', ')}
                          className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-amber-200"
                        >
                          MISSING {model.splitMissing!.length} SPLIT PART{model.splitMissing!.length > 1 ? 'S' : ''}
                        </span>
                      )}
                      {isLoadedInLlama && (
                        <span className="inline-flex items-center gap-1 rounded bg-emerald-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-300">
                          <Activity className="h-3 w-3" />
                          <span>LOADED IN LLAMA.CPP</span>
                        </span>
                      )}
                      <span className="font-mono-tabular text-[10px] text-slate-300">
                        {model.sizeLabel}
                        {model.ggufMeta
                          ? ` · ${model.ggufMeta.arch ? `${model.ggufMeta.arch} · ` : ''}GGUF v${model.ggufMeta.version} (${model.ggufMeta.tensorCount} tensors)`
                          : ''}
                      </span>
                    </div>
                    <p className="mt-1 truncate text-[11px] text-slate-300">
                      by {model.author} · {model.localFilePath || model.localPath}
                    </p>
                  </div>

                  <div className="flex shrink-0 flex-wrap items-center gap-2">
                    {(model.splitMissing?.length ?? 0) > 0 && /^https:/i.test(model.downloadUrl || '') && (
                      <button
                        type="button"
                        data-testid="download-missing-parts"
                        disabled={downloadingId === model.id}
                        onClick={() => void handleDownloadClick(model)}
                        className="inline-flex items-center gap-1 rounded-lg border border-amber-400/60 bg-amber-500/15 px-2.5 py-1.5 text-[11px] font-semibold text-amber-100 hover:bg-amber-500/30 disabled:opacity-60"
                      >
                        {downloadingId === model.id ? <Loader2 className="h-3 w-3 animate-spin" /> : <Download className="h-3 w-3" />}
                        <span>
                          {downloadingId === model.id && downloadProgress[model.id]
                            ? `${downloadProgress[model.id].percent}%`
                            : 'Download missing parts'}
                        </span>
                      </button>
                    )}
                    {isGguf && !(model.splitMissing?.length) && (
                      <button
                        type="button"
                        disabled={runtimeBusy}
                        onClick={() =>
                          isLoadedInLlama ? void onStopLlamaServer() : void handleLoadModel(model)
                        }
                        className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold transition-colors ${
                          isLoadedInLlama
                            ? 'border-rose-400/50 bg-rose-500/20 text-rose-200 hover:bg-rose-500/35'
                            : 'border-emerald-400/60 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/30'
                        }`}
                      >
                        <Power className="h-3 w-3" />
                        <span>{isLoadedInLlama ? 'Unload' : 'Load in llama.cpp'}</span>
                      </button>
                    )}

                    {isImageModelEntry(model) ? (
                      <button
                        type="button"
                        data-testid="use-in-studio"
                        onClick={() => openInStudio(model)}
                        className="inline-flex items-center gap-1 rounded-lg bg-fuchsia-600/80 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-fuchsia-500"
                      >
                        <Sparkles className="h-3 w-3" />
                        <span>Use in Create Studio</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => onOpenChatWithModel(model.id)}
                        className="inline-flex items-center gap-1 rounded-lg bg-[#0b5ed7] px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-[#1974f5]"
                      >
                        <Play className="h-3 w-3" />
                        <span>{selected ? 'Active in Chat' : 'Use in Chat'}</span>
                      </button>
                    )}

                    <button
                      type="button"
                      disabled={removingId === model.id}
                      onClick={() => void handleRemoveClick(model.id, model.name)}
                      aria-label={`Remove ${model.name}`}
                      className="inline-flex items-center justify-center rounded-lg border border-rose-500/35 bg-rose-950/35 p-1.5 text-rose-300 hover:bg-rose-900/50 disabled:opacity-50"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}

      {/* Remote Model Search: Hugging Face / Civitai / Civitai.red */}
      {(activeTab === 'huggingface' ||
        activeTab === 'civitai' ||
        activeTab === 'civitai_red') && (
        <div className="space-y-3">
          {activeTab !== 'huggingface' && <CivitaiKeyCard compact highlight={/api key|HTTP 401/i.test(searchError ?? '')} onSaved={() => setSearchError(null)} />}
          <form onSubmit={handleSearchSubmit} className="flex flex-wrap gap-2">
            <div className="nexus-surface flex min-w-[220px] flex-1 items-center gap-2 rounded-xl border border-[#1a345c]/90 px-3 py-2 focus-within:border-sky-400">
              <Search className="h-4 w-4 text-slate-400" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                aria-label={`Search ${activeTab.replace('_', '.')} models`}
                placeholder={
                  activeTab === 'huggingface'
                    ? 'Search Hugging Face models (e.g. Qwen2.5, Llama-3.2, Mistral GGUF)...'
                    : `Search ${activeTab === 'civitai_red' ? 'Civitai.red' : 'Civitai'} checkpoints & LoRAs...`
                }
                className="w-full bg-transparent text-[12.5px] text-white placeholder:text-slate-400 focus:outline-none"
              />
            </div>

            {activeTab === 'huggingface' && (
              <button
                type="button"
                onClick={() => setGgufOnly((v) => !v)}
                aria-pressed={ggufOnly}
                className={`rounded-xl border px-3 py-2 text-[11.5px] font-semibold transition-colors ${
                  ggufOnly
                    ? 'border-emerald-400/70 bg-emerald-500/20 text-emerald-200'
                    : 'border-[#1a345c] bg-[#050d1e]/65 text-slate-300'
                }`}
              >
                GGUF Only: {ggufOnly ? 'ON' : 'OFF'}
              </button>
            )}

            <button
              type="submit"
              disabled={isSearching}
              className="rounded-xl bg-[#0b5ed7] px-4 py-2 text-[12px] font-semibold text-white transition-colors hover:bg-[#1974f5] disabled:opacity-50"
            >
              {isSearching ? 'Searching...' : 'Search'}
            </button>
          </form>

          {isSearching ? (
            <div className="nexus-card flex items-center justify-center gap-2 rounded-xl border border-[#18325a]/80 py-10 text-[13px] text-slate-300">
              <Loader2 className="h-4 w-4 animate-spin text-sky-400" />
              <span>Fetching live catalog from {activeTab.replace('_', '.')}...</span>
            </div>
          ) : results.length === 0 ? (
            <div className="nexus-card rounded-xl border border-[#18325a]/80 p-6 text-center text-[12.5px] text-slate-300">
              No models found for that query. Try another search term.
            </div>
          ) : (
            <div className="grid gap-3 md:grid-cols-2">
              {results.map((item) => {
                const isInstalled = installedIds.has(item.id);
                const isActive = activeModel === item.id;
                const progress = downloadProgress[item.id];
                const isBusy = downloadingId === item.id || progress?.status === 'downloading';

                return (
                  <div
                    key={item.id}
                    className={`nexus-card flex flex-col justify-between rounded-xl border p-3.5 transition-all ${
                      isActive
                        ? 'border-sky-400 shadow-[0_0_18px_rgba(14,165,233,0.2)]'
                        : 'border-[#18325a]/80 hover:border-sky-400/60'
                    }`}
                  >
                    <div className="flex gap-3">
                      {item.previewImage && (
                        <img
                          src={item.previewImage}
                          alt={item.name}
                          referrerPolicy="no-referrer"
                          className="h-16 w-16 shrink-0 rounded-lg border border-[#1b3863] object-cover"
                        />
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate text-[13.5px] font-semibold text-white">
                            {item.name}
                          </span>
                          <span className="shrink-0 rounded bg-sky-500/20 px-1.5 py-0.5 text-[9.5px] font-semibold uppercase text-sky-300">
                            {item.modelType}
                          </span>
                        </div>
                        <div className="mt-0.5 text-[11px] text-slate-300">
                          by {item.author}
                          {item.baseModel ? ` · ${item.baseModel}` : ''}
                        </div>
                        <p className="mt-1.5 line-clamp-2 text-[11px] leading-relaxed text-slate-300">
                          {item.description}
                        </p>
                      </div>
                    </div>

                    {isBusy && progress && (
                      <div className="mt-2.5 space-y-1">
                        <div className="flex items-center justify-between gap-2 font-mono-tabular text-[10px] text-sky-300">
                          <span>
                            {progress.status === 'verifying' ? 'Verifying GGUF...' : 'Downloading...'}
                          </span>
                          <span className="flex items-center gap-2">
                            <span>
                              {formatBytes(progress.downloadedBytes)}
                              {progress.totalBytes > 0 ? ` / ${formatBytes(progress.totalBytes)}` : ''} ({progress.percent}%)
                            </span>
                            {progress.status === 'downloading' && (
                              <button
                                type="button"
                                data-testid={`cancel-download-${item.id}`}
                                onClick={() => void desktopCancelModelDownload(item.id)}
                                aria-label={`Cancel download of ${item.name}`}
                                title="Cancel download"
                                className="rounded-md border border-rose-500/50 bg-rose-950/60 p-0.5 text-rose-200 hover:bg-rose-900/70"
                              >
                                <X className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </span>
                        </div>
                        <div className="h-1.5 overflow-hidden rounded-full bg-[#0d1c36]">
                          <div
                            style={{ width: `${progress.percent}%` }}
                            className="h-full bg-gradient-to-r from-cyan-400 to-sky-500 transition-all"
                          />
                        </div>
                      </div>
                    )}

                    <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[#142a4a]/80 pt-2.5">
                      <div className="flex items-center gap-2 font-mono-tabular text-[10.5px] text-slate-300">
                        <span>{formatCompactCount(item.downloads)} DL</span>
                        <span>·</span>
                        <span className="truncate max-w-[140px]" title={item.fileName}>
                          {item.sizeLabel}
                        </span>
                      </div>

                      <div className="flex items-center gap-1.5">
                        <a
                          href={item.repoUrl}
                          target="_blank"
                          rel="noreferrer"
                          aria-label={`Open ${item.name} on ${item.provider.replace('_', '.')}`}
                          className="rounded-lg border border-[#1a355e] bg-[#050d1e]/70 p-1.5 text-slate-300 hover:border-sky-400 hover:text-white"
                        >
                          <ExternalLink className="h-3.5 w-3.5" />
                        </a>

                        {isInstalled && item.provider !== 'huggingface' ? (
                          <button
                            type="button"
                            onClick={() => {
                              const inst = installedModels.find((m) => m.id === item.id);
                              if (inst && isImageModelEntry(inst)) openInStudio(inst);
                              else onOpenChatWithModel(item.id);
                            }}
                            className="inline-flex items-center gap-1 rounded-lg bg-fuchsia-600/80 px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-fuchsia-500"
                          >
                            <Sparkles className="h-3 w-3" />
                            <span>Use in Create Studio</span>
                          </button>
                        ) : isInstalled ? (
                          <button
                            type="button"
                            onClick={() => onOpenChatWithModel(item.id)}
                            className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[11px] font-semibold transition-colors ${
                              isActive
                                ? 'bg-emerald-500/25 text-emerald-200'
                                : 'bg-[#0b5ed7] text-white hover:bg-[#1974f5]'
                            }`}
                          >
                            <Sparkles className="h-3 w-3" />
                            <span>{isActive ? 'Using Model' : 'Use Model'}</span>
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleDownloadClick(item)}
                            className="inline-flex items-center gap-1.5 rounded-lg bg-[#0b5ed7] px-2.5 py-1.5 text-[11px] font-semibold text-white transition-colors hover:bg-[#1974f5] disabled:opacity-60"
                          >
                            {isBusy ? (
                              <>
                                <Loader2 className="h-3 w-3 animate-spin" />
                                <span>{progress ? `${progress.percent}%` : 'Starting...'}</span>
                              </>
                            ) : (
                              <>
                                <Download className="h-3 w-3" />
                                <span>Download</span>
                              </>
                            )}
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
