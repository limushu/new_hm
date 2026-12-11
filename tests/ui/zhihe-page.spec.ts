import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
const bridge = readFileSync('src-tauri/src/subsystems/model_chat/official/page.js', 'utf8');
const origin = 'https://www.zhiexa.com';
const t1 = { cid: null, round: null, count: 0, question: '记住青竹' };
const t2 = { cid: 'test-cid', round: 'r1', count: 1, question: '哪两个字？' };
async function inspect(page: Page, op: string, target: unknown = null, file: string | null = null) {
  return page.evaluate('(' + bridge + ')(...' + JSON.stringify([op, target, [], null, file]) + ')');
}
const signed = '<div class="user-info"><span class="sidebar-user-thumb">账户</span></div>';
const home =
  '<main class="home-page"><label class="main-input-area-input-textarea"><textarea></textarea></label><div class="send-btn-wrap"><button class="send-btn is-ready">发送</button></div></main>';
const chat =
  '<div class="chat-input"><label class="chat-input__textarea"><textarea></textarea></label><div class="tools-submit"><button class="send-btn is-ready">发送</button></div></div>';
test('取回旧报告只操作原轮次的文件卡，并核对右栏的预览标题', async ({ page }) => {
  const card = (name: string) =>
    '<button class="report-file-card is-docx is-ready"><span class="report-file-card__title">' +
    name +
    '</span></button>';
  const html =
    signed +
    '<main class="message-list__inner">' +
    row('r1', t1.question, '《第一份.docx》', true) +
    card('第一份') +
    row('r2', t2.question, '交付另一份', true) +
    card('第二份') +
    '</main>' +
    chat +
    '<div class="draft-doc-topbar"><span class="draft-doc-topbar__title">第二份</span><button>下载</button></div>';
  await page.route('**/*', (r) =>
    r.fulfill({ contentType: 'text/html; charset=utf-8', body: html }),
  );
  await page.goto(origin + '/agents/agent?cid=test-cid');
  const first = { ...t1, cid: 'test-cid' };
  expect((await inspect(page, 'reply', t2)).documents).toEqual(['第二份.docx']);
  expect((await inspect(page, 'openDocument', first, '第二份.docx')).state).toBe('missing');
  expect((await inspect(page, 'openDocument', first, '第一份.docx')).state).toBe('opened');
  expect((await inspect(page, 'downloadDocument', first, '第一份.docx')).state).toBe('waiting');
  await page.locator('.draft-doc-topbar__title').evaluate((e) => {
    e.textContent = '第一份';
  });
  await page
    .locator('.draft-doc-topbar button')
    .evaluate((e) => e.addEventListener('click', () => e.setAttribute('data-clicked', 'yes')));
  expect((await inspect(page, 'downloadDocument', first, '第一份.docx')).state).toBe('downloading');
  await expect(page.locator('.draft-doc-topbar button')).toHaveAttribute('data-clicked', 'yes');
});
const row = (id: string, question: string, answer: string, end: boolean) =>
  '<section class="message-list__round" data-round-id="' +
  id +
  '"><div class="user-message__bubble">' +
  question +
  '</div><div class="assistant-message"><div class="assistant-message__text">' +
  answer +
  '</div></div>' +
  (end ? '<div class="dialogue-round-toolbar__complete">完成</div>' : '') +
  '</section>';
test('官方页面适配在同一会话进行两轮，只取当前轮已完成的答复', async ({ page }) => {
  // Intercept the entire official origin before navigation. No network or real account is used.
  await page.route('**/*', (route) =>
    route.fulfill({ contentType: 'text/html; charset=utf-8', body: signed + home }),
  );
  await page.goto(origin + '/agents/home');
  expect((await inspect(page, 'status')).state).toBe('ready');
  await page
    .locator('button')
    .evaluate((b) => b.addEventListener('click', () => b.setAttribute('data-clicked', 'yes')));
  for (const [op, state] of [
    ['home', 'home'],
    ['fill', 'filled'],
    ['canSend', 'armed'],
    ['send', 'sent'],
  ])
    expect((await inspect(page, op, t1)).state).toBe(state);
  await expect(page.locator('textarea')).toHaveValue('记住青竹');
  await expect(page.locator('button')).toHaveAttribute('data-clicked', 'yes');
  await page.evaluate(() => history.pushState(null, '', '/agents/agent?cid=test-cid'));
  const first = row('r1', t1.question, '收到', true);
  const screen = (rounds: string) =>
    signed + '<article class="message-list__inner">' + rounds + '</article>' + chat;
  await page.setContent(screen(first));
  expect(await inspect(page, 'reply', t1)).toMatchObject({
    state: 'done',
    cid: 'test-cid',
    round: 'r1',
    count: 1,
    answer: '收到',
  });
  expect((await inspect(page, 'fill', { ...t2, cid: 'unrelated' })).state).toBe('changed');
  expect((await inspect(page, 'fill', t2)).state).toBe('filled');
  expect((await inspect(page, 'send', t2)).state).toBe('sent');
  expect((await inspect(page, 'reply', t2)).state).toBe('waiting');
  await page.setContent(screen(first + row('r2', t2.question, '青', false)));
  await page.locator('.chat-input .tools-submit').evaluate((box) => {
    box.innerHTML = '<button class="stop-btn" title="停止生成">停止</button>';
  });
  expect((await inspect(page, 'reply', t2)).state).toBe('waiting');
  await page.setContent(screen(first + row('r2', t2.question, '青竹', true)));
  expect(await inspect(page, 'reply', t2)).toMatchObject({
    state: 'done',
    answer: '青竹',
    round: 'r2',
    count: 2,
  });
  expect((await inspect(page, 'reply', { ...t2, question: '不相干的问题' })).state).toBe('changed');
  await page
    .locator('.message-list__round')
    .last()
    .evaluate((e) =>
      e.insertAdjacentHTML('beforeend', '<div class="message-list__quota-block">继续须确认</div>'),
    );
  expect((await inspect(page, 'reply', t2)).state).toBe('blocked');
  await page.setContent('<button class="login-btn">登录/注册</button>' + home);
  expect((await inspect(page, 'fill', t1)).state).toBe('login');
  await expect(page.locator('textarea')).toBeEmpty();
  await page.setContent(signed + home);
  await page.evaluate(() => history.replaceState(null, '', '/agents/home'));
  await page
    .locator('.home-page')
    .evaluate((el) =>
      el.insertAdjacentHTML(
        'afterbegin',
        '<div class="file-input-area"><div class="file-list-container">已选附件</div></div>',
      ),
    );
  expect((await inspect(page, 'fill', t1)).state).toBe('dirty');
  await expect(page.locator('textarea')).toBeEmpty();
});
test('已完成的普通文字在折叠侧栏、缺少完成横幅以及重新载入的话题中仍可取回', async ({ page }) => {
  await page.route('**/*', (route) => route.fulfill({ contentType: 'text/html', body: '' }));
  await page.goto(origin + '/agents/agent?conversation=test-cid');
  const previous = row('history-1', t1.question, '已经收到', true);
  const answerOnly =
    '<section class="message-list__round" data-round-id="other"><div class="assistant-message"><div class="assistant-message__text">补充说明</div></div></section>';
  await page.setContent(
    '<article class="message-list__inner">' +
      previous +
      row('history-2', t2.question, '青竹', false) +
      answerOnly +
      '</article>' +
      chat,
  );
  const target = { ...t2, previousQuestion: t1.question };
  expect((await inspect(page, 'status')).state).toBe('ready');
  expect(await inspect(page, 'reply', target)).toMatchObject({
    state: 'settling',
    count: 2,
    answer: '青竹\n\n补充说明',
  });
  expect((await inspect(page, 'reply', { ...target, previousQuestion: '另一个话题' })).state).toBe(
    'changed',
  );
  await page
    .locator('.chat-input textarea')
    .evaluate((el) => ((el as HTMLTextAreaElement).disabled = true));
  expect((await inspect(page, 'reply', target)).state).toBe('waiting');
});
