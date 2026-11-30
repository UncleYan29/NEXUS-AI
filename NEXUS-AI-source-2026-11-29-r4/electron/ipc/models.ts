import type { BrowserWindow, Dialog, IpcMain } from 'electron';
import fs from 'fs';
import path from 'path';
import type { InstalledExternalModel, ModelDownloadProgress } from '../../src/types/nexus';
import { formatBytes, inspectGgufMetadata } from '../../src/utils/nexusLogic';
import {
  assertNonEmptyString,
  isPathWithinBase,
  validateTrustedModelUrl,
} from '../security';
import { rebaseLegacyPath } from '../core/paths';
import { missingSplitParts, parseSplitGguf, splitGgufProblem, splitPartName, splitPartUrl } from '../core/ggufSplit';

interface StorageConfig {
  modelsDir: string;
}

export class ElectronModelsController {
  private downloads = new Map<string, AbortController>();
  private baseUserDataDir: string;
  private configFile: string;
  private defaultModelsDir: string;

  constructor(baseUserDataDir: string) {
    this.baseUserDataDir = path.resolve(baseUserDataDir);
    this.configFile = path.join(this.baseUserDataDir, 'storage-config.json');
    this.defaultModelsDir = path.join(this.baseUserDataDir, 'nexus-models');
    fs.mkdirSync(this.defaultModelsDir, { recursive: true });
  }

  private sanitizeSlug(input: string): string {
    return input.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 96) || 'model';
  }

  getModelsDir(): string {
    try {
      if (fs.existsSync(this.configFile)) {
        const parsed = JSON.parse(fs.readFileSync(this.configFile, 'utf-8')) as Partial<StorageConfig>;
        if (typeof parsed.modelsDir === 'string' && parsed.modelsDir.trim()) {
          const resolved = rebaseLegacyPath(path.resolve(parsed.modelsDir.trim()));
          fs.mkdirSync(resolved, { recursive: true });
          return resolved;
        }
      }
    } catch {
      // fallback to default dir
    }
    fs.mkdirSync(this.defaultModelsDir, { recursive: true });
    return this.defaultModelsDir;
  }

  setModelsDir(newDir: string): string {
    const clean = assertNonEmptyString(newDir, 'modelsDir', 1024);
    const resolved = path.resolve(clean);
    fs.mkdirSync(resolved, { recursive: true });
    fs.mkdirSync(this.baseUserDataDir, { recursive: true });
    fs.writeFileSync(this.configFile, JSON.stringify({ modelsDir: resolved }, null, 2), 'utf-8');
    return resolved;
  }

  private getRegistryPath(): string {
    return path.join(this.getModelsDir(), 'registry.json');
  }

  listInstalled(): InstalledExternalModel[] {
    try {
      const reg = this.getRegistryPath();
      if (!fs.existsSync(reg)) return [];
      const parsed = JSON.parse(fs.readFileSync(reg, 'utf-8'));
      if (!Array.isArray(parsed)) return [];
      return (parsed as InstalledExternalModel[]).map((m) => {
        const localFilePath = m.localFilePath ? rebaseLegacyPath(m.localFilePath) : m.localFilePath;
        return {
          ...m,
          localPath: m.localPath ? rebaseLegacyPath(m.localPath) : m.localPath,
          localFilePath,
          splitMissing: localFilePath ? missingSplitParts(localFilePath) : [],
        };
      });
    } catch {
      return [];
    }
  }

  private writeInstalled(models: InstalledExternalModel[]): void {
    const dir = this.getModelsDir();
    fs.mkdirSync(dir, { recursive: true });
    const clean = models.map(({ splitMissing: _omit, ...m }) => m);
    fs.writeFileSync(this.getRegistryPath(), JSON.stringify(clean, null, 2), 'utf-8');
  }

  saveManifest(manifest: InstalledExternalModel): InstalledExternalModel[] {
    const existing = this.listInstalled().filter((m) => m.id !== manifest.id);
    const updated = [manifest, ...existing];
    this.writeInstalled(updated);
    return updated;
  }

  deleteModel(id: string): InstalledExternalModel[] {
    const cleanId = assertNonEmptyString(id, 'id', 256);
    const modelsDir = this.getModelsDir();
    const safeId = this.sanitizeSlug(cleanId);
    const modelDir = path.join(modelsDir, safeId);
    if (isPathWithinBase(modelDir, modelsDir) && fs.existsSync(modelDir)) {
      fs.rmSync(modelDir, { recursive: true, force: true });
    }
    const updated = this.listInstalled().filter((m) => m.id !== cleanId);
    this.writeInstalled(updated);
    return updated;
  }

  /** Stop a running download; its partial file is deleted. */
  cancelDownload(id: string): boolean {
    const ctrl = this.downloads.get(assertNonEmptyString(id, 'id', 256));
    if (!ctrl) return false;
    ctrl.abort();
    return true;
  }

  inspectGgufFile(filePath: string) {
    const resolved = path.resolve(assertNonEmptyString(filePath, 'filePath', 1024));
    if (!fs.existsSync(resolved)) {
      throw new Error(`GGUF file not found at "${resolved}".`);
    }
    const stat = fs.statSync(resolved);
    if (!stat.isFile()) {
      throw new Error('Target path is not a file.');
    }
    const fd = fs.openSync(resolved, 'r');
    const buf = Buffer.alloc(Math.min(65536, stat.size));
    try {
      fs.readSync(fd, buf, 0, buf.length, 0);
    } finally {
      fs.closeSync(fd);
    }
    const meta = inspectGgufMetadata(buf);
    if (!meta.valid) {
      throw new Error(meta.error);
    }
    return {
      resolved,
      sizeBytes: stat.size,
      version: meta.version,
      tensorCount: meta.tensorCount,
      kvCount: meta.kvCount,
      arch: meta.arch,
      modelName: meta.modelName,
      hasTokenizer: meta.hasTokenizer,
    };
  }

  importGguf(filePath: string, customName?: string): {
    model: InstalledExternalModel;
    models: InstalledExternalModel[];
  } {
    const check = this.inspectGgufFile(filePath);
    const splitProblem = splitGgufProblem(check.resolved);
    if (splitProblem) throw new Error(splitProblem);
    const fileName = path.basename(check.resolved);
    const baseName =
      (typeof customName === 'string' && customName.trim()) ||
      check.modelName ||
      fileName.replace(/\.gguf$/i, '');
    const id = `local:gguf:${this.sanitizeSlug(baseName)}:${check.sizeBytes}`;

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
      description: `Local GGUF v${check.version} model (${check.tensorCount} tensors${
        check.arch ? `, arch: ${check.arch}` : ''
      }) imported from disk.`,
      downloadUrl: `file://${check.resolved}`,
      repoUrl: `file://${check.resolved}`,
      fileName,
      sizeLabel: formatBytes(check.sizeBytes),
      previewImage: null,
      sourceHost: 'local-filesystem',
      installedAt: new Date().toISOString(),
      localPath: path.dirname(check.resolved),
      localFilePath: check.resolved,
      verifiedBytes: check.sizeBytes,
      sizeBytes: check.sizeBytes,
      format: 'gguf',
      isLocalGguf: true,
      ggufMeta: {
        version: check.version,
        tensorCount: check.tensorCount,
        kvCount: check.kvCount,
        arch: check.arch,
        modelName: check.modelName,
        hasTokenizer: check.hasTokenizer,
      },
      status: 'ready',
    };

    const models = this.saveManifest(entry);
    return { model: entry, models };
  }

  async downloadModel(
    item: InstalledExternalModel | {
      id: string;
      provider: 'huggingface' | 'civitai' | 'civitai_red';
      name: string;
      author: string;
      modelType: string;
      baseModel?: string;
      downloads: number;
      likes: number;
      tags: string[];
      description: string;
      downloadUrl: string;
      repoUrl: string;
      fileName: string;
      sizeLabel: string;
      previewImage?: string | null;
      sourceHost?: string;
    },
    onProgress: (ev: ModelDownloadProgress) => void,
  ): Promise<{ model: InstalledExternalModel; models: InstalledExternalModel[] }> {
    const cleanId = assertNonEmptyString(item?.id, 'id', 256);
    const cleanName = assertNonEmptyString(item?.name, 'name', 256);
    const parsedUrl = validateTrustedModelUrl(assertNonEmptyString(item?.downloadUrl, 'downloadUrl', 2048));

    const modelsDir = this.getModelsDir();
    const safeSlug = this.sanitizeSlug(cleanId);
    const modelDir = path.join(modelsDir, safeSlug);
    if (!isPathWithinBase(modelDir, modelsDir)) {
      throw new Error('Resolved model storage path escapes configured models directory.');
    }
    fs.mkdirSync(modelDir, { recursive: true });

    const safeFile = this.sanitizeSlug(path.basename(item.fileName || 'model.bin'));
    const destPath = path.join(modelDir, safeFile);
    if (!isPathWithinBase(destPath, modelDir)) {
      throw new Error('Resolved target filename is invalid.');
    }

    const isGguf = /\.gguf$/i.test(safeFile);
    onProgress({
      id: cleanId,
      name: cleanName,
      downloadedBytes: 0,
      totalBytes: 0,
      percent: 0,
      status: 'downloading',
    });

    if (this.downloads.has(cleanId)) throw new Error('This model is already downloading.');
    const controller = new AbortController();
    this.downloads.set(cleanId, controller);
    // No total time limit (large models on slow links take hours); abort only if the
    // connection stalls with no data for 2 minutes.
    let stalled = false;
    let lastData = Date.now();
    const timer = setInterval(() => {
      if (Date.now() - lastData > 120_000) {
        stalled = true;
        controller.abort();
      }
    }, 5000);
    const partPath = `${destPath}.part`;

    let downloadedBytes = 0;
    let totalBytes = 0;
    let ggufMeta: InstalledExternalModel['ggufMeta'] = null;

    // Split GGUFs ("-00001-of-00002.gguf") need every part in the same folder; fetch them all.
    const split = isGguf ? parseSplitGguf(safeFile) : null;
    const jobs =
      split && split.index === 1
        ? Array.from({ length: split.total }, (_, i) => ({
            dest: path.join(modelDir, splitPartName(split, i + 1)),
            url: i === 0 ? parsedUrl.toString() : validateTrustedModelUrl(splitPartUrl(parsedUrl.toString(), i + 1)).toString(),
          }))
        : [{ dest: destPath, url: parsedUrl.toString() }];
    let currentPart = partPath;
    let completedBytes = 0;

    try {
      for (let j = 0; j < jobs.length; j += 1) {
        const job = jobs[j];
        // A finished part is only ever renamed into place after a full download, so it can be kept.
        if (jobs.length > 1 && fs.existsSync(job.dest) && fs.statSync(job.dest).size > 0) {
          completedBytes += fs.statSync(job.dest).size;
          downloadedBytes = completedBytes;
          continue;
        }
        currentPart = `${job.dest}.part`;
        const resp = await fetch(job.url, {
          method: 'GET',
          signal: controller.signal,
          headers: { 'User-Agent': 'NEXUS-AI-Electron/2.4.7' },
        });
        if (!resp.ok || !resp.body) {
          throw new Error(
            jobs.length > 1
              ? `Download of part ${j + 1} of ${jobs.length} failed with HTTP ${resp.status}`
              : `Download failed with HTTP ${resp.status}`,
          );
        }
        const partTotal = Number(resp.headers.get('content-length') || 0);
        let partBytes = 0;
        const writeStream = fs.createWriteStream(currentPart);
        const reader = resp.body.getReader();
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (!value) continue;
            lastData = Date.now();
            partBytes += value.byteLength;
            downloadedBytes = completedBytes + partBytes;
            if (!writeStream.write(value)) {
              await new Promise<void>((res) => writeStream.once('drain', res));
            }
            const frac = partTotal > 0 ? partBytes / partTotal : 0.5;
            totalBytes = jobs.length > 1 ? 0 : partTotal;
            const percent = Math.min(99, Math.round(((j + frac) / jobs.length) * 100));
            onProgress({
              id: cleanId,
              name: jobs.length > 1 ? `${cleanName} (part ${j + 1}/${jobs.length})` : cleanName,
              downloadedBytes,
              totalBytes: jobs.length > 1 ? Math.max(downloadedBytes, Math.round(downloadedBytes / Math.max(0.01, (j + frac) / jobs.length))) : partTotal,
              percent,
              status: 'downloading',
            });
          }
        } finally {
          await new Promise<void>((res) => writeStream.end(() => res()));
        }
        if (partTotal > 0 && partBytes !== partTotal) {
          throw new Error(`Download incomplete (${formatBytes(partBytes)} of ${formatBytes(partTotal)}).`);
        }
        fs.renameSync(currentPart, job.dest);
        completedBytes += partBytes;
      }
      totalBytes = downloadedBytes;

      if (isGguf) {
        onProgress({
          id: cleanId,
          name: cleanName,
          downloadedBytes,
          totalBytes: totalBytes || downloadedBytes,
          percent: 99,
          status: 'verifying',
        });
        try {
          const check = this.inspectGgufFile(destPath);
          ggufMeta = {
            version: check.version,
            tensorCount: check.tensorCount,
            kvCount: check.kvCount,
            arch: check.arch,
            modelName: check.modelName,
            hasTokenizer: check.hasTokenizer,
          };
        } catch {
          ggufMeta = null;
        }
      }
    } catch (err: unknown) {
      const cancelled = controller.signal.aborted && !stalled;
      const msg = cancelled
        ? 'Download cancelled.'
        : stalled
          ? 'Download stopped: no data received for 2 minutes. Check your connection and try again.'
          : err instanceof Error
            ? err.message
            : 'Model download failed.';
      try {
        fs.rmSync(currentPart, { force: true });
        if (fs.existsSync(modelDir) && fs.readdirSync(modelDir).length === 0) fs.rmdirSync(modelDir);
      } catch {
        // ignore cleanup errors
      }
      onProgress({
        id: cleanId,
        name: cleanName,
        downloadedBytes,
        totalBytes,
        percent: 0,
        status: 'error',
        error: msg,
      });
      throw new Error(msg);
    } finally {
      clearInterval(timer);
      this.downloads.delete(cleanId);
    }

    const extLower = path.extname(safeFile).toLowerCase();
    const format: InstalledExternalModel['format'] =
      extLower === '.gguf'
        ? 'gguf'
        : extLower === '.safetensors'
          ? 'safetensors'
          : extLower === '.bin'
            ? 'bin'
            : 'manifest';

    const { splitMissing: _stale, ...itemFields } = item as InstalledExternalModel;
    const installedEntry: InstalledExternalModel = {
      ...itemFields,
      installedAt: new Date().toISOString(),
      localPath: modelDir,
      localFilePath: destPath,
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
    const models = this.saveManifest(installedEntry);

    onProgress({
      id: cleanId,
      name: cleanName,
      downloadedBytes,
      totalBytes: downloadedBytes,
      percent: 100,
      status: 'ready',
    });

    return { model: installedEntry, models };
  }

  async fetchCatalogJson(rawUrl: string): Promise<unknown> {
    const parsed = validateTrustedModelUrl(assertNonEmptyString(rawUrl, 'url', 2048));
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    try {
      const resp = await fetch(parsed.toString(), {
        signal: controller.signal,
        headers: {
          'User-Agent': 'NEXUS-AI-Electron/2.4.7',
          Accept: 'application/json',
        },
      });
      if (!resp.ok) {
        throw new Error(`Catalog returned HTTP ${resp.status}`);
      }
      return await resp.json();
    } finally {
      clearTimeout(timer);
    }
  }
}

export function registerModelsIpc(
  ipcMain: IpcMain,
  dialog: Dialog,
  controller: ElectronModelsController,
  getMainWindow: () => BrowserWindow | null,
): void {
  ipcMain.handle('models:getStorageDir', () => controller.getModelsDir());
  ipcMain.handle('models:setStorageDir', (_ev, newDir: unknown) =>
    controller.setModelsDir(assertNonEmptyString(newDir, 'modelsDir', 1024)),
  );
  ipcMain.handle('models:listInstalled', () => controller.listInstalled());
  ipcMain.handle('models:saveManifest', (_ev, manifest: unknown) => {
    if (!manifest || typeof manifest !== 'object') {
      throw new Error('Invalid manifest payload.');
    }
    return controller.saveManifest(manifest as InstalledExternalModel);
  });
  ipcMain.handle('models:delete', (_ev, id: unknown) =>
    controller.deleteModel(assertNonEmptyString(id, 'id', 256)),
  );
  ipcMain.handle('models:importGguf', (_ev, payload: unknown) => {
    if (!payload || typeof payload !== 'object') {
      throw new Error('Invalid GGUF import payload.');
    }
    const { filePath, customName } = payload as { filePath?: unknown; customName?: unknown };
    return controller.importGguf(
      assertNonEmptyString(filePath, 'filePath', 1024),
      typeof customName === 'string' ? customName : undefined,
    );
  });
  ipcMain.handle('models:pickGgufFile', async () => {
    const win = getMainWindow();
    const opts: Electron.OpenDialogOptions = {
      title: 'Select GGUF Model Weights',
      properties: ['openFile'],
      filters: [{ name: 'GGUF Models', extensions: ['gguf'] }],
    };
    const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
    if (res.canceled || res.filePaths.length === 0) return null;
    return res.filePaths[0];
  });
  ipcMain.handle('models:cancelDownload', (_ev, id: unknown) =>
    controller.cancelDownload(assertNonEmptyString(id, 'id', 256)),
  );
  ipcMain.handle('models:fetchCatalog', (_ev, url: unknown) =>
    controller.fetchCatalogJson(assertNonEmptyString(url, 'url', 2048)),
  );
  ipcMain.handle('models:download', async (_ev, item: unknown) => {
    if (!item || typeof item !== 'object') {
      throw new Error('Invalid model download item.');
    }
    return await controller.downloadModel(
      item as Parameters<ElectronModelsController['downloadModel']>[0],
      (progress) => {
        const win = getMainWindow();
        if (win && !win.isDestroyed()) {
          win.webContents.send('model-download-progress', progress);
        }
      },
    );
  });
}
