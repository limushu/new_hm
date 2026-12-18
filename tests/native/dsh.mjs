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
  readFileSync,
  readdirSync,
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
for (const mode of ['--install-assistant-runtime', '--reuse-assistant-runtime']) {
  const started = Date.now();
  const setup = spawnSync(exe, [mode], { cwd: root, windowsHide: true, timeout: 240000 });
  assert.equal(setup.status, 0, mode + ' failed: ' + String(setup.error ?? setup.stderr));
  console.log(mode, Date.now() - started, 'ms');
}
assert.ok(existsSync(join(root, 'dsh/engine/app/bridge/session-view.mjs')));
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
const response = (data) => {
  // SDK skill discovery can append a system reminder after a tool receipt.
  const last = data.messages.findLast((m) => m.role === 'tool') ?? data.messages.at(-1);
  const contents = JSON.stringify(data.messages);
  const n = round++;
  console.log('Model request', n, last.role);
  assert.equal(data.model, 'fixture-law');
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
    default:
      throw Error('unexpected duplicate request');
  }
};
const loopback = createServer(async (req, res) => {
  if (req.url === '/v1/models')
    return res
      .writeHead(200, { 'content-type': 'application/json' })
      .end(JSON.stringify({ data: [{ id: 'fixture-law' }] }));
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
            model: 'fixture-law',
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
  page.on('pageerror', (e) => console.error('WebView error', e.message));
  page.setDefaultTimeout(25000);
  assert.equal((await invoke('storage_info')).portable, true);
  assert.equal(await invoke('model_dsh_installed'), true);
  const id = caseId;
  await invoke('seed_example', { id });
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
  await page.keyboard.press('Control+Shift+J');
  const chat = page.locator('.dsh:visible').last();
  const button = (name) => chat.getByRole('button', { name, exact: true }).last();
  const shot = (name) => page.screenshot({ path: join(root, name + '.png') });
  const send = async (text) => {
    const input = chat.getByLabel('向案件助手提问');
    await input.fill(text);
    await input.press('Enter');
  };
  const idle = () => expect(button('新会话')).toBeEnabled({ timeout: 18000 });
  const allowOnce = async (target) => {
    for (let i = 0; i < 240; i++) {
      if (await target.isVisible()) return;
      if (process.exitCode) throw Error('Fixture model failed');
      if (await button('仅允许这一次').isVisible()) {
        assert([2, 6].includes(round));
        await button('仅允许这一次').click();
      }
      await page.waitForTimeout(220);
    }
    throw Error('Waiting for ' + target);
  };
  await send('请先问我按什么整理，再创建可调用底本的技能。');
  const option = chat.getByRole('radio', { name: '按文种' });
  await option.waitFor({ timeout: 100000 });
  await shot('question');
  await option.click();
  if (await button('提交').isVisible()) await button('提交').click();
  await allowOnce(chat.getByText('技能已保存，可以在案件中使用。', { exact: true }));
  await idle();
  await button('技能').click();
  await expect(chat.getByRole('option').filter({ hasText: 'defence-brief' })).toBeVisible({
    timeout: 25000,
  });
  await button('技能').click();
  await button('关闭案件助手').click();
  await page.getByRole('button', { name: '案件', exact: true }).first().click();
  await page.getByText('示例 · 借款合同纠纷', { exact: true }).first().click();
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
  assert.deepEqual(readFileSync(join(workspace(), 'template.docx')), original);
  assert.deepEqual(readFileSync(join(workspace(), outputName)), readFileSync(out));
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
  await send('刚才的内容保存了吗？');
  await button('同意提供').click();
  await expect(chat).toContainText('已恢复本轮记录', { timeout: 26000 });
  await idle();
  await send('请读取案件摘要');
  await button('不提供').click();
  await expect(chat).toContainText('未提供案情。');
  assert.equal(round, 13);
  if (process.argv.includes('--website')) {
    await idle();
    const { verifyWebReply } = await import('./zhihe-webview.mjs');
    await verifyWebReply(page, chat, root, true);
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
