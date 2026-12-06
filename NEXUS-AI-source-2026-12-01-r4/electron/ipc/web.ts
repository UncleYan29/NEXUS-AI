import type { BrowserWindow, Dialog, IpcMain } from 'electron';
import type { ElectronMcpController } from './mcp';
import fs from 'fs';
import path from 'path';
import { WebAccess } from '../core/webAccess';
import { assertNonEmptyString } from '../security';

/** Internet access IPC. The optional Brave key is stored in the main process only. */
const WEB_ID = '__nexus_web__';

export interface KeyVault {
  available: () => boolean;
  encrypt: (plain: string) => Buffer;
  decrypt: (data: Buffer) => string;
}

export function registerWebIpc(
  ipcMain: IpcMain,
  userDataDir: string,
  approvals?: ElectronMcpController,
  dialog?: Dialog,
  getMainWindow: () => BrowserWindow | null = () => null,
  vault?: KeyVault,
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
  // Tavily key: encrypted with the OS keystore (DPAPI on Windows), never stored in plain text.
  const tavilyFile = path.join(userDataDir, 'tavily-key.bin');
  let tavilyApiKey: string | null = null;
  try {
    if (vault?.available() && fs.existsSync(tavilyFile)) tavilyApiKey = vault.decrypt(fs.readFileSync(tavilyFile)) || null;
  } catch {
    tavilyApiKey = null;
  }
  const web = new WebAccess({ braveApiKey, tavilyApiKey });
  const settings = () => ({ hasBraveKey: Boolean(web.braveApiKey), hasTavilyKey: Boolean(web.tavilyApiKey) });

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
  ipcMain.handle('web:getSettings', () => settings());
  ipcMain.handle('web:setTavilyKey', (_ev, key: unknown) => {
    const clean = typeof key === 'string' ? key.trim() : '';
    if (!clean) {
      fs.rmSync(tavilyFile, { force: true });
      web.tavilyApiKey = null;
      return settings();
    }
    if (!/^tvly-[A-Za-z0-9_-]{8,200}$/.test(clean)) throw new Error('That does not look like a Tavily key (it starts with "tvly-"). Copy it from app.tavily.com.');
    if (!vault?.available()) throw new Error('Windows secure storage is not available, so the key cannot be saved safely.');
    fs.writeFileSync(tavilyFile, vault.encrypt(clean));
    web.tavilyApiKey = clean;
    return settings();
  });
  ipcMain.handle('web:setBraveKey', (_ev, key: unknown) => {
    const clean = typeof key === 'string' ? key.trim().slice(0, 200) : '';
    web.braveApiKey = clean || null;
    fs.writeFileSync(file, JSON.stringify({ braveApiKey: web.braveApiKey }, null, 2), 'utf-8');
    return settings();
  });
  return web;
}
