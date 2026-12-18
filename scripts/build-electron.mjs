import esbuild from 'esbuild';
import fs from 'fs';
import path from 'path';

const outDir = path.resolve('dist-electron');
fs.mkdirSync(outDir, { recursive: true });

// Remove any stale server.js from prior builds so Express is never bundled into dist-electron/
const staleServerBundle = path.join(outDir, 'server.js');
if (fs.existsSync(staleServerBundle)) {
  fs.rmSync(staleServerBundle, { force: true });
}

const sharedConfig = {
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'esm',
  sourcemap: false,
  external: [
    'electron',
    'electron-updater',
    '@google/genai',
    'koffi',
    'ws',
    'jzz',
    'osc',
    'vite',
    '@vitejs/plugin-react',
    '@tailwindcss/vite',
    'vite-plugin-pwa',
    'esbuild',
  ],
};

await esbuild.build({
  ...sharedConfig,
  entryPoints: ['electron/main.ts'],
  outfile: 'dist-electron/main.js',
});

await esbuild.build({
  ...sharedConfig,
  format: 'cjs',
  entryPoints: ['electron/preload.ts'],
  outfile: 'dist-electron/preload.cjs',
});

console.log('Built Express-free Electron desktop bundles in dist-electron/');
