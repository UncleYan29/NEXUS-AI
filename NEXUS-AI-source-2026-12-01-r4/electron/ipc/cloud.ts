import type { BrowserWindow, IpcMain } from 'electron';
import { CLOUD_PRESETS, CloudProviders } from '../core/cloudProviders';
import { assertNonEmptyString } from '../security';

/** Cloud model IPC. Keys go in (save) but never come back out. */
export function registerCloudIpc(ipcMain: IpcMain, cloud: CloudProviders, getMainWindow: () => BrowserWindow | null): void {
  const sendToken = (data: unknown) => {
    const win = getMainWindow();
    // Same channel as the local engine, so the chat loop streams cloud replies the same way.
    if (win && !win.isDestroyed()) win.webContents.send('llama-token', data);
  };
  ipcMain.handle('cloud:presets', () => CLOUD_PRESETS);
  ipcMain.handle('cloud:list', () => ({ providers: cloud.list(), keystore: cloud.keystoreAvailable() }));
  ipcMain.handle('cloud:save', (_e, input: unknown) => {
    if (!input || typeof input !== 'object') throw new Error('Invalid provider.');
    return cloud.save(input as Parameters<CloudProviders['save']>[0]);
  });
  ipcMain.handle('cloud:remove', (_e, id: unknown) => cloud.remove(assertNonEmptyString(id, 'id', 64)));
  ipcMain.handle('cloud:models', (_e, id: unknown) => cloud.listModels(assertNonEmptyString(id, 'id', 64)));
  ipcMain.handle('cloud:stop', (_e, requestId: unknown) => cloud.stop(assertNonEmptyString(requestId, 'requestId', 128)));
  ipcMain.handle('cloud:streamChat', async (_e, payload: unknown) => {
    if (!payload || typeof payload !== 'object') throw new Error('Invalid request.');
    const p = payload as {
      requestId?: unknown;
      providerId?: unknown;
      model?: unknown;
      messages?: unknown;
      tools?: unknown;
      temperature?: unknown;
      maxTokens?: unknown;
    };
    const requestId = assertNonEmptyString(p.requestId, 'requestId', 128);
    if (!Array.isArray(p.messages)) throw new Error('Invalid messages.');
    return cloud.streamChat({
      requestId,
      providerId: assertNonEmptyString(p.providerId, 'providerId', 64),
      model: assertNonEmptyString(p.model, 'model', 200),
      messages: p.messages as Array<Record<string, unknown>>,
      tools: Array.isArray(p.tools) ? (p.tools as Array<Record<string, unknown>>) : null,
      temperature: typeof p.temperature === 'number' ? p.temperature : undefined,
      maxTokens: typeof p.maxTokens === 'number' ? p.maxTokens : undefined,
      onToken: (delta, kind) => sendToken({ requestId, delta, kind }),
    });
  });
}
