import type { IpcMain, Shell } from 'electron';
import fs from 'fs';
import path from 'path';
import type { BuildReadinessInfo, InstalledExternalModel } from '../../src/types/nexus';
import { assertNonEmptyString, validateExternalOpenUrl } from '../security';

export interface ElectronSystemDeps {
  appRoot: string;
  /** %APPDATA%\\NEXUS AI: the only folder the renderer may ask to open. */
  userDataDir?: string;
  appVersion: string;
  getModelsDir: () => string;
  listInstalled: () => InstalledExternalModel[];
}

export function registerSystemIpc(
  ipcMain: IpcMain,
  shell: Shell,
  deps: ElectronSystemDeps,
): void {
  ipcMain.handle('system:getTelemetry', () => ({
    runtime: 'electron-node',
    os: process.platform,
    arch: process.arch,
    electronVersion: process.versions.electron,
    tauriVersion: `Electron ${process.versions.electron}`,
    appVersion: deps.appVersion,
    modelsDir: deps.getModelsDir(),
  }));

  ipcMain.handle('system:getBuildInfo', (): BuildReadinessInfo => {
    const electronBuilderPath = path.resolve(deps.appRoot, 'electron-builder.yml');
    const viteElectronPath = path.resolve(deps.appRoot, 'vite.electron.config.ts');
    const cargoPath = path.resolve(deps.appRoot, 'src-tauri/Cargo.toml');
    return {
      rustConfigured: fs.existsSync(cargoPath) || fs.existsSync(electronBuilderPath),
      tauriVersion: `Electron ${process.versions.electron} (Node ${process.versions.node})`,
      viteConfigured: fs.existsSync(viteElectronPath),
      productName: 'NEXUS AI',
      identifier: 'com.nexusai.electron',
      hasRustToolchain: false,
      installedModelsCount: deps.listInstalled().length,
      commands: {
        dev: 'npm run electron:dev',
        buildWeb: 'npm run electron:build',
        tauriDev: 'npm run electron:dev',
        tauriBuild: 'npm run electron:pack',
      },
    };
  });

  ipcMain.handle('system:openDataFolder', async () => {
    if (!deps.userDataDir) return false;
    const err = await shell.openPath(deps.userDataDir);
    if (err) throw new Error(err);
    return true;
  });

  ipcMain.handle('system:openExternal', async (_ev, rawUrl: unknown) => {
    const cleanUrl = assertNonEmptyString(rawUrl, 'url', 2048);
    if (!validateExternalOpenUrl(cleanUrl)) {
      throw new Error('Blocked external URL protocol or host.');
    }
    await shell.openExternal(cleanUrl);
    return true;
  });
}
