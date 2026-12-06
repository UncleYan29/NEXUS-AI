import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Database,
  FileUp,
  FolderInput,
  FolderOpen,
  HardDrive,
  Image as ImageIcon,
  Loader2,
  RefreshCw,
  Trash2,
  X,
} from 'lucide-react';
import { desktopMedia, desktopStorage } from '@desktop-bridge';
import { CivitaiKeyCard } from './CivitaiKeyCard';
import type { ImageModelInfo, InstalledExternalModel, StorageInfo, StorageProgress } from '../types/nexus';

const FAMILY_LABEL: Record<string, string> = { sd1: 'SD 1.5', sd2: 'SD 2.x', sdxl: 'SDXL', flux: 'Flux', sd3: 'SD3', video: 'Video', unknown: '—' };
const ROLE_LABEL: Record<string, string> = { checkpoint: 'Checkpoint', lora: 'LoRA', vae: 'VAE', embedding: 'Embedding', unknown: 'Unknown' };
const SOURCE_LABEL: Record<string, string> = { civitai: 'Civitai', civitai_red: 'Civitai Red', huggingface: 'Hugging Face', imported: 'Imported' };

const fmt = (b?: number | null) => {
  if (!b || b <= 0) return '—';
  if (b >= 1024 ** 3) return `${(b / 1024 ** 3).toFixed(1)} GB`;
  return `${Math.max(1, Math.round(b / 1024 ** 2))} MB`;
};

interface Props {
  installedModels: InstalledExternalModel[];
  onRemoveInstalledModel: (id: string) => Promise<void>;
  onLibraryChanged?: () => void;
}

/** Settings → Models: where models are stored, the image model library, and the NEXUS data folder. */
export const SettingsModelsPanel: React.FC<Props> = ({ installedModels, onRemoveInstalledModel, onLibraryChanged }) => {
  const storage = desktopStorage();
  const media = desktopMedia();
  const [info, setInfo] = useState<StorageInfo | null>(null);
  const [sizes, setSizes] = useState<{ dataBytes: number; modelsBytes: number } | null>(null);
  const [images, setImages] = useState<ImageModelInfo[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);
  const [progress, setProgress] = useState<StorageProgress | null>(null);
  const [confirmData, setConfirmData] = useState<string | null>(null);
  const [filter, setFilter] = useState<'all' | 'checkpoint' | 'lora'>('all');

  const refresh = useCallback(async () => {
    if (!storage) return;
    const [i, imgs] = await Promise.all([storage.info().catch(() => null), media?.imageModels().catch(() => []) ?? Promise.resolve([])]);
    setInfo(i);
    setImages(imgs);
    void storage.sizes().then(setSizes).catch(() => undefined);
  }, [storage, media]);

  useEffect(() => {
    void refresh();
  }, [refresh, installedModels.length]);
  useEffect(() => (storage ? storage.onProgress(setProgress) : undefined), [storage]);

  if (!storage) {
    return (
      <div className="nexus-card rounded-xl border border-[#1a3763]/80 p-4 text-[12px] text-slate-300">
        Model folders and the data location can be changed in the NEXUS desktop app.
      </div>
    );
  }

  const run = async (key: string, fn: () => Promise<string | void>) => {
    setBusy(key);
    setMsg(null);
    try {
      const text = await fn();
      if (text) setMsg({ tone: 'ok', text });
    } catch (err) {
      const m = err instanceof Error ? err.message : String(err);
      setMsg({ tone: 'err', text: m.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') });
    } finally {
      setBusy(null);
      setProgress(null);
      await refresh();
    }
  };

  const shown = images.filter((m) => filter === 'all' || m.role === filter);
  const registryIds = new Set(installedModels.map((m) => m.id));

  const pathRow = (label: string, value: string | undefined, extra?: React.ReactNode) => (
    <div className="flex flex-wrap items-center gap-2 text-[12px]">
      <span className="w-28 shrink-0 text-slate-400">{label}</span>
      <code className="min-w-0 flex-1 truncate rounded border border-[#1b3863] bg-[#040a16]/80 px-2 py-1 font-mono-tabular text-[11.5px] text-sky-100" title={value}>
        {value ?? '…'}
      </code>
      {extra}
    </div>
  );

  const btn = 'inline-flex items-center gap-1.5 rounded-lg border border-[#1a345c] bg-[#09152a]/70 px-2.5 py-1.5 text-[11.5px] font-medium text-slate-200 hover:border-sky-400 disabled:opacity-50';

  return (
    <div className="space-y-4" data-testid="settings-models">
      {msg && (
        <div className={`flex items-start gap-2 rounded-xl border px-3 py-2 text-[12px] ${msg.tone === 'ok' ? 'border-emerald-400/40 bg-emerald-500/10 text-emerald-100' : 'border-rose-400/40 bg-rose-500/10 text-rose-100'}`}>
          <span className="min-w-0 flex-1 whitespace-pre-wrap">{msg.text}</span>
          <button type="button" onClick={() => setMsg(null)} className="opacity-70 hover:opacity-100">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
      {info?.lastError && (
        <div className="flex items-start gap-2 rounded-xl border border-amber-400/40 bg-amber-500/10 px-3 py-2 text-[12px] text-amber-100">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {info.lastError}
        </div>
      )}

      {/* Download location */}
      <section className="nexus-card space-y-3 rounded-xl border border-[#1a3763]/80 p-4">
        <div className="flex items-center gap-2">
          <HardDrive className="h-4 w-4 text-sky-400" />
          <h2 className="flex-1 text-[14px] font-semibold text-white">Download location</h2>
          <span className="text-[11px] text-slate-400">{sizes ? `${fmt(sizes.modelsBytes)} used` : ''}</span>
        </div>
        <p className="text-[11.5px] text-slate-300">
          Chat models (GGUF) and checkpoints/LoRAs you download from Hugging Face, Civitai and Civitai Red in Models are saved here.
        </p>
        {pathRow(
          'Models folder',
          info?.modelsDir,
          <>
            <button type="button" className={btn} onClick={() => void storage.open('models')}>
              <FolderOpen className="h-3.5 w-3.5" /> Open
            </button>
            <button
              type="button"
              data-testid="move-models"
              className={btn}
              disabled={Boolean(busy)}
              onClick={() =>
                run('models', async () => {
                  const dir = await storage.pickFolder('Choose the new models folder');
                  if (!dir) return;
                  const r = await storage.moveModels(dir);
                  onLibraryChanged?.();
                  return `Models are now in ${r.dir} (${r.moved} item${r.moved === 1 ? '' : 's'} moved). New downloads go there too.`;
                })
              }
            >
              {busy === 'models' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FolderInput className="h-3.5 w-3.5" />} Change…
            </button>
          </>,
        )}
        {busy === 'models' && progress && progress.totalBytes > 0 && (
          <div className="space-y-1">
            <div className="h-1.5 overflow-hidden rounded-full bg-[#0b1a33]">
              <div className="h-full bg-sky-400 transition-all" style={{ width: `${Math.round((progress.doneBytes / progress.totalBytes) * 100)}%` }} />
            </div>
            <div className="text-[10.5px] text-slate-400">
              Copying {progress.file} · {fmt(progress.doneBytes)} / {fmt(progress.totalBytes)}
            </div>
          </div>
        )}
        <CivitaiKeyCard />
        <p className="text-[10.5px] text-slate-400">
          Changing it moves the existing models (instantly on the same drive; copied then removed on another drive). The chat model is unloaded during the move.
        </p>
      </section>

      {/* Image model library */}
      <section className="nexus-card space-y-3 rounded-xl border border-[#1a3763]/80 p-4">
        <div className="flex flex-wrap items-center gap-2">
          <ImageIcon className="h-4 w-4 text-fuchsia-300" />
          <h2 className="flex-1 text-[14px] font-semibold text-white">Image models</h2>
          <div className="flex rounded-lg border border-[#1d3b69] bg-[#050d1e]/70 p-0.5 text-[11px]">
            {(['all', 'checkpoint', 'lora'] as const).map((f) => (
              <button key={f} type="button" onClick={() => setFilter(f)} className={`rounded-md px-2 py-0.5 ${filter === f ? 'bg-sky-500/25 text-white' : 'text-slate-400 hover:text-white'}`}>
                {f === 'all' ? `All (${images.length})` : f === 'checkpoint' ? 'Checkpoints' : 'LoRAs'}
              </button>
            ))}
          </div>
          <button
            type="button"
            data-testid="settings-import-models"
            className={btn}
            disabled={Boolean(busy) || !media}
            onClick={() =>
              run('import', async () => {
                const r = await media!.importModels();
                setImages(r.models);
                onLibraryChanged?.();
                return r.added > 0 ? `Imported ${r.added} file${r.added > 1 ? 's' : ''}. They stay in their current folder.` : undefined;
              })
            }
          >
            <FileUp className="h-3.5 w-3.5" /> Import models
          </button>
          <button type="button" className={btn} onClick={() => void refresh()} title="Refresh">
            <RefreshCw className="h-3.5 w-3.5" />
          </button>
        </div>
        <p className="text-[11.5px] text-slate-300">
          Checkpoints and LoRAs from Civitai, Civitai Red, Hugging Face or your own folders. Pick them in Explore → Create Studio → Image. SD 1.5, SDXL, Pony and Illustrious checkpoints are supported.
        </p>
        {shown.length === 0 ? (
          <div className="rounded-lg border border-dashed border-[#1f3d6e] p-4 text-center text-[11.5px] text-slate-400">
            No image models yet. Download a checkpoint or LoRA from Civitai in Models, or click Import models.
          </div>
        ) : (
          <div className="divide-y divide-white/5 overflow-hidden rounded-lg border border-[#1b3863]/70" data-testid="image-model-list">
            {shown.map((m) => (
              <div key={m.id} className="flex flex-wrap items-center gap-2 px-3 py-2 text-[11.5px]" data-testid="image-model-row">
                <div className="min-w-0 flex-1">
                  <div className="truncate font-semibold text-white" title={m.file}>
                    {m.name}
                  </div>
                  <div className="truncate text-[10.5px] text-slate-400" title={m.file}>
                    {m.file}
                  </div>
                </div>
                <span className="rounded bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-sky-200">{ROLE_LABEL[m.role]}</span>
                <span className="rounded bg-fuchsia-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-fuchsia-200" title={m.baseModel ?? ''}>
                  {FAMILY_LABEL[m.family]}
                  {m.baseModel && !m.baseModel.toLowerCase().includes(FAMILY_LABEL[m.family].toLowerCase()) ? ` · ${m.baseModel}` : ''}
                </span>
                <span className="w-24 text-right text-slate-400">{SOURCE_LABEL[m.source]}</span>
                <span className="w-16 text-right font-mono-tabular text-slate-300">{fmt(m.sizeBytes)}</span>
                {m.unsupported ? (
                  <span className="w-full text-[10.5px] text-amber-300 sm:w-auto" title={m.unsupported}>
                    ⚠ {m.missing ? 'File missing' : m.role === 'checkpoint' || m.role === 'lora' ? 'Not supported' : 'Helper file'}
                  </span>
                ) : (
                  <span className="text-[10.5px] text-emerald-300">Ready</span>
                )}
                <button
                  type="button"
                  title={m.source === 'imported' && !registryIds.has(m.id) ? 'Remove from the list (the file is not deleted)' : 'Delete the downloaded file'}
                  disabled={Boolean(busy)}
                  onClick={() =>
                    run(`rm-${m.id}`, async () => {
                      if (m.source === 'imported' && !registryIds.has(m.id)) {
                        setImages(await media!.removeImported(m.id));
                        return `Removed "${m.name}" from the list. The file is still at ${m.file}.`;
                      }
                      if (!window.confirm(`Delete "${m.name}" (${fmt(m.sizeBytes)}) from disk?`)) return;
                      await onRemoveInstalledModel(m.id);
                      onLibraryChanged?.();
                      return `Deleted "${m.name}".`;
                    })
                  }
                  className="rounded p-1 text-slate-400 hover:bg-rose-500/20 hover:text-rose-200 disabled:opacity-40"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* NEXUS AI data */}
      <section className="nexus-card space-y-3 rounded-xl border border-[#1a3763]/80 p-4">
        <div className="flex items-center gap-2">
          <Database className="h-4 w-4 text-sky-400" />
          <h2 className="flex-1 text-[14px] font-semibold text-white">NEXUS AI data</h2>
          <span className="text-[11px] text-slate-400">{sizes ? `${fmt(sizes.dataBytes)} total` : ''}</span>
        </div>
        <p className="text-[11.5px] text-slate-300">
          Chats, settings, engines, plugins, Create Studio models and outputs (and the models folder, unless you moved it above).
        </p>
        {pathRow(
          'Data folder',
          info?.dataDir,
          <>
            <button type="button" className={btn} onClick={() => void storage.open('data')}>
              <FolderOpen className="h-3.5 w-3.5" /> Open
            </button>
            <button
              type="button"
              data-testid="move-data"
              className={btn}
              disabled={Boolean(busy)}
              onClick={() =>
                run('pick-data', async () => {
                  const dir = await storage.pickFolder('Choose where to keep the NEXUS AI data');
                  if (dir) setConfirmData(dir);
                })
              }
            >
              <FolderInput className="h-3.5 w-3.5" /> Move…
            </button>
          </>,
        )}
        {confirmData && (
          <div className="space-y-2 rounded-lg border border-sky-400/40 bg-sky-500/10 p-3 text-[11.5px] text-slate-200" data-testid="confirm-move-data">
            <p>
              Move all NEXUS AI data to <code className="text-sky-100">{/nexus ai$/i.test(confirmData) ? confirmData : `${confirmData.replace(/[\\/]+$/, '')}${confirmData.includes('\\') ? '\\' : '/'}NEXUS AI`}</code>?
            </p>
            <p className="text-slate-400">
              NEXUS closes and reopens. On the same drive the move is instant. On another drive everything is copied first (this can take a while with large models; the window
              appears when it's done) and the old folder is kept until you delete it here.
            </p>
            <div className="flex gap-2">
              <button
                type="button"
                data-testid="confirm-move-data-yes"
                disabled={Boolean(busy)}
                onClick={() =>
                  run('data', async () => {
                    const r = await storage.moveData(confirmData);
                    setConfirmData(null);
                    return `Restarting to move the data to ${r.target}…`;
                  })
                }
                className="rounded-lg bg-sky-500 px-3 py-1.5 font-semibold text-white hover:bg-sky-400 disabled:opacity-50"
              >
                Move and restart
              </button>
              <button type="button" onClick={() => setConfirmData(null)} className="rounded-lg px-3 py-1.5 text-slate-300 hover:text-white">
                Cancel
              </button>
            </div>
          </div>
        )}
        {info && info.dataDir.toLowerCase() !== info.defaultDataDir.toLowerCase() && (
          <p className="text-[10.5px] text-slate-400">Default location: {info.defaultDataDir}</p>
        )}
        {info?.oldDataDir && (
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-400/30 bg-amber-500/10 p-2.5 text-[11.5px] text-amber-100">
            <span className="min-w-0 flex-1">
              The old data folder is still at <code>{info.oldDataDir}</code>. Check that everything works, then remove it.
            </span>
            <button type="button" className={btn} onClick={() => void storage.open('old')}>
              <FolderOpen className="h-3.5 w-3.5" /> Open
            </button>
            <button
              type="button"
              className="inline-flex items-center gap-1.5 rounded-lg bg-rose-500/70 px-2.5 py-1.5 text-[11.5px] font-semibold text-white hover:bg-rose-500 disabled:opacity-50"
              disabled={Boolean(busy)}
              onClick={() =>
                run('old', async () => {
                  if (!window.confirm(`Move the old folder ${info.oldDataDir} to the Recycle Bin?`)) return;
                  await storage.deleteOldData();
                  return 'The old data folder was moved to the Recycle Bin.';
                })
              }
            >
              <Trash2 className="h-3.5 w-3.5" /> Delete old folder
            </button>
          </div>
        )}
      </section>
    </div>
  );
};
