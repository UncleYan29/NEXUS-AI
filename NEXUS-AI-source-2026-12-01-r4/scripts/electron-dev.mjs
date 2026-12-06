import { spawn } from 'child_process';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');
const rendererUrl = 'http://127.0.0.1:5173';

function waitForServer(url, timeoutMs = 20000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const check = () => {
      const req = http.get(url, (res) => {
        res.resume();
        resolve();
      });
      req.on('error', () => {
        if (Date.now() - start > timeoutMs) {
          reject(new Error(`Timed out waiting for Vite dev server at ${url}`));
          return;
        }
        setTimeout(check, 250);
      });
    };
    check();
  });
}

const npxCmd = process.platform === 'win32' ? 'npx.cmd' : 'npx';
const nodeCmd = process.execPath;

const buildMain = spawn(nodeCmd, [path.join(rootDir, 'scripts', 'build-electron-main.mjs')], {
  cwd: rootDir,
  stdio: 'inherit',
});

await new Promise((resolve, reject) => {
  buildMain.on('exit', (code) => {
    if (code === 0) resolve();
    else reject(new Error(`electron main build exited with ${code}`));
  });
});

const viteProc = spawn(npxCmd, ['vite', '--config', 'vite.electron.config.ts'], {
  cwd: rootDir,
  stdio: 'inherit',
});

const cleanup = () => {
  if (!viteProc.killed) viteProc.kill('SIGTERM');
};
process.on('SIGINT', cleanup);
process.on('SIGTERM', cleanup);

try {
  await waitForServer(rendererUrl);
  const electronProc = spawn(npxCmd, ['electron', '.'], {
    cwd: rootDir,
    env: {
      ...process.env,
      ELECTRON_RENDERER_URL: rendererUrl,
    },
    stdio: 'inherit',
  });

  await new Promise((resolve) => {
    electronProc.on('exit', (code) => {
      cleanup();
      process.exit(code ?? 0);
      resolve();
    });
  });
} catch (err) {
  console.error(err);
  cleanup();
  process.exit(1);
}
