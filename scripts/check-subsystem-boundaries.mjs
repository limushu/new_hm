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
      // Include hooks and re-exports. A .ts helper must not expose a generic
      // command function to a view while hiding the platform import.
      if (
        /(?:from\s+|import\s*\(\s*|import\s*|require\s*\(\s*)['"][^'"]*\/platform\/ipc(?:\.[jt]s)?['"]|\bnativeInvoke\b/.test(
          source,
        )
      )
        problems.push(file + ' bypasses the application use case');
    }
  }
}
checkViews('src/features');
checkViews('src/components');
function checkServiceImports(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const file = join(dir, entry.name);
    if (entry.isDirectory()) checkServiceImports(file);
    else if (/\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file)) {
      if (
        /(?:from\s+|import\s*\(\s*|import\s*|require\s*\(\s*)['"][^'"]*\/(?:features|components)\//.test(
          readFileSync(file, 'utf8'),
        )
      )
        problems.push(file + ' imports a view from a service or platform adapter');
    }
  }
}
checkServiceImports('src/services');
checkServiceImports('src/platform');
// Conversation lifecycle is shared. Only a driver translates its private states into public model errors.
for (const file of [
  'src/features/research/useModelConversation.ts',
  'crates/hm-application/src/model_chat/mod.rs',
]) {
  if (/['"]main_chat_[a-z_]+['"]/.test(readFileSync(file, 'utf8'))) {
    problems.push(file + ' handles a provider-private chat state');
  }
}
// Rust module boundaries inside the Tauri crate aren't visible to Cargo.
// The composition root may select platform modules. IPC receives typed services.
function checkRustModules(dir, check) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const file = dir + '/' + entry.name;
    if (entry.isDirectory()) checkRustModules(file, check);
    else if (entry.name.endsWith('.rs')) {
      const source = readFileSync(file, 'utf8').replace(/^\s*\/\/.*$/gm, '');
      check(file, source);
    }
  }
}
for (const root of ['crates/hm-core/src', 'crates/hm-application/src']) {
  checkRustModules(root, (file, source) => {
    if (
      /\b(?:os::(?:windows|unix)|windows_sys|tauri|objc2|jni)::|\bcfg(?:_attr)?!?\s*\([^)]*\b(?:windows|unix|target_os|desktop|mobile)\b/.test(
        source,
      )
    ) {
      problems.push(file + ' selects an OS inside a shared use case');
    }
  });
}
for (const root of ['src-tauri/src/ipc', 'src-tauri/src/subsystems']) {
  checkRustModules(root, (file, source) => {
    if (file === 'src-tauri/src/subsystems/mod.rs') return;
    if (/\b(?:platforms|windows_sys|os::(?:windows|unix))::|\bNativeDrivers\b/.test(source)) {
      problems.push(file + ' depends on a concrete platform or driver registry');
    }
    if (
      root.endsWith('/ipc') &&
      /\b[A-Z]\w*Driver\b|\b(?:tauri_plugin_\w+|std::fs|Capability)::|\b(?:PrintSession|RecordingService|SpeechService|BackupService|SyncService)\b/.test(
        source,
      )
    ) {
      problems.push(file + ' bypasses the public subsystem service');
    }
  });
}
if (problems.length) throw Error(problems.join('\n'));
console.log('Public crates and UI use the subsystem dependency boundaries.');
