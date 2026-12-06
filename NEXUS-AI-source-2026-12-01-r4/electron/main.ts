import dotenv from 'dotenv';
import { app, BrowserWindow, dialog, ipcMain, nativeImage, net, protocol, safeStorage, shell } from 'electron';
import { pathToFileURL } from 'url';
import fs from 'fs';
import path from 'path';
import { ElectronChatController, registerChatIpc } from './ipc/chat';
import { ElectronLlamaController, registerLlamaIpc } from './ipc/llama';
import { ElectronMcpController, registerMcpIpc } from './ipc/mcp';
import { ElectronModelsController, registerModelsIpc } from './ipc/models';
import { registerSystemIpc } from './ipc/system';
import { registerWebIpc } from './ipc/web';
import { registerMediaIpc } from './ipc/media';
import { registerCloudIpc } from './ipc/cloud';
import { registerPluginsIpc } from './ipc/plugins';
import { CloudProviders } from './core/cloudProviders';
import { MediaStudio } from './core/mediaStudio';
import { migrateLegacyUserData, setDataRoot } from './core/paths';
import { folderSize, planMove, readPointer, resolveDataDir, writePointer, type LocationPointer } from './core/dataLocation';
import { RuntimeManager } from './core/runtimeManager';
import { validateExternalOpenUrl } from './security';

let mainWindow: BrowserWindow | null = null;

// Generated images/videos/music are shown through nexus-media://<file>, limited to the outputs folder.
protocol.registerSchemesAsPrivileged([
  { scheme: 'nexus-media', privileges: { secure: true, standard: true, supportFetchAPI: true, stream: true } },
]);

// All NEXUS data lives in %APPDATA%\\NEXUS AI. Older builds used the npm package name
// ("react-example"); that folder is moved over once so chats, engine and models are kept.
app.setName('NEXUS AI');
migrateLegacyUserData(app.getPath('appData'), ['react-example'], 'NEXUS AI');
const DEFAULT_DATA_DIR = path.join(app.getPath('appData'), 'NEXUS AI');
// The user may have moved the data folder (Settings → Models → NEXUS AI data). A pending move runs
// here, before Electron opens any file inside it.
const dataLocation = resolveDataDir(app.getPath('appData'), DEFAULT_DATA_DIR, (m) => console.log(`[nexus] ${m}`));
let dataPointer: LocationPointer | null = dataLocation.pointer;
fs.mkdirSync(dataLocation.dir, { recursive: true });
app.setPath('userData', dataLocation.dir);
setDataRoot(dataLocation.dir, [DEFAULT_DATA_DIR, dataPointer?.movedFrom ?? '', dataPointer?.oldDir ?? ''].filter(Boolean));
let llamaController: ElectronLlamaController | null = null;
let mcpController: ElectronMcpController | null = null;
let chatController: ElectronChatController | null = null;

function loadEnvFiles(appRoot: string): void {
  const candidates = [
    path.join(appRoot, '.env'),
    path.join(appRoot, '.env.local'),
    path.join(app.getPath('userData'), '.env'),
  ];
  for (const envPath of candidates) {
    if (fs.existsSync(envPath)) {
      dotenv.config({ path: envPath, override: false });
    }
  }
}

function createMainWindow(appRoot: string): BrowserWindow {
  const iconPath = path.join(appRoot, 'build', 'icon.png');
  const iconImg = fs.existsSync(iconPath) ? nativeImage.createFromPath(iconPath) : undefined;

  const win = new BrowserWindow({
    width: 1380,
    height: 860,
    minWidth: 960,
    minHeight: 620,
    title: 'NEXUS AI',
    backgroundColor: '#030712',
    autoHideMenuBar: true,
    // No grey Windows title bar: the NEXUS top bar is the title bar. Windows still draws
    // the native minimise / maximise / close buttons (snap layouts keep working).
    titleBarStyle: 'hidden',
    titleBarOverlay: {
      color: '#050b18',
      symbolColor: '#cbd5e1',
      height: 56,
    },
    icon: iconImg && !iconImg.isEmpty() ? iconImg : undefined,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
    },
  });

  const devUrl = process.env.ELECTRON_RENDERER_URL;
  const distIndex = path.join(appRoot, 'dist-electron', 'index.html');

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (validateExternalOpenUrl(url)) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  win.webContents.on('will-navigate', (event, targetUrl) => {
    if (devUrl && targetUrl.startsWith(devUrl)) return;
    if (targetUrl.startsWith('file://') && targetUrl.includes('dist-electron')) return;
    event.preventDefault();
    if (validateExternalOpenUrl(targetUrl)) {
      void shell.openExternal(targetUrl);
    }
  });

  if (devUrl) {
    void win.loadURL(devUrl);
  } else {
    void win.loadFile(distIndex);
  }

  win.on('closed', () => {
    if (mainWindow === win) {
      mainWindow = null;
    }
  });

  return win;
}

const singleInstanceLock = app.requestSingleInstanceLock();
if (!singleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(() => {
    const appRoot = app.getAppPath();
    loadEnvFiles(appRoot);

    const userDataDir = app.getPath('userData');
    const modelsController = new ElectronModelsController(userDataDir);
    const runtimeManager = new RuntimeManager(userDataDir);
    llamaController = new ElectronLlamaController(userDataDir, runtimeManager);
    mcpController = new ElectronMcpController(userDataDir);
    chatController = new ElectronChatController();

    const getMainWindow = () => mainWindow;

    registerModelsIpc(ipcMain, dialog, modelsController, getMainWindow);
    registerLlamaIpc(ipcMain, llamaController, getMainWindow, dialog);
    registerMcpIpc(ipcMain, mcpController, getMainWindow, dialog);
    registerChatIpc(ipcMain, chatController);
    registerWebIpc(ipcMain, userDataDir, mcpController, dialog, getMainWindow, {
      available: () => safeStorage.isEncryptionAvailable(),
      encrypt: (plain) => safeStorage.encryptString(plain),
      decrypt: (data) => safeStorage.decryptString(data),
    });
    const llamaForMedia = llamaController;
    const mediaStudio = new MediaStudio(userDataDir, {
      pauseChat: () => llamaForMedia.suspendForMedia(),
      listRegistry: () => modelsController.listInstalled(),
    });
    registerMediaIpc(ipcMain, mediaStudio, getMainWindow, shell, dialog);
    // Cloud API keys are encrypted with the OS keystore (DPAPI on Windows).
    const cloud = new CloudProviders(userDataDir, {
      available: () => safeStorage.isEncryptionAvailable(),
      encrypt: (plain) => safeStorage.encryptString(plain),
      decrypt: (data) => safeStorage.decryptString(data),
    });
    registerCloudIpc(ipcMain, cloud, getMainWindow);
    registerPluginsIpc(ipcMain, dialog, userDataDir, getMainWindow);
    protocol.handle('nexus-media', (request) => {
      // nexus-media://out/<file>: the file name is in the path (hosts are lower-cased).
      const name = decodeURIComponent(new URL(request.url).pathname.split('/').pop() || '');
      const file = mediaStudio.resolveOutput(name);
      if (!file) return new Response('Not found', { status: 404 });
      return net.fetch(pathToFileURL(file).toString(), { headers: request.headers });
    });
    // ---------------------------------------------------------- Civitai API key (encrypted with the OS keystore)
    const civitaiKeyFile = path.join(userDataDir, 'civitai-key.bin');
    let civitaiKey: string | null = null;
    let civitaiUser: string | null = null;
    try {
      if (fs.existsSync(civitaiKeyFile) && safeStorage.isEncryptionAvailable()) {
        const saved = JSON.parse(safeStorage.decryptString(fs.readFileSync(civitaiKeyFile))) as { key?: string; user?: string };
        civitaiKey = saved.key || null;
        civitaiUser = saved.user || null;
      }
    } catch {
      civitaiKey = null;
    }
    modelsController.getAuthToken = (host) => (/(^|\.)civitai\.(com|red)$/i.test(host) ? civitaiKey : null);
    const civitaiStatus = () => ({ hasKey: Boolean(civitaiKey), hint: civitaiKey ? `••••${civitaiKey.slice(-4)}` : null, user: civitaiUser });
    ipcMain.handle('civitai:status', () => civitaiStatus());
    ipcMain.handle('civitai:setKey', async (_e, raw: unknown) => {
      const key = typeof raw === 'string' ? raw.trim() : '';
      if (!/^[A-Za-z0-9_-]{16,200}$/.test(key)) throw new Error('That does not look like a Civitai API key (copy it from civitai.com → Account settings → API Keys).');
      if (!safeStorage.isEncryptionAvailable()) throw new Error('Windows secure storage is not available, so the key cannot be saved safely.');
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), 15_000);
      let user: string | null = null;
      try {
        const resp = await fetch('https://civitai.com/api/v1/me', { headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' }, signal: ac.signal });
        if (resp.status === 401 || resp.status === 403) throw new Error('Civitai did not accept this key. Check that you copied the whole key and that it is not revoked.');
        if (resp.ok) {
          const j = (await resp.json().catch(() => ({}))) as { username?: string };
          user = typeof j.username === 'string' ? j.username.slice(0, 80) : null;
        }
      } catch (err) {
        if (err instanceof Error && /did not accept/.test(err.message)) throw err;
        // Offline or Civitai down: save anyway, it is checked on the next download.
      } finally {
        clearTimeout(timer);
      }
      fs.writeFileSync(civitaiKeyFile, safeStorage.encryptString(JSON.stringify({ key, user })));
      civitaiKey = key;
      civitaiUser = user;
      return civitaiStatus();
    });
    ipcMain.handle('civitai:clearKey', () => {
      fs.rmSync(civitaiKeyFile, { force: true });
      civitaiKey = null;
      civitaiUser = null;
      return civitaiStatus();
    });

    // ---------------------------------------------------------- storage locations (Settings → Models)
    const storageInfo = () => ({
      dataDir: userDataDir,
      defaultDataDir: DEFAULT_DATA_DIR,
      modelsDir: modelsController.getModelsDir(),
      mediaDir: path.join(userDataDir, 'media'),
      oldDataDir: dataPointer?.oldDir && fs.existsSync(dataPointer.oldDir) ? dataPointer.oldDir : null,
      movedFrom: dataPointer?.movedFrom ?? null,
      lastError: dataPointer?.lastError ?? null,
    });
    const sendStorage = (data: unknown) => {
      const win = getMainWindow();
      if (win && !win.isDestroyed()) win.webContents.send('storage-progress', data);
    };
    ipcMain.handle('storage:info', () => storageInfo());
    ipcMain.handle('storage:sizes', async () => {
      // Runs off the click path; folders can be big.
      await new Promise((r) => setImmediate(r));
      return { dataBytes: folderSize(userDataDir), modelsBytes: folderSize(modelsController.getModelsDir()) };
    });
    ipcMain.handle('storage:pickFolder', async (_e, title: unknown) => {
      const win = getMainWindow();
      const opts = { title: typeof title === 'string' ? title.slice(0, 120) : 'Choose a folder', properties: ['openDirectory' as const, 'createDirectory' as const] };
      const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
      return res.canceled || !res.filePaths[0] ? null : res.filePaths[0];
    });
    ipcMain.handle('storage:open', async (_e, which: unknown) => {
      const info = storageInfo();
      const target = which === 'models' ? info.modelsDir : which === 'media' ? info.mediaDir : which === 'old' ? info.oldDataDir : info.dataDir;
      if (!target) throw new Error('Folder not found.');
      const err = await shell.openPath(target);
      if (err) throw new Error(err);
      return true;
    });
    ipcMain.handle('storage:moveModels', async (_e, dir: unknown) => {
      if (typeof dir !== 'string' || !dir) throw new Error('Choose a folder.');
      // The chat engine keeps the model file open; Windows can't move open files.
      await llamaController?.stopServer().catch(() => undefined);
      const res = await modelsController.moveModelsDir(dir, (p) => sendStorage({ kind: 'models', ...p }));
      return { ...res, info: storageInfo() };
    });
    ipcMain.handle('storage:moveData', async (_e, dir: unknown) => {
      if (typeof dir !== 'string' || !dir) throw new Error('Choose a folder.');
      const target = planMove(userDataDir, dir);
      // A non-default models folder stays where it is; only the data folder moves.
      writePointer(app.getPath('appData'), { dataDir: target, pendingFrom: userDataDir, oldDir: null, movedFrom: null, lastError: null });
      setTimeout(() => {
        mcpController?.shutdownAllSync();
        llamaController?.stopServerSync();
        app.relaunch();
        app.exit(0);
      }, 400);
      return { target };
    });
    ipcMain.handle('storage:deleteOldData', async () => {
      const old = dataPointer?.oldDir;
      if (!old || !fs.existsSync(old)) return storageInfo();
      const lc = (p: string) => path.resolve(p).toLowerCase();
      if (lc(old) === lc(userDataDir) || lc(userDataDir).startsWith(lc(old) + path.sep)) throw new Error('Refusing to delete the folder in use.');
      if (!fs.existsSync(path.join(old, 'Local State')) && !fs.existsSync(path.join(old, 'nexus-models'))) {
        throw new Error(`"${old}" does not look like a NEXUS data folder; delete it yourself if you are sure.`);
      }
      // Moved to the Recycle Bin when possible, so it can still be restored.
      await shell.trashItem(old).catch(() => fs.rmSync(old, { recursive: true, force: true }));
      dataPointer = { ...(readPointer(app.getPath('appData')) ?? { dataDir: userDataDir }), oldDir: null };
      writePointer(app.getPath('appData'), dataPointer);
      return storageInfo();
    });
    ipcMain.handle('storage:ackMoved', () => {
      if (dataPointer && (dataPointer.movedFrom || dataPointer.lastError)) {
        dataPointer = { ...dataPointer, movedFrom: null, lastError: null };
        writePointer(app.getPath('appData'), dataPointer);
      }
      return true;
    });

    registerSystemIpc(ipcMain, shell, {
      appRoot,
      userDataDir,
      appVersion: app.getVersion() || '2.4.7',
      getModelsDir: () => modelsController.getModelsDir(),
      listInstalled: () => modelsController.listInstalled(),
    });

    mainWindow = createMainWindow(appRoot);

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        mainWindow = createMainWindow(appRoot);
      }
    });
  });

  app.on('before-quit', () => {
    mcpController?.shutdownAllSync();
    llamaController?.stopServerSync();
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });
}
