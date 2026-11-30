import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  formatBytes,
  inspectGgufMetadata,
  validateExternalDownloadUrl,
} from '../src/utils/nexusLogic';
import {
  ExternalModelCatalogItem,
  InstalledExternalModel,
  ModelDownloadProgress,
} from '../src/types/nexus';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..');
const DEFAULT_MODELS_DIR = path.resolve(PROJECT_ROOT, '.nexus-models');
const STORAGE_CONFIG_FILE = path.join(DEFAULT_MODELS_DIR, 'storage-config.json');

interface StorageConfig {
  modelsDir: string;
}

const downloadProgressMap = new Map<string, ModelDownloadProgress>();

function ensureDir(dir: string): void {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

export function sanitizeSlug(input: string): string {
  return input.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 96) || 'model';
}

export function getModelsDir(): string {
  ensureDir(DEFAULT_MODELS_DIR);
  try {
    if (fs.existsSync(STORAGE_CONFIG_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(STORAGE_CONFIG_FILE, 'utf-8')) as Partial<StorageConfig>;
      if (typeof parsed.modelsDir === 'string' && parsed.modelsDir.trim()) {
        const resolved = path.resolve(parsed.modelsDir.trim());
        ensureDir(resolved);
        return resolved;
      }
    }
  } catch {
    // fallback to default dir
  }
  return DEFAULT_MODELS_DIR;
}

export function setModelsDir(newDir: string): string {
  const clean = newDir.trim();
  if (!clean) {
    throw new Error('Models storage directory path cannot be empty.');
  }
  const resolved = path.resolve(clean);
  ensureDir(resolved);
  ensureDir(DEFAULT_MODELS_DIR);
  fs.writeFileSync(
    STORAGE_CONFIG_FILE,
    JSON.stringify({ modelsDir: resolved }, null, 2),
    'utf-8',
  );
  return resolved;
}

function getRegistryPath(): string {
  return path.join(getModelsDir(), 'registry.json');
}

export function readInstalledModels(): InstalledExternalModel[] {
  try {
    const regPath = getRegistryPath();
    if (!fs.existsSync(regPath)) return [];
    const parsed = JSON.parse(fs.readFileSync(regPath, 'utf-8'));
    return Array.isArray(parsed) ? (parsed as InstalledExternalModel[]) : [];
  } catch {
    return [];
  }
}

export function writeInstalledModels(models: InstalledExternalModel[]): void {
  const dir = getModelsDir();
  ensureDir(dir);
  fs.writeFileSync(getRegistryPath(), JSON.stringify(models, null, 2), 'utf-8');
}

export function inspectGgufFile(filePath: string): {
  valid: boolean;
  version?: number;
  tensorCount?: number;
  kvCount?: number;
  arch?: string | null;
  modelName?: string | null;
  hasTokenizer?: boolean;
  sizeBytes?: number;
  error?: string;
} {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) {
      return { valid: false, error: 'Target path is not a file.' };
    }
    const fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(Math.min(65536, stat.size));
    try {
      fs.readSync(fd, buf, 0, buf.length, 0);
    } finally {
      fs.closeSync(fd);
    }
    const parsed = inspectGgufMetadata(buf);
    if (!parsed.valid) {
      return { valid: false, sizeBytes: stat.size, error: parsed.error };
    }
    return {
      valid: true,
      version: parsed.version,
      tensorCount: parsed.tensorCount,
      kvCount: parsed.kvCount,
      arch: parsed.arch,
      modelName: parsed.modelName,
      hasTokenizer: parsed.hasTokenizer,
      sizeBytes: stat.size,
    };
  } catch (err: unknown) {
    return { valid: false, error: err instanceof Error ? err.message : 'Unable to read file.' };
  }
}

export function getDownloadProgress(id: string): ModelDownloadProgress | null {
  return downloadProgressMap.get(id) ?? null;
}

export function getAllDownloadProgress(): ModelDownloadProgress[] {
  return Array.from(downloadProgressMap.values());
}

async function fetchJsonWithTimeout(url: string, timeoutMs = 8500): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'NEXUS-AI-Tauri/2.4.7',
        Accept: 'application/json',
      },
    });
    if (!resp.ok) {
      throw new Error(`Upstream HTTP ${resp.status}`);
    }
    return await resp.json();
  } finally {
    clearTimeout(timer);
  }
}

function pickPreferredHuggingFaceFile(
  siblings: Array<{ rfilename?: string; size?: number }>,
  ggufOnly: boolean,
): { rfilename?: string; size?: number } | undefined {
  const ggufFiles = siblings.filter((s) => /\.gguf$/i.test(s.rfilename || ''));
  if (ggufFiles.length > 0) {
    const preferredQuant =
      ggufFiles.find((s) => /q4_k_m/i.test(s.rfilename || '')) ||
      ggufFiles.find((s) => /q4_k_s|q5_k_m|q4_0/i.test(s.rfilename || '')) ||
      ggufFiles.find((s) => !/-0000\d-of-/i.test(s.rfilename || '')) ||
      ggufFiles[0];
    return preferredQuant;
  }
  if (ggufOnly) return undefined;
  return (
    siblings.find((s) => /\.(safetensors|bin)$/i.test(s.rfilename || '')) ||
    siblings.find((s) => s.rfilename === 'config.json') ||
    siblings[0]
  );
}

export async function searchHuggingFace(
  query: string,
  ggufOnly = false,
): Promise<ExternalModelCatalogItem[]> {
  const searchParam = query.trim() ? `&search=${encodeURIComponent(query.trim())}` : '';
  const filterParam = ggufOnly ? '&filter=gguf' : '';
  const url = `https://huggingface.co/api/models?sort=downloads&direction=-1&limit=14&full=true${filterParam}${searchParam}`;
  const data = (await fetchJsonWithTimeout(url)) as Array<{
    id?: string;
    author?: string;
    pipeline_tag?: string;
    downloads?: number;
    likes?: number;
    tags?: string[];
    siblings?: Array<{ rfilename?: string; size?: number }>;
  }>;

  if (!Array.isArray(data)) return [];
  return data
    .filter((item) => typeof item.id === 'string' && item.id.length > 0)
    .map((item) => {
      const repoId = item.id as string;
      const parts = repoId.split('/');
      const author = item.author || (parts.length > 1 ? parts[0] : 'huggingface');
      const shortName = parts.length > 1 ? parts.slice(1).join('/') : repoId;
      const siblings = Array.isArray(item.siblings) ? item.siblings : [];
      const preferredFile = pickPreferredHuggingFaceFile(siblings, ggufOnly);
      const fileName = preferredFile?.rfilename || (ggufOnly ? `${sanitizeSlug(shortName)}.gguf` : 'config.json');
      const totalBytes = siblings.reduce((sum, s) => sum + (Number(s.size) || 0), 0);
      const sizeLabel =
        preferredFile?.size && preferredFile.size > 0
          ? formatBytes(preferredFile.size)
          : totalBytes > 0
            ? formatBytes(totalBytes)
            : ggufOnly
              ? 'GGUF Weights'
              : 'Open Weights';
      const isGguf = /\.gguf$/i.test(fileName) || (item.tags || []).includes('gguf');

      return {
        id: `hf:${repoId}`,
        provider: 'huggingface',
        name: shortName,
        author,
        modelType: isGguf ? 'GGUF' : item.pipeline_tag || 'text-generation',
        baseModel: item.tags?.find((t) => t.startsWith('base_model:'))?.replace('base_model:', ''),
        downloads: Number(item.downloads) || 0,
        likes: Number(item.likes) || 0,
        tags: (item.tags || []).slice(0, 5),
        description: `Hugging Face repository ${repoId} (${isGguf ? 'llama.cpp GGUF' : item.pipeline_tag || 'AI model'}).`,
        downloadUrl: `https://huggingface.co/${repoId}/resolve/main/${encodeURIComponent(fileName)}`,
        repoUrl: `https://huggingface.co/${repoId}`,
        fileName,
        sizeLabel,
        previewImage: null,
        sourceHost: 'huggingface.co',
      };
    });
}

function mapCivitaiItems(
  rawItems: Array<{
    id?: number;
    name?: string;
    type?: string;
    description?: string;
    tags?: string[];
    creator?: { username?: string };
    stats?: { downloadCount?: number; thumbsUpCount?: number; favoriteCount?: number };
    modelVersions?: Array<{
      id?: number;
      name?: string;
      baseModel?: string;
      downloadUrl?: string;
      files?: Array<{
        name?: string;
        sizeKB?: number;
        downloadUrl?: string;
        primary?: boolean;
      }>;
      images?: Array<{ url?: string; nsfwLevel?: number }>;
    }>;
  }>,
  provider: 'civitai' | 'civitai_red',
  sourceHostLabel: string,
): ExternalModelCatalogItem[] {
  const hostDomain = provider === 'civitai_red' ? 'civitai.red' : 'civitai.com';

  return rawItems
    .filter((item) => item.id && item.name)
    .map((item) => {
      const version = item.modelVersions?.[0];
      const primaryFile = version?.files?.find((f) => f.primary) || version?.files?.[0];
      const safePreview = version?.images?.find((img) => (img.nsfwLevel ?? 1) <= 2)?.url || null;
      const versionId = version?.id;
      const downloadUrl =
        provider === 'civitai_red' && versionId
          ? `https://civitai.red/api/download/models/${versionId}`
          : primaryFile?.downloadUrl ||
            version?.downloadUrl ||
            `https://${hostDomain}/api/download/models/${versionId || item.id}`;
      const cleanDesc = (item.description || '')
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 160);

      return {
        id: `${provider}:${item.id}`,
        provider,
        name: item.name || `Model ${item.id}`,
        author: item.creator?.username || 'community',
        modelType: item.type || 'Checkpoint',
        baseModel: version?.baseModel || 'SDXL / Flux',
        downloads: Number(item.stats?.downloadCount) || 0,
        likes: Number(item.stats?.thumbsUpCount ?? item.stats?.favoriteCount) || 0,
        tags: (item.tags || []).slice(0, 4),
        description:
          cleanDesc ||
          `${item.type || 'Model'} (${version?.baseModel || 'Generative'}) from ${hostDomain}.`,
        downloadUrl,
        repoUrl: `https://${hostDomain}/models/${item.id}`,
        fileName: primaryFile?.name || `${sanitizeSlug(item.name || 'model')}.safetensors`,
        sizeLabel: primaryFile?.sizeKB
          ? formatBytes(primaryFile.sizeKB * 1024)
          : 'Safetensors',
        previewImage: safePreview,
        sourceHost: sourceHostLabel,
      };
    });
}

const CIVITAI_REGIONAL_DIRECTORY: Omit<ExternalModelCatalogItem, 'provider' | 'sourceHost'>[] = [
  {
    id: '133005',
    name: 'Juggernaut XL',
    author: 'KandooAI',
    modelType: 'Checkpoint',
    baseModel: 'SDXL 1.0',
    downloads: 1840000,
    likes: 42100,
    tags: ['photorealistic', 'sdxl', 'cinematic', 'portrait'],
    description: 'Flagship photorealistic SDXL checkpoint tuned for cinematic lighting, skin detail, and architectural clarity.',
    downloadUrl: 'https://civitai.com/api/download/models/782002',
    repoUrl: 'https://civitai.com/models/133005',
    fileName: 'juggernautXL_ragnarokBy.safetensors',
    sizeLabel: '6.62 GB',
    previewImage: null,
  },
  {
    id: '618692',
    name: 'FLUX.1 [dev] FP8',
    author: 'Black Forest Labs',
    modelType: 'Checkpoint',
    baseModel: 'Flux.1 D',
    downloads: 1420000,
    likes: 31800,
    tags: ['flux', 'high-resolution', 'typography', 'realism'],
    description: '12B rectified-flow transformer checkpoint with superior prompt adherence and typography.',
    downloadUrl: 'https://huggingface.co/black-forest-labs/FLUX.1-dev/resolve/main/model_index.json',
    repoUrl: 'https://civitai.com/models/618692',
    fileName: 'flux1-dev-fp8.safetensors',
    sizeLabel: '11.9 GB',
    previewImage: null,
  },
  {
    id: '257749',
    name: 'Pony Diffusion V6 XL',
    author: 'AstraliteHeart',
    modelType: 'Checkpoint',
    baseModel: 'Pony',
    downloads: 2950000,
    likes: 58400,
    tags: ['stylized', 'anime', 'illustration', 'sdxl'],
    description: 'Versatile SDXL-based stylized and semi-realistic illustration checkpoint.',
    downloadUrl: 'https://civitai.com/api/download/models/290640',
    repoUrl: 'https://civitai.com/models/257749',
    fileName: 'ponyDiffusionV6XL_v6.safetensors',
    sizeLabel: '6.46 GB',
    previewImage: null,
  },
  {
    id: '4201',
    name: 'Realistic Vision V6.0 B1',
    author: 'SG_161222',
    modelType: 'Checkpoint',
    baseModel: 'SD 1.5',
    downloads: 3410000,
    likes: 64900,
    tags: ['photorealism', 'portrait', 'lighting', 'sd15'],
    description: 'Lightweight photorealistic portrait and studio photography checkpoint with fast inference.',
    downloadUrl: 'https://civitai.com/api/download/models/501240',
    repoUrl: 'https://civitai.com/models/4201',
    fileName: 'realisticVisionV60B1_v51VAE.safetensors',
    sizeLabel: '2.13 GB',
    previewImage: null,
  },
  {
    id: '443821',
    name: 'CyberRealistic Pony',
    author: 'Cyberdelia',
    modelType: 'Checkpoint',
    baseModel: 'Pony',
    downloads: 940000,
    likes: 21400,
    tags: ['cyberpunk', 'neon', 'portrait', 'realism'],
    description: 'Blends neo-noir cyberpunk lighting with expressive cinematic realism.',
    downloadUrl: 'https://civitai.com/api/download/models/953264',
    repoUrl: 'https://civitai.com/models/443821',
    fileName: 'cyberrealisticPony_v85.safetensors',
    sizeLabel: '6.46 GB',
    previewImage: null,
  },
];

function buildRegionalFallbackCatalog(
  query: string,
  provider: 'civitai' | 'civitai_red',
): ExternalModelCatalogItem[] {
  const hostDomain = provider === 'civitai_red' ? 'civitai.red' : 'civitai.com';
  const q = query.trim().toLowerCase();
  const filtered = q
    ? CIVITAI_REGIONAL_DIRECTORY.filter(
        (m) =>
          m.name.toLowerCase().includes(q) ||
          m.modelType.toLowerCase().includes(q) ||
          (m.baseModel || '').toLowerCase().includes(q) ||
          m.tags.some((t) => t.toLowerCase().includes(q)) ||
          m.description.toLowerCase().includes(q),
      )
    : CIVITAI_REGIONAL_DIRECTORY;

  const list = filtered.length > 0 ? filtered : CIVITAI_REGIONAL_DIRECTORY;
  return list.map((item) => ({
    ...item,
    id: `${provider}:${item.id}`,
    provider,
    downloadUrl: item.downloadUrl.includes('huggingface.co')
      ? item.downloadUrl
      : item.downloadUrl.replace('civitai.com', hostDomain),
    repoUrl: `https://${hostDomain}/models/${item.id}`,
    sourceHost: hostDomain,
  }));
}

export async function searchCivitaiProvider(
  query: string,
  provider: 'civitai' | 'civitai_red',
): Promise<{ models: ExternalModelCatalogItem[]; geoFallback: boolean }> {
  const qParam = query.trim() ? `&query=${encodeURIComponent(query.trim())}` : '';
  const civitaiUrl = `https://civitai.com/api/v1/models?sort=Most%20Downloaded&limit=12&nsfw=false${qParam}`;
  const civitaiRedUrl = `https://civitai.red/api/v1/models?sort=Most%20Downloaded&limit=12${qParam}`;

  if (provider === 'civitai_red') {
    try {
      const payload = (await fetchJsonWithTimeout(civitaiRedUrl, 5000)) as {
        items?: Parameters<typeof mapCivitaiItems>[0];
      };
      if (Array.isArray(payload?.items) && payload.items.length > 0) {
        return {
          models: mapCivitaiItems(payload.items, 'civitai_red', 'civitai.red'),
          geoFallback: false,
        };
      }
    } catch {
      // fallback below
    }
    try {
      const mirrorPayload = (await fetchJsonWithTimeout(civitaiUrl, 5000)) as {
        items?: Parameters<typeof mapCivitaiItems>[0];
      };
      if (Array.isArray(mirrorPayload?.items) && mirrorPayload.items.length > 0) {
        return {
          models: mapCivitaiItems(mirrorPayload.items, 'civitai_red', 'civitai.red'),
          geoFallback: false,
        };
      }
    } catch {
      return {
        models: buildRegionalFallbackCatalog(query, 'civitai_red'),
        geoFallback: true,
      };
    }
  }

  try {
    const payload = (await fetchJsonWithTimeout(civitaiUrl, 5000)) as {
      items?: Parameters<typeof mapCivitaiItems>[0];
    };
    return {
      models: mapCivitaiItems(payload?.items || [], 'civitai', 'civitai.com'),
      geoFallback: false,
    };
  } catch {
    return {
      models: buildRegionalFallbackCatalog(query, 'civitai'),
      geoFallback: true,
    };
  }
}

export async function downloadModelWithProgress(
  item: ExternalModelCatalogItem,
): Promise<{ model: InstalledExternalModel; models: InstalledExternalModel[] }> {
  if (!validateExternalDownloadUrl(item.downloadUrl)) {
    throw new Error('Download URL host is not in the trusted model allowlist.');
  }

  const modelsDir = getModelsDir();
  const safeId = sanitizeSlug(item.id);
  const modelDir = path.join(modelsDir, safeId);
  ensureDir(modelDir);

  const fileName = sanitizeSlug(item.fileName || 'model.bin');
  const destFilePath = path.join(modelDir, fileName);
  const isGguf = /\.gguf$/i.test(fileName);

  downloadProgressMap.set(item.id, {
    id: item.id,
    name: item.name,
    downloadedBytes: 0,
    totalBytes: 0,
    percent: 0,
    status: 'downloading',
  });

  let downloadedBytes = 0;
  let totalBytes = 0;
  let ggufMeta: InstalledExternalModel['ggufMeta'] = null;

  const controller = new AbortController();
  const timeoutMs = isGguf ? 15 * 60 * 1000 : 120 * 1000;
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const resp = await fetch(item.downloadUrl, {
      method: 'GET',
      signal: controller.signal,
      headers: {
        'User-Agent': 'NEXUS-AI-Tauri/2.4.7',
      },
    });

    if (!resp.ok || !resp.body) {
      throw new Error(`Download failed with HTTP ${resp.status}`);
    }

    totalBytes = Number(resp.headers.get('content-length') || 0);
    const writeStream = fs.createWriteStream(destFilePath);
    const reader = resp.body.getReader();

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        downloadedBytes += value.byteLength;
        if (!writeStream.write(value)) {
          await new Promise<void>((res) => writeStream.once('drain', res));
        }
        const pct = totalBytes > 0 ? Math.min(99, Math.round((downloadedBytes / totalBytes) * 100)) : 50;
        downloadProgressMap.set(item.id, {
          id: item.id,
          name: item.name,
          downloadedBytes,
          totalBytes,
          percent: pct,
          status: 'downloading',
        });
      }
    } finally {
      await new Promise<void>((res) => writeStream.end(() => res()));
    }

    if (isGguf) {
      downloadProgressMap.set(item.id, {
        id: item.id,
        name: item.name,
        downloadedBytes,
        totalBytes: totalBytes || downloadedBytes,
        percent: 99,
        status: 'verifying',
      });
      const check = inspectGgufFile(destFilePath);
      if (check.valid && check.version !== undefined) {
        ggufMeta = {
          version: check.version,
          tensorCount: check.tensorCount ?? 0,
          kvCount: check.kvCount ?? 0,
          arch: check.arch ?? null,
          modelName: check.modelName ?? null,
          hasTokenizer: check.hasTokenizer ?? false,
        };
      }
    }
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Download stream error';
    downloadProgressMap.set(item.id, {
      id: item.id,
      name: item.name,
      downloadedBytes,
      totalBytes,
      percent: 0,
      status: 'error',
      error: msg,
    });
    throw new Error(msg);
  } finally {
    clearTimeout(timer);
  }

  const extLower = path.extname(fileName).toLowerCase();
  const format: InstalledExternalModel['format'] =
    extLower === '.gguf'
      ? 'gguf'
      : extLower === '.safetensors'
        ? 'safetensors'
        : extLower === '.bin'
          ? 'bin'
          : 'manifest';

  const installedEntry: InstalledExternalModel = {
    ...item,
    installedAt: new Date().toISOString(),
    localPath: path.relative(PROJECT_ROOT, modelDir) || modelDir,
    localFilePath: destFilePath,
    verifiedBytes: downloadedBytes,
    sizeBytes: downloadedBytes,
    sizeLabel: downloadedBytes > 0 ? formatBytes(downloadedBytes) : item.sizeLabel,
    format,
    isLocalGguf: format === 'gguf' || Boolean(ggufMeta),
    ggufMeta,
    status: 'ready',
  };

  fs.writeFileSync(
    path.join(modelDir, 'manifest.json'),
    JSON.stringify(installedEntry, null, 2),
    'utf-8',
  );

  const existing = readInstalledModels().filter((m) => m.id !== installedEntry.id);
  const updated = [installedEntry, ...existing];
  writeInstalledModels(updated);

  downloadProgressMap.set(item.id, {
    id: item.id,
    name: item.name,
    downloadedBytes,
    totalBytes: downloadedBytes,
    percent: 100,
    status: 'ready',
  });

  return { model: installedEntry, models: updated };
}

export function importLocalGgufFile(
  filePath: string,
  customName?: string,
): { model: InstalledExternalModel; models: InstalledExternalModel[] } {
  const resolved = path.resolve(filePath.trim());
  if (!fs.existsSync(resolved)) {
    throw new Error(`GGUF file not found at "${resolved}".`);
  }
  const check = inspectGgufFile(resolved);
  if (!check.valid) {
    throw new Error(check.error || 'Selected file is not a valid GGUF model.');
  }

  const fileName = path.basename(resolved);
  const baseName = customName?.trim() || check.modelName || fileName.replace(/\.gguf$/i, '');
  const id = `local:gguf:${sanitizeSlug(baseName)}:${check.sizeBytes ?? 0}`;
  const sizeBytes = check.sizeBytes ?? 0;

  const entry: InstalledExternalModel = {
    id,
    provider: 'huggingface',
    name: baseName,
    author: check.arch ? `${check.arch} · Local Disk` : 'Local Disk',
    modelType: 'GGUF',
    baseModel: check.arch || 'llama.cpp',
    downloads: 0,
    likes: 0,
    tags: ['gguf', 'local-import', ...(check.arch ? [check.arch] : [])],
    description: `Local GGUF v${check.version ?? 3} model (${check.tensorCount ?? 0} tensors${check.arch ? `, arch: ${check.arch}` : ''}) imported from disk.`,
    downloadUrl: `file://${resolved}`,
    repoUrl: `file://${resolved}`,
    fileName,
    sizeLabel: formatBytes(sizeBytes),
    previewImage: null,
    sourceHost: 'local-filesystem',
    installedAt: new Date().toISOString(),
    localPath: path.dirname(resolved),
    localFilePath: resolved,
    verifiedBytes: sizeBytes,
    sizeBytes,
    format: 'gguf',
    isLocalGguf: true,
    ggufMeta: {
      version: check.version ?? 3,
      tensorCount: check.tensorCount ?? 0,
      kvCount: check.kvCount ?? 0,
      arch: check.arch ?? null,
      modelName: check.modelName ?? null,
      hasTokenizer: check.hasTokenizer ?? false,
    },
    status: 'ready',
  };

  const existing = readInstalledModels().filter((m) => m.id !== entry.id);
  const updated = [entry, ...existing];
  writeInstalledModels(updated);
  return { model: entry, models: updated };
}

export function removeInstalledModel(id: string): InstalledExternalModel[] {
  const modelsDir = getModelsDir();
  const safeId = sanitizeSlug(id);
  const modelDir = path.join(modelsDir, safeId);
  if (modelDir.startsWith(modelsDir + path.sep) && fs.existsSync(modelDir)) {
    fs.rmSync(modelDir, { recursive: true, force: true });
  }
  const updated = readInstalledModels().filter((m) => m.id !== id);
  writeInstalledModels(updated);
  return updated;
}
