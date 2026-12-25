// Bundle just the client-side host services. The installed plugin supplies the UI at runtime.
import { build } from 'vite';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

for (const [file, name] of [
  ['im-panel', 'ImPanel'],
  ['page-panel', 'PagePanel'],
]) {
  const [bundle] = await build({
    configFile: false,
    publicDir: false,
    logLevel: 'warn',
    esbuild: { jsx: 'automatic' },
    define: { 'process.env.NODE_ENV': '"production"' },
    build: {
      write: false,
      target: 'es2022',
      lib: {
        entry: fileURLToPath(new URL('../desktop/dsh/' + file + '.js', import.meta.url)),
        formats: ['iife'],
        name,
      },
    },
  });
  const js = bundle.output.filter((f) => f.type === 'chunk');
  const styles = bundle.output
    .filter((f) => f.type === 'asset' && f.fileName.endsWith('.css'))
    .map((f) => f.source)
    .join('\n');
  if (js.length !== 1 || !js[0].code) throw Error(name + ' build failed');
  writeFileSync(
    fileURLToPath(new URL('../src-tauri/dsh-runtime/' + file + '.js', import.meta.url)),
    js[0].code +
      (styles
        ? '\ndocument.head.appendChild(document.createElement("style")).textContent=' +
          JSON.stringify(styles) +
          ';'
        : ''),
  );
}
