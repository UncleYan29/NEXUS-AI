import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import type { BrowserWindow, Dialog, IpcMain } from 'electron';
import { defaultExtractZip } from '../core/runtimeManager';
import { installMcpbBundle, parseMcpbManifest, removeBundleDir, resolveMcpbServer } from '../core/plugins';

/** Plugin bundles (.mcpb). Bundles live in <userData>/plugins; the renderer only ever names a folder there. */
export function registerPluginsIpc(
  ipcMain: IpcMain,
  dialog: Dialog,
  userDataDir: string,
  getMainWindow: () => BrowserWindow | null,
): void {
  const pluginsDir = path.join(userDataDir, 'plugins');

  const insideDir = (dir: unknown): string => {
    if (typeof dir !== 'string' || dir.length > 2048) throw new Error('Invalid plugin folder.');
    const target = path.resolve(dir);
    if (!target.startsWith(path.resolve(pluginsDir) + path.sep)) throw new Error('Plugin folder is outside the plugins folder.');
    return target;
  };

  ipcMain.handle('plugins:installBundle', async () => {
    const win = getMainWindow();
    const opts = {
      title: 'Install plugin bundle',
      properties: ['openFile' as const],
      filters: [
        { name: 'MCP bundle', extensions: ['mcpb', 'dxt'] },
        { name: 'All files', extensions: ['*'] },
      ],
    };
    const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
    if (res.canceled || !res.filePaths[0]) return null;
    return installMcpbBundle(res.filePaths[0], pluginsDir, defaultExtractZip);
  });

  ipcMain.handle('plugins:resolve', (_e, payload: unknown) => {
    const p = (payload && typeof payload === 'object' ? payload : {}) as { dir?: unknown; userConfig?: unknown };
    const dir = insideDir(p.dir);
    const manifest = parseMcpbManifest(JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf-8')));
    const userConfig: Record<string, string> = {};
    if (p.userConfig && typeof p.userConfig === 'object') {
      for (const [k, v] of Object.entries(p.userConfig as Record<string, unknown>)) {
        if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') userConfig[k] = String(v).slice(0, 4000);
      }
    }
    return resolveMcpbServer(manifest, { dirname: dir, execPath: process.execPath }, userConfig);
  });

  ipcMain.handle('plugins:removeBundle', (_e, dir: unknown) => {
    removeBundleDir(pluginsDir, insideDir(dir));
    return true;
  });

  // Requirement check for catalog plugins: is a launcher on PATH? Only a fixed list of names is looked up.
  const CHECKABLE = new Set(['uvx', 'uv', 'python', 'py', 'node', 'unrealmcp', 'blender']);
  ipcMain.handle('plugins:checkCommand', async (_e, name: unknown) => {
    if (typeof name !== 'string' || !CHECKABLE.has(name)) throw new Error('Unknown command.');
    const finder = process.platform === 'win32' ? 'where.exe' : 'which';
    return await new Promise<{ found: boolean; path: string | null }>((resolve) => {
      execFile(finder, [name], { timeout: 8000, windowsHide: true }, (err, stdout) => {
        const first = String(stdout || '').split(/\r?\n/).map((l) => l.trim()).find(Boolean) || null;
        resolve({ found: !err && Boolean(first), path: err ? null : first });
      });
    });
  });
}
