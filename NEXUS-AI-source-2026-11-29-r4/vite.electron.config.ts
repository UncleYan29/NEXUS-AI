import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import { defineConfig } from 'vite';

export default defineConfig(() => {
  return {
    base: './',
    plugins: [
      react(),
      tailwindcss(),
      {
        // Production renderer CSP. Dev mode is excluded because Vite's HMR needs inline scripts.
        name: 'nexus-electron-csp',
        apply: 'build',
        transformIndexHtml(html: string): string {
          const csp = [
            "default-src 'self'",
            "script-src 'self'",
            "style-src 'self' 'unsafe-inline'",
            "img-src 'self' data: blob: nexus-media:",
            "media-src 'self' blob: nexus-media:",
            "font-src 'self' data:",
            "connect-src 'self' nexus-media:",
            "object-src 'none'",
            "base-uri 'none'",
          ].join('; ');
          return html.replace(
            '<meta charset="UTF-8" />',
            `<meta charset="UTF-8" />\n    <meta http-equiv="Content-Security-Policy" content="${csp}" />`,
          );
        },
      },
      {
        name: 'copy-unbundled-src-assets-electron',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) return;
          const distDir = path.resolve(__dirname, 'dist-electron');
          const srcAssets = path.resolve(__dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, { recursive: true, force: true });
          }
        },
      },
    ],
    resolve: {
      alias: {
        '@desktop-bridge': path.resolve(__dirname, 'src/utils/electronBridge.ts'),
        '@': path.resolve(__dirname, '.'),
      },
    },
    clearScreen: false,
    envPrefix: ['VITE_'],
    build: {
      outDir: 'dist-electron',
      emptyOutDir: true,
      target: 'chrome128',
      minify: 'esbuild' as const,
    },
    server: {
      port: 5173,
      strictPort: true,
    },
  };
});
