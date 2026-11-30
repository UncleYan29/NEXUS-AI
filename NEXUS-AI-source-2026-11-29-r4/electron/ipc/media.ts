import type { BrowserWindow, IpcMain, Shell } from 'electron';
import { MediaStudio, type MediaEngineId, type MediaGenerateRequest } from '../core/mediaStudio';

/** Create Studio IPC: engines, model presets, generation, gallery. */
export function registerMediaIpc(
  ipcMain: IpcMain,
  studio: MediaStudio,
  getMainWindow: () => BrowserWindow | null,
  shell: Shell,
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
  ipcMain.handle('media:cancel', () => studio.cancel());
  ipcMain.handle('media:remove', (_e, id: unknown) => studio.remove(String(id)));
  ipcMain.handle('media:openFolder', async () => {
    await shell.openPath(studio.outputsDir);
    return true;
  });
  ipcMain.handle('media:reveal', (_e, name: unknown) => {
    const p = studio.resolveOutput(String(name));
    if (p) shell.showItemInFolder(p);
    return Boolean(p);
  });
}
