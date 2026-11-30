import esbuild from 'esbuild';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');
const outDir = path.join(rootDir, 'dist-electron-main');

fs.mkdirSync(outDir, { recursive: true });

await Promise.all([
  esbuild.build({
    entryPoints: [path.join(rootDir, 'electron', 'main.ts')],
    bundle: true,
    platform: 'node',
    target: 'node20',
    format: 'cjs',
    outfile: path.join(outDir, 'main.cjs'),
    external: ['electron'],
    sourcemap: false,
    logLevel: 'info',
  }),
  esbuild.build({
    entryPoints: [path.join(rootDir, 'electron', 'preload.ts')],
    bundle: true,
    platform: 'node',
    target: 'node20',
    format: 'cjs',
    outfile: path.join(outDir, 'preload.cjs'),
    external: ['electron'],
    sourcemap: false,
    logLevel: 'info',
  }),
]);
