// Exercise the actual web driver and the app UI in an isolated WebView2 process.
// The chat page below is generated locally. No credentials, external requests or production chats.
import assert from 'node:assert/strict';
import { chromium, expect } from '@playwright/test';
import { join, toNamespacedPath, basename } from 'node:path';
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { buildContract } from './long-word-review.mjs';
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
        // Keep WebView2 in charge of native downloads in its persistent profile.
        const browser = await chromium.connectOverCDP(meta.webSocketDebuggerUrl, {
          noDefaults: true,
        });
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

async function openFixtureHome(view, url) {
  // The real embedded window starts its first navigation before the fixture gets attached.
  // A concurrent completion can abort our first goto. Retry the local fixture only.
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await view.goto(url, { waitUntil: 'domcontentloaded' });
      await view.locator('.home-page').waitFor({ timeout: 4000 });
      return;
    } catch (error) {
      if (attempt === 2 || !String(error).includes('ERR_ABORTED')) throw error;
      await delay(250);
    }
  }
}
let submittedQuestions;
export async function verifyWebReply(page, dialog, root, unified = false) {
  if (unified) {
    await dialog.locator('[data-model-seat] button').first().click();
    await page.getByRole('menuitem').filter({ hasText: '智合 · 主站普通对话' }).click();
  } else {
    await dialog.getByRole('button', { name: /连接 · / }).click();
    await dialog.getByRole('button', { name: '服务选项' }).click();
    await page.getByRole('combobox', { name: '研究服务', exact: true }).click();
    await page.getByRole('option', { name: '智合 · 主站普通对话', exact: true }).click();
  }
  const chat = unified ? dialog : dialog.getByRole('region', { name: '智合普通对话' });
  await chat.getByRole('button', { name: unified ? '登录智合' : '打开智合官方登录页' }).click();
  const { browser, view } = await localSite(root);
  let deliverFile;
  const fileReady = new Promise((resolve) => {
    deliverFile = resolve;
  });
  try {
    const home = 'https://www.zhiexa.com/agents/home';
    const word = readFileSync(new URL('./fixtures/sample-report.docx', import.meta.url));
    const upload = buildContract().bytes;
    const uploadName = '原件上传验收.docx';
    await view.context().route('**/*', async (route) => {
      if (route.request().url() === 'https://www.zhiexa.com/agents/agent?cid=synthetic') {
        const body = await view.locator('body').innerHTML();
        await fileReady;
        return route.fulfill({
          contentType: 'text/html; charset=utf-8',
          body:
            body +
            `<script>
          const card = document.querySelector('.report-file-card');
          const download = document.createElement('button');
          download.textContent='下载';
          download.onclick=()=>{const link=document.createElement('a');link.download='虚构检索报告.docx';link.href=URL.createObjectURL(new Blob([Uint8Array.from(atob('${word.toString('base64')}'),ch=>ch.charCodeAt(0))]));link.click();};
          card.append(download);
          </script>`,
        });
      }
      if (route.request().url() === home)
        return route.fulfill({
          contentType: 'text/html; charset=utf-8',
          body: '<div class="user-info"><span class="sidebar-user-thumb">虚构用户</span></div><main class="home-page"><textarea class="main-input-area-input-textarea"></textarea><div class="file-select-dropdown"><input type="file" multiple accept=".docx"></div><div class="file-input-area"></div><div class="send-btn-wrap"><button class="send-btn is-ready">发送</button></div></main>',
        });
      return route.abort();
    });
    await openFixtureHome(view, home);
    // A harmless preference written by the fixture origin. The app never
    // receives the value. WebView2 alone must retain and later clear it.
    await view.evaluate(() => localStorage.setItem('anjian-fixture-theme', 'mint'));
    await view.evaluate(
      ({ base64, expectedHash }) => {
        const turns = [];
        let sent = 0;
        let verified = '';
        document.querySelector('input[type=file]').addEventListener('change', async (e) => {
          const file = e.target.files[0];
          const bytes = new Uint8Array(
            await crypto.subtle.digest('SHA-256', await file.arrayBuffer()),
          );
          const receivedHash = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
          verified = receivedHash === expectedHash ? '原件字节完整' : '附件字节不完整';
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
            if (i === 0) {
              const card = document.createElement('button');
              card.className = 'report-file-card is-docx is-ready can-preview';
              card.innerHTML =
                '<span class="report-file-card__title">虚构检索报告</span><small>今天</small>';
              card.onclick = () => {
                document.querySelector('.draft-doc-topbar')?.remove();
                const preview = document.createElement('div');
                preview.className = 'draft-doc-topbar';
                preview.innerHTML =
                  '<span class="draft-doc-topbar__title">虚构检索报告</span><button class="draft-doc-topbar__btn">下载</button>';
                preview.querySelector('button').onclick = () => {
                  const a = document.createElement('a');
                  a.href = URL.createObjectURL(
                    new Blob([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))], {
                      type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
                    }),
                  );
                  a.download = '虚构检索报告.docx';
                  a.click();
                };
                document.body.append(preview);
              };
              row.append(card);
            }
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
        document.querySelector('button').addEventListener('click', () => {
          const gate = document.createElement('div');
          gate.className = 'exp-quota-home-bubble';
          gate.innerHTML =
            '你今天的体验额度还没领取，领取后即可使用<button class="exp-quota-home-bubble__btn">领取并发送</button>';
          gate.querySelector('button').onclick = send;
          document.body.append(gate);
        });
      },
      {
        base64: word.toString('base64'),
        expectedHash: createHash('sha256').update(upload).digest('hex'),
      },
    );
    if (!unified) {
      const access = chat.getByRole('button', { name: '允许智能体查阅本案材料' });
      await expect(access).toHaveAttribute('aria-pressed', 'false');
    }
    if (unified) {
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await expect(chat.getByRole('button', { name: '主站对话', exact: true })).toBeVisible({
        timeout: 22000,
      });
    }
    const uploadPath = join(root, uploadName);
    writeFileSync(uploadPath, upload);
    const prompt = chat.getByLabel(unified ? '向案件助手提问' : '普通对话问题');
    const follow = unified ? prompt : chat.getByLabel('继续追问');
    const send = chat.getByRole('button', { name: unified ? '发送' : '发送给智合', exact: true });
    const answers = chat.locator(unified ? '.dsh-answer' : '.ca-answer');
    const previousAnswers = unified ? await answers.count() : 0;
    if (unified) assert.ok(previousAnswers > 0);
    const reportCard = unified
      ? chat
          .locator('.dsh-receipt')
          .filter({ hasText: '虚构检索报告.docx' })
          .getByRole('button', { name: '查看归档件' })
      : chat.getByRole('button', { name: /虚构检索报告.*已存入本案材料/ });
    const position = await (unified ? prompt : chat.locator('.ca-composer')).evaluate((el) => {
      const r = el.getBoundingClientRect();
      return {
        x: Math.round((r.left + 30) * devicePixelRatio),
        y: Math.round((r.top + 12) * devicePixelRatio),
      };
    });
    await page.evaluate(
      ({ position, path }) =>
        window.__TAURI_INTERNALS__.invoke('plugin:event|emit', {
          event: 'tauri://drag-drop',
          payload: { position, paths: [path] },
        }),
      { position, path: uploadPath },
    );
    if (unified) {
      await chat.getByRole('button', { name: '归入本案并引用' }).click();
      await expect(chat.getByTitle('预览 ' + uploadName)).toBeVisible();
    } else await expect(chat.getByRole('button', { name: '移除' + uploadName })).toBeVisible();
    await prompt.fill('请核对上传的 Word 原件');
    await send.click();
    await expect(answers.last()).toContainText('原件字节完整', { timeout: 25000 });
    if (!unified) await expect(chat.getByText('正在取回 · 可继续对话')).toBeVisible();
    await follow.fill('是哪两个字？');
    await send.click();
    await expect.poll(() => view.locator('html').getAttribute('data-clicks')).toBe('2');
    await chat.getByRole('button', { name: unified ? '停止任务' : '停止接收' }).click();
    await chat.getByRole('button', { name: unified ? '接收回复' : '继续接收' }).click();
    await expect(answers.last()).toContainText('青竹', { timeout: 25000 });
    assert.equal(await view.locator('html').getAttribute('data-clicks'), '2');
    submittedQuestions = await view.locator('.user-message__bubble').allTextContents();
    assert.equal(submittedQuestions.length, 2);
    assert.ok(submittedQuestions[0].includes('案笺（Anjian）'));
    assert.ok(submittedQuestions[0].endsWith('请核对上传的 Word 原件'));
    assert.ok(submittedQuestions[1].endsWith('是哪两个字？'));
    await expect(answers).toHaveCount(previousAnswers + 2);
    deliverFile();
    await expect(reportCard).toBeVisible({ timeout: 80000 });
    const invoke = (name, args = {}) =>
      page.evaluate(([n, a]) => window.__TAURI_INTERNALS__.invoke(n, a), [name, args]);
    const [session] = (await invoke('model_history_list')).filter(
      (s) => s.provider === 'zhihe-main',
    );
    const target = { caseId: session.caseId, id: session.id, turn: 0, name: '虚构检索报告.docx' };
    const filed = await invoke('archive_chat_document', target);
    const toolsResult = await invoke('case_assistant_tool', {
      caseId: session.caseId,
      tool: 'materialIndex',
    });
    assert.ok(toolsResult.text.includes(target.name));
    await assert.rejects(() =>
      invoke('case_assistant_tool', { caseId: crypto.randomUUID(), tool: 'materialIndex' }),
    );
    const [saved] = await invoke('model_history_open', { id: session.id });
    assert.equal(saved.fileIds[target.name], filed);
    assert.deepEqual(
      readFileSync(join(root, 'data', 'materials', session.caseId, filed, target.name)),
      word,
    );
    await reportCard.click();
    const panel = page.getByRole('dialog', { name: 'Word 文档 · 虚构检索报告.docx' });
    try {
      await expect(panel.getByRole('button', { name: '编辑', exact: true })).toBeEnabled({
        timeout: 30000,
      });
    } catch (error) {
      console.error(
        'Report editor state',
        await page.locator('.word-workspace').evaluateAll((nodes) =>
          nodes.map((el) => ({
            open: el.open,
            label: el.getAttribute('aria-label'),
            text: el.innerText.slice(0, 450),
          })),
        ),
        await page.locator('[role=alert]').allTextContents(),
      );
      throw error;
    }
    await panel.getByRole('button', { name: '编辑', exact: true }).click();
    const body = panel
      .locator('[contenteditable=true]')
      .filter({ hasText: 'Sample for local archive test.' })
      .first();
    await body.click();
    await page.keyboard.press('Control+End');
    await page.keyboard.insertText(' 已在案笺保存。');
    await panel.getByRole('button', { name: '保存', exact: true }).click();
    await expect(panel.getByRole('button', { name: '编辑', exact: true })).toBeEnabled();
    await panel.getByRole('button', { name: '关闭 Word 文档' }).click();
    await reportCard.click();
    await expect(panel.getByText(/已在案笺保存。/).first()).toBeAttached({ timeout: 15000 });
    await panel.getByRole('button', { name: '关闭 Word 文档' }).click();
    const afterEdit = await invoke('open_word_document', {
      source: { kind: 'caseMaterial', caseId: session.caseId, id: filed },
    });
    assert.notEqual(afterEdit.content, word.toString('base64'));
    await assert.rejects(() =>
      invoke('archive_chat_document', { ...target, name: '别轮的文件.docx' }),
    );
    await assert.rejects(() =>
      invoke('archive_chat_document', { ...target, caseId: crypto.randomUUID() }),
    );
    if (!unified) {
      await chat.getByRole('button', { name: '保存整段对话' }).click();
      await expect(chat.getByRole('button', { name: '对话已存入材料' })).toBeDisabled();
    }
    const snap = await invoke('archive_chat_transcript', {
      id: session.id,
      caseId: session.caseId,
    });
    const ws = await invoke('load_workspace');
    assert.equal(
      ws.materials.filter((m) => m.caseId === session.caseId && m.name === target.name).length,
      1,
    );
    const note = ws.materials.find((m) => m.id === snap);
    assert.match(
      readFileSync(join(root, 'data', 'materials', session.caseId, snap, note.name), 'utf8'),
      /原件字节完整/,
    );
    await follow.fill('未发送的虚构草稿');
    const details = page.getByRole('region', { name: '案件详情', exact: true });
    await details.getByRole('tab', { name: '脉络', exact: true }).click();
    await expect(dialog).not.toBeVisible();
    await details.getByRole('tab', { name: '案件助手', exact: true }).click();
    await expect(follow).toHaveValue('未发送的虚构草稿');
    await expect(answers).toHaveCount(previousAnswers + 2);
  } finally {
    deliverFile();
    await browser.close();
  }
}

export async function verifyWebsiteResume(dialog, root) {
  await dialog.getByRole('button', { name: '历史对话' }).click();
  await dialog.getByLabel('搜索历史对话').fill('请核对上传的 Word 原件');
  await dialog.getByRole('button', { name: /请核对上传的 Word 原件/ }).click();
  const chat = dialog.getByRole('region', { name: '智合普通对话' });
  await expect(chat.locator('.ca-answer')).toHaveCount(2);
  await expect(chat.getByRole('button', { name: /虚构检索报告.*已存入本案材料/ })).toBeVisible();
  const { browser, view: accountView } = await localSite(root);
  const context = accountView.context();
  const site = 'https://www.zhiexa.com',
    home = site + '/agents/home',
    original = site + '/agents/agent?cid=synthetic';
  const composer =
    '<div class="chat-input"><label class="chat-input__textarea"><textarea></textarea></label><div class="tools-submit"><button class="send-btn is-ready">发送</button></div></div>';
  const row = (id, q, a) =>
    '<section class="message-list__round" data-round-id="' +
    id +
    '"><span class="user-message__bubble">' +
    q +
    '</span><div class="assistant-message"><span class="assistant-message__text">' +
    a +
    '</span></div><span class="dialogue-round-toolbar__complete">完成</span></section>';
  let restored = 0;
  try {
    await context.route('**/*', async (route) => {
      if (route.request().url() === home)
        return route.fulfill({
          contentType: 'text/html; charset=utf-8',
          body: `<main class="home-page"><button class="login-btn">测试登录</button></main>
            <script>
              if (localStorage.getItem('anjian-fixture-theme') === 'mint') {
                document.querySelector('main').innerHTML =
                  '<div class="user-info"><span class="sidebar-user-thumb">虚构用户</span></div><textarea class="main-input-area-input-textarea"></textarea>';
              }
            </script>`,
        });
      if (route.request().url() !== original) return route.abort();
      restored++;
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body:
          '<main class="message-list__inner">' +
          row('history-0', submittedQuestions[0], '原件字节完整') +
          row('history-1', submittedQuestions[1], '青竹') +
          '</main>' +
          (restored === 1
            ? composer.replace(
                '<textarea></textarea>',
                '<textarea>保留的草稿</textarea><span class="single-file-item">另一份材料.docx</span>',
              )
            : composer.replace(
                '<textarea></textarea>',
                '<span class="composer-inline-input__chip">类案检索专家</span><textarea></textarea>',
              )) +
          '<script>document.querySelector("button").onclick=()=>{const editor=document.querySelector("textarea");const q=editor.value;editor.value="";const row=document.querySelector("section").cloneNode(true);row.dataset.roundId="r3";row.querySelector(".user-message__bubble").textContent=q;row.querySelector(".assistant-message__text").textContent="原网页话题已续接";document.querySelector("main").append(row);}</script>',
      });
    });
    await openFixtureHome(accountView, home);
    await expect(chat.getByRole('button', { name: '智合连接 · 已连接' })).toBeVisible({
      timeout: 12000,
    });
    await chat.getByLabel('继续追问').fill('早上好');
    await chat.getByRole('button', { name: '发送给智合' }).click();
    try {
      await expect(chat.locator('.ca-answer').last()).toHaveText('原网页话题已续接', {
        timeout: 30000,
      });
    } catch (error) {
      console.error('Resume fixture', {
        restored,
        pages: context.pages().map((page) => page.url()),
        notices: await dialog.locator('[role=alert]').allTextContents(),
      });
      throw error;
    }
    assert.equal(restored, 2);
    const view = context.pages().find((p) => p !== accountView && p.url() === original);
    assert.ok(view, 'expected a clean composer on the original remote conversation');
    await expect(accountView.locator('textarea')).toHaveValue('保留的草稿');
    await expect(accountView.locator('.single-file-item')).toHaveText('另一份材料.docx');
    await expect(accountView.locator('.user-message__bubble')).toHaveCount(2);
    await expect(view.locator('.user-message__bubble').last()).toHaveText(/(?:^|\n)早上好$/);
    await expect(view.locator('.composer-inline-input__chip')).toHaveText('类案检索专家');
    assert.equal(await view.locator('.user-message__bubble').count(), 3);
    await view.locator('.tools-submit button').evaluate((button) => {
      button.onclick = () => {
        const main = document.querySelector('main');
        const round = document.createElement('section');
        round.className = 'message-list__round';
        round.dataset.roundId = 'choice-4';
        round.innerHTML =
          '<span class="user-message__bubble"></span><section class="ask-user-panel"><h3 class="ask-user-panel__question">需要核对哪些材料？</h3><div role="listbox" aria-multiselectable="true"></div><div class="ask-user-panel__actions"><button>提交回答</button></div></section>';
        round.querySelector('span').textContent = document.querySelector('textarea').value;
        const labels = ['合同', '收据', '验收单'];
        const picked = new Set([1]);
        const list = round.querySelector('[role=listbox]');
        const render = () =>
          list.replaceChildren(
            ...labels.map((label, i) => {
              const option = document.createElement('button');
              option.setAttribute('role', 'option');
              option.setAttribute('aria-selected', String(picked.has(i)));
              option.textContent = label;
              option.onclick = () =>
                setTimeout(() => {
                  if (picked.has(i)) picked.delete(i);
                  else picked.add(i);
                  main.dataset.toggles = String(Number(main.dataset.toggles || '0') + 1);
                  render();
                }, 230);
              return option;
            }),
          );
        render();
        round.querySelector('.ask-user-panel__actions button').onclick = () => {
          main.dataset.decisions = String(Number(main.dataset.decisions || '0') + 1);
          const names = labels.filter((_, i) => picked.has(i)).join('和');
          round.querySelector('section').remove();
          round.insertAdjacentHTML(
            'beforeend',
            '<span class="ask-user-panel__summary">已完成提交</span>',
          );
          round.insertAdjacentHTML(
            'afterend',
            '<section class="message-list__round" data-round-id="form-receipt"><div class="user-message__bubble">针对你的提问，我的选择是：【范围】' +
              names +
              '</div><div class="expert-process"><span class="assistant-message__text">已核对' +
              names +
              '</span></div><span class="dialogue-round-toolbar__complete">完成</span><button class="follow-up-chips__item">核对时间线</button></section>',
          );
        };
        main.append(round);
        document.querySelector('textarea').value = '';
      };
    });
    await chat.getByLabel('继续追问').fill('请我选择');
    await chat.getByRole('button', { name: '发送给智合' }).click();
    await chat.getByRole('checkbox', { name: '合同', exact: true }).check({ timeout: 30000 });
    await chat.getByRole('checkbox', { name: '验收单', exact: true }).check();
    assert.equal(await view.locator('main').getAttribute('data-decisions'), null);
    await chat.getByRole('button', { name: '提交选择' }).click();
    await expect(chat.locator('.ca-answer').last()).toHaveText('已核对合同和验收单');
    await expect(chat.getByRole('button', { name: '核对时间线', exact: true })).toBeVisible();
    assert.equal(await view.locator('main').getAttribute('data-decisions'), '1');
    assert.equal(await view.locator('main').getAttribute('data-toggles'), '3');
    assert.equal(await view.locator('.user-message__bubble').count(), 5);
    // This local page behaves as a tool-requesting model on the same conversation.
    await view.locator('.tools-submit button').evaluate((button) => {
      button.onclick = () => {
        const main = document.querySelector('main');
        const input = document.querySelector('textarea');
        const question = input.value;
        input.value = '';
        const source = main.querySelector('.message-list__round');
        const round = source.cloneNode(true);
        round.dataset.roundId = 'web-step-' + main.querySelectorAll('.message-list__round').length;
        round.querySelector('.user-message__bubble').textContent = question;
        let answer;
        if (question.includes('文件末尾验收代号-山茶七一')) answer = '核对原文，代号为山茶七一。';
        else if (question.includes('M1  本机摘录.md'))
          answer = '{"tool":"read","material":"M1","offset":2400}';
        else answer = '{"tool":"materials","query":"本机摘录"}';
        round.querySelector('.assistant-message__text').textContent = answer;
        main.append(round);
      };
    });
    const permission = chat.getByRole('button', { name: '允许智能体查阅本案材料' });
    await expect(permission).toHaveAttribute('aria-pressed', 'false');
    await permission.click();
    const permissions = dialog.page().getByRole('dialog', { name: '工具权限' });
    await permissions.getByRole('button', { name: '仅允许下一次提问' }).click();
    await expect(permission).toHaveAttribute('aria-pressed', 'true');
    await chat.getByLabel('继续追问').fill('请在案卷中核对验收代号');
    await chat.getByRole('button', { name: '发送给智合' }).click();
    await expect(chat.locator('.ca-answer').last()).toHaveText('核对原文，代号为山茶七一。', {
      timeout: 45000,
    });
    await chat.locator('.ca-agent-steps').last().locator('summary').click();
    await expect(
      chat
        .locator('.ca-agent-steps')
        .last()
        .getByRole('button', { name: /本机摘录.md/ }),
    ).toBeVisible();
    await expect(permission).toHaveAttribute('aria-pressed', 'false');
    assert.equal(await view.locator('.user-message__bubble').count(), 8);
    // A site-side expiry must immediately overrule the remembered profile.
    await accountView.evaluate(() => {
      const button = document.createElement('button');
      button.className = 'login-btn';
      button.textContent = '测试登录';
      document.body.append(button);
    });
    await chat.getByRole('button', { name: '智合连接 · 等待登录' }).click({ timeout: 12000 });
    await chat.getByRole('button', { name: '退出并清除本机登录' }).click();
    await expect(chat.getByRole('button', { name: '智合连接 · 未连接' })).toBeVisible({
      timeout: 30000,
    });
    console.log(
      'PASS: a draft and attachment survived in the original view. On the same remote thread a clean view delivered one follow-up, form answers and local case tool results.',
    );
  } finally {
    await browser.close();
  }
  await chat.getByRole('button', { name: '打开智合官方登录页' }).click();
  const fresh = await localSite(root);
  try {
    await fresh.view.route('**/*', (route) =>
      route.request().url() === home
        ? route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: '<div class="home-page"><button class="login-btn">测试登录</button></div>',
          })
        : route.abort(),
    );
    await openFixtureHome(fresh.view, home);
    assert.equal(
      await fresh.view.evaluate(() => localStorage.getItem('anjian-fixture-theme')),
      null,
    );
    await expect(chat.getByRole('button', { name: '智合连接 · 等待登录' })).toBeVisible({
      timeout: 12000,
    });
    console.log(
      'PASS: a dedicated WebView2 profile resumed without a login click, honored expiry and cleared site data on explicit logout.',
    );
  } finally {
    await fresh.browser.close();
  }
}

export async function verifyDelegatedResearch(page, panel, root, originalName, source, invoke) {
  const { browser, view } = await localSite(root);
  try {
    const home = 'https://www.zhiexa.com/agents/home';
    const query = '仅查询签收凭证的证据标准。';
    const sent = [];
    const context = view.context();
    await context.exposeBinding('receiveResearchBrief', (_, text) => sent.push(text));
    await context.route('**/*', (route) => {
      if (route.request().url() !== home) return route.abort();
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<main class="home-page"><div class="user-info"><span class="sidebar-user-thumb">验收专家</span></div>
          <textarea class="main-input-area-input-textarea"></textarea><div class="send-btn-wrap"><button class="send-btn is-ready">发送</button></div></main>
          <script>document.querySelector('button').onclick = () => {
            const question = document.querySelector('textarea').value;
            window.receiveResearchBrief(question);
            history.replaceState(null, '', '/agents/agent?cid=delegated');
            document.body.innerHTML = '<main class="message-list__inner"><section class="message-list__round" data-round-id="delegated-one"><span class="user-message__bubble"></span><div class="assistant-message"><span class="assistant-message__text">专家验收结果 Q7</span></div><span class="dialogue-round-toolbar__complete">完成</span></section></main><div class="chat-input"><label class="chat-input__textarea"><textarea></textarea></label><div class="tools-submit"><button class="send-btn is-ready">发送</button></div></div>';
            document.querySelector('.user-message__bubble').textContent = question;
          };</script>`,
      });
    });
    await openFixtureHome(view, home);
    await expect(panel.getByRole('button', { name: '智合连接 · 已连接' })).toBeVisible({
      timeout: 15000,
    });
    await panel.getByRole('button', { name: /连接 · / }).click();
    await panel.getByRole('button', { name: '自定义模型服务', exact: true }).click();
    const chat = panel.getByRole('region', { name: '自定义模型服务普通对话' });
    const input = chat.getByRole('textbox', { name: /^(普通对话问题|继续追问)$/ });
    await input.fill('@' + originalName);
    await chat.getByRole('option', { name: new RegExp(originalName) }).click();
    await chat.getByRole('button', { name: '批注原件：' + originalName }).click();
    await chat.getByRole('checkbox', { name: '先检索类案' }).check();
    await input.fill('跨服务核阅验收：请研究签收凭证，然后在选定原件上批注。');
    const before = await invoke('open_word_document', { source });
    await chat.getByRole('button', { name: '发送给自定义模型服务' }).click();
    const proposal = chat.getByRole('region', { name: '原件批注建议' }).last();
    await expect(proposal.getByText('主模型依据 Q7 建议核对签收凭证。')).toBeVisible({
      timeout: 45000,
    });
    assert.deepEqual(sent, [query]);
    assert.equal((await invoke('open_word_document', { source })).digest, before.digest);
    await proposal.getByRole('checkbox', { name: '采纳第 1 条批注' }).check();
    await proposal.getByRole('button', { name: '写入所选批注（1）' }).click();
    await expect(proposal.getByRole('button', { name: '已写入 · 打开原件' })).toBeVisible();
    const after = await invoke('open_word_document', { source });
    assert.equal(after.comments.length, before.comments.length + 1);
    assert.ok(after.comments.some((c) => c.text === '主模型依据 Q7 建议核对签收凭证。'));
    console.log(
      'PASS: primary model planned and reviewed one isolated expert task; the original acquired a real Word comment only after user approval.',
    );
    await openFixtureHome(view, home);
    const tasks = (action, fields = {}) =>
      invoke('automation_tasks', { request: { action, ...fields } });
    assert.ok((await tasks('providers')).includes('zhihe-main'));
    assert.ok(!(await tasks('digestProviders')).includes('zhihe-main'));
    await page.locator('.sidebar nav').getByRole('button', { name: '自动化任务' }).click();
    const workspace = page.getByRole('region', { name: '自动化任务', exact: true });
    await workspace.getByRole('button', { name: '新建', exact: true }).click();
    const editor = workspace.getByRole('complementary', { name: '新建自动化任务' });
    const taskName = '主站定时核验';
    const prompt = '请说明费用核销的入口。';
    await editor.getByLabel('任务名称').fill(taskName);
    await editor.getByLabel('任务内容').fill(prompt);
    await editor.getByRole('combobox', { name: '模型供应商' }).click();
    await editor.getByRole('option', { name: '智合', exact: true }).click();
    await expect(editor.getByRole('combobox', { name: '具体模型' })).toContainText('主站自动选择');
    const time = new Date(Date.now() + 20000);
    await editor.getByRole('combobox', { name: '时区', exact: true }).click();
    await editor.locator('[role="option"][data-value="+00:00"]').click();
    await editor.getByLabel('日期', { exact: true }).fill(time.toISOString().slice(0, 10));
    await editor.getByLabel('时间', { exact: true }).fill(time.toISOString().slice(11, 19));
    await editor.getByRole('button', { name: '创建', exact: true }).click();
    const details = workspace.getByRole('complementary', { name: '任务详情' });
    await expect(details.getByRole('heading', { name: taskName })).toBeVisible();
    const task = (await tasks('list')).find((t) => t.spec.name === taskName);
    assert.equal(task.spec.provider, 'zhihe-main');
    await expect
      .poll(async () => (await tasks('runs', { id: task.id }))[0]?.state, { timeout: 55000 })
      .toBe('complete');
    assert.equal((await tasks('list')).find((t) => t.id === task.id).state, 'ended');
    const [run] = await tasks('runs', { id: task.id });
    const [turn] = await invoke('model_history_open', { id: run.session });
    assert.equal(turn.question, prompt);
    assert.equal(turn.answer, '专家验收结果 Q7');
    assert.equal(sent.length, 2);
    assert.ok(sent[1].includes('案件 → 费用') && sent[1].endsWith(prompt));
    console.log(
      'PASS: the custom task used the managed website route once, received the product directory and preserved the plain prompt in history.',
    );
  } finally {
    await browser.close();
  }
}
