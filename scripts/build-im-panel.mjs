// Bundle just the client-side host services. The installed plugin supplies the UI at runtime.
import { build } from 'vite';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const [bundle] = await build({
  configFile: false,
  publicDir: false,
  logLevel: 'warn',
  define: { 'process.env.NODE_ENV': '"production"' },
  build: {
    write: false,
    target: 'es2022',
    lib: {
      entry: fileURLToPath(new URL('../desktop/dsh/im-panel.js', import.meta.url)),
      formats: ['iife'],
      name: 'ImPanel',
    },
  },
});
if (bundle.output.length !== 1 || !bundle.output[0].code) throw Error('IM panel build failed');
writeFileSync(
  fileURLToPath(new URL('../src-tauri/dsh-runtime/im-panel.js', import.meta.url)),
  bundle.output[0].code,
);
