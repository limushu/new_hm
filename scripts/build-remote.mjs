import { build } from 'vite';
import { resolve } from 'node:path';
import { cpSync } from 'node:fs';
import './copy-pdf-assets.mjs';

const outDir = resolve('dist-remote');
await build({
  root: resolve('remote-web'),
  configFile: resolve('vite.config.ts'),
  publicDir: false,
  base: './',
  build: { outDir, emptyOutDir: true },
});
cpSync(resolve('public/pdfjs'), resolve(outDir, 'pdfjs'), { recursive: true });
