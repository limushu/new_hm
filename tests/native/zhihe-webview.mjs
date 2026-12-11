// Exercise the actual web driver and the app UI in an isolated WebView2 process.
// The chat page below is generated locally. No credentials, external requests or production chats.
import assert from 'node:assert/strict';
import { chromium, expect } from '@playwright/test';
import { join, toNamespacedPath, basename } from 'node:path';
import { readFileSync, realpathSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';

async function localSite(root) {
  assert(basename(root).startsWith('model-chat-smoke-'));
  let hash = 0xcbf29ce484222325n;
  for (const b of Buffer.from(toNamespacedPath(realpathSync(root)).toLowerCase()))
    hash = BigInt.asUintN(64, (hash ^ BigInt(b)) * 0x100000001b3n);
  const id = 'com.limushu.hm.portable.p' + hash.toString(16).padStart(16, '0');
  const portFile = join(
    process.env.LOCALAPPDATA,
    id,
    'zhihe-webview',
    'EBWebView',
    'DevToolsActivePort',
  );
  for (let i = 0; i < 80; i++) {
    try {
      const port = Number(readFileSync(portFile, 'utf8').split(/\r?\n/)[0]);
      const windows = await fetch('http://127.0.0.1:' + port + '/json/list').then((r) => r.json());
      if (windows.some((w) => w.type === 'page')) {
        const meta = await fetch('http://127.0.0.1:' + port + '/json/version').then((r) =>
          r.json(),
        );
        const browser = await chromium.connectOverCDP(meta.webSocketDebuggerUrl);
        const view = browser
          .contexts()
          .flatMap((c) => c.pages())
          .at(0);
        if (view) return { browser, view };
        await browser.close();
      }
    } catch {}
    await delay(200);
  }
  throw Error('Test WebView was not available on its isolated debugging port');
}

export async function verifyWebReply(page, dialog, root) {
  await dialog.getByRole('button', { name: /连接 · / }).click();
  await dialog.getByRole('button', { name: '切换模型与服务' }).click();
  await page.getByRole('combobox', { name: '研究服务', exact: true }).click();
  await page.getByRole('option', { name: '智合 · 主站普通对话', exact: true }).click();
  const chat = dialog.getByRole('region', { name: '智合普通对话' });
  await chat.getByRole('button', { name: '打开智合官方登录页' }).click();
  const { browser, view } = await localSite(root);
  try {
    const home = 'https://www.zhiexa.com/agents/home';
    await view.route('**/*', (route) =>
      route.request().url() === home
        ? route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: '<div class="user-info"><span class="sidebar-user-thumb">虚构用户</span></div><main class="home-page"><textarea class="main-input-area-input-textarea"></textarea><div class="file-select-dropdown"><input type="file" multiple accept=".md,.txt"></div><div class="file-input-area"></div><div class="send-btn-wrap"><button class="send-btn is-ready">发送</button></div></main>',
          })
        : route.abort(),
    );
    await view.goto(home);
    await view.evaluate(() => {
      const turns = [];
      let sent = 0;
      let verified = '';
      document.querySelector('input[type=file]').addEventListener('change', async (e) => {
        const file = e.target.files[0];
        const content = await file.text();
        verified = content.endsWith('文件末尾验收代号-山茶七一') ? '山茶七一' : '附件字节不完整';
        const entry = document.createElement('div');
        entry.className = 'single-file-item';
        const name = document.createElement('span');
        name.className = 'single-file-name--preview';
        name.textContent = file.name;
        entry.append(name);
        setTimeout(() => document.querySelector('.file-input-area').append(entry), 350);
      });
      function send() {
        const question = document.querySelector('textarea').value;
        sent++;
        document.documentElement.dataset.clicks = String(sent);
        history.replaceState(null, '', '/agents/agent?conversation=synthetic');
        turns.push({ question, answer: sent === 1 ? verified || '没有文件' : '青竹' });
        document.body.replaceChildren();
        const rows = document.createElement('main');
        rows.className = 'message-list__inner';
        const composer = document.createElement('div');
        composer.className = 'chat-input';
        composer.innerHTML =
          '<label class="chat-input__textarea"><textarea disabled></textarea></label><div class="tools-submit"><button class="stop-btn">停止生成</button></div>';
        for (const [i, turn] of turns.entries()) {
          const row = document.createElement('section');
          row.className = 'message-list__round';
          row.dataset.roundId = 'round-' + i;
          row.innerHTML =
            '<div class="user-message__bubble"></div><div class="assistant-message"><div class="assistant-message__text"></div></div>';
          row.querySelector('.user-message__bubble').textContent = turn.question;
          row.querySelector('.assistant-message__text').textContent =
            i === turns.length - 1 ? '一段未完成的文字' : turn.answer;
          rows.append(row);
        }
        document.body.append(rows, composer);
        const active = turns.at(-1);
        setTimeout(() => {
          rows.lastElementChild.querySelector('.assistant-message__text').textContent =
            active.answer;
          composer.querySelector('textarea').disabled = false;
          composer.querySelector('.tools-submit').innerHTML =
            '<button class="send-btn is-ready">发送</button>';
          composer.querySelector('button').addEventListener('click', send);
        }, 1100);
      }
      document.querySelector('button').addEventListener('click', send);
    });
    await chat.getByLabel('普通对话问题').fill('@本机摘录');
    await chat.getByRole('option', { name: /本机摘录/ }).click();
    await chat.getByLabel('普通对话问题').fill('请读附件末尾的验收代号');

    await chat.getByRole('button', { name: '发送给智合' }).click();
    await expect(chat.locator('.ca-answer')).toHaveText('山茶七一', { timeout: 25000 });
    await chat.getByLabel('继续追问').fill('是哪两个字？');
    await chat.getByRole('button', { name: '发送给智合' }).click();
    await expect.poll(() => view.locator('html').getAttribute('data-clicks')).toBe('2');
    await chat.getByRole('button', { name: '停止接收' }).click();
    await expect(chat.getByRole('button', { name: '取回上次答复' })).toBeVisible();
    await chat.getByRole('button', { name: '取回上次答复' }).click();
    await expect(chat.locator('.ca-answer').last()).toHaveText('青竹', { timeout: 25000 });
    assert.equal(await view.locator('html').getAttribute('data-clicks'), '2');
    await expect(chat.locator('.research-turn')).toHaveCount(2);
  } finally {
    await browser.close();
  }
}
