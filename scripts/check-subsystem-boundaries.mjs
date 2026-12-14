// Validate dependency direction without compiling native targets.
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const metadata = spawnSync('cargo', ['metadata', '--no-deps', '--format-version', '1'], {
  encoding: 'utf8',
});
if (metadata.status !== 0) throw Error(metadata.stderr || 'cargo metadata failed');
const layers = {
  'hm-core': [],
  'hm-runtime': [],
  'hm-application': ['hm-core', 'hm-runtime'],
};
const problems = [];
for (const pkg of JSON.parse(metadata.stdout).packages) {
  const allowed = layers[pkg.name];
  if (!allowed) continue;
  for (const dep of pkg.dependencies.filter((d) => d.kind !== 'dev')) {
    if (
      (dep.name.startsWith('hm-') && !allowed.includes(dep.name)) ||
      /^(?:tauri(?:-|$)|webview2|windows(?:-|$)|objc2(?:-|$)|jni$)/.test(dep.name)
    )
      problems.push(pkg.name + ' directly imports ' + dep.name);
  }
}
function checkViews(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const file = join(dir, entry.name);
    if (entry.isDirectory()) checkViews(file);
    else if (/\.tsx?$/.test(file)) {
      const source = readFileSync(file, 'utf8');
      if (
        /(?:from\s+|import\s*\(\s*|import\s*)['"]@tauri-apps\/|\b(?:window|globalThis)\.__TAURI(?:_INTERNALS)?__/.test(
          source,
        )
      )
        problems.push(file + ' accesses the native SDK directly');
      if (
        file.endsWith('.tsx') &&
        /(?:from\s+|import\s*\(\s*)['"][^'"]*\/platform\/ipc['"]/.test(source)
      )
        problems.push(file + ' bypasses the application use case');
    }
  }
}
checkViews('src/features');
checkViews('src/components');
// Conversation lifecycle is shared. Only a driver translates its private states into public model errors.
for (const file of [
  'src/features/research/useModelConversation.ts',
  'crates/hm-application/src/model_chat/mod.rs',
]) {
  if (/['"]main_chat_[a-z_]+['"]/.test(readFileSync(file, 'utf8'))) {
    problems.push(file + ' handles a provider-private chat state');
  }
}
if (problems.length) throw Error(problems.join('\n'));
console.log('Public crates and UI use the subsystem dependency boundaries.');
