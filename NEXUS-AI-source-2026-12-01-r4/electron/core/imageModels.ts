import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

/**
 * Image model library for Create Studio: checkpoints and LoRAs downloaded from Civitai / Hugging Face
 * (through the Models hub) or imported from disk. The model family is read from the file itself
 * (safetensors header / GGUF metadata), so it works for files from any source.
 */

export type ImageModelFamily = 'sd1' | 'sd2' | 'sdxl' | 'flux' | 'sd3' | 'video' | 'unknown';
export type ImageModelRole = 'checkpoint' | 'lora' | 'vae' | 'embedding' | 'unknown';

export interface ImageModelInfo {
  id: string;
  name: string;
  file: string;
  sizeBytes: number;
  role: ImageModelRole;
  family: ImageModelFamily;
  /** Civitai base model text when known (e.g. "Pony", "Illustrious", "SDXL 1.0"). */
  baseModel: string | null;
  source: 'civitai' | 'civitai_red' | 'huggingface' | 'imported';
  /** Null when Create Studio can use it; otherwise why not. */
  unsupported: string | null;
  missing: boolean;
}

const IMAGE_EXT = /\.(safetensors|sft|ckpt|pt|gguf)$/i;

export function isImageModelFile(file: string): boolean {
  return IMAGE_EXT.test(file);
}

/** Read the JSON header of a .safetensors file (first 8 bytes = little-endian header length). */
export function readSafetensorsKeys(file: string, maxHeader = 64 * 1024 * 1024): { keys: string[]; meta: Record<string, string> } {
  const fd = fs.openSync(file, 'r');
  try {
    const lenBuf = Buffer.alloc(8);
    if (fs.readSync(fd, lenBuf, 0, 8, 0) !== 8) throw new Error('File too short.');
    const len = Number(lenBuf.readBigUInt64LE(0));
    if (!(len > 1 && len <= maxHeader)) throw new Error('Not a safetensors file.');
    const head = Buffer.alloc(len);
    fs.readSync(fd, head, 0, len, 8);
    const json = JSON.parse(head.toString('utf-8')) as Record<string, unknown>;
    const meta = (json.__metadata__ && typeof json.__metadata__ === 'object' ? json.__metadata__ : {}) as Record<string, string>;
    return { keys: Object.keys(json).filter((k) => k !== '__metadata__'), meta };
  } finally {
    fs.closeSync(fd);
  }
}

/** Classify tensor names into a role + family. */
export function classifyTensorKeys(keys: string[], meta: Record<string, string> = {}): { role: ImageModelRole; family: ImageModelFamily } {
  const has = (re: RegExp) => keys.some((k) => re.test(k));
  const lora = has(/lora_(up|down|A|B)\b|\.lora_(up|down|A|B)\.|^lora_unet_|^lora_te\d?_|\.alpha$|lokr_|hada_/);
  if (lora) {
    const ss = `${meta.ss_base_model_version ?? ''} ${meta['modelspec.architecture'] ?? ''}`.toLowerCase();
    let family: ImageModelFamily = 'unknown';
    if (/flux/.test(ss) || has(/double_blocks|single_blocks|single_transformer_blocks/)) family = 'flux';
    else if (/sdxl|stable-diffusion-xl/.test(ss) || has(/^lora_te[12]_|^lora_unet_input_blocks_|text_encoder_2\./)) family = 'sdxl';
    else if (/sd_v1|stable-diffusion-v1/.test(ss) || has(/^lora_te_text_model|^lora_unet_down_blocks_|^lora_unet_up_blocks_/)) family = 'sd1';
    else if (/sd_v2|stable-diffusion-v2/.test(ss)) family = 'sd2';
    // Diffusers-style LoRAs: UNet ones are SD; transformer ("DiT") ones are SD3 or video models (LTX, Wan, Hunyuan).
    if (family === 'unknown') {
      const videoMeta = /ltx|wan|hunyuan|mochi|cogvideo/.test(ss);
      if (videoMeta || has(/(^|\.)blocks\.\d+\.(self_attn|cross_attn|ffn)\./) || (has(/transformer_blocks\.\d+\.attn[12]\./) && !has(/(^|\.)unet\./))) family = 'video';
      else if (has(/transformer_blocks\.\d+\.attn\.add_k_proj|context_block/)) family = 'sd3';
      else if (has(/(^|\.)unet\.(down|up|mid)_block/)) family = has(/text_encoder_2\./) ? 'sdxl' : 'sd1';
    }
    return { role: 'lora', family };
  }
  if (has(/(^|\.)double_blocks\.\d+\./)) return { role: 'checkpoint', family: 'flux' };
  if (has(/joint_blocks\.\d+\./)) return { role: 'checkpoint', family: 'sd3' };
  const unet = has(/^model\.diffusion_model\./);
  if (unet || has(/^cond_stage_model\.|^conditioner\.embedders\./)) {
    if (has(/^conditioner\.embedders\.1\./)) return { role: 'checkpoint', family: 'sdxl' };
    if (has(/^cond_stage_model\.model\./)) return { role: 'checkpoint', family: 'sd2' };
    if (has(/^cond_stage_model\.transformer\./)) return { role: 'checkpoint', family: 'sd1' };
    return { role: 'checkpoint', family: 'unknown' };
  }
  if (has(/^(first_stage_model\.)?(encoder|decoder)\.(down|up|mid)/) && keys.length < 400) return { role: 'vae', family: 'unknown' };
  if (has(/^(emb_params|clip_l|clip_g|string_to_param)/) && keys.length <= 4) return { role: 'embedding', family: 'unknown' };
  // UNet-only exports (diffusers-style input_blocks without the prefix).
  if (has(/^input_blocks\.\d+\./)) return { role: 'checkpoint', family: has(/^label_emb\./) ? 'sdxl' : 'sd1' };
  return { role: 'unknown', family: 'unknown' };
}

/** Family/role from Civitai metadata, used when the file can't be read yet or to refine it. */
export function familyFromCivitai(modelType?: string, baseModel?: string): { role: ImageModelRole; family: ImageModelFamily } {
  const t = (modelType || '').toLowerCase();
  const b = (baseModel || '').toLowerCase();
  const role: ImageModelRole = /lora|locon|lycoris|dora/.test(t)
    ? 'lora'
    : /checkpoint/.test(t)
      ? 'checkpoint'
      : /vae/.test(t)
        ? 'vae'
        : /textualinversion|embedding/.test(t)
          ? 'embedding'
          : 'unknown';
  const family: ImageModelFamily = /ltx|wan ?(video|2)|hunyuan|mochi|cogvideo/.test(b)
    ? 'video'
    : /flux|chroma/.test(b)
    ? 'flux'
    : /sd ?3/.test(b)
      ? 'sd3'
      : /xl|pony|illustrious|noobai|playground/.test(b)
        ? 'sdxl'
        : /sd ?2/.test(b)
          ? 'sd2'
          : /sd ?1/.test(b)
            ? 'sd1'
            : 'unknown';
  return { role, family };
}

export function unsupportedReason(role: ImageModelRole, family: ImageModelFamily): string | null {
  if (role === 'vae' || role === 'embedding') return `${role === 'vae' ? 'VAE' : 'Embedding'} files are used together with a checkpoint, not on their own.`;
  if (role === 'unknown') return 'Not recognised as an image model.';
  if (family === 'video') return role === 'lora' ? 'This LoRA is for a video model (LTX-Video / Wan / Hunyuan), not for image checkpoints.' : 'Video model, not an image checkpoint.';
  if (role === 'lora') {
    if (family === 'flux' || family === 'sd3') return `This LoRA is for ${family === 'flux' ? 'Flux' : 'SD3'} models, which Create Studio can't run yet.`;
    return null; // unknown-family LoRAs are offered (marked "?") and checked by the engine
  }
  if (family === 'flux') return 'Flux models need separate text encoders and VAE; not supported in Create Studio yet.';
  if (family === 'sd3') return 'SD3 checkpoints are not supported in Create Studio yet.';
  if (family === 'unknown') return 'Could not tell which Stable Diffusion version this is.';
  return null;
}

export const FAMILY_LABEL: Record<ImageModelFamily, string> = {
  sd1: 'SD 1.5',
  sd2: 'SD 2.x',
  sdxl: 'SDXL',
  flux: 'Flux',
  sd3: 'SD3',
  video: 'Video',
  unknown: 'Unknown',
};

/** Sensible defaults per family (what Civitai model pages usually recommend). */
export function familyDefaults(family: ImageModelFamily): { width: number; height: number; steps: number; cfg: number; sampler: string } {
  if (family === 'sdxl') return { width: 1024, height: 1024, steps: 28, cfg: 6, sampler: 'euler_a' };
  if (family === 'sd2') return { width: 768, height: 768, steps: 25, cfg: 7, sampler: 'euler_a' };
  return { width: 512, height: 768, steps: 25, cfg: 7, sampler: 'euler_a' };
}

const CACHE_VERSION = 2;

interface CacheEntry {
  v?: number;
  mtimeMs: number;
  size: number;
  role: ImageModelRole;
  family: ImageModelFamily;
}

export interface ImportedImageModel {
  id: string;
  name: string;
  file: string;
  addedAt: string;
}

export interface RegistryModelLike {
  id: string;
  name: string;
  provider?: string;
  modelType?: string;
  baseModel?: string;
  localFilePath?: string;
  sizeBytes?: number;
}

/** Library store: imported files + a classification cache, kept in <media>/image-models.json. */
export class ImageModelLibrary {
  private file: string;
  constructor(mediaRoot: string) {
    this.file = path.join(mediaRoot, 'image-models.json');
  }

  private read(): { imported: ImportedImageModel[]; cache: Record<string, CacheEntry> } {
    try {
      const j = JSON.parse(fs.readFileSync(this.file, 'utf-8'));
      return { imported: Array.isArray(j.imported) ? j.imported : [], cache: j.cache && typeof j.cache === 'object' ? j.cache : {} };
    } catch {
      return { imported: [], cache: {} };
    }
  }

  private write(d: { imported: ImportedImageModel[]; cache: Record<string, CacheEntry> }): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify(d, null, 2), 'utf-8');
  }

  /** Classify a file, using the cache when the file hasn't changed. */
  classify(file: string, hint?: { modelType?: string; baseModel?: string }, data = this.read()): { role: ImageModelRole; family: ImageModelFamily; changed: boolean } {
    const st = fs.statSync(file);
    const c = data.cache[file];
    if (c && c.v === CACHE_VERSION && c.mtimeMs === st.mtimeMs && c.size === st.size) return { role: c.role, family: c.family, changed: false };
    let r: { role: ImageModelRole; family: ImageModelFamily } = { role: 'unknown', family: 'unknown' };
    if (/\.(safetensors|sft)$/i.test(file)) {
      try {
        const { keys, meta } = readSafetensorsKeys(file);
        r = classifyTensorKeys(keys, meta);
      } catch {
        // unreadable header: fall back to the hint
      }
    }
    const h = familyFromCivitai(hint?.modelType, hint?.baseModel);
    if (r.role === 'unknown') r = { ...r, role: h.role };
    if (r.family === 'unknown') r = { ...r, family: h.family };
    if (r.role === 'unknown' && /\.ckpt$/i.test(file)) r = { ...r, role: 'checkpoint' };
    data.cache[file] = { v: CACHE_VERSION, mtimeMs: st.mtimeMs, size: st.size, ...r };
    return { ...r, changed: true };
  }

  list(registry: RegistryModelLike[]): ImageModelInfo[] {
    const data = this.read();
    let dirty = false;
    const out: ImageModelInfo[] = [];
    const seen = new Set<string>();
    const add = (id: string, name: string, file: string, source: ImageModelInfo['source'], hint?: RegistryModelLike) => {
      const key = path.resolve(file).toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      if (!fs.existsSync(file)) {
        out.push({ id, name, file, sizeBytes: hint?.sizeBytes ?? 0, role: 'unknown', family: 'unknown', baseModel: hint?.baseModel ?? null, source, unsupported: 'File not found.', missing: true });
        return;
      }
      const c = this.classify(file, hint, data);
      dirty ||= c.changed;
      out.push({
        id,
        name,
        file,
        sizeBytes: fs.statSync(file).size,
        role: c.role,
        family: c.family,
        baseModel: hint?.baseModel ?? null,
        source,
        unsupported: unsupportedReason(c.role, c.family),
        missing: false,
      });
    };
    for (const m of registry) {
      if (!m.localFilePath || !isImageModelFile(m.localFilePath)) continue;
      // GGUF from the registry are chat models unless Civitai says otherwise.
      if (/\.gguf$/i.test(m.localFilePath) && !/civitai/.test(m.provider || '')) continue;
      const source = m.provider === 'civitai' || m.provider === 'civitai_red' || m.provider === 'huggingface' ? m.provider : 'imported';
      add(m.id, m.name, m.localFilePath, source as ImageModelInfo['source'], m);
    }
    for (const m of data.imported) add(m.id, m.name, m.file, 'imported');
    if (dirty) this.write(data);
    return out.sort((a, b) => Number(Boolean(a.unsupported)) - Number(Boolean(b.unsupported)) || a.name.localeCompare(b.name));
  }

  importFiles(files: string[]): ImportedImageModel[] {
    const data = this.read();
    const added: ImportedImageModel[] = [];
    for (const raw of files) {
      const file = path.resolve(raw);
      if (!isImageModelFile(file)) throw new Error(`"${path.basename(file)}" is not a model file (.safetensors, .ckpt, .gguf).`);
      if (!fs.existsSync(file) || !fs.statSync(file).isFile()) throw new Error(`File not found: ${file}`);
      if (data.imported.some((m) => path.resolve(m.file).toLowerCase() === file.toLowerCase())) continue;
      const entry: ImportedImageModel = {
        id: `img-${crypto.createHash('sha1').update(file.toLowerCase()).digest('hex').slice(0, 12)}`,
        name: path.basename(file).replace(IMAGE_EXT, ''),
        file,
        addedAt: new Date().toISOString(),
      };
      data.imported.push(entry);
      added.push(entry);
    }
    this.write(data);
    return added;
  }

  /** Forget an imported file (the file itself stays where it is). */
  removeImported(id: string): boolean {
    const data = this.read();
    const before = data.imported.length;
    data.imported = data.imported.filter((m) => m.id !== id);
    this.write(data);
    return data.imported.length < before;
  }

  /** Point stored paths at a new folder after files were moved. */
  rebase(fromDir: string, toDir: string): void {
    const data = this.read();
    const from = path.resolve(fromDir).toLowerCase() + path.sep;
    const fix = (p: string) => (path.resolve(p).toLowerCase().startsWith(from) ? path.join(toDir, path.resolve(p).slice(from.length)) : p);
    data.imported = data.imported.map((m) => ({ ...m, file: fix(m.file) }));
    data.cache = {};
    this.write(data);
  }
}
