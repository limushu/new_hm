// Isolated desktop import through Windows' actual open dialog. Cancel the native export picker.
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, copyFileSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { chromium, expect } from '@playwright/test';
if (process.platform !== 'win32') throw Error('Windows test required');
const testParent = resolve(process.env.ANJIAN_NATIVE_VERIFY_DIR || '.local');
mkdirSync(testParent, { recursive: true });
const root = mkdtempSync(join(testParent, 'model-chat-smoke-')),
  exe = join(root, 'anjian-agent-test-' + crypto.randomUUID() + '.exe');
copyFileSync(resolve(process.argv[2] ?? 'target/debug/hm-app.exe'), exe);
writeFileSync(join(root, '.portable'), 'isolated smoke workspace');
mkdirSync(join(root, 'branding'));
copyFileSync(resolve('src-tauri/icons/icon.ico'), join(root, 'branding/hm-mark.ico'));
const browserArguments = '--remote-debugging-port=0 --remote-debugging-address=127.0.0.1';
let browser, page, pid;
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
async function invoke(name, args = {}) {
  return page.evaluate(([n, a]) => window.__TAURI_INTERNALS__.invoke(n, a), [name, args]);
}
try {
  const child = spawn(exe, [], {
    cwd: root,
    windowsHide: true,
    stdio: ['ignore', 'ignore', 'pipe'],
    env: {
      ...process.env,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: browserArguments,
    },
  });
  child.stderr.resume();
  await new Promise((done, reject) => {
    child.once('spawn', done);
    child.once('error', reject);
  });
  pid = child.pid;
  assert(pid > 0);

  for (let i = 0; i < 120; i++) {
    try {
      const port = parseInt(
        readFileSync(join(root, 'data', 'webview', 'EBWebView', 'DevToolsActivePort'), 'utf8'),
        10,
      );
      const meta = await fetch('http://127.0.0.1:' + port + '/json/version').then((r) => r.json());
      browser = await chromium.connectOverCDP(meta.webSocketDebuggerUrl);
      break;
    } catch {
      await pause(200);
    }
  }
  assert(browser);
  page = browser.contexts()[0].pages()[0];
  await page.waitForFunction(() => !!window.__TAURI_INTERNALS__);
  assert((await invoke('storage_info')).portable);
  await page
    .getByRole('dialog', { name: '欢迎使用案笺' })
    .getByRole('button', { name: '开始使用', exact: true })
    .click();

  const caseId = '00000000-0000-0000-0000-000000000000';
  const source = join(root, 'proof.md');

  const subject =
    '---\nname: verify-proof\ndescription: 核对证据\nallowed-tools: sample.execute\ndisable-model-invocation: true\n---\n按证据来源归类。末尾复核123\n';
  writeFileSync(source, subject);
  async function withPicker(action, args, title, file) {
    const launched = invoke(action, args);
    launched.catch((e) => console.error('Picker invocation', e));
    const picker = spawn(
      'pwsh',
      [
        '-NoProfile',
        '-STA',
        '-NonInteractive',
        '-File',
        resolve('tests/native/pick-skill.ps1'),
        '-TaskPid',
        String(pid),
        '-ExpectedExecutable',
        exe,
        '-Title',
        title,
        '-File',
        file,
      ],
      { windowsHide: true, encoding: 'utf8', timeout: 24000 },
    );
    let error = '';
    picker.stderr.on('data', (buf) => {
      error = (error + buf).slice(-500);
    });
    const code = await new Promise((done, reject) => {
      picker.on('error', reject);
      picker.on('close', done);
    });
    assert.equal(code, 0, error);
    let timer;
    try {
      return await Promise.race([
        launched,
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(Error('Isolated picker did not return')), 9000);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
  const read = await withPicker('pick_skill_file', { caseId }, '选择一份 SKILL.md', source);
  assert.equal(read.declaredTools, 'sample.execute');
  assert.deepEqual(read.draft.dependencies, []);
  assert.equal(read.draft.instructions, '按证据来源归类。末尾复核123');
  const skills = (request) => invoke('assistant_skills', { caseId, request });
  assert.equal((await skills({ action: 'list' })).length, 0);
  const [saved] = await skills({
    action: 'save',
    personal: true,
    enabled: false,
    draft: read.draft,
    source: read.source,
  });
  assert.equal(saved.enabled, false);
  assert.equal(saved.draft.manualOnly, true);
  const index = () => invoke('assistant_skill_index', { caseId });
  assert.deepEqual(await index(), []);
  assert.equal(saved.source.digest, read.source.digest);
  const { id, revision } = saved;
  assert.equal(
    await withPicker(
      'export_skill_file',
      { caseId, base: { id, revision } },
      '导出当前版本的技能说明',
      source,
    ),
    false,
  );
  assert.equal(readFileSync(source, 'utf8'), subject);
  await skills({ action: 'activate', base: { id, revision }, enabled: true });
  const menu = await index();
  assert.equal(menu.length, 1);
  assert.equal(menu[0].manualOnly, true);
  assert.equal(menu[0].id, id);
  assert(!JSON.stringify(menu).includes('末尾复核123'));
  console.log(
    'PASS Windows document picker, source review, disabled import, saved version and cancelled export.',
  );
} finally {
  if (pid)
    spawnSync(
      'pwsh',
      [
        '-NoProfile',
        '-NonInteractive',
        '-File',
        resolve('tests/native/stop-hidden.ps1'),
        '-TaskPid',
        String(pid),
        '-ExpectedExecutable',
        exe,
      ],
      { windowsHide: true },
    );
  if (browser) await browser.close().catch(() => {});
}
