import fs from 'node:fs';
import path from 'node:path';
import type { BrowserWindow, Dialog, IpcMain, Shell } from 'electron';
import { MediaStudio, type MediaEngineId, type MediaGenerateRequest } from '../core/mediaStudio';

/** Create Studio IPC: engines, model presets, generation, gallery. */
export function registerMediaIpc(
  ipcMain: IpcMain,
  studio: MediaStudio,
  getMainWindow: () => BrowserWindow | null,
  shell: Shell,
  dialog?: Dialog,
): void {
  const send = (data: unknown) => {
    const win = getMainWindow();
    if (win && !win.isDestroyed()) win.webContents.send('media-progress', data);
  };
  const clean = (err: unknown) => (err instanceof Error ? err.message : String(err));

  ipcMain.handle('media:status', () => studio.status());
  ipcMain.handle('media:list', () => studio.list());
  ipcMain.handle('media:installEngine', async (_e, engine: unknown) => {
    if (engine !== 'sd' && engine !== 'ace') throw new Error('Unknown engine.');
    try {
      await studio.installEngine(engine as MediaEngineId, send);
    } catch (err) {
      throw new Error(clean(err));
    }
    return studio.status();
  });
  ipcMain.handle('media:downloadPreset', async (_e, id: unknown) => {
    await studio.downloadPreset(String(id), send);
    return studio.status();
  });
  ipcMain.handle('media:generate', async (_e, req: unknown) => {
    if (!req || typeof req !== 'object') throw new Error('Invalid request.');
    const r = req as MediaGenerateRequest;
    if (r.kind !== 'image' && r.kind !== 'video' && r.kind !== 'music') throw new Error('Unknown media type.');
    return studio.generate(r, send);
  });
  ipcMain.handle('media:imageModels', () => studio.imageModels());
  ipcMain.handle('media:importModels', async () => {
    const win = getMainWindow();
    const opts = {
      title: 'Import image models (checkpoints or LoRAs)',
      properties: ['openFile' as const, 'multiSelections' as const],
      filters: [{ name: 'Model files', extensions: ['safetensors', 'sft', 'ckpt', 'gguf'] }],
    };
    if (!dialog) throw new Error('File picker unavailable.');
    const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
    if (res.canceled || res.filePaths.length === 0) return { added: 0, models: studio.imageModels() };
    const added = studio.library.importFiles(res.filePaths.slice(0, 200));
    return { added: added.length, models: studio.imageModels() };
  });
  ipcMain.handle('media:removeImported', (_e, id: unknown) => {
    studio.library.removeImported(String(id).slice(0, 64));
    return studio.imageModels();
  });
  ipcMain.handle('media:cancel', () => studio.cancel());
  ipcMain.handle('media:remove', (_e, id: unknown) => studio.remove(String(id)));
  ipcMain.handle('media:openFolder', async () => {
    await shell.openPath(studio.outputsDir);
    return true;
  });
  // Image bytes for "set as background" (the renderer can't fetch() the custom protocol cross-origin).
  ipcMain.handle('media:readImage', (_e, name: unknown) => {
    const p = studio.resolveOutput(String(name));
    if (!p || !/\.(png|jpe?g|webp)$/i.test(p)) throw new Error('Image not found.');
    const size = fs.statSync(p).size;
    if (size > 64 * 1024 * 1024) throw new Error('Image is too large.');
    const ext = path.extname(p).toLowerCase();
    const mime = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
    return { mime, base64: fs.readFileSync(p).toString('base64') };
  });
  ipcMain.handle('media:reveal', (_e, name: unknown) => {
    const p = studio.resolveOutput(String(name));
    if (p) shell.showItemInFolder(p);
    return Boolean(p);
  });
}
