import type { BrowserWindow, Dialog, IpcMain } from 'electron';
import type { ElectronMcpController } from './mcp';
import fs from 'fs';
import path from 'path';
import { WebAccess } from '../core/webAccess';
import { assertNonEmptyString } from '../security';

/** Internet access IPC. The optional Brave key is stored in the main process only. */
const WEB_ID = '__nexus_web__';

export function registerWebIpc(
  ipcMain: IpcMain,
  userDataDir: string,
  approvals?: ElectronMcpController,
  dialog?: Dialog,
  getMainWindow: () => BrowserWindow | null = () => null,
): WebAccess {
  /** Restricted mode: the user confirms each internet use requested by the AI. */
  const approve = async (tool: string, what: string): Promise<boolean> => {
    if (!approvals || !dialog || !approvals.needsApproval(WEB_ID, tool)) return true;
    const win = getMainWindow();
    const opts: Electron.MessageBoxOptions = {
      type: 'question',
      title: 'AI internet request',
      message: what,
      buttons: ['Allow once', 'Always allow', 'Deny'],
      defaultId: 0,
      cancelId: 2,
      noLink: true,
    };
    const { response } = win ? await dialog.showMessageBox(win, opts) : await dialog.showMessageBox(opts);
    if (response === 1) approvals.setToolAlwaysAllowed(WEB_ID, tool);
    return response !== 2;
  };
  const file = path.join(userDataDir, 'web-settings.json');
  let braveApiKey: string | null = null;
  try {
    braveApiKey = (JSON.parse(fs.readFileSync(file, 'utf-8')) as { braveApiKey?: string }).braveApiKey || null;
  } catch {
    braveApiKey = null;
  }
  const web = new WebAccess({ braveApiKey });

  ipcMain.handle('web:search', async (_ev, payload: unknown) => {
    const p = (payload && typeof payload === 'object' ? payload : {}) as { query?: unknown; max?: unknown };
    const query = assertNonEmptyString(p.query, 'query', 400);
    if (!(await approve('web_search', `The AI wants to search the web for: "${query}"`))) {
      throw new Error('The user denied this web search.');
    }
    return await web.search(query, Number(p.max) || 6);
  });
  ipcMain.handle('web:fetch', async (_ev, url: unknown) => {
    const clean = assertNonEmptyString(url, 'url', 2048);
    if (!(await approve('fetch_webpage', `The AI wants to open this web page:\n${clean}`))) {
      throw new Error('The user denied opening this page.');
    }
    return web.fetchPage(clean);
  });
  ipcMain.handle('web:getSettings', () => ({ hasBraveKey: Boolean(web.braveApiKey) }));
  ipcMain.handle('web:setBraveKey', (_ev, key: unknown) => {
    const clean = typeof key === 'string' ? key.trim().slice(0, 200) : '';
    web.braveApiKey = clean || null;
    fs.writeFileSync(file, JSON.stringify({ braveApiKey: web.braveApiKey }, null, 2), 'utf-8');
    return { hasBraveKey: Boolean(web.braveApiKey) };
  });
  return web;
}
