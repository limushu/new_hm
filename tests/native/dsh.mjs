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
const root = mkdtempSync(join(testParent, 'dsh-verification-')),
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
copyFileSync(source, join(templates, '重复模板.docx'));
writeFileSync(join(templates, '不公开的模板.md'), '未入选的旧案资料');
for (const name of ['Program Files (x86)', 'Temp', 'Program Files']) {
  mkdirSync(join(templates, name));
  writeFileSync(join(templates, name, '禁止纳入的测试模板.md'), '安装目录中的副本 ' + name);
}
for (let i = 0; i < 331; ++i) {
  const bytes = '未入选的旧案资料 ' + i;
  writeFileSync(join(templates, '其它诉讼模板' + i + '.md'), bytes);
  if (i < 326) writeFileSync(join(templates, '旧版模板' + i + '.md'), bytes);
}
let firstLibrary;
let round = 0,
  library,
  key,
  material;
const tool = (name, args) => ({
  name: name.startsWith('!') ? name.slice(1) : 'mcp__anjian__' + name,
  args,
});
const response = (data) => {
  // SDK skill discovery can append a system reminder after a tool receipt.
  const last = data.messages.findLast((m) => m.role === 'tool') ?? data.messages.at(-1);
  const contents = JSON.stringify(data.messages);
  const n = round++;
  console.log('Model request', n, last.role, JSON.stringify(last.content)?.slice(-180));
  assert.equal(data.model, 'fixture-law');
  assert(!/未入选的旧案资料|不公开的模板|其它诉讼模板|旧版模板|禁止纳入/.test(contents));
  assert(data.tools.some((t) => t.function.name === 'mcp__anjian__select_templates'));
  assert(data.tools.some((t) => t.function.name === 'skill'));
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
      return tool('select_templates', { location: templates, title: '常用诉讼文书' });
    // Repeat requests reproduce the former loop. Neither call should ask for another selection.
    case 2:
      firstLibrary = JSON.parse(last.content).library;
      assert(firstLibrary);
      return tool('select_templates', { location: templates, title: '再次申请同一模板目录' });
    case 3: {
      const result = JSON.parse(last.content);
      library = result.library;
      assert.equal(library, firstLibrary);
      assert.equal(result.files.length, 1);
      key = result.files[0].key;
      return tool('save_skill', {
        slug: 'defence-brief',
        description: '用户要求使用答辩状模板时调用',
        instructions: '核实案由。核对末段。',
        library,
      });
    }
    case 4:
      assert.equal(JSON.parse(last.content).skill, 'defence-brief');
      return '技能已保存，可以在案件中使用。';
    case 5:
      assert(
        contents.includes('defence-brief') && contents.includes('用户要求使用答辩状模板时调用'),
      );
      return tool('!skill', { name: 'defence-brief' });
    case 6:
      assert(contents.includes('核实案由。核对末段。') && contents.includes(library));
      return tool('case_context', {});
    case 7:
      assert(last.content.includes('借款合同纠纷'));
      return tool('template_library', { library });
    case 8:
      assert(last.content.includes(key));
      return tool('template_library', { library });
    case 9:
      assert(last.content.includes(key));
      return tool('read_template', { library, key });
    case 10: {
      const result = JSON.parse(last.content);
      assert(result.text.includes('末段保留✓'));
      return tool('draft_document', {
        reference: result.reference,
        name: '民事答辩状.docx',
        changes: [
          { before: '{{案由}}', after: '借款合同纠纷' },
          { before: '{{意见}}', after: '请依法核对借款本金及还款凭证。' },
        ],
      });
    }
    case 11:
      material = JSON.parse(last.content).material;
      assert(material);
      return '已生成本案答辩状。';
    case 12:
      assert(contents.includes('已生成本案答辩状。'));
      return '已恢复本轮记录。';
    case 13:
      return tool('!todo_write', {
        todos: [
          { content: '核对底本', status: 'completed' },
          { content: '复核文件范围', status: 'in_progress' },
        ],
      });
    case 14:
      return tool('!glob', { pattern: '*.docx' });
    case 15:
      assert(!last.content.includes('No files found'));
      return '已按你的选择停止查询。';
    case 16:
      return tool('case_context', {});
    case 17:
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
  const id = 'af46b9c9-2e64-45b8-b8ea-023798e70191';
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
  const button = (name) => chat.getByRole('button', { name, exact: true });
  const shot = (name) => page.screenshot({ path: join(root, name + '.png') });
  const send = async (text) => {
    const input = chat.getByLabel('向案件助手提问');
    await input.fill(text);
    await input.press('Enter');
  };
  const idle = () => expect(button('新会话')).toBeEnabled({ timeout: 18000 });
  await send('检索我指定的目录，建立真实模板库并创建可调用底本的技能。');
  const option = chat.getByRole('radio', { name: '按文种' });
  await option.waitFor({ timeout: 240000 });
  await shot('question');
  await option.click();
  if (await button('提交').isVisible()) await button('提交').click();
  await button('开始查找').click();
  const disclosure = chat.locator('.dsh-decision > small');
  await expect(disclosure.last()).toContainText('333 份候选 · 已合并 327 份重复文件', {
    timeout: 45000,
  });
  await expect(disclosure.first()).toContainText('向 fixture-law 提供勾选的名称');
  await expect(chat.locator('.dsh-files')).not.toContainText('禁止纳入');
  await expect(chat.locator('.dsh-files input:checked')).toHaveCount(0);
  async function checkDisclosure() {
    for (const note of [disclosure.first(), disclosure.last()]) {
      await expect(note).toBeInViewport({ ratio: 0.99 });
      assert(
        await note.evaluate(
          (el) => el.clientHeight >= el.scrollHeight - 1 && el.clientHeight >= 12,
        ),
        'template disclosure clipped',
      );
    }
    await expect(button('取消')).toBeInViewport({ ratio: 0.99 });
  }
  for (const size of [
    { width: 1200, height: 780 },
    { width: 1024, height: 600 },
  ]) {
    await page.setViewportSize(size);
    await checkDisclosure();
    const list = chat.locator('.dsh-files');
    assert(await list.evaluate((el) => el.scrollHeight > el.clientHeight && el.clientHeight >= 64));
    await list.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    await checkDisclosure();
    await list.evaluate((el) => {
      el.scrollTop = 0;
    });
    await shot('templates-' + size.width);
  }
  await chat.getByLabel('筛选候选模板').fill('.docx');
  await chat
    .locator('.dsh-files label')
    .filter({ hasText: /docx/ })
    .locator('input')
    .first()
    .check();
  await shot('selection');
  await chat.locator('.dsh-file').filter({ hasText: /docx/ }).getByText('预览').first().click();
  await expect(chat.locator('.dsh-preview')).toContainText('末段保留✓');
  await button('返回选择文件').click();
  await checkDisclosure();
  await page.setViewportSize({ width: 1440, height: 960 });
  await button('保存 1 份并继续').click();
  await button('保存技能').waitFor();
  await shot('skill');
  await button('保存技能').click();
  await expect(chat).toContainText('可以在案件中使用', { timeout: 15000 });
  await idle();
  await button('技能').click();
  await expect(chat.locator('.dsh-panel')).toContainText('defence-brief');
  await button('收起').click();
  await button('关闭案件助手').click();
  await page.getByRole('button', { name: '案件', exact: true }).first().click();
  await page.getByText('示例 · 借款合同纠纷', { exact: true }).first().click();
  await page.getByRole('tab', { name: '案件助手', exact: true }).click();
  await send('请使用答辩状模板，为我当前案件写答辩状');
  await button('提供正文并继续').click();
  await button('提供名称').click();
  await button('提供正文并继续').click();
  await expect(chat.locator('.dsh-decision')).toContainText('请依法核对借款本金');
  await shot('draft');
  await button('另存为本案材料').click();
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
  await button('新会话').click();
  await button('历史会话').click();
  await chat
    .locator('.dsh-panel')
    .getByRole('button', { name: /答辩状模板/ })
    .click();
  await expect(chat).toContainText('已生成本案答辩状');
  await send('刚才的内容保存了吗？');
  await expect(chat).toContainText('已恢复本轮记录', { timeout: 26000 });
  await idle();
  await send('先列计划，再请求我允许查看本机文书文件名');
  await expect(chat.locator('.dsh-plan')).toContainText('复核文件范围');
  await expect(chat.locator('.dsh-decision')).toContainText('*.docx');
  await button('取消').click();
  await expect(chat).toContainText('已按你的选择停止查询');
  await idle();
  await send('请读取案件摘要');
  await button('不提供').click();
  await expect(chat).toContainText('未提供案情。');
  assert.equal(round, 18);
  console.log(
    'PASS: official SDK question, MCP, selection, real skill, cross-case retrieval, case-bound Word bytes and session resume.',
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
