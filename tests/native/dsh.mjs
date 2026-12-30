// End-to-end contract with a real packaged WebView and standard SDK.
// The only simulated dependency is the inference endpoint.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createServer as listenSocket } from 'node:net';
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  copyFileSync,
  renameSync,
  readFileSync,
  readdirSync,
  statSync,
  existsSync,
} from 'node:fs';
import { basename, join, resolve, dirname } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { chromium, expect } from '@playwright/test';
import { unzipSync, zipSync, strFromU8, strToU8 } from 'fflate';
if (process.platform !== 'win32') throw Error('Windows test required');
const testParent = resolve(process.env.ANJIAN_NATIVE_VERIFY_DIR || '.local');
mkdirSync(testParent, { recursive: true });
const root = mkdtempSync(join(testParent, 'model-chat-smoke-')),
  exe = join(root, 'anjian-agent-test-' + crypto.randomUUID() + '.exe');
copyFileSync(resolve(process.argv[2] ?? 'target/debug/hm-app.exe'), exe);
writeFileSync(join(root, '.portable'), 'isolated smoke workspace');
mkdirSync(join(root, 'branding'));
copyFileSync(resolve('src-tauri/icons/icon.ico'), join(root, 'branding/hm-mark.ico'));
mkdirSync(join(root, 'dsh'));
const archive = join(dirname(resolve(process.argv[2])), 'dsh/sdk.zip');
copyFileSync(
  existsSync(archive) ? archive : resolve('src-tauri/dsh-runtime/sdk.zip'),
  join(root, 'dsh/sdk.zip'),
);
console.log('DSH verification workspace', root);
function deploy(mode, expected = 0) {
  const started = Date.now();
  const setup = spawnSync(exe, [mode], { cwd: root, windowsHide: true, timeout: 240000 });
  assert.equal(setup.status, expected, mode + ' failed: ' + String(setup.error ?? setup.stderr));
  console.log(mode, Date.now() - started, 'ms', 'exit', setup.status);
}
const install = '--install-assistant-runtime';
const reuse = '--reuse-assistant-runtime';
const payload = join(root, 'dsh/sdk.zip');
const marker = join(root, 'dsh/engine/.installed');
const sdkEntry = join(root, 'dsh/engine/node_modules/@deepseek-ai/dsh-sdk-client/lib/index.js');
deploy(install);
const sdkId = readFileSync(marker, 'utf8');
// In-place upgrades receive no archive at all. Lost files must request the
// offline payload, and a damaged payload must not replace a working engine.
renameSync(payload, payload + '.held');
deploy(reuse);
const identity = resolve('src-tauri/dsh-runtime/sdk.identity');
if (existsSync(identity)) {
  // Exercise marker migration on an isolated tree with all retained files.
  // The offline packager tests the correspondence between the two digests.
  const [, current, previous] = readFileSync(identity, 'ascii').trim().split(' ');
  assert.equal(current, sdkId);
  assert.notEqual(previous, current);
  const inode = statSync(sdkEntry, { bigint: true }).ino;
  const binding = join(root, 'dsh/engine/app/bridge/host.mjs');
  const bridge = readFileSync(binding);
  writeFileSync(binding, 'old bridge');
  if (previous !== '-') writeFileSync(marker, previous);
  deploy(reuse);
  assert.equal(readFileSync(marker, 'utf8'), sdkId);
  assert.deepEqual(readFileSync(binding), bridge);
  assert.equal(statSync(sdkEntry, { bigint: true }).ino, inode);
  assert.equal(existsSync(payload), false);
}
renameSync(sdkEntry, sdkEntry + '.held');
deploy(reuse, 2);
writeFileSync(sdkEntry, 'truncated');
deploy(reuse, 2);
renameSync(sdkEntry, sdkEntry + '.truncated');
writeFileSync(payload, 'incomplete');
deploy(install, 1);
assert.equal(readFileSync(marker, 'utf8'), sdkId);
renameSync(payload, payload + '.incomplete');
renameSync(sdkEntry + '.held', sdkEntry);
writeFileSync(marker, '0'.repeat(64));
deploy(reuse, 2);
writeFileSync(marker, sdkId);
deploy(reuse);
console.log(
  'Deployment guards passed. Missing files, interrupted archive and incompatible version detected.',
);
for (const name of [
  'session-view.mjs',
  'transport.mjs',
  'session-controls.mjs',
  'inbox.mjs',
  'launcher.mjs',
  'plugins.mjs',
  'community-market.mjs',
  'im-host.mjs',
  'management.json',
]) {
  assert.ok(existsSync(join(root, 'dsh/engine/app/bridge', name)));
}
if (process.argv.includes('--bridge')) {
  const bridge = spawnSync(
    process.execPath,
    ['tests/native/dsh-bridge.mjs', join(root, 'dsh/engine')],
    { windowsHide: true, stdio: 'inherit', timeout: 300000 },
  );
  assert.equal(bridge.status, 0);
}
const bind = async (server) => {
  await new Promise((ok, no) => {
    server.once('error', no);
    server.listen(0, '127.0.0.1', ok);
  });
  return server.address().port;
};
const blocker = listenSocket((socket) => socket.destroy());
const blockPort = await bind(blocker);
const browserArguments =
  '--remote-debugging-port=0 --remote-debugging-address=127.0.0.1' +
  ' --proxy-server=http://127.0.0.1:' +
  blockPort +
  ' --disable-quic';
// Elevated WebView2 hosts ignore user environment flags. A disposable hosted
// runner can set the documented machine policy for this unique test EXE only.
const hostedRunner =
  process.env.GITHUB_ACTIONS === 'true' && process.env.RUNNER_ENVIRONMENT === 'github-hosted';
const policyKey = 'HKLM\\SOFTWARE\\Policies\\Microsoft\\Edge\\WebView2\\AdditionalBrowserArguments';
function setHostedPolicy(install) {
  const args = install
    ? ['add', policyKey, '/v', basename(exe), '/t', 'REG_SZ', '/d', browserArguments, '/f']
    : ['delete', policyKey, '/v', basename(exe), '/f'];
  const result = spawnSync('reg.exe', args, { windowsHide: true, encoding: 'utf8' });
  if (result.status !== 0) throw Error('Test WebView2 policy: ' + result.stderr);
}
let pid, browser, page;
function invoke(name, args = {}) {
  return page.evaluate(([n, a]) => window.__TAURI_INTERNALS__.invoke(n, a), [name, args]);
}
async function launch() {
  const child = spawn(exe, [], {
    cwd: root,
    windowsHide: true,
    stdio: ['ignore', 'ignore', 'pipe'],
    env: {
      ...process.env,

      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: browserArguments,
    },
  });
  let stderr = '';
  child.stderr.on('data', (chunk) => {
    stderr = (stderr + chunk).slice(-1000);
  });
  await new Promise((done, reject) => {
    child.once('spawn', done);
    child.once('error', reject);
  });
  pid = child.pid;
  assert(pid > 0);
  let last;
  for (let i = 0; i < 240; i++) {
    if (child.exitCode !== null)
      throw Error(`Test app exited during startup (${child.exitCode}): ${stderr}`);
    try {
      const debugPort = Number(
        readFileSync(
          join(root, 'data', 'webview', 'EBWebView', 'DevToolsActivePort'),
          'utf8',
        ).split(/\r?\n/)[0],
      );
      const meta = await fetch('http://127.0.0.1:' + debugPort + '/json/version').then((r) =>
        r.json(),
      );
      browser = await chromium.connectOverCDP(meta.webSocketDebuggerUrl);
      break;
    } catch (error) {
      last = error;
      await new Promise((ok) => setTimeout(ok, 200));
    }
  }
  if (!browser) {
    const reportDir = join(root, 'startup');
    mkdirSync(reportDir, { recursive: true });
    const inspection = spawnSync(
      'pwsh',
      [
        '-NoProfile',
        '-NonInteractive',
        '-File',
        resolve('tests/native/inspect-startup.ps1'),
        '-TaskPid',
        String(pid),
        '-ExpectedExecutable',
        exe,
        '-OutputDirectory',
        reportDir,
      ],
      { windowsHide: true, encoding: 'utf8' },
    );
    try {
      const state = JSON.parse(
        readFileSync(join(reportDir, 'startup-processes.json'), 'utf8').replace(/^\uFEFF/, ''),
      );
      const webviews = state.processes.filter(
        (p) => p.Name === 'msedgewebview2.exe' && !p.CommandLine.includes('--type='),
      );
      console.error(
        'Owned WebView2 startup',
        webviews.map((p) =>
          p.CommandLine.match(
            /--(?:remote-debugging-port|user-data-dir|webview-exe-name)=(?:"[^"]+"|\S+)/g,
          ),
        ),
        state.listeners,
      );
    } catch {
      console.error('Owned window inspection unavailable.', inspection.stderr?.slice(-700));
    }
    throw Error('Owned WebView2 endpoint unavailable: ' + last?.message + ' ' + stderr);
  }
  page = browser.contexts()[0].pages()[0];
  // Hosted Windows desktops may start at 1024x768. Exercise the wide-case
  // navigation at its declared viewport; narrow layouts have separate checks.
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.waitForFunction(() => !!window.__TAURI_INTERNALS__);
}

const templates = join(root, '底本');
mkdirSync(templates);
const source = join(templates, '答辩状模板.docx');
const parts = unzipSync(readFileSync(resolve('tests/native/fixtures/sample-report.docx')));
const ns = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const paragraphs = ['民事答辩状', '案由：{{案由}}', '答辩意见：{{意见}}', '此致', '末段保留✓'];
parts['word/document.xml'] = strToU8(
  '<w:document xmlns:w="' +
    ns +
    '"><w:body>' +
    paragraphs
      .map((p) => '<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>' + p + '</w:t></w:r></w:p>')
      .join('') +
    '</w:body></w:document>',
);
const original = Buffer.from(zipSync(parts));
writeFileSync(source, original);
const skillContent =
  '---\nname: defence-brief\ndescription: 用户要求使用答辩状模板时调用\n---\n核实案由。核对末段。';
let round = 0,
  material,
  agentRoot;
const outputName = '答辩状核对稿.docx';
const workspace = () => join(agentRoot, 'work', caseId);
const caseId = 'af46b9c9-2e64-45b8-b8ea-023798e70191';
const skillPath = () => join(agentRoot, 'home', 'skills', 'defence-brief', 'SKILL.md');
const tool = (name, args) => ({
  name: name.startsWith('!') ? name.slice(1) : 'mcp__anjian__' + name,
  args,
});
const filingTitle = '隔离样案 · 甲诉乙';
const filingPath = join(root, '外部样本', filingTitle);
const originals = new Map();
let targetId;
for (let i = 0; i < 22; i++) {
  const dir = join(filingPath, i < 11 ? '手续' : '庭审', '附件');
  mkdirSync(dir, { recursive: true });
  const path = join(dir, '材料' + (i % 11) + '.txt');
  const bytes = Buffer.from('测试原件' + i + '正文'.repeat(200) + '末段-' + i);
  originals.set(path, bytes);
  writeFileSync(path, bytes);
}
const response = (data) => {
  // SDK skill discovery can append a system reminder after a tool receipt.
  const last = data.messages.findLast((m) => m.role === 'tool') ?? data.messages.at(-1);
  const contents = JSON.stringify(data.messages);
  const n = round++;
  console.log('Model request', n, last.role);
  assert.equal(data.model, n === 9 || n === 10 ? 'fixture-review' : 'fixture-law');
  assert(!/未入选的旧案资料|不公开的模板|其它诉讼模板|旧版模板|禁止纳入/.test(contents));
  const tools = data.tools.map((t) => t.function.name);
  assert(tools.includes('skill') && tools.includes('write'));
  assert(!tools.includes('mcp__anjian__save_skill'));
  assert(!tools.includes('mcp__anjian__select_templates'));
  assert.equal(new Set(tools).size, tools.length);
  if (n === 0) {
    const rootFolder = join(root, 'data/dsh');
    agentRoot = join(
      rootFolder,
      readdirSync(rootFolder).find((f) => /^[a-f0-9]{64}$/.test(f)),
    );
  }
  switch (n) {
    case 0:
      return tool('!ask_user_question', {
        questions: [
          {
            id: 'method',
            question: '按什么方式整理模板？',
            options: [
              { label: '按文种', description: '方便按答辩状等文种调用' },
              { label: '按年度' },
            ],
          },
        ],
      });
    case 1:
      assert(last.content.includes('按文种'));
      return tool('!write', {
        file_path: skillPath(),
        content: skillContent,
        sandbox_permissions: 'danger-full-access',
        justification: '将验收技能写入此次隔离测试目录',
      });
    case 2:
      assert.equal(readFileSync(skillPath(), 'utf8').trim(), skillContent);
      return '技能已保存，可以在案件中使用。';
    case 3:
      assert(
        contents.includes('defence-brief') && contents.includes('用户要求使用答辩状模板时调用'),
      );
      return tool('!skill', { name: 'defence-brief' });
    case 4:
      assert(contents.includes('核实案由。核对末段。'));
      return tool('case_context', {});
    case 5: {
      assert(last.content.includes('借款合同纠纷'));
      copyFileSync(source, join(workspace(), 'template.docx'));
      const command = [
        "$ErrorActionPreference='Stop'",
        "Copy-Item -LiteralPath './template.docx' -Destination './" + outputName + "'",
        "$doc=[IO.Compression.ZipFile]::Open((Resolve-Path './" + outputName + "').Path,'Update')",
        'try {',
        "$part=$doc.GetEntry('word/document.xml')",
        '$reader=[IO.StreamReader]::new($part.Open())',
        "$xml=$reader.ReadToEnd().Replace('{{案由}}','借款合同纠纷').Replace('{{意见}}','请依法核对借款本金及还款凭证。')",
        '$reader.Dispose()',
        '$part.Delete()',
        "$writer=[IO.StreamWriter]::new($doc.CreateEntry('word/document.xml').Open())",
        '$writer.Write($xml)',
        '$writer.Dispose()',
        '} finally { $doc.Dispose() }',
        "Write-Output 'WORD_READY'",
      ].join('\n');
      return tool('!pwsh', {
        description: '在测试案件工作区按底本生成答辩状',
        command,
        sandbox_permissions: 'danger-full-access',
        justification: '仅在此次临时验收工作区生成 Word 副本',
      });
    }
    case 6:
      assert(last.content.includes('WORD_READY'), last.content.slice(0, 580));
      return tool('!present', { files: [{ path: outputName }] });
    case 7:
      assert(!last.content.startsWith('Error:'), last.content.slice(0, 350));
      assert(tools.includes('mcp__anjian__archive_material'));
      return tool('archive_material', { path: outputName });
    case 8: {
      const result = JSON.parse(last.content);
      assert.equal(result.destination, '当前案件 / 材料');
      assert.equal(result.archived, true);
      material = result.material;
      return '已生成本案答辩状。';
    }
    case 9:
      assert(contents.includes('已生成本案答辩状。'));
      return tool('workspace', { area: 'materials', query: '答辩状核对稿' });
    case 10:
      assert(last.content.includes(outputName));
      return '已恢复本轮记录。';
    case 11:
      return tool('case_context', {});
    case 12:
      assert(!last.content.includes('借款合同纠纷'));
      return '未提供案情。';
    case 13:
      assert(tools.includes('mcp__anjian__create_case'));
      return tool('create_case', { title: filingTitle, path: filingPath });
    case 14:
      assert.match(last.content, /取消/);
      return '取消后未写入。';
    case 15:
      return tool('create_case', { title: filingTitle, path: filingPath });
    case 16: {
      const result = JSON.parse(last.content);
      assert.equal(result.created, true);
      assert.equal(result.archived, true);
      assert.equal(result.verified_count, 22);
      assert.equal(result.failed_count, 0);
      assert.equal(result.title, filingTitle);
      targetId = result.case_id;
      assert(targetId && targetId !== caseId);
      assert(!contents.includes('末段-21'));
      return '已建案并归入目标材料。';
    }
    case 17:
      return tool('workspace', { area: 'cases', query: filingTitle });
    case 18: {
      const result = JSON.parse(last.content);
      assert.equal(result.rows.length, 1);
      assert.equal(result.rows[0].case_id, targetId);
      return tool('archive_material', { case_id: result.rows[0].case_id, path: filingPath });
    }
    case 19: {
      const result = JSON.parse(last.content);
      assert.equal(result.verified_count, 22);
      assert.equal(result.case_id, targetId);
      assert.equal(result.created, false);
      return '已核对目标案。';
    }
    default:
      throw Error('unexpected duplicate request');
  }
};
let firstPrompt;
const loopback = createServer(async (req, res) => {
  if (req.url === '/v1/models')
    return res
      .writeHead(200, { 'content-type': 'application/json' })
      .end(JSON.stringify({ data: [{ id: 'fixture-law' }, { id: 'fixture-review' }] }));
  if (firstPrompt) {
    console.log(
      'Local send to first model request (ms)',
      firstPrompt.scope,
      Math.round(performance.now() - firstPrompt.start),
    );
    firstPrompt = undefined;
  }
  try {
    let raw = '';
    req.setEncoding('utf8');
    for await (const c of req) raw += c;
    const msg = response(JSON.parse(raw));
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const emit = (delta, reason = null) =>
      res.write(
        'data: ' +
          JSON.stringify({
            id: 'chatcmpl_' + round,
            model: JSON.parse(raw).model,
            created: 1700000000,
            object: 'chat.completion.chunk',
            choices: [{ index: 0, delta, finish_reason: reason }],
            ...(reason
              ? {
                  usage: {
                    prompt_tokens: 100,
                    completion_tokens: 20,
                    total_tokens: 120,
                    prompt_tokens_details: { cached_tokens: 80 },
                    completion_tokens_details: { reasoning_tokens: 7 },
                  },
                }
              : {}),
          }) +
          '\n\n',
      );
    emit({ role: 'assistant' });
    if (typeof msg === 'string') emit({ content: msg });
    else
      emit({
        tool_calls: [
          {
            id: 'call_' + round,
            index: 0,
            type: 'function',
            function: { name: msg.name, arguments: JSON.stringify(msg.args) },
          },
        ],
      });
    emit({}, typeof msg === 'string' ? 'stop' : 'tool_calls');
    res.end('data: [DONE]\n\n');
  } catch (err) {
    console.error(err);
    res.writeHead(400).end();
    process.exitCode = 1;
  }
});
const port = await bind(loopback);
try {
  if (hostedRunner) setHostedPolicy(true);
  await launch();
  page.on('pageerror', (e) => console.error('WebView error', e.stack || e.message));
  page.setDefaultTimeout(25000);
  assert.equal((await invoke('storage_info')).portable, true);
  assert.equal(await invoke('model_dsh_installed'), true);
  const id = caseId;
  await invoke('seed_example', { id });
  let verifySessionAction;
  if (process.argv.includes('--bridge')) {
    const { verifyPlugins, prepareSessionAction } = await import('./dsh-plugins.mjs');
    let scope;
    const plugins = async (request) => {
      const result = await invoke('dsh_plugins', { caseId: id, request, scope });
      assert.ok(result.scope);
      if (scope) assert.equal(result.scope, scope);
      scope = result.scope;
      return result;
    };
    await verifyPlugins(plugins, root);
    verifySessionAction = await prepareSessionAction(plugins, root);
    await assert.rejects(
      invoke('dsh_plugins', {
        caseId: id,
        request: { kind: 'bundle', name: 'invalid', enabled: false },
        scope: 'wrong-owner',
      }),
    );
  }
  await invoke('research_model_save', {
    provider: 'compatible',
    token: '',
    model: 'fixture-law',
    endpoint: 'http://127.0.0.1:' + port + '/v1/',
  });
  await page.reload();
  await page.getByRole('button', { name: '案件', exact: true }).first().waitFor();
  await page
    .getByRole('dialog', { name: '欢迎使用案笺' })
    .getByRole('button', { name: '开始使用' })
    .click();
  const threads = async (scope = id) => {
    const route = await invoke('research_model_profile', { provider: 'compatible' });
    const { rows } = await invoke('dsh_history', {
      caseId: scope,
      route: { provider: 'compatible', model: route.model, connection: route.connection },
      historyOnly: true,
    });
    return rows.map((row) => row.session).sort();
  };
  // Opt in to the slower timing check. The ordinary path still exercises
  // immediate entry, including the foreground / background startup race.
  let primed;
  async function checkStandby(scope, delay, label) {
    if (!process.argv.includes('--startup')) return;
    const count = round;
    await page.waitForTimeout(delay);
    assert.deepEqual(await threads(scope), []);
    assert.equal(round, count);
    primed = label;
  }
  await checkStandby('00000000-0000-0000-0000-000000000000', 6500, 'general');
  await page.keyboard.press('Control+Shift+J');
  const chat = page.locator('.dsh:visible').last();
  const button = (name) => chat.getByRole('button', { name, exact: true }).last();
  if (verifySessionAction) {
    const panelErrors = [];
    const collectError = (error) => panelErrors.push(error.message);
    page.on('pageerror', collectError);
    try {
      await verifySessionAction(page, expect);
    } finally {
      page.off('pageerror', collectError);
    }
    assert.deepEqual(panelErrors, [], 'opening and closing the plugin must not throw in WebView2');
    assert.equal(round, 0, 'local filtering must not send a model request');
  }
  const shot = (name) => page.screenshot({ path: join(root, name + '.png') });
  const send = async (text) => {
    const input = chat.getByLabel('向案件助手提问');
    await input.fill(text);
    if (primed) {
      firstPrompt = { scope: primed, start: performance.now() };
      primed = undefined;
    }
    await input.press('Enter');
  };
  const idle = () => expect(button('新会话')).toBeEnabled({ timeout: 18000 });
  const allowOnce = async (target) => {
    for (let i = 0; i < 240; i++) {
      if (await target.isVisible()) return;
      if (process.exitCode) throw Error('Fixture model failed');
      if (await button('允许一次').isVisible()) {
        assert([2, 6].includes(round));
        await button('允许一次').click();
      }
      await page.waitForTimeout(220);
    }
    throw Error('Waiting for ' + target);
  };
  // The native dialog makes body portals inert. A real click must work in this layer.
  const permission = chat.locator('[data-permission-seat] button').first();
  await permission.click();
  await page.getByText('完全权限', { exact: true }).click();
  const risk = page
    .locator('[aria-modal=true]')
    .filter({ has: page.getByRole('checkbox') })
    .last();
  await expect(risk.getByRole('button', { name: '启用完全权限' })).toBeDisabled();
  await risk.getByText(/我已了解风险/).click();
  await expect(risk.getByRole('button', { name: '启用完全权限' })).toBeEnabled();
  await risk.getByRole('button', { name: '取消' }).click();
  await expect(permission).toContainText('工作区内修改');
  assert.equal(round, 0);
  await send('请先问我按什么整理，再创建可调用底本的技能。');
  const option = chat.getByRole('radio', { name: '按文种' });
  await option.waitFor({ timeout: 100000 });
  await shot('question');
  const annual = chat.getByRole('radio', { name: '按年度' });
  await annual.click();
  await expect(annual).toBeChecked();
  await option.click();
  await expect(option).toBeChecked();
  await expect(annual).not.toBeChecked();
  await shot('question-selected');
  await button('提交').click();
  await allowOnce(chat.getByText('技能已保存，可以在案件中使用。', { exact: true }));
  await idle();
  await expect(chat.getByRole('group', { name: '问题与回答' })).toContainText('按文种');
  await button('技能').click();
  await expect(chat.getByRole('option').filter({ hasText: 'defence-brief' })).toBeVisible({
    timeout: 25000,
  });
  await button('技能').click();
  await button('关闭案件助手').click();
  await page.getByRole('button', { name: '案件', exact: true }).first().click();
  await page.getByText('示例 · 借款合同纠纷', { exact: true }).first().click();
  await checkStandby(id, 4100, 'case');
  await page.getByRole('tab', { name: '案件助手', exact: true }).click();
  await send('请使用答辩状模板，为我当前案件写答辩状并归档到本案');
  await allowOnce(button('同意提供'));
  await button('同意提供').click();
  await allowOnce(button('归入本案材料'));
  await expect(chat.locator('.dsh-decision')).toContainText(outputName);
  await shot('draft');
  await button('归入本案材料').click();
  await expect(chat).toContainText('已生成本案答辩状', { timeout: 15000 });
  await idle();
  assert.deepEqual(readFileSync(source), original);
  const folder = join(root, 'data/materials', id, material);
  const out = join(
    folder,
    readdirSync(folder).find((s) => s.endsWith('.docx')),
  );
  const written = unzipSync(readFileSync(out));
  const xml = strFromU8(written['word/document.xml']);
  assert(
    xml.includes('借款合同纠纷') &&
      xml.includes('末段保留✓') &&
      xml.includes('请依法核对借款本金') &&
      xml.includes('<w:b') &&
      !xml.includes('{{'),
  );
  assert.deepEqual(written['word/styles.xml'], parts['word/styles.xml']);
  await shot('saved');
  const drawer = page.getByLabel('本案资料栏');
  if (!(await drawer.isVisible())) await button('案卷').click();
  await drawer.getByRole('button', { name: /查看本案材料/ }).click();
  await drawer.getByRole('button', { name: '查看' + outputName }).click();
  const wordPane = page.getByRole('dialog', { name: 'Word 文档 · ' + outputName });
  await expect(wordPane.getByLabel('文档缩放')).toBeVisible({ timeout: 35000 });
  assert.equal(await wordPane.evaluate((node) => node.matches(':modal')), false);
  await expect(page.getByLabel('向案件助手提问')).toBeInViewport();
  await shot('word-side');
  await wordPane.getByRole('button', { name: '关闭 Word 文档' }).click();
  await expect(wordPane).toHaveCount(0);
  assert.deepEqual(readFileSync(join(workspace(), 'template.docx')), original);
  assert.deepEqual(readFileSync(join(workspace(), outputName)), readFileSync(out));
  // Native mobile staging and preview use the same isolated account, without
  // another SDK invocation or access to any personal files.
  const pairedOwner = await invoke('remote_owner', { caseId: id });
  const mobileText = '远程附件校验\n正文末段';
  const staged = await page.evaluate(
    async ([caseId, scope, name, text]) => {
      return window.__TAURI_INTERNALS__.invoke(
        'stage_remote_attachment',
        new TextEncoder().encode(text),
        {
          headers: {
            'x-anjian-case': caseId,
            'x-anjian-owner': scope,
            'x-anjian-name': name,
          },
        },
      );
    },
    [id, pairedOwner, Buffer.from('样案.txt').toString('base64url'), mobileText],
  );
  assert.equal(readFileSync(staged, 'utf8'), mobileText);
  const profile = await invoke('research_model_profile', { provider: 'compatible' });
  const inspectScope = {
    caseId: id,
    route: { provider: 'compatible', model: profile.model, connection: profile.connection },
  };
  const checked = await invoke('dsh_output', {
    ...inspectScope,
    action: 'inspect',
    path: outputName,
  });
  const contents = await invoke('dsh_output', {
    ...inspectScope,
    action: 'remotePreview',
    file: checked,
  });
  assert.deepEqual(Buffer.from(contents, 'base64url'), readFileSync(out));
  await expect(chat.locator('.assistant-usage')).toContainText('80.00%');
  await send('/usage');
  const usage = page.getByRole('dialog', { name: '模型用量' });
  await expect(usage.getByRole('row').filter({ hasText: '其中推理' })).toContainText('42');
  await page.keyboard.press('Escape');
  assert.equal(round, 9);
  await button('新会话').click();
  if (await button('展开本案会话').isVisible()) await button('展开本案会话').click();
  await page
    .locator('.assistant-workspaces')
    .getByRole('button', { name: /答辩状模板/ })
    .first()
    .click();
  await expect(chat).toContainText('已生成本案答辩状', { timeout: 25000 });
  const switchModel = async (model) => {
    const picker = chat.locator('[data-model-seat] button').first();
    await picker.click();
    await page.getByRole('menuitem', { name: /^模型 / }).click();
    await page.getByRole('menuitemradio', { name: model }).click();
    await expect(picker).toContainText(model);
    await expect(picker).toBeEnabled();
  };
  const threadIds = await threads();
  assert.equal(threadIds.length, 1);
  const input = chat.getByLabel('向案件助手提问');
  await input.fill('刚才的内容保存了吗？');
  await switchModel('fixture-review');
  await expect(input).toHaveValue('刚才的内容保存了吗？');
  await expect(chat).toContainText('已生成本案答辩状');
  assert.deepEqual(await threads(), threadIds);
  assert.equal(round, 9);
  await input.press('Enter');
  await button('同意提供').click();
  await expect(chat).toContainText('已恢复本轮记录', { timeout: 26000 });
  await idle();
  assert.equal(round, 11);
  assert.deepEqual(await threads(), threadIds);
  await switchModel('fixture-law');
  assert.equal(round, 11);
  assert.deepEqual(await threads(), threadIds);
  console.log(
    'Model changes kept the original SDK thread, prior answer and draft without sending.',
  );
  await send('请读取案件摘要');
  await button('不提供').click();
  await expect(chat).toContainText('未提供案情。');
  assert.equal(round, 13);
  await idle();
  const originalCase = join(root, 'data/materials', id);
  const before = readdirSync(originalCase);
  const rootBefore = readdirSync(join(root, 'data/materials'));
  await send('在另一案件里建案，先测试取消。');
  const decision = chat.locator('.dsh-decision');
  await expect(decision).toContainText('22 份材料', { timeout: 20000 });
  await decision.getByRole('button', { name: '取消' }).click();
  await expect(chat).toContainText('取消后未写入。');
  await idle();
  assert.deepEqual(readdirSync(join(root, 'data/materials')), rootBefore);
  await send('新建隔离样案，复制整个外部目录，原件不动。');
  await expect(decision).toContainText(filingTitle, { timeout: 20000 });
  await expect(decision).toContainText('庭审/附件/材料10.txt');
  await shot('create-case');
  await button('新建并归档').click();
  await expect(chat).toContainText('已建案并归入目标材料。', { timeout: 25000 });
  await idle();
  await expect(chat.locator('.dsh-receipt').last()).toContainText('22/22');
  await send('查询已建案件，核对重复导入。');
  await button('同意提供').click();
  await expect(decision).toContainText(targetId, { timeout: 15000 });
  await button('确认归档').click();
  await expect(chat).toContainText('已核对目标案。', { timeout: 25000 });
  await idle();
  assert.equal(round, 20);
  assert.deepEqual(readdirSync(originalCase), before);
  const target = join(root, 'data/materials', targetId);
  const copies = readdirSync(target, { recursive: true })
    .filter((x) => x.endsWith('.txt'))
    .map((x) => readFileSync(join(target, x)));
  assert.equal(copies.length, 22);
  for (const [path, bytes] of originals) {
    assert.deepEqual(readFileSync(path), bytes);
    assert.ok(copies.some((content) => content.equals(bytes)));
  }
  console.log(
    'PASS: case creation from a different case, cancel, explicit target, 22 originals, copies and retry.',
  );
  const dropped = join(root, '拖入材料.txt');
  const content = Buffer.from('隔离材料'.repeat(10000) + '末段校验');
  writeFileSync(dropped, content);
  const imported = await invoke('import_material_paths', {
    target: { caseId: targetId, proceedingId: null, parentId: null },
    paths: [join(root, '已移走.txt'), dropped],
  });
  assert.equal(imported.imported, 1);
  assert.equal(imported.errors.length, 1);
  assert.equal(imported.errors[0].name, '已移走.txt');
  assert.equal(imported.materials[0].name, '拖入材料.txt');
  assert.deepEqual(readFileSync(dropped), content);
  assert.ok(
    readdirSync(target, { recursive: true })
      .filter((path) => path.endsWith('.txt'))
      .some((path) => readFileSync(join(target, path)).equals(content)),
  );
  console.log('PASS: native drop, missing path, original and complete archived bytes.');
  await expect(chat.getByRole('button', { name: '查看案件材料' }).last()).toBeEnabled();
  if (!process.argv.includes('--website')) {
    await chat.getByRole('button', { name: '查看案件材料' }).last().click();
    await expect(page.getByRole('tab', { name: '材料', exact: true })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await expect(page.getByText('庭审', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('手续', { exact: true }).first()).toBeVisible();
    await shot('target-materials');
  }
  if (process.argv.includes('--website')) {
    await idle();
    const { verifyWebReply } = await import('./zhihe-webview.mjs');
    await verifyWebReply(page, chat, root, true);
    await expect(chat).toContainText('已核对目标案。');
    await chat.locator('[data-model-seat] button').first().click();
    await page.getByRole('menuitem').filter({ hasText: '自定义模型服务' }).first().click();
    await expect(input).toHaveValue('未发送的虚构草稿');
    await expect(chat).toContainText('已核对目标案。');
    await expect(chat).toContainText('原件字节完整');
    await expect(chat.locator('.dsh-answer').last()).toContainText('青竹');
    assert.deepEqual(await threads(), threadIds);
    assert.equal(round, 20);
    console.log(
      'PASS: same case shell, original upload, website recovery, Word report and transcript archive.',
    );
  }
  console.log(
    'PASS: SDK question, native write + skill discovery, real Word file, case archive, usage, history and decline.',
  );
} catch (e) {
  if (page) {
    console.error(
      (
        await page
          .locator('body')
          .innerText()
          .catch(() => '')
      ).slice(-1050),
    );
    await page.screenshot({ path: join(root, 'error.png') }).catch(() => {});
  }
  throw e;
} finally {
  blocker.close();
  if (page) await invoke('quit_app').catch(() => {});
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
  if (hostedRunner) setHostedPolicy(false);
  loopback.closeAllConnections();
  await new Promise((ok) => loopback.close(ok));
}
