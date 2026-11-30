import React, { useCallback, useEffect, useState } from 'react';
import {
  Download,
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
} from 'lucide-react';
import { desktopMedia, mediaUrl } from '@desktop-bridge';
import type { MediaGenerateRequest, MediaItem, MediaKind, MediaProgress, MediaStudioStatus } from '../types/nexus';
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
const VIDEO_SIZES = [
  { label: 'Landscape 480p', w: 832, h: 480 },
  { label: 'Portrait 480p', w: 480, h: 832 },
];

const PLACEHOLDER: Record<MediaKind, string> = {
  image: 'A cyberpunk goth girl with glowing cyberware, skull tattoos and small horns, neon city at night, cinematic lighting',
  video: 'Neon rain falling on a dark cyberpunk street, slow camera push-in, reflections on wet asphalt',
  music: 'Dark synthwave with heavy bass, female vocals, cyberpunk night drive, 110 bpm',
};

const gb = (b: number) => `${(b / 1024 ** 3).toFixed(1)} GB`;

/** Create Studio: local text-to-image, text-to-video and text-to-music. */
export const CreateStudio: React.FC = () => {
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
  const [frames, setFrames] = useState(33);
  const [instrumental, setInstrumental] = useState(false);
  const [lyrics, setLyrics] = useState('');
  const [duration, setDuration] = useState(60);

  const refresh = useCallback(async () => {
    if (!api) return;
    const [st, list] = await Promise.all([api.status().catch(() => null), api.list().catch(() => [])]);
    setStatus(st);
    setItems(list);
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
  const modelsReady = Boolean(preset?.ready);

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
        const s = (kind === 'image' ? IMAGE_SIZES : VIDEO_SIZES)[size] ?? (kind === 'image' ? IMAGE_SIZES[0] : VIDEO_SIZES[0]);
        req.width = s.w;
        req.height = s.h;
        if (negative.trim()) req.negative = negative.trim();
        if (steps !== '') req.steps = steps;
        if (kind === 'video') req.frames = frames;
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
      const blob = await (await fetch(mediaUrl(it.file))).blob();
      const dataUrl = await imageFileToDataUrl(new File([blob], it.file, { type: blob.type || 'image/png' }), 2560);
      setSlot('tab:chat', dataUrl);
      setNotice('Set as the Chat tab background. Reset it from the image button next to “Chat” in the menu.');
      window.setTimeout(() => setNotice(null), 5000);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not use this image.');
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
                {(kind === 'image' ? IMAGE_SIZES : VIDEO_SIZES).map((s, i) => (
                  <option key={s.label} value={i}>
                    {s.label} ({s.w}×{s.h})
                  </option>
                ))}
              </select>
              {kind === 'video' && (
                <select
                  value={frames}
                  onChange={(e) => setFrames(Number(e.target.value))}
                  aria-label="Length"
                  className="rounded border border-[#1b3863] bg-[#040a16] px-2 py-1"
                >
                  <option value={17}>~1 s (17 frames)</option>
                  <option value={33}>~2 s (33 frames)</option>
                  <option value={49}>~3 s (49 frames)</option>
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
                placeholder={kind === 'image' ? 'Steps 8' : 'Steps 20'}
                aria-label="Steps"
                className="w-24 rounded border border-[#1b3863] bg-[#040a16] px-2 py-1 outline-none"
              />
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
          {kind === 'video' ? ' Video takes several minutes per clip on a 12 GB GPU.' : ''}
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
