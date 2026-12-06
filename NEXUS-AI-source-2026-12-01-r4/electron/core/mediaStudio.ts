import { ChildProcess, spawn, spawnSync } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import net from 'net';
import path from 'path';
import { defaultExtractZip, defaultReadNvidiaSmi, type GhRelease, type GhReleaseAsset } from './runtimeManager';
import { ImageModelLibrary, familyDefaults, type ImageModelFamily, type ImageModelInfo, type RegistryModelLike } from './imageModels';

/**
 * Create Studio: local text-to-image, text-to-video and text-to-music.
 *
 *  - Image + video: stable-diffusion.cpp (`sd-cli`), official Windows builds from GitHub,
 *    verified against GitHub's SHA-256 digests.
 *  - Music: acestep.cpp (`ace-server`), Windows build published by its author (linked from
 *    the project README until the project has CI releases).
 *  - Models: fixed presets sized for ~12 GB GPUs, downloaded from Hugging Face.
 *
 * Only one job runs at a time and the chat model is unloaded during a job (12 GB cannot hold
 * both), then reloaded.
 */

export type MediaKind = 'image' | 'video' | 'music';
export type MediaEngineId = 'sd' | 'ace';

export interface MediaPresetFile {
  url: string;
  file: string;
  size: number;
  role: string;
}

export interface MediaPreset {
  id: string;
  kind: MediaKind;
  engine: MediaEngineId;
  name: string;
  description: string;
  files: MediaPresetFile[];
}

const hf = (repo: string, p: string) => `https://huggingface.co/${repo}/resolve/main/${p}`;
const GB = 1024 ** 3;

export const MEDIA_PRESETS: MediaPreset[] = [
  {
    id: 'z-image-turbo',
    kind: 'image',
    engine: 'sd',
    name: 'Z-Image Turbo',
    description: 'Fast, high-quality images in 8 steps; good with text in images. ~6.7 GB.',
    files: [
      { role: 'diffusion', file: 'z_image_turbo-Q4_K.gguf', url: hf('leejet/Z-Image-Turbo-GGUF', 'z_image_turbo-Q4_K.gguf'), size: Math.round(3.9 * GB) },
      { role: 'vae', file: 'ae.safetensors', url: hf('Comfy-Org/z_image_turbo', 'split_files/vae/ae.safetensors'), size: Math.round(0.335 * GB) },
      { role: 'llm', file: 'Qwen3-4B-Instruct-2507-Q4_K_M.gguf', url: hf('unsloth/Qwen3-4B-Instruct-2507-GGUF', 'Qwen3-4B-Instruct-2507-Q4_K_M.gguf'), size: Math.round(2.5 * GB) },
    ],
  },
  {
    id: 'wan21-t2v-1.3b',
    kind: 'video',
    engine: 'sd',
    name: 'Wan 2.1 T2V 1.3B',
    description: 'Text-to-video clips of 10 s or more at 16 fps. A 10 s 480p clip takes roughly 15–40 min on a 12 GB GPU. ~6.8 GB.',
    files: [
      { role: 'diffusion', file: 'wan2.1_t2v_1.3B_fp16.safetensors', url: hf('Comfy-Org/Wan_2.1_ComfyUI_repackaged', 'split_files/diffusion_models/wan2.1_t2v_1.3B_fp16.safetensors'), size: Math.round(2.8 * GB) },
      { role: 'vae', file: 'wan_2.1_vae.safetensors', url: hf('Comfy-Org/Wan_2.1_ComfyUI_repackaged', 'split_files/vae/wan_2.1_vae.safetensors'), size: Math.round(0.254 * GB) },
      { role: 't5xxl', file: 'umt5-xxl-encoder-Q4_K_M.gguf', url: hf('city96/umt5-xxl-encoder-gguf', 'umt5-xxl-encoder-Q4_K_M.gguf'), size: Math.round(3.7 * GB) },
    ],
  },
  {
    id: 'ace-step-15-turbo',
    kind: 'music',
    engine: 'ace',
    name: 'ACE-Step 1.5 Turbo',
    description: 'Full songs with vocals or instrumentals, stereo 48 kHz. ~5.6 GB.',
    files: [
      { role: 'vae', file: 'vae-BF16.gguf', url: hf('Serveurperso/ACE-Step-1.5-GGUF', 'vae-BF16.gguf'), size: Math.round(0.337 * GB) },
      { role: 'text', file: 'Qwen3-Embedding-0.6B-Q8_0.gguf', url: hf('Serveurperso/ACE-Step-1.5-GGUF', 'Qwen3-Embedding-0.6B-Q8_0.gguf'), size: Math.round(0.784 * GB) },
      { role: 'lm', file: 'acestep-5Hz-lm-1.7B-Q8_0.gguf', url: hf('Serveurperso/ACE-Step-1.5-GGUF', 'acestep-5Hz-lm-1.7B-Q8_0.gguf'), size: Math.round(2.0 * GB) },
      { role: 'dit', file: 'acestep-v15-turbo-Q8_0.gguf', url: hf('Serveurperso/ACE-Step-1.5-GGUF', 'acestep-v15-turbo-Q8_0.gguf'), size: Math.round(2.5 * GB) },
    ],
  },
];

/** Helper downloads that are not a Create Studio preset on their own. */
export const AUX_PRESETS: MediaPreset[] = [
  {
    id: 'sdxl-vae-fix',
    kind: 'image',
    engine: 'sd',
    name: 'SDXL VAE (fp16 fix)',
    description: 'Fixes black or noisy images from SDXL, Pony and Illustrious checkpoints. ~335 MB.',
    files: [{ role: 'vae', file: 'sdxl_vae_fp16_fix.safetensors', url: hf('madebyollin/sdxl-vae-fp16-fix', 'sdxl.vae.safetensors'), size: 334_600_000 }],
  },
];

/** sd-cli arguments for a single-file Stable Diffusion checkpoint (SD 1.x / 2.x / SDXL, e.g. from Civitai). */
export function buildCheckpointArgs(
  ckpt: string,
  family: ImageModelFamily,
  req: MediaGenerateRequest,
  outPath: string,
  extra: { vae?: string | null; lora?: { dir: string; name: string; weight: number } | null } = {},
): string[] {
  const d = familyDefaults(family);
  const snap = (n: number) => Math.max(256, Math.round(n / 64) * 64);
  const seed = Number.isFinite(req.seed) && (req.seed as number) >= 0 ? String(Math.floor(req.seed as number)) : String(Math.floor(Math.random() * 2 ** 31));
  const cfg = Number.isFinite(req.cfgScale) ? Math.min(20, Math.max(1, Number(req.cfgScale))) : d.cfg;
  let prompt = req.prompt;
  if (extra.lora) prompt += ` <lora:${extra.lora.name}:${Math.round(Math.min(2, Math.max(-2, extra.lora.weight)) * 100) / 100}>`;
  const args = [
    '-m', ckpt,
    '-p', prompt,
    '--cfg-scale', String(cfg),
    '--sampling-method', d.sampler,
    '--steps', String(clampInt(req.steps, 1, 80, d.steps)),
    '-W', String(snap(clampInt(req.width, 256, 2048, d.width))),
    '-H', String(snap(clampInt(req.height, 256, 2048, d.height))),
    '-s', seed,
    '--vae-tiling',
    '-o', outPath,
  ];
  if (family === 'sd1' || family === 'sd2') args.push('--clip-skip', '2');
  if (req.negative?.trim()) args.push('-n', req.negative.trim());
  if (extra.vae) args.push('--vae', extra.vae);
  if (extra.lora) args.push('--lora-model-dir', extra.lora.dir);
  return args;
}

export const SD_RELEASES_API = 'https://api.github.com/repos/leejet/stable-diffusion.cpp/releases?per_page=10';
export const ACE_BASE_URL = 'https://www.serveurperso.com/temp/acestep.cpp-win64/build/Release/';
const ACE_CPU_DLLS = [
  'ggml-cpu-x64.dll', 'ggml-cpu-sse42.dll', 'ggml-cpu-sandybridge.dll', 'ggml-cpu-haswell.dll', 'ggml-cpu-skylakex.dll',
  'ggml-cpu-icelake.dll', 'ggml-cpu-alderlake.dll', 'ggml-cpu-cannonlake.dll', 'ggml-cpu-cascadelake.dll',
];
export function aceFilesFor(gpu: 'cuda' | 'vulkan' | 'cpu'): string[] {
  return [
    'ace-server.exe', 'ggml.dll', 'ggml-base.dll', ...ACE_CPU_DLLS,
    ...(gpu === 'cuda' ? ['ggml-cuda.dll'] : gpu === 'vulkan' ? ['ggml-vulkan.dll'] : []),
  ];
}

export const DEFAULT_VIDEO_NEGATIVE =
  'blurry, low quality, static, still frame, distorted, deformed, extra limbs, bad hands, watermark, text, subtitles, jpeg artifacts';

/** Hosts media downloads may come from (also checked after redirects). */
export function isAllowedMediaHost(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'https:') return false;
    const h = u.hostname.toLowerCase();
    return (
      h === 'github.com' ||
      h === 'api.github.com' ||
      h.endsWith('.githubusercontent.com') ||
      h === 'huggingface.co' ||
      h.endsWith('.huggingface.co') ||
      h.endsWith('.hf.co') ||
      h === 'www.serveurperso.com'
    );
  } catch {
    return false;
  }
}

const SD_MAIN_RE = /^sd-(.+?)-bin-win-(cuda12|vulkan|cpu)-x64\.zip$/i;
const SD_CUDART_RE = /^cudart-sd-bin-win-cu12-x64\.zip$/i;

/** Newest release that ships the wanted Windows build (some releases are macOS-only). */
export function pickSdAssets(
  releases: GhRelease[],
  variant: 'cuda12' | 'vulkan' | 'cpu',
): { tag: string; main: GhReleaseAsset; cudart: GhReleaseAsset | null } | null {
  for (const r of releases) {
    if (r.draft) continue;
    const main = r.assets.find((a) => {
      const m = SD_MAIN_RE.exec(a.name);
      return m && m[2].toLowerCase() === variant;
    });
    if (!main) continue;
    const cudart = variant === 'cuda12' ? r.assets.find((a) => SD_CUDART_RE.test(a.name)) ?? null : null;
    if (variant === 'cuda12' && !cudart) continue;
    return { tag: r.tag_name, main, cudart };
  }
  return null;
}

/** Last "\r|====| 3/20 - 1.23s/it" style progress in a chunk of sd-cli output. */
export function parseSdProgress(chunk: string): { step: number; total: number } | null {
  const re = /(\d+)\/(\d+)\s+-\s+[\d.]+\s*(?:s\/it|it\/s)/g;
  let m: RegExpExecArray | null;
  let last: { step: number; total: number } | null = null;
  while ((m = re.exec(chunk))) last = { step: Number(m[1]), total: Number(m[2]) };
  return last;
}

export interface MediaGenerateRequest {
  kind: MediaKind;
  prompt: string;
  negative?: string;
  width?: number;
  height?: number;
  steps?: number;
  seed?: number;
  /** video: number of frames (4n+1) */
  frames?: number;
  /** music */
  lyrics?: string;
  instrumental?: boolean;
  durationSec?: number;
  bpm?: number;
  /** Image model: 'z-image-turbo' (default) or an id from the image model library. */
  modelId?: string;
  loraId?: string;
  loraWeight?: number;
  cfgScale?: number;
}

const clampInt = (v: unknown, lo: number, hi: number, dflt: number) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt;
};

/** sd-cli arguments for a preset and request. Sizes snap to multiples of 16. */
/** Wan 2.1 plays at 16 fps; 4n+1 frames. 10 s = 161 frames, 20 s = 321 frames. */
export const VIDEO_FPS = 16;
export const MAX_VIDEO_FRAMES = VIDEO_FPS * 20 + 1;

export function buildSdArgs(preset: MediaPreset, modelDir: string, req: MediaGenerateRequest, outPath: string): string[] {
  const f = (role: string) => path.join(modelDir, preset.files.find((x) => x.role === role)!.file);
  const snap = (n: number) => Math.max(256, Math.round(n / 16) * 16);
  const seed = Number.isFinite(req.seed) && (req.seed as number) >= 0 ? String(Math.floor(req.seed as number)) : String(Math.floor(Math.random() * 2 ** 31));
  if (preset.kind === 'image') {
    const args = [
      '--diffusion-model', f('diffusion'),
      '--vae', f('vae'),
      '--llm', f('llm'),
      '-p', req.prompt,
      '--cfg-scale', '1.0',
      '--steps', String(clampInt(req.steps, 1, 50, 8)),
      '-W', String(snap(clampInt(req.width, 256, 2048, 1024))),
      '-H', String(snap(clampInt(req.height, 256, 2048, 1024))),
      '-s', seed,
      '--diffusion-fa',
      '--offload-to-cpu',
      '-o', outPath,
    ];
    if (req.negative?.trim()) args.push('-n', req.negative.trim());
    return args;
  }
  // video
  let frames = clampInt(req.frames, 5, MAX_VIDEO_FRAMES, VIDEO_FPS * 10 + 1);
  frames = Math.floor((frames - 1) / 4) * 4 + 1;
  return [
    '-M', 'vid_gen',
    '--diffusion-model', f('diffusion'),
    '--vae', f('vae'),
    '--t5xxl', f('t5xxl'),
    '-p', req.prompt,
    '-n', req.negative?.trim() || DEFAULT_VIDEO_NEGATIVE,
    '--cfg-scale', '6.0',
    '--sampling-method', 'euler',
    '--steps', String(clampInt(req.steps, 4, 50, 20)),
    '-W', String(snap(clampInt(req.width, 256, 1280, 832))),
    '-H', String(snap(clampInt(req.height, 256, 1280, 480))),
    '--video-frames', String(frames),
    '--flow-shift', '3.0',
    '--fps', String(VIDEO_FPS),
    '-s', seed,
    '--diffusion-fa',
    '--offload-to-cpu',
    '--vae-tiling',
    '-o', outPath,
  ];
}

/** acestep.cpp AceRequest for /lm (see docs/ARCHITECTURE.md). */
export function buildAceRequest(req: MediaGenerateRequest): Record<string, unknown> {
  const lyrics = req.instrumental ? '[Instrumental]' : (req.lyrics ?? '').trim();
  const out: Record<string, unknown> = {
    caption: req.prompt.trim(),
    lyrics,
    duration: clampInt(req.durationSec, 10, 240, 60),
    seed: Number.isFinite(req.seed) && (req.seed as number) >= 0 ? Math.floor(req.seed as number) : -1,
    output_format: 'mp3',
    mp3_bitrate: 192,
  };
  if (req.bpm) out.bpm = clampInt(req.bpm, 40, 220, 0);
  return out;
}

/** Split a multipart/mixed body into parts (headers + raw bytes). */
export function splitMultipartMixed(body: Buffer, boundary: string): Array<{ headers: Record<string, string>; data: Buffer }> {
  const delim = Buffer.from(`--${boundary}`);
  const parts: Array<{ headers: Record<string, string>; data: Buffer }> = [];
  let pos = body.indexOf(delim);
  while (pos !== -1) {
    const start = pos + delim.length;
    if (body.slice(start, start + 2).toString() === '--') break;
    const next = body.indexOf(delim, start);
    if (next === -1) break;
    let chunk = body.slice(start, next);
    if (chunk.slice(0, 2).toString() === '\r\n') chunk = chunk.slice(2);
    if (chunk.slice(-2).toString() === '\r\n') chunk = chunk.slice(0, -2);
    const sep = chunk.indexOf('\r\n\r\n');
    const headerText = sep === -1 ? '' : chunk.slice(0, sep).toString('utf-8');
    const data = sep === -1 ? chunk : chunk.slice(sep + 4);
    const headers: Record<string, string> = {};
    for (const line of headerText.split('\r\n')) {
      const i = line.indexOf(':');
      if (i > 0) headers[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
    }
    parts.push({ headers, data });
    pos = next;
  }
  return parts;
}

export interface MediaItem {
  id: string;
  kind: MediaKind;
  file: string;
  prompt: string;
  presetId: string;
  createdAt: string;
  params: Record<string, unknown>;
  durationMs: number;
}

export interface MediaProgress {
  stage: 'engine' | 'models' | 'preparing' | 'unloading-chat' | 'loading' | 'generating' | 'saving' | 'reloading-chat';
  label: string;
  percent: number | null;
  file?: string;
  downloadedBytes?: number;
  totalBytes?: number;
}

export interface MediaStudioDeps {
  fetchImpl?: typeof fetch;
  extractZip?: (zip: string, dest: string) => Promise<void>;
  readNvidiaSmi?: () => Promise<string | null>;
  platform?: NodeJS.Platform;
  /** Unload the chat model; returns a function that reloads it (or null if nothing was loaded). */
  pauseChat?: () => Promise<(() => Promise<void>) | null>;
  /** Extra folders to put on PATH for engines (e.g. CUDA runtime DLLs). */
  extraDllDirs?: () => string[];
  /** Models downloaded through the Models hub (Civitai / Hugging Face). */
  listRegistry?: () => RegistryModelLike[];
}

interface EngineState {
  sd?: { tag: string; variant: string; dir: string; cli: string };
  ace?: { variant: string; dir: string; server: string };
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const p = (s.address() as net.AddressInfo).port;
      s.close(() => resolve(p));
    });
  });
}

function killTree(proc: ChildProcess | null): void {
  if (!proc?.pid || proc.exitCode !== null) return;
  try {
    if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { windowsHide: true, timeout: 5000 });
    else proc.kill('SIGTERM');
  } catch {
    // gone
  }
}

export class MediaStudio {
  readonly root: string;
  readonly outputsDir: string;
  /** Gallery details (prompt, settings) live here, so the outputs folder holds only the images/videos/songs. */
  private galleryDir: string;
  private enginesDir: string;
  private modelsDir: string;
  private stateFile: string;
  private fetchImpl: typeof fetch;
  private extractZip: (zip: string, dest: string) => Promise<void>;
  private readNvidiaSmi: () => Promise<string | null>;
  private platform: NodeJS.Platform;
  private busy: string | null = null;
  private current: { abort: AbortController; proc: ChildProcess | null } | null = null;
  readonly library: ImageModelLibrary;

  constructor(userDataDir: string, private deps: MediaStudioDeps = {}) {
    this.root = path.join(userDataDir, 'media');
    this.enginesDir = path.join(this.root, 'engines');
    this.modelsDir = path.join(this.root, 'models');
    this.outputsDir = path.join(this.root, 'outputs');
    this.stateFile = path.join(this.root, 'engines.json');
    this.galleryDir = path.join(this.root, 'gallery');
    for (const d of [this.enginesDir, this.modelsDir, this.outputsDir, this.galleryDir]) fs.mkdirSync(d, { recursive: true });
    // Older versions wrote <id>.json next to each output: move them out of the outputs folder.
    try {
      for (const name of fs.readdirSync(this.outputsDir)) {
        if (!name.endsWith('.json')) continue;
        const from = path.join(this.outputsDir, name);
        const to = path.join(this.galleryDir, name);
        if (fs.existsSync(to)) fs.rmSync(from, { force: true });
        else fs.renameSync(from, to);
      }
    } catch {
      // leave them; list() still reads both places
    }
    this.fetchImpl = deps.fetchImpl ?? fetch;
    this.extractZip = deps.extractZip ?? defaultExtractZip;
    this.readNvidiaSmi = deps.readNvidiaSmi ?? defaultReadNvidiaSmi;
    this.platform = deps.platform ?? process.platform;
    this.library = new ImageModelLibrary(this.root);
  }

  imageModels(): ImageModelInfo[] {
    let reg: RegistryModelLike[] = [];
    try {
      reg = this.deps.listRegistry?.() ?? [];
    } catch {
      reg = [];
    }
    return this.library.list(reg);
  }

  sdxlVaeFixPath(): string | null {
    const p = path.join(this.presetDir('sdxl-vae-fix'), AUX_PRESETS[0].files[0].file);
    return fs.existsSync(p) ? p : null;
  }

  // ------------------------------------------------------------------ state
  private readState(): EngineState {
    try {
      return JSON.parse(fs.readFileSync(this.stateFile, 'utf-8')) as EngineState;
    } catch {
      return {};
    }
  }
  private writeState(s: EngineState): void {
    fs.writeFileSync(this.stateFile, JSON.stringify(s, null, 2), 'utf-8');
  }

  presetDir(id: string): string {
    return path.join(this.modelsDir, id);
  }

  presetStatus(p: MediaPreset): { ready: boolean; missingBytes: number } {
    let missing = 0;
    for (const f of p.files) {
      const fp = path.join(this.presetDir(p.id), f.file);
      if (!fs.existsSync(fp)) missing += f.size;
    }
    return { ready: missing === 0, missingBytes: missing };
  }

  status() {
    const st = this.readState();
    return {
      engines: {
        sd: st.sd && fs.existsSync(st.sd.cli) ? { installed: true, tag: st.sd.tag, variant: st.sd.variant } : { installed: false },
        ace: st.ace && fs.existsSync(st.ace.server) ? { installed: true, variant: st.ace.variant } : { installed: false },
      },
      presets: MEDIA_PRESETS.map((p) => ({ id: p.id, kind: p.kind, engine: p.engine, name: p.name, description: p.description, totalBytes: p.files.reduce((a, f) => a + f.size, 0), ...this.presetStatus(p) })),
      aux: AUX_PRESETS.map((p) => ({ id: p.id, name: p.name, description: p.description, totalBytes: p.files.reduce((a, f) => a + f.size, 0), ...this.presetStatus(p) })),
      busy: this.busy,
      outputsDir: this.outputsDir,
      platformSupported: this.platform === 'win32',
    };
  }

  // ------------------------------------------------------------------ downloads
  private async download(
    url: string,
    dest: string,
    signal: AbortSignal,
    onProgress: (done: number, total: number) => void,
    expectedDigest?: string | null,
  ): Promise<void> {
    if (!isAllowedMediaHost(url)) throw new Error(`Refusing to download from an unexpected host: ${url}`);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const part = `${dest}.part`;
    // Resume a partial download when the server supports ranges (model files are several GB).
    let have = fs.existsSync(part) && !expectedDigest ? fs.statSync(part).size : 0;
    const resp = await this.fetchImpl(url, {
      headers: { 'User-Agent': 'NEXUS-AI-MediaStudio', ...(have ? { Range: `bytes=${have}-` } : {}) },
      signal,
    });
    if (resp.url && !isAllowedMediaHost(resp.url)) throw new Error(`Download redirected to an unexpected host: ${resp.url}`);
    if (!resp.ok || !resp.body) throw new Error(`Download failed (HTTP ${resp.status}) for ${path.basename(dest)}`);
    if (have && resp.status !== 206) have = 0; // server ignored the range: start over
    const len = Number(resp.headers.get('content-length')) || 0;
    const total = len ? len + have : 0;
    const out = fs.createWriteStream(part, { flags: have ? 'a' : 'w' });
    const hash = expectedDigest ? crypto.createHash('sha256') : null;
    const reader = resp.body.getReader();
    let done = have;
    let last = 0;
    let stall: ReturnType<typeof setTimeout> | null = null;
    const armStall = () => {
      if (stall) clearTimeout(stall);
      stall = setTimeout(() => void reader.cancel(new Error('stalled')), 120_000);
    };
    try {
      armStall();
      for (;;) {
        const { done: fin, value } = await reader.read();
        if (fin) break;
        if (!value) continue;
        armStall();
        hash?.update(value);
        done += value.byteLength;
        if (!out.write(value)) await new Promise<void>((r) => out.once('drain', r));
        const now = Date.now();
        if (now - last > 300) {
          last = now;
          onProgress(done, total);
        }
      }
    } finally {
      if (stall) clearTimeout(stall);
      await new Promise<void>((r) => out.end(() => r()));
    }
    if (signal.aborted) throw new Error('Cancelled.');
    if (total && done < total) throw new Error(`Download of ${path.basename(dest)} stopped early; start it again to resume.`);
    if (hash && expectedDigest && /^sha256:/i.test(expectedDigest)) {
      if (hash.digest('hex') !== expectedDigest.slice(7).toLowerCase()) {
        fs.rmSync(part, { force: true });
        throw new Error(`Checksum mismatch for ${path.basename(dest)}; the download was discarded.`);
      }
    }
    fs.renameSync(part, dest);
    onProgress(done, total || done);
  }

  private async gpuKind(): Promise<'cuda' | 'vulkan'> {
    const smi = await this.readNvidiaSmi().catch(() => null);
    return smi && /NVIDIA-SMI|Driver Version/i.test(smi) ? 'cuda' : 'vulkan';
  }

  private begin(label: string): AbortController {
    if (this.busy) throw new Error(`Create Studio is busy: ${this.busy}`);
    this.busy = label;
    const abort = new AbortController();
    this.current = { abort, proc: null };
    return abort;
  }
  private end(): void {
    this.busy = null;
    this.current = null;
  }

  cancel(): boolean {
    if (!this.current) return false;
    this.current.abort.abort();
    killTree(this.current.proc);
    return true;
  }

  /** Download + extract an engine for this PC (CUDA when an NVIDIA driver is present, else Vulkan). */
  async installEngine(engine: MediaEngineId, onProgress: (p: MediaProgress) => void): Promise<void> {
    if (this.platform !== 'win32') throw new Error('Create Studio engines are packaged for Windows.');
    const abort = this.begin(`installing ${engine === 'sd' ? 'image/video' : 'music'} engine`);
    try {
      const gpu = await this.gpuKind();
      const st = this.readState();
      if (engine === 'sd') {
        const r = await this.fetchImpl(SD_RELEASES_API, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'NEXUS-AI' }, signal: abort.signal });
        if (!r.ok) throw new Error(`GitHub API HTTP ${r.status}`);
        const releases = (await r.json()) as GhRelease[];
        const variant = gpu === 'cuda' ? 'cuda12' : 'vulkan';
        const pick = pickSdAssets(releases, variant) ?? pickSdAssets(releases, 'cpu');
        if (!pick) throw new Error('No Windows build of stable-diffusion.cpp found in the latest releases.');
        const dir = path.join(this.enginesDir, `sd-${pick.tag}-${variant}`);
        const tmp = path.join(this.enginesDir, 'download');
        fs.mkdirSync(tmp, { recursive: true });
        for (const asset of [pick.main, pick.cudart].filter((a): a is GhReleaseAsset => Boolean(a))) {
          const zip = path.join(tmp, asset.name);
          await this.download(asset.browser_download_url, zip, abort.signal, (d, t) =>
            onProgress({ stage: 'engine', label: `Downloading ${asset.name}`, percent: t ? Math.round((d / t) * 100) : null, file: asset.name, downloadedBytes: d, totalBytes: t }),
            asset.digest ?? null,
          );
          onProgress({ stage: 'engine', label: `Extracting ${asset.name}`, percent: null });
          await this.extractZip(zip, dir);
          fs.rmSync(zip, { force: true });
        }
        const cli = findFile(dir, 'sd-cli.exe') ?? findFile(dir, 'sd.exe');
        if (!cli) throw new Error('sd-cli.exe was not found in the downloaded package.');
        st.sd = { tag: pick.tag, variant: pick.main.name.includes('cpu') ? 'cpu' : variant, dir: path.dirname(cli), cli };
      } else {
        const dir = path.join(this.enginesDir, `ace-${gpu}`);
        for (const name of aceFilesFor(gpu)) {
          await this.download(ACE_BASE_URL + name, path.join(dir, name), abort.signal, (d, t) =>
            onProgress({ stage: 'engine', label: `Downloading ${name}`, percent: t ? Math.round((d / t) * 100) : null, file: name, downloadedBytes: d, totalBytes: t }),
          );
        }
        if (gpu === 'cuda') {
          // ggml-cuda.dll needs the CUDA runtime; take it from stable-diffusion.cpp's verified cudart package.
          const r = await this.fetchImpl(SD_RELEASES_API, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'NEXUS-AI' }, signal: abort.signal });
          const releases = r.ok ? ((await r.json()) as GhRelease[]) : [];
          const cudart = releases.flatMap((x) => x.assets).find((a) => SD_CUDART_RE.test(a.name));
          if (cudart) {
            const zip = path.join(dir, cudart.name);
            await this.download(cudart.browser_download_url, zip, abort.signal, (d, t) =>
              onProgress({ stage: 'engine', label: `Downloading ${cudart.name}`, percent: t ? Math.round((d / t) * 100) : null, file: cudart.name, downloadedBytes: d, totalBytes: t }),
              cudart.digest ?? null,
            );
            await this.extractZip(zip, dir);
            fs.rmSync(zip, { force: true });
          }
        }
        st.ace = { variant: gpu, dir, server: path.join(dir, 'ace-server.exe') };
      }
      this.writeState(st);
    } finally {
      this.end();
    }
  }

  async downloadPreset(id: string, onProgress: (p: MediaProgress) => void): Promise<void> {
    const preset = [...MEDIA_PRESETS, ...AUX_PRESETS].find((p) => p.id === id);
    if (!preset) throw new Error('Unknown preset.');
    const abort = this.begin(`downloading ${preset.name}`);
    try {
      const dir = this.presetDir(id);
      const total = preset.files.reduce((a, f) => a + f.size, 0);
      let before = 0;
      for (const f of preset.files) {
        const dest = path.join(dir, f.file);
        if (fs.existsSync(dest)) {
          before += f.size;
          continue;
        }
        await this.download(f.url, dest, abort.signal, (d) =>
          onProgress({ stage: 'models', label: `Downloading ${f.file}`, percent: Math.min(99, Math.round(((before + d) / total) * 100)), file: f.file, downloadedBytes: before + d, totalBytes: total }),
        );
        before += f.size;
      }
    } finally {
      this.end();
    }
  }

  // ------------------------------------------------------------------ outputs
  list(): MediaItem[] {
    const out: MediaItem[] = [];
    const metas = [
      ...fs.readdirSync(this.galleryDir).map((n) => path.join(this.galleryDir, n)),
      ...fs.readdirSync(this.outputsDir).map((n) => path.join(this.outputsDir, n)),
    ];
    const seen = new Set<string>();
    for (const metaPath of metas) {
      if (!metaPath.endsWith('.json')) continue;
      try {
        const it = JSON.parse(fs.readFileSync(metaPath, 'utf-8')) as MediaItem;
        if (seen.has(it.id)) continue;
        seen.add(it.id);
        if (fs.existsSync(path.join(this.outputsDir, it.file))) out.push(it);
      } catch {
        // skip
      }
    }
    return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  remove(id: string): boolean {
    if (!/^[\w-]+$/.test(id)) return false;
    const meta = [path.join(this.galleryDir, `${id}.json`), path.join(this.outputsDir, `${id}.json`)].find((m) => fs.existsSync(m));
    if (!meta) return false;
    try {
      const it = JSON.parse(fs.readFileSync(meta, 'utf-8')) as MediaItem;
      fs.rmSync(path.join(this.outputsDir, path.basename(it.file)), { force: true });
    } catch {
      // ignore
    }
    fs.rmSync(meta, { force: true });
    return true;
  }

  /** Absolute path of an output, only inside the outputs folder (for the media:// protocol). */
  resolveOutput(name: string): string | null {
    const base = path.basename(name);
    const p = path.join(this.outputsDir, base);
    return fs.existsSync(p) ? p : null;
  }

  // ------------------------------------------------------------------ generation
  private envWithDlls(engineDir: string): NodeJS.ProcessEnv {
    const sdDir = this.readState().sd?.dir;
    const extra = [engineDir, ...(sdDir ? [sdDir] : []), ...(this.deps.extraDllDirs?.() ?? [])].filter((d) => d && fs.existsSync(d));
    const key = Object.keys(process.env).find((k) => k.toLowerCase() === 'path') ?? 'PATH';
    return { ...process.env, [key]: [...extra, process.env[key] ?? ''].join(path.delimiter) };
  }

  async generate(rawReq: MediaGenerateRequest, onProgress: (p: MediaProgress) => void): Promise<MediaItem> {
    const req: MediaGenerateRequest = { ...rawReq, prompt: String(rawReq.prompt ?? '').trim().slice(0, 2000) };
    if (!req.prompt) throw new Error('Describe what to create.');
    const preset = MEDIA_PRESETS.find((p) => p.kind === req.kind);
    if (!preset) throw new Error('Unknown media type.');
    const st = this.readState();
    if (preset.engine === 'sd' && !(st.sd && fs.existsSync(st.sd.cli))) throw new Error('Install the image/video engine first.');
    if (preset.engine === 'ace' && !(st.ace && fs.existsSync(st.ace.server))) throw new Error('Install the music engine first.');
    // A checkpoint / LoRA from the image model library (Civitai, Hugging Face, imported).
    const libModel =
      req.kind === 'image' && req.modelId && req.modelId !== preset.id ? this.imageModels().find((m) => m.id === req.modelId) : undefined;
    if (req.kind === 'image' && req.modelId && req.modelId !== preset.id && !libModel) throw new Error('That image model is no longer in your library.');
    if (libModel) {
      if (libModel.missing) throw new Error(`"${libModel.name}" file was not found: ${libModel.file}`);
      if (libModel.role !== 'checkpoint') throw new Error(`"${libModel.name}" is a ${libModel.role}, not a checkpoint. Pick it under LoRA instead.`);
      if (libModel.unsupported) throw new Error(`"${libModel.name}": ${libModel.unsupported}`);
    } else if (!this.presetStatus(preset).ready) throw new Error(`Download the ${preset.name} models first.`);
    let lora: { dir: string; name: string; weight: number } | null = null;
    if (libModel && req.loraId) {
      const l = this.imageModels().find((m) => m.id === req.loraId);
      if (!l || l.missing) throw new Error('The selected LoRA file was not found.');
      if (l.role !== 'lora') throw new Error(`"${l.name}" is not a LoRA.`);
      if (l.unsupported) throw new Error(`LoRA "${l.name}": ${l.unsupported}`);
      if (l.family !== 'unknown' && l.family !== libModel.family)
        throw new Error(`LoRA "${l.name}" is for ${l.family.toUpperCase()}, but the checkpoint is ${libModel.family.toUpperCase()}.`);
      lora = { dir: path.dirname(l.file), name: path.basename(l.file).replace(/\.(safetensors|sft|ckpt|pt)$/i, ''), weight: Number.isFinite(req.loraWeight) ? Number(req.loraWeight) : 0.8 };
    }

    const abort = this.begin(`creating ${req.kind}`);
    const started = Date.now();
    const id = `${req.kind}-${new Date().toISOString().replace(/[:.]/g, '-')}-${crypto.randomBytes(2).toString('hex')}`;
    let resume: (() => Promise<void>) | null = null;
    try {
      onProgress({ stage: 'unloading-chat', label: 'Freeing GPU memory (unloading the chat model)…', percent: null });
      resume = (await this.deps.pauseChat?.()) ?? null;
      let file: string;
      if (preset.engine === 'sd') {
        const ext = req.kind === 'image' ? 'png' : 'webm';
        file = `${id}.${ext}`;
        const outPath = path.join(this.outputsDir, file);
        const args = libModel
          ? buildCheckpointArgs(libModel.file, libModel.family, req, outPath, {
              vae: libModel.family === 'sdxl' ? this.sdxlVaeFixPath() : null,
              lora,
            })
          : buildSdArgs(preset, this.presetDir(preset.id), req, outPath);
        await this.runSd(st.sd!.cli, args, req.kind, abort.signal, onProgress);
        if (!fs.existsSync(outPath)) {
          const avi = outPath.replace(/\.webm$/, '.avi');
          if (fs.existsSync(avi)) file = path.basename(avi);
          else throw new Error('The engine finished but wrote no output file.');
        }
      } else {
        file = `${id}.mp3`;
        await this.runAce(st.ace!.server, req, path.join(this.outputsDir, file), abort.signal, onProgress);
      }
      onProgress({ stage: 'saving', label: 'Saving…', percent: 100 });
      const item: MediaItem = {
        id,
        kind: req.kind,
        file,
        prompt: req.prompt,
        presetId: libModel ? `model:${libModel.name}` : preset.id,
        createdAt: new Date().toISOString(),
        params: { ...req, prompt: undefined },
        durationMs: Date.now() - started,
      };
      fs.writeFileSync(path.join(this.galleryDir, `${id}.json`), JSON.stringify(item, null, 2), 'utf-8');
      return item;
    } finally {
      this.end();
      if (resume) {
        onProgress({ stage: 'reloading-chat', label: 'Reloading the chat model…', percent: null });
        await resume().catch(() => undefined);
      }
    }
  }

  private runSd(cli: string, args: string[], kind: MediaKind, signal: AbortSignal, onProgress: (p: MediaProgress) => void): Promise<void> {
    return new Promise((resolve, reject) => {
      if (signal.aborted) return reject(new Error('Cancelled.'));
      const proc = spawn(cli, args, { cwd: path.dirname(cli), env: this.envWithDlls(path.dirname(cli)), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      if (this.current) this.current.proc = proc;
      let tail = '';
      let phase = 0;
      let lastTotal = 0;
      onProgress({ stage: 'loading', label: 'Loading models…', percent: null });
      const onData = (b: Buffer) => {
        const t = b.toString('utf-8');
        tail = (tail + t).slice(-6000);
        const pg = parseSdProgress(t);
        if (pg) {
          if (pg.total !== lastTotal && lastTotal) phase += 1;
          lastTotal = pg.total;
          const label = phase === 0 ? (kind === 'video' ? 'Generating frames' : 'Generating') : 'Decoding';
          onProgress({ stage: 'generating', label: `${label} ${pg.step}/${pg.total}`, percent: Math.round((pg.step / pg.total) * 100) });
        }
      };
      proc.stdout?.on('data', onData);
      proc.stderr?.on('data', onData);
      proc.on('error', (e) => reject(new Error(`Could not start the engine: ${e.message}`)));
      proc.on('exit', (code) => {
        if (signal.aborted) return reject(new Error('Cancelled.'));
        if (code === 0) return resolve();
        const dll = code === 3221225781 || code === -1073741515;
        const oom = /out of memory|cudaMalloc failed|failed to allocate/i.test(tail);
        const loraMismatch = /LoRA '([^']+)' has no matching model weights/i.exec(tail);
        if (loraMismatch) {
          return reject(
            new Error(
              `The LoRA "${path.basename(loraMismatch[1].replace(/\\/g, '/'))}" doesn't fit this checkpoint: it was made for a different model type (for example SD 1.5 vs SDXL, Flux or a video model like LTX). Pick a LoRA made for the same base model.`,
            ),
          );
        }
        const why = tail.split(/\r?\n/).filter((l) => /error|fail/i.test(l)).slice(-2).join(' | ');
        reject(
          new Error(
            dll
              ? 'The engine could not start: a CUDA or Visual C++ runtime DLL is missing. Reinstall the engine or update the NVIDIA driver.'
              : oom
                ? 'Not enough GPU memory. Try a smaller size (or fewer frames for video).'
                : `Generation failed (code ${code})${why ? `: ${why}` : ''}`,
          ),
        );
      });
    });
  }

  private async runAce(server: string, req: MediaGenerateRequest, outPath: string, signal: AbortSignal, onProgress: (p: MediaProgress) => void): Promise<void> {
    const port = await freePort();
    const proc = spawn(
      server,
      ['--models', this.presetDir('ace-step-15-turbo'), '--host', '127.0.0.1', '--port', String(port), '--max-batch', '1'],
      { cwd: path.dirname(server), env: this.envWithDlls(path.dirname(server)), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    if (this.current) this.current.proc = proc;
    let tail = '';
    proc.stdout?.on('data', (b: Buffer) => (tail = (tail + b.toString()).slice(-4000)));
    proc.stderr?.on('data', (b: Buffer) => (tail = (tail + b.toString()).slice(-4000)));
    const base = `http://127.0.0.1:${port}`;
    const fail = (msg: string) => {
      const lines = tail.trim().split(/\r?\n/);
      const why = lines.filter((l) => /fatal|error|fail/i.test(l)).slice(-1)[0] ?? lines.slice(-1)[0] ?? '';
      return new Error(`${msg}${why ? ` (${why.slice(0, 200)})` : ''}`);
    };
    try {
      onProgress({ stage: 'loading', label: 'Starting the music engine…', percent: null });
      const t0 = Date.now();
      for (;;) {
        if (signal.aborted) throw new Error('Cancelled.');
        if (proc.exitCode !== null) throw fail('The music engine stopped');
        try {
          const h = await this.fetchImpl(`${base}/health`, { signal: AbortSignal.timeout(2000) });
          if (h.ok) break;
        } catch {
          // not up yet
        }
        if (Date.now() - t0 > 90_000) throw fail('The music engine did not start');
        await new Promise((r) => setTimeout(r, 500));
      }
      const job = async (endpoint: string, body: unknown, label: string, from: number, to: number): Promise<Response> => {
        const r = await this.fetchImpl(`${base}${endpoint}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal });
        const j = (await r.json().catch(() => ({}))) as { id?: string; error?: string };
        if (!r.ok || !j.id) throw fail(j.error || `${endpoint} HTTP ${r.status}`);
        const started = Date.now();
        for (;;) {
          if (signal.aborted) {
            await this.fetchImpl(`${base}/job?id=${encodeURIComponent(j.id)}&cancel=1`, { method: 'POST' }).catch(() => undefined);
            throw new Error('Cancelled.');
          }
          if (proc.exitCode !== null) throw fail('The music engine stopped');
          let s: Response;
          try {
            s = await this.fetchImpl(`${base}/job?id=${encodeURIComponent(j.id)}`, { signal });
          } catch (e) {
            if (signal.aborted) throw new Error('Cancelled.');
            await new Promise((r) => setTimeout(r, 300));
            if (proc.exitCode !== null) throw fail('The music engine stopped');
            throw e;
          }
          const sj = (await s.json().catch(() => ({}))) as { status?: string; error?: string };
          if (sj.status === 'done') break;
          if (sj.status === 'failed' || sj.status === 'cancelled') throw fail(sj.error || `${label} ${sj.status}`);
          // The engine reports no step progress here; show an estimate that never reaches the end.
          const secs = (Date.now() - started) / 1000;
          onProgress({ stage: 'generating', label: `${label}… ${Math.round(secs)} s`, percent: Math.round(from + (to - from) * (1 - Math.exp(-secs / 40))) });
          await new Promise((r) => setTimeout(r, 1000));
        }
        const res = await this.fetchImpl(`${base}/job?id=${encodeURIComponent(j.id)}&result=1`, { signal });
        if (!res.ok) throw fail(`${label} result HTTP ${res.status}`);
        return res;
      };
      const lmRes = await job('/lm', buildAceRequest(req), 'Writing the song (lyrics, structure)', 2, 45);
      const enriched = (await lmRes.json()) as unknown[];
      const first = Array.isArray(enriched) ? enriched[0] : enriched;
      if (!first) throw fail('The music engine returned no song plan');
      const synth = await job('/synth', first, 'Rendering audio', 45, 97);
      const ct = synth.headers.get('content-type') || '';
      const buf = Buffer.from(await synth.arrayBuffer());
      let audio: Buffer | null = null;
      const bm = /boundary=("?)([^";]+)\1/i.exec(ct);
      if (/multipart/i.test(ct) && bm) {
        const part = splitMultipartMixed(buf, bm[2]).find((p) => /^audio\//i.test(p.headers['content-type'] || ''));
        audio = part?.data ?? null;
      } else if (/^audio\//i.test(ct)) {
        audio = buf;
      }
      if (!audio || audio.length < 1000) throw fail('The music engine returned no audio');
      fs.writeFileSync(outPath, audio);
    } finally {
      killTree(proc);
    }
  }
}

function findFile(dir: string, name: string, depth = 3): string | null {
  if (depth < 0 || !fs.existsSync(dir)) return null;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isFile() && e.name.toLowerCase() === name.toLowerCase()) return path.join(dir, e.name);
  }
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) {
      const hit = findFile(path.join(dir, e.name), name, depth - 1);
      if (hit) return hit;
    }
  }
  return null;
}
