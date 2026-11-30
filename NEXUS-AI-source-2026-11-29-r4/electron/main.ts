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
import { migrateLegacyUserData } from './core/paths';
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
app.setPath('userData', path.join(app.getPath('appData'), 'NEXUS AI'));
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
    registerWebIpc(ipcMain, userDataDir, mcpController, dialog, getMainWindow);
    const llamaForMedia = llamaController;
    const mediaStudio = new MediaStudio(userDataDir, { pauseChat: () => llamaForMedia.suspendForMedia() });
    registerMediaIpc(ipcMain, mediaStudio, getMainWindow, shell);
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
