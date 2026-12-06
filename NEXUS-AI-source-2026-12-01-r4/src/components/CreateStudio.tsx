import React, { useCallback, useEffect, useState } from 'react';
import {
  Download,
  FileUp,
  FolderOpen,
  Image as ImageIcon,
  Loader2,
  Music2,
  RotateCcw,
  Sparkles,
  Square,
  Trash2,
  Video,
  Wallpaper,
  Settings2,
} from 'lucide-react';
import { desktopMedia, mediaUrl } from '@desktop-bridge';
import type { ImageModelInfo, MediaGenerateRequest, MediaItem, MediaKind, MediaProgress, MediaStudioStatus } from '../types/nexus';
import { imageFileToDataUrl, useImageSlots } from './ImageSlots';

const KINDS: Array<{ id: MediaKind; label: string; icon: React.ReactNode }> = [
  { id: 'image', label: 'Image', icon: <ImageIcon className="h-3.5 w-3.5" /> },
  { id: 'video', label: 'Video', icon: <Video className="h-3.5 w-3.5" /> },
  { id: 'music', label: 'Music', icon: <Music2 className="h-3.5 w-3.5" /> },
];

const IMAGE_SIZES = [
  { label: 'Square', w: 1024, h: 1024 },
  { label: 'Portrait', w: 832, h: 1216 },
  { label: 'Landscape', w: 1216, h: 832 },
  { label: 'Wallpaper 16:9', w: 1344, h: 768 },
];
const SD15_SIZES = [
  { label: 'Portrait', w: 512, h: 768 },
  { label: 'Square', w: 512, h: 512 },
  { label: 'Landscape', w: 768, h: 512 },
  { label: 'Tall', w: 576, h: 1024 },
];
const FAMILY_LABEL: Record<string, string> = { sd1: 'SD 1.5', sd2: 'SD 2.x', sdxl: 'SDXL', flux: 'Flux', sd3: 'SD3', video: 'Video', unknown: '?' };
const SOURCE_LABEL: Record<string, string> = { civitai: 'Civitai', civitai_red: 'Civitai Red', huggingface: 'Hugging Face', imported: 'Imported' };
const BUILTIN_IMAGE = 'z-image-turbo';
const MODEL_KEY = 'nexus_studio_image_model';
const LORA_KEY = 'nexus_studio_lora';

const VIDEO_SIZES = [
  { label: 'Landscape 480p', w: 832, h: 480 },
  { label: 'Portrait 480p', w: 480, h: 832 },
  { label: 'Square 480p', w: 624, h: 624 },
];

const PLACEHOLDER: Record<MediaKind, string> = {
  image: 'A cyberpunk goth girl with glowing cyberware, skull tattoos and small horns, neon city at night, cinematic lighting',
  video: 'Neon rain falling on a dark cyberpunk street, slow camera push-in, reflections on wet asphalt',
  music: 'Dark synthwave with heavy bass, female vocals, cyberpunk night drive, 110 bpm',
};

const gb = (b: number) => `${(b / 1024 ** 3).toFixed(1)} GB`;

/** Create Studio: local text-to-image, text-to-video and text-to-music. */
export const CreateStudio: React.FC<{ onOpenModelSettings?: () => void }> = ({ onOpenModelSettings }) => {
  const api = desktopMedia();
  const { setSlot } = useImageSlots();
  const [kind, setKind] = useState<MediaKind>('image');
  const [status, setStatus] = useState<MediaStudioStatus | null>(null);
  const [items, setItems] = useState<MediaItem[]>([]);
  const [progress, setProgress] = useState<MediaProgress | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [prompt, setPrompt] = useState('');
  const [negative, setNegative] = useState('');
  const [size, setSize] = useState(0);
  const [steps, setSteps] = useState<number | ''>('');
  const [seed, setSeed] = useState<number | ''>('');
  const [frames, setFrames] = useState(161);
  const [customW, setCustomW] = useState<number | ''>('');
  const [customH, setCustomH] = useState<number | ''>('');
  const [instrumental, setInstrumental] = useState(false);
  const [lyrics, setLyrics] = useState('');
  const [duration, setDuration] = useState(60);
  const [imageModels, setImageModels] = useState<ImageModelInfo[]>([]);
  const [modelId, setModelId] = useState<string>(() => {
    try {
      return localStorage.getItem(MODEL_KEY) || BUILTIN_IMAGE;
    } catch {
      return BUILTIN_IMAGE;
    }
  });
  const [loraId, setLoraId] = useState<string>(() => {
    try {
      return localStorage.getItem(LORA_KEY) || '';
    } catch {
      return '';
    }
  });
  const [loraWeight, setLoraWeight] = useState(0.8);
  const [cfg, setCfg] = useState<number | ''>('');

  const refresh = useCallback(async () => {
    if (!api) return;
    const [st, list, models] = await Promise.all([
      api.status().catch(() => null),
      api.list().catch(() => []),
      api.imageModels ? api.imageModels().catch(() => []) : Promise.resolve([]),
    ]);
    setStatus(st);
    setItems(list);
    setImageModels(models);
  }, [api]);

  useEffect(() => {
    void refresh();
  }, [refresh]);
  useEffect(() => (api ? api.onProgress(setProgress) : undefined), [api]);

  if (!api) {
    return (
      <div className="nexus-card rounded-xl border border-[#1a3763]/75 p-4 text-[12px] text-slate-300">
        Create Studio (local image, video and music generation) runs in the NEXUS desktop app.
      </div>
    );
  }

  const preset = status?.presets.find((p) => p.kind === kind);
  const engineId = kind === 'music' ? 'ace' : 'sd';
  const engineReady = Boolean(status?.engines[engineId].installed);
  const checkpoints = imageModels.filter((m) => m.role === 'checkpoint' || m.role === 'unknown' || m.role === 'vae' || m.role === 'embedding');
  const usableCheckpoints = imageModels.filter((m) => m.role === 'checkpoint' && !m.unsupported && !m.missing);
  const libModel = kind === 'image' && modelId !== BUILTIN_IMAGE ? usableCheckpoints.find((m) => m.id === modelId) ?? null : null;
  const loras = imageModels.filter((m) => m.role === 'lora' && !m.missing);
  const lorasForModel = libModel ? loras.filter((l) => !l.unsupported && (l.family === libModel.family || l.family === 'unknown')) : [];
  const lora = libModel ? lorasForModel.find((l) => l.id === loraId) ?? null : null;
  const modelsReady = libModel ? true : Boolean(preset?.ready);
  const sizesRaw = kind === 'image' ? (libModel && (libModel.family === 'sd1' || libModel.family === 'sd2') ? SD15_SIZES : IMAGE_SIZES) : VIDEO_SIZES;
  const sizes = sizesRaw;
  const vaeFix = status?.aux?.find((a) => a.id === 'sdxl-vae-fix');
  // Checkpoints (SD 1.5 / SDXL) need multiples of 64; Z-Image and Wan multiples of 16.
  const snapStep = libModel ? 64 : 16;
  const roundedCustom =
    customW && customH ? `${Math.round(Number(customW) / snapStep) * snapStep}×${Math.round(Number(customH) / snapStep) * snapStep}` : '';
  const pickModel = (id: string) => {
    setModelId(id);
    setSize(0);
    setSteps('');
    setCfg('');
    try {
      localStorage.setItem(MODEL_KEY, id);
    } catch {
      // ignore
    }
  };
  const pickLora = (id: string) => {
    setLoraId(id);
    try {
      localStorage.setItem(LORA_KEY, id);
    } catch {
      // ignore
    }
  };

  const run = async (label: string, fn: () => Promise<unknown>) => {
    setBusy(label);
    setError(null);
    setProgress(null);
    try {
      await fn();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
    } finally {
      setBusy(null);
      setProgress(null);
      await refresh();
    }
  };

  const generate = () =>
    run('generate', async () => {
      const req: MediaGenerateRequest = { kind, prompt: prompt.trim() || PLACEHOLDER[kind] };
      if (kind !== 'music') {
        if (size === sizes.length) {
          // Custom resolution: rounded to what the model accepts.
          const lim = kind === 'image' ? { min: 256, max: 2048 } : { min: 256, max: 1280 };
          const w = Number(customW);
          const h = Number(customH);
          if (!w || !h) throw new Error('Enter a width and height for the custom size.');
          if (w < lim.min || h < lim.min || w > lim.max || h > lim.max) throw new Error(`Custom size must be between ${lim.min} and ${lim.max} pixels per side.`);
          req.width = Math.round(w / snapStep) * snapStep;
          req.height = Math.round(h / snapStep) * snapStep;
        } else {
          const s = sizes[size] ?? sizes[0];
          req.width = s.w;
          req.height = s.h;
        }
        if (negative.trim()) req.negative = negative.trim();
        if (steps !== '') req.steps = steps;
        if (kind === 'video') req.frames = frames;
        if (kind === 'image') {
          req.modelId = libModel ? libModel.id : BUILTIN_IMAGE;
          if (libModel && cfg !== '') req.cfgScale = cfg;
          if (libModel && lora) {
            req.loraId = lora.id;
            req.loraWeight = loraWeight;
          }
        }
      } else {
        req.instrumental = instrumental;
        req.lyrics = lyrics;
        req.durationSec = duration;
      }
      if (seed !== '') req.seed = seed;
      await api.generate(req);
    });

  const applyAsBackground = async (it: MediaItem) => {
    try {
      // Read through the app (fetching nexus-media:// from the page is blocked as cross-origin).
      const img = await api.readImage(it.file);
      const bin = atob(img.base64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
      const dataUrl = await imageFileToDataUrl(new File([bytes], it.file, { type: img.mime }), 2560);
      setSlot('tab:chat', dataUrl);
      setNotice('Set as the Chat tab background. Reset it from the image button next to “Chat” in the menu.');
      window.setTimeout(() => setNotice(null), 5000);
    } catch (err: unknown) {
      setError((err instanceof Error ? err.message : 'Could not use this image.').replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
    }
  };

  const reuse = (it: MediaItem) => {
    setKind(it.kind);
    setPrompt(it.prompt);
    const p = it.params as Partial<MediaGenerateRequest>;
    if (typeof p.lyrics === 'string') setLyrics(p.lyrics);
    if (typeof p.instrumental === 'boolean') setInstrumental(p.instrumental);
  };

  const pct = progress?.percent ?? null;
  const filtered = items.filter((it) => it.kind === kind);

  return (
    <section data-testid="create-studio" className="nexus-card space-y-3 rounded-xl border border-[#1a3763]/75 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <Sparkles className="h-4 w-4 text-fuchsia-300" />
        <h2 className="text-[15px] font-semibold text-white">Create Studio</h2>
        <span className="text-[11px] text-slate-400">Text to image, video and music, on your GPU. Nothing leaves this computer.</span>
        <div className="ml-auto flex rounded-lg border border-[#1d3b69] bg-[#050d1e]/70 p-0.5">
          {KINDS.map((k) => (
            <button
              key={k.id}
              type="button"
              data-testid={`studio-kind-${k.id}`}
              onClick={() => {
                setKind(k.id);
                setSize(0);
                setError(null);
              }}
              className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11.5px] font-medium ${
                kind === k.id ? 'bg-sky-500/25 text-white' : 'text-slate-300 hover:text-white'
              }`}
            >
              {k.icon}
              {k.label}
            </button>
          ))}
        </div>
      </div>

      {status && !status.platformSupported && (
        <p className="rounded-lg bg-amber-500/10 px-3 py-2 text-[11.5px] text-amber-200">The Create Studio engines are packaged for Windows.</p>
      )}

      {/* Setup: engine + models */}
      {(!engineReady || !modelsReady) && (
        <div className="grid gap-2 md:grid-cols-2" data-testid="studio-setup">
          <div className="rounded-lg border border-white/5 bg-white/[0.02] p-3">
            <div className="text-[11px] font-semibold tracking-wider text-slate-300">1 · ENGINE</div>
            <p className="mt-1 text-[11.5px] text-slate-300">
              {engineId === 'sd'
                ? 'stable-diffusion.cpp: official Windows build from GitHub, checked with SHA-256 (about 0.5 GB with CUDA).'
                : 'acestep.cpp: Windows build published by its author (linked from the project README), plus the CUDA runtime from GitHub.'}
            </p>
            {engineReady ? (
              <p className="mt-2 text-[11px] text-emerald-300">
                Installed{status?.engines[engineId].variant ? ` · ${status.engines[engineId].variant}` : ''}
              </p>
            ) : (
              <button
                type="button"
                data-testid="studio-install-engine"
                disabled={Boolean(busy)}
                onClick={() => run('engine', () => api.installEngine(engineId))}
                className="mt-2 inline-flex items-center gap-1 rounded-md bg-sky-500/25 px-2.5 py-1 text-[11.5px] font-semibold text-sky-100 hover:bg-sky-500/40 disabled:opacity-50"
              >
                <Download className="h-3.5 w-3.5" /> Install engine
              </button>
            )}
          </div>
{!libModel && (
          <div className="rounded-lg border border-white/5 bg-white/[0.02] p-3">
            <div className="text-[11px] font-semibold tracking-wider text-slate-300">2 · MODEL</div>
            <p className="mt-1 text-[11.5px] text-slate-300">
              <span className="font-semibold text-white">{preset?.name}</span> · {preset?.description}
            </p>
            {modelsReady ? (
              <p className="mt-2 text-[11px] text-emerald-300">Downloaded</p>
            ) : (
              <button
                type="button"
                data-testid="studio-download-models"
                disabled={Boolean(busy) || !preset}
                onClick={() => preset && run('models', () => api.downloadPreset(preset.id))}
                className="mt-2 inline-flex items-center gap-1 rounded-md bg-sky-500/25 px-2.5 py-1 text-[11.5px] font-semibold text-sky-100 hover:bg-sky-500/40 disabled:opacity-50"
              >
                <Download className="h-3.5 w-3.5" /> Download {preset ? gb(preset.missingBytes) : ''}
              </button>
            )}
          </div>
          )}
        </div>
      )}

      {/* Image model library: built-in preset, Civitai / Hugging Face downloads, imported files */}
      {kind === 'image' && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-white/5 bg-white/[0.02] px-2.5 py-2 text-[11.5px] text-slate-300" data-testid="studio-model-row">
          <span className="font-semibold tracking-wider text-slate-400">MODEL</span>
          <select
            value={libModel ? libModel.id : BUILTIN_IMAGE}
            onChange={(e) => pickModel(e.target.value)}
            aria-label="Image model"
            data-testid="studio-model-select"
            className="min-w-[220px] max-w-[340px] flex-1 rounded border border-[#1b3863] bg-[#040a16] px-2 py-1"
          >
            <optgroup label="Built-in">
              <option value={BUILTIN_IMAGE}>Z-Image Turbo{preset && !preset.ready ? ' (download needed)' : ''}</option>
            </optgroup>
            {usableCheckpoints.length > 0 && (
              <optgroup label="Your models">
                {usableCheckpoints.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name} · {FAMILY_LABEL[m.family]}
                    {m.baseModel && !m.baseModel.toLowerCase().includes(FAMILY_LABEL[m.family].toLowerCase()) ? ` (${m.baseModel})` : ''} · {SOURCE_LABEL[m.source]}
                  </option>
                ))}
              </optgroup>
            )}
            {checkpoints.filter((m) => m.unsupported || m.missing).length > 0 && (
              <optgroup label="Can't be used here">
                {checkpoints
                  .filter((m) => m.unsupported || m.missing)
                  .map((m) => (
                    <option key={m.id} value={m.id} disabled title={m.unsupported ?? ''}>
                      {m.name} — {m.unsupported}
                    </option>
                  ))}
              </optgroup>
            )}
          </select>
          {libModel && (
            <>
              <span className="font-semibold tracking-wider text-slate-400">LORA</span>
              <select
                value={lora ? lora.id : ''}
                onChange={(e) => pickLora(e.target.value)}
                aria-label="LoRA"
                data-testid="studio-lora-select"
                className="max-w-[220px] rounded border border-[#1b3863] bg-[#040a16] px-2 py-1"
              >
                <option value="">None</option>
                {lorasForModel.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name}
                    {l.family === 'unknown' ? ' (?)' : ''}
                  </option>
                ))}
              </select>
              {lora && (
                <input
                  type="number"
                  step={0.05}
                  min={-2}
                  max={2}
                  value={loraWeight}
                  onChange={(e) => setLoraWeight(Number(e.target.value))}
                  aria-label="LoRA weight"
                  title="LoRA strength"
                  className="w-16 rounded border border-[#1b3863] bg-[#040a16] px-2 py-1 outline-none"
                />
              )}
            </>
          )}
          <span className="ml-auto" />
          <button
            type="button"
            data-testid="studio-import-models"
            disabled={Boolean(busy)}
            onClick={() =>
              run('import', async () => {
                const r = await api.importModels();
                setImageModels(r.models);
                setNotice(r.added > 0 ? `Imported ${r.added} model file${r.added > 1 ? 's' : ''}. The files stay where they are.` : 'No new files imported.');
                window.setTimeout(() => setNotice(null), 5000);
              })
            }
            className="inline-flex items-center gap-1 rounded-md border border-[#1b3863] px-2 py-1 font-semibold text-slate-200 hover:border-sky-400/60 hover:text-white disabled:opacity-50"
          >
            <FileUp className="h-3.5 w-3.5" /> Import models
          </button>
          {onOpenModelSettings && (
            <button
              type="button"
              onClick={onOpenModelSettings}
              title="Model folders and library (Settings → Models)"
              className="inline-flex items-center gap-1 rounded-md border border-[#1b3863] px-2 py-1 text-slate-300 hover:border-sky-400/60 hover:text-white"
            >
              <Settings2 className="h-3.5 w-3.5" /> Manage
            </button>
          )}
          {libModel?.family === 'sdxl' && vaeFix && !vaeFix.ready && (
            <div className="flex w-full items-center gap-2 text-[11px] text-amber-200">
              SDXL / Pony / Illustrious images can come out black or noisy without the fixed SDXL VAE.
              <button
                type="button"
                disabled={Boolean(busy)}
                onClick={() => run('models', () => api.downloadPreset('sdxl-vae-fix'))}
                className="inline-flex items-center gap-1 rounded-md bg-amber-500/20 px-2 py-0.5 font-semibold text-amber-100 hover:bg-amber-500/35 disabled:opacity-50"
              >
                <Download className="h-3 w-3" /> Get it ({gb(vaeFix.missingBytes)})
              </button>
            </div>
          )}
          {usableCheckpoints.length === 0 && (
            <div className="w-full text-[11px] text-slate-400">
              Checkpoints and LoRAs you download from Civitai or Hugging Face in Models (or import here) appear in this list. SD 1.5, SDXL, Pony and Illustrious checkpoints work.
            </div>
          )}
        </div>
      )}

      {/* Prompt + options */}
      <div className="space-y-2">
        <textarea
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          rows={3}
          placeholder={PLACEHOLDER[kind]}
          aria-label="Describe what to create"
          className="w-full rounded-lg border border-[#1b3863] bg-[#040a16]/80 p-2.5 text-[12.5px] text-white outline-none focus:border-sky-400"
        />
        <div className="flex flex-wrap items-center gap-2 text-[11.5px] text-slate-300">
          {kind !== 'music' && (
            <>
              <select
                value={size}
                onChange={(e) => setSize(Number(e.target.value))}
                aria-label="Size"
                className="rounded border border-[#1b3863] bg-[#040a16] px-2 py-1"
              >
                {sizes.map((s, i) => (
                  <option key={s.label} value={i}>
                    {s.label} ({s.w}×{s.h})
                  </option>
                ))}
                <option value={sizes.length}>Custom…</option>
              </select>
              {size === sizes.length && (
                <span className="inline-flex items-center gap-1" data-testid="studio-custom-size">
                  <input
                    type="number"
                    min={256}
                    max={kind === 'image' ? 2048 : 1280}
                    step={snapStep}
                    value={customW}
                    onChange={(e) => setCustomW(e.target.value === '' ? '' : Number(e.target.value))}
                    placeholder="Width"
                    aria-label="Custom width"
                    className="w-20 rounded border border-[#1b3863] bg-[#040a16] px-2 py-1 outline-none"
                  />
                  ×
                  <input
                    type="number"
                    min={256}
                    max={kind === 'image' ? 2048 : 1280}
                    step={snapStep}
                    value={customH}
                    onChange={(e) => setCustomH(e.target.value === '' ? '' : Number(e.target.value))}
                    placeholder="Height"
                    aria-label="Custom height"
                    className="w-20 rounded border border-[#1b3863] bg-[#040a16] px-2 py-1 outline-none"
                  />
                  {roundedCustom && roundedCustom !== `${customW}×${customH}` && (
                    <span className="text-[10.5px] text-slate-400" title={`Rounded to multiples of ${snapStep}`}>
                      → {roundedCustom}
                    </span>
                  )}
                </span>
              )}
              {kind === 'video' && (
                <select
                  value={frames}
                  onChange={(e) => setFrames(Number(e.target.value))}
                  aria-label="Length"
                  className="rounded border border-[#1b3863] bg-[#040a16] px-2 py-1"
                >
                  <option value={161}>10 s (161 frames)</option>
                  <option value={241}>15 s (241 frames)</option>
                  <option value={321}>20 s (321 frames)</option>
                </select>
              )}
              <input
                value={negative}
                onChange={(e) => setNegative(e.target.value)}
                placeholder="Avoid (optional)"
                aria-label="Negative prompt"
                className="min-w-[160px] flex-1 rounded border border-[#1b3863] bg-[#040a16] px-2 py-1 outline-none"
              />
              <input
                type="number"
                value={steps}
                onChange={(e) => setSteps(e.target.value === '' ? '' : Number(e.target.value))}
                placeholder={kind === 'image' ? (libModel ? (libModel.family === 'sdxl' ? 'Steps 28' : 'Steps 25') : 'Steps 8') : 'Steps 20'}
                aria-label="Steps"
                className="w-24 rounded border border-[#1b3863] bg-[#040a16] px-2 py-1 outline-none"
              />
              {libModel && (
                <input
                  type="number"
                  step={0.5}
                  value={cfg}
                  onChange={(e) => setCfg(e.target.value === '' ? '' : Number(e.target.value))}
                  placeholder={libModel.family === 'sdxl' ? 'CFG 6' : 'CFG 7'}
                  aria-label="CFG scale"
                  className="w-20 rounded border border-[#1b3863] bg-[#040a16] px-2 py-1 outline-none"
                />
              )}
            </>
          )}
          {kind === 'music' && (
            <>
              <label className="inline-flex items-center gap-1.5">
                <input type="checkbox" checked={instrumental} onChange={(e) => setInstrumental(e.target.checked)} className="accent-sky-400" />
                Instrumental
              </label>
              <select
                value={duration}
                onChange={(e) => setDuration(Number(e.target.value))}
                aria-label="Duration"
                className="rounded border border-[#1b3863] bg-[#040a16] px-2 py-1"
              >
                {[30, 60, 120, 180].map((d) => (
                  <option key={d} value={d}>
                    {d < 60 ? `${d} s` : `${d / 60} min`}
                  </option>
                ))}
              </select>
            </>
          )}
          <input
            type="number"
            value={seed}
            onChange={(e) => setSeed(e.target.value === '' ? '' : Number(e.target.value))}
            placeholder="Seed (random)"
            aria-label="Seed"
            className="w-32 rounded border border-[#1b3863] bg-[#040a16] px-2 py-1 outline-none"
          />
          <span className="ml-auto" />
          {busy === 'generate' || busy === 'engine' || busy === 'models' ? (
            <button
              type="button"
              onClick={() => void api.cancel()}
              className="inline-flex items-center gap-1 rounded-lg bg-rose-500/25 px-3 py-1.5 font-semibold text-rose-100 hover:bg-rose-500/40"
            >
              <Square className="h-3.5 w-3.5" /> Cancel
            </button>
          ) : (
            <button
              type="button"
              data-testid="studio-generate"
              disabled={!engineReady || !modelsReady || Boolean(busy)}
              onClick={() => void generate()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-gradient-to-r from-fuchsia-500/50 to-sky-500/50 px-3.5 py-1.5 text-[12px] font-semibold text-white hover:from-fuchsia-500/70 hover:to-sky-500/70 disabled:opacity-40"
            >
              <Sparkles className="h-3.5 w-3.5" /> Create {kind}
            </button>
          )}
        </div>
        {kind === 'music' && !instrumental && (
          <textarea
            value={lyrics}
            onChange={(e) => setLyrics(e.target.value)}
            rows={3}
            placeholder={'Lyrics (optional; leave empty and the AI writes them)\n[verse]\n…\n[chorus]\n…'}
            aria-label="Lyrics"
            className="w-full rounded-lg border border-[#1b3863] bg-[#040a16]/80 p-2.5 font-mono-tabular text-[11.5px] text-sky-50 outline-none focus:border-sky-400"
          />
        )}
      </div>

      {busy && (
        <div className="space-y-1" data-testid="studio-progress">
          <div className="h-1.5 overflow-hidden rounded-full bg-white/5">
            <div
              className={`h-full rounded-full bg-gradient-to-r from-fuchsia-500 to-sky-400 transition-all ${pct === null ? 'w-1/3 animate-pulse' : ''}`}
              style={pct === null ? undefined : { width: `${Math.max(3, pct)}%` }}
            />
          </div>
          <div className="flex items-center gap-1.5 text-[11px] text-slate-300">
            <Loader2 className="h-3 w-3 animate-spin" />
            {progress?.label ?? 'Working…'}
            {progress?.totalBytes ? ` · ${gb(progress.downloadedBytes ?? 0)} / ${gb(progress.totalBytes)}` : ''}
          </div>
        </div>
      )}
      {error && <p className="rounded-lg bg-rose-500/10 px-3 py-2 text-[11.5px] text-rose-200">{error}</p>}
      {notice && <p className="rounded-lg bg-sky-500/10 px-3 py-2 text-[11.5px] text-sky-200">{notice}</p>}
      {kind !== 'music' && (
        <p className="text-[10.5px] text-slate-500">
          While creating, the chat model is unloaded to free GPU memory and reloaded afterwards.
          {kind === 'video'
            ? ' A 10 s 480p clip takes roughly 15–40 minutes on a 12 GB GPU; longer clips take proportionally longer. Wan 2.1 was trained on ~5 s clips, so long clips can repeat motion.'
            : ''}
        </p>
      )}

      {/* Gallery */}
      <div className="flex items-center justify-between border-t border-white/5 pt-2">
        <span className="text-[11px] font-semibold tracking-wider text-slate-300">
          YOUR {kind === 'music' ? 'TRACKS' : `${kind.toUpperCase()}S`} ({filtered.length})
        </span>
        <button type="button" onClick={() => void api.openFolder()} className="inline-flex items-center gap-1 text-[11px] text-slate-400 hover:text-white">
          <FolderOpen className="h-3 w-3" /> Open folder
        </button>
      </div>
      {filtered.length === 0 ? (
        <p className="text-[11px] text-slate-500">Nothing yet.</p>
      ) : (
        <div className={`grid gap-2.5 ${kind === 'music' ? 'grid-cols-1' : 'grid-cols-2 lg:grid-cols-3'}`} data-testid="studio-gallery">
          {filtered.map((it) => (
            <div key={it.id} className="group/item overflow-hidden rounded-lg border border-white/5 bg-black/20">
              {it.kind === 'image' && <img src={mediaUrl(it.file)} alt={it.prompt} className="aspect-square w-full object-cover" loading="lazy" />}
              {it.kind === 'video' && <video src={mediaUrl(it.file)} controls loop muted className="aspect-video w-full bg-black object-contain" />}
              {it.kind === 'music' && <audio src={mediaUrl(it.file)} controls className="w-full px-2 pt-2" />}
              <div className="flex items-start gap-1.5 p-2">
                <p className="line-clamp-2 flex-1 text-[10.5px] leading-snug text-slate-300" title={it.prompt}>
                  {it.prompt}
                </p>
                {it.kind === 'image' && (
                  <button type="button" onClick={() => void applyAsBackground(it)} title="Use as Chat background" aria-label="Use as background" className="rounded p-1 text-slate-400 hover:bg-white/5 hover:text-sky-200">
                    <Wallpaper className="h-3.5 w-3.5" />
                  </button>
                )}
                <button type="button" onClick={() => reuse(it)} title="Reuse prompt" aria-label="Reuse prompt" className="rounded p-1 text-slate-400 hover:bg-white/5 hover:text-sky-200">
                  <RotateCcw className="h-3.5 w-3.5" />
                </button>
                <button type="button" onClick={() => void api.reveal(it.file)} title="Show in folder" aria-label="Show in folder" className="rounded p-1 text-slate-400 hover:bg-white/5 hover:text-sky-200">
                  <FolderOpen className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => void api.remove(it.id).then(refresh)}
                  title="Delete"
                  aria-label="Delete"
                  className="rounded p-1 text-slate-400 hover:bg-rose-500/15 hover:text-rose-300"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
};
