// Windows packaged application + actual WebView IPC + loopback SSE. No external account or browser.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createServer as listenSocket } from 'node:net';
import { mkdtempSync, mkdirSync, writeFileSync, copyFileSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { chromium, expect } from '@playwright/test';
import { verifyWebReply } from './zhihe-webview.mjs';
if (process.platform !== 'win32') throw Error('Windows test required');
const root = mkdtempSync(resolve('target/model-chat-smoke-')),
  exe = join(root, '案笺.exe');
copyFileSync(resolve(process.argv[2] ?? 'target/debug/hm-app.exe'), exe);
writeFileSync(join(root, '.portable'), 'isolated smoke workspace');
mkdirSync(join(root, 'branding'));
copyFileSync(resolve('src-tauri/icons/icon.ico'), join(root, 'branding/hm-mark.ico'));
const prompts = [];
const loopback = createServer(async (req, res) => {
  if (req.method !== 'POST' || req.url !== '/v1/chat/completions') {
    res.writeHead(404).end();
    return;
  }
  try {
    let body = '';
    for await (const chunk of req) body += chunk;
    const payload = JSON.parse(body);
    prompts.push(payload.messages);
    const answer = prompts.length === 1 ? '收到青竹' : '青竹';
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end(
      'data: ' +
        JSON.stringify({ choices: [{ delta: { content: answer } }] }) +
        '\n\ndata: [DONE]\n\n',
    );
  } catch {
    res.writeHead(400).end();
  }
});
const bind = async (server) => {
  await new Promise((ok, no) => {
    server.once('error', no);
    server.listen(0, '127.0.0.1', ok);
  });
  return server.address().port;
};
const port = await bind(loopback);
const blocker = listenSocket((socket) => socket.destroy());
const blockPort = await bind(blocker);
let pid, browser, page;
function invoke(name, args = {}) {
  return page.evaluate(([n, a]) => window.__TAURI_INTERNALS__.invoke(n, a), [name, args]);
}
try {
  const started = spawnSync(
    'pwsh',
    [
      '-NoProfile',
      '-NonInteractive',
      '-File',
      resolve('tests/native/start-hidden.ps1'),
      '-Executable',
      exe,
      '-TaskDirectory',
      root,
    ],
    {
      windowsHide: true,
      encoding: 'utf8',
      env: {
        ...process.env,
        WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:
          '--remote-debugging-port=0 --remote-debugging-address=127.0.0.1' +
          ' --proxy-server=http://127.0.0.1:' +
          blockPort +
          ' --disable-quic',
      },
    },
  );
  if (started.status !== 0) throw Error(started.stderr);
  pid = Number(started.stdout.trim());
  assert(pid > 0);
  for (let i = 0; i < 100; i++) {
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
    } catch {
      await new Promise((ok) => setTimeout(ok, 200));
    }
  }
  if (!browser) throw Error('Owned runtime debugging endpoint is not available');
  page = browser.contexts()[0].pages()[0];
  await page.waitForFunction(() => !!window.__TAURI_INTERNALS__);
  const loc = await invoke('storage_info');
  assert.equal(loc.portable, true);
  assert.equal(resolve(loc.dataDirectory).toLowerCase(), join(root, 'data').toLowerCase());
  const id = 'af46b9c9-2e64-45b8-b8ea-023798e70191';
  await invoke('seed_example', { id });
  const material = await invoke('create_text_document', {
    target: { caseId: id },
    name: '本机摘录.md',
    body: '青竹'.repeat(1600) + '文件末尾验收代号-山茶七一',
  });
  const excerpt = await invoke('model_material_excerpt', { caseId: id, id: material });
  assert.deepEqual(excerpt, { kind: 'text', text: '青竹'.repeat(1500), truncated: true });
  await assert.rejects(() =>
    invoke('model_material_excerpt', { caseId: 'other-case', id: material }),
  );
  const original = await invoke('model_original_file', { caseId: id, id: material });
  assert.equal(original.size, Buffer.byteLength('青竹'.repeat(1600) + '文件末尾验收代号-山茶七一'));
  await assert.rejects(() => invoke('model_original_file', { caseId: 'other-case', id: material }));
  const catalog = Object.fromEntries(await invoke('model_catalog'));
  assert.deepEqual(Object.keys(catalog).sort(), ['compatible', 'deepseek', 'openai', 'zhihe-main']);
  assert.equal(catalog['zhihe-main'].history, 'providerSession');
  assert.equal(catalog.compatible.history, 'messages');
  assert.equal((await invoke('model_status', { provider: 'zhihe-main' })).status, 'closed');
  await invoke('research_model_save', {
    provider: 'compatible',
    token: '',
    model: 'fixture-law',
    endpoint: 'http://127.0.0.1:' + port + '/v1/',
  });
  const profile = await invoke('model_status', { provider: 'compatible' });
  assert.equal(profile.status, 'ready');
  await page.reload();
  await page.getByRole('button', { name: '案件', exact: true }).first().waitFor();
  const welcome = page.getByRole('dialog', { name: '欢迎使用案笺', exact: true });
  await welcome.getByRole('button', { name: '开始使用', exact: true }).click();
  await expect(welcome).toHaveCount(0);
  // Launch a general chat from the calendar before entering a case.
  await page.keyboard.press('Control+Shift+J');
  const general = page.getByRole('dialog', { name: '案件助手', exact: true });
  await expect(general.getByRole('button', { name: '选择案件' })).toBeVisible();
  await expect(general.getByRole('button', { name: '引用本案信息' })).toHaveCount(0);
  await general.getByRole('button', { name: '关闭', exact: true }).click();
  // Access the real case through the installed app navigation.
  await page.getByRole('button', { name: '案件', exact: true }).first().click();
  await page.getByText('示例 · 借款合同纠纷', { exact: true }).first().click();
  await page
    .getByRole('region', { name: '案件详情' })
    .getByRole('button', { name: '案件助手', exact: true })
    .click();
  const dlg = page.getByRole('dialog', { name: '案件助手' });
  await dlg.getByRole('button', { name: /连接 · / }).click();
  await dlg.getByRole('button', { name: '切换模型与服务' }).click();
  await page.getByRole('combobox', { name: '研究服务', exact: true }).click();
  await page.getByRole('option', { name: /自定义模型服务/ }).click();
  const chat = dlg.getByRole('region', { name: '自定义模型服务普通对话' });
  await chat.getByLabel('普通对话问题').fill('请记住青竹');
  await chat.getByRole('button', { name: '发送给自定义模型服务' }).click();
  await expect(chat.locator('.ca-answer')).toHaveText('收到青竹', { timeout: 15000 });
  await chat.getByLabel('继续追问').fill('记住的是哪两个字？');
  await chat.getByRole('button', { name: '发送给自定义模型服务' }).click();
  await expect(chat.locator('.ca-answer').last()).toHaveText('青竹', { timeout: 15000 });
  assert.equal(prompts.length, 2);
  assert.deepEqual(
    prompts[1].map((m) => m.role),
    ['system', 'user', 'assistant', 'user'],
  );
  assert.equal(prompts[1][1].content, '请记住青竹');
  assert(!JSON.stringify(prompts).includes('借款合同'));
  await chat.getByRole('button', { name: '提取待办' }).last().click();
  await chat.getByLabel('待办事项').fill('本机虚构验收待办');
  assert(!(await invoke('load_workspace')).tasks.some((t) => t.title === '本机虚构验收待办'));
  await chat.getByRole('button', { name: '确认保存' }).click();
  await expect(chat.getByRole('button', { name: '已添加到本案待办' })).toBeDisabled();
  assert(
    (await invoke('load_workspace')).tasks.some(
      (t) => t.title === '本机虚构验收待办' && t.caseId === id,
    ),
  );
  console.log(
    'PASS: native registry, isolated model config, real IPC, 2-turn loopback SSE, confirmed task in SQLite.',
  );
  if (process.argv.includes('--website')) {
    await verifyWebReply(page, dlg, root);
    console.log(
      'PASS: WebView2 website round trip, no completion badge, stop and collect without sending again.',
    );
  }
} finally {
  blocker.close();
  if (page)
    try {
      await invoke('quit_app');
    } catch {}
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
  await new Promise((ok) => loopback.close(ok));
}
