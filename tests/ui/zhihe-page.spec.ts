import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
const bridge = readFileSync('src-tauri/src/platforms/models/website/official/page.js', 'utf8');
const origin = 'https://www.zhiexa.com';
const t1 = { cid: null, round: null, count: 0, question: '记住青竹' };
const t2 = { cid: 'test-cid', round: 'r1', count: 1, question: '哪两个字？' };
async function inspect(page: Page, op: string, target: unknown = null, file: string | null = null) {
  return page.evaluate('(' + bridge + ')(...' + JSON.stringify([op, target, [], null, file]) + ')');
}
const signed = '<div class="user-info"><span class="sidebar-user-thumb">账户</span></div>';
test('智合显示今日额度用完时结束委托，正文中的相同文字不影响接收', async ({ page }) => {
  await page.route(origin + '/**', (route) =>
    route.fulfill({ contentType: 'text/html; charset=utf-8', body: signed }),
  );
  await page.goto(origin + '/agents/home');
  const notice =
    '<div class="agent-paywall"><div class="agent-paywall__header-title agent-paywall__header-title--quota-v2">今日体验额度已用完</div></div>';
  const content =
    '<div class="home-page"><textarea class="main-input-area-input-textarea"></textarea></div>';
  await page.setContent(signed + content + notice);
  for (const op of ['fill', 'canSend', 'send', 'anchor', 'resume', 'reply']) {
    expect((await inspect(page, op, t1)).state).toBe('dailyLimit');
  }
  expect((await inspect(page, 'status')).state).toBe('ready');
  await page.locator('.agent-paywall').evaluate((node) => node.setAttribute('hidden', ''));
  await page.locator('.home-page').evaluate((node) => node.append('今日体验额度已用完'));
  expect((await inspect(page, 'anchor', t1)).state).toBe('waiting');
});
async function actOnChoice(page: Page, op: string, target: unknown, choice: unknown) {
  return page.evaluate(
    '(' + bridge + ')(...' + JSON.stringify([op, target, [], null, null, choice]) + ')',
  );
}
async function submitChoice(page: Page, target: unknown, choice: object, selected: number[]) {
  const data = { ...choice, selected };
  let awaitingIndex: number | undefined;
  for (let attempt = 0; attempt < 30; attempt++) {
    const state = await actOnChoice(page, 'prepareChoice', target, { ...data, awaitingIndex });
    if (state.state !== 'selected') {
      if (state.state !== 'readyChoice') return state;
      return actOnChoice(page, 'choose', target, data);
    }
    awaitingIndex = state.pendingIndex;
  }
  throw Error('选择没有稳定');
}
test('旧案卷只接收紧随本案检查点的轮次，选择与建议限定到原提问', async ({ page }) => {
  await page.route('**/*', (r) => r.fulfill({ contentType: 'text/html', body: '' }));
  await page.goto(origin + '/agents/agent?cid=test-cid');
  const query = { ...t2, previousQuestion: t1.question };
  const first = row('history-1', t1.question, '一', true);
  const second = row('history-2', t2.question, '二', true);
  const third = row('history-3', '下一轮', '三', false);
  const render = (html: string) =>
    page.setContent('<main class="message-list__inner">' + html + '</main>' + chat);
  await render(first + second + third);
  expect(await inspect(page, 'next', query)).toMatchObject({
    state: 'next',
    question: t2.question,
    count: 2,
  });
  expect((await inspect(page, 'next', { ...query, previousQuestion: '另案' })).state).toBe(
    'changed',
  );
  expect(await inspect(page, 'reply', query)).toMatchObject({
    state: 'done',
    answer: '二',
    count: 2,
  });
  await render(first + second);
  await page
    .locator('.message-list__round')
    .last()
    .evaluate((e) => {
      e.insertAdjacentHTML(
        'beforeend',
        '<section class="ask-user-panel"><h3 class="ask-user-panel__question">选取材料</h3><label><input type="checkbox">甲</label><label><input type="checkbox">乙</label><div class="ask-user-panel__actions"><button>确认</button></div></section>',
      );
      e.querySelector('button')!.onclick = () =>
        e.setAttribute(
          'data-picked',
          [...e.querySelectorAll('input:checked')]
            .map((x) => x.parentElement!.textContent)
            .join(''),
        );
    });
  const decision = await inspect(page, 'reply', query);
  expect(decision).toMatchObject({
    state: 'choice',
    multiple: true,
    prompt: '选取材料',
    options: ['甲', '乙'],
  });
  const select = (data: unknown) =>
    page.evaluate(
      '(' + bridge + ')(...' + JSON.stringify(['choose', query, [], null, null, data]) + ')',
    );
  expect((await select({ ...decision, options: ['另案'], selected: [0] })).state).toBe(
    'changedChoice',
  );
  expect((await submitChoice(page, query, decision, [1])).state).toBe('chosen');
  await expect(page.locator('[data-picked]')).toHaveAttribute('data-picked', '乙');
  await page.locator('.ask-user-panel').evaluate((e) => e.remove());
  await page
    .locator('.message-list__round')
    .last()
    .evaluate((e) =>
      e.insertAdjacentHTML('beforeend', '<li class="follow-up-chips__item">继续梳理</li>'),
    );
  expect(await inspect(page, 'reply', query)).toMatchObject({
    state: 'done',
    suggestions: ['继续梳理'],
  });
});
const home =
  '<main class="home-page"><label class="main-input-area-input-textarea"><textarea></textarea></label><div class="send-btn-wrap"><button class="send-btn is-ready">发送</button></div></main>';
const chat =
  '<div class="chat-input"><label class="chat-input__textarea"><textarea></textarea></label><div class="tools-submit"><button class="send-btn is-ready">发送</button></div></div>';
test('案件对话逐组选择，已处理的历史选择不会再次阻塞', async ({ page }) => {
  await page.route('**/*', (r) => r.fulfill({ contentType: 'text/html', body: '' }));
  await page.goto(origin + '/agents/agent?cid=test-cid');
  const section = (title: string, hint: string, labels: string[]) =>
    '<div class="ask-user-section"><b class="form-section-header__question">' +
    title +
    '</b><span class="form-section-header__hint">' +
    hint +
    '</span><div class="ask-user-section__options">' +
    labels
      .map(
        (s) =>
          '<div class="selection-card"><span class="selection-card__body">' + s + '</span></div>',
      )
      .join('') +
    '</div></div>';
  await page.setContent(
    '<main class="message-list__inner">' +
      row('r1', t1.question, '收到', true) +
      '<div class="ask-user-panel"><div class="ask-user-panel__header">补充研究条件</div>' +
      section('顺序', '单选', ['日期', '类型']) +
      section('材料范围', '可多选', ['甲', '乙']) +
      '<div class="ask-user-panel__actions"><div class="submit-btn">提交回答</div></div></div></main>' +
      chat,
  );
  await page.locator('.ask-user-panel').evaluate((panel) => {
    panel.querySelectorAll<HTMLElement>('.selection-card').forEach(
      (e) =>
        (e.onclick = () => {
          e.classList.toggle('is-selected');
          panel.querySelector('.submit-btn')!.classList.add('is-ready');
        }),
    );
    (panel.querySelector('.submit-btn') as HTMLElement).onclick = () =>
      panel.classList.add('is-dismissed');
  });
  const decision = await inspect(page, 'reply', t1);
  expect(decision.groups).toEqual([
    { prompt: '顺序', start: 0, count: 2, multiple: false },
    { prompt: '材料范围', start: 2, count: 2, multiple: true },
  ]);
  const choose = (selected: number[]) => submitChoice(page, t1, decision, selected);
  expect((await choose([0, 1, 2])).state).toBe('changedChoice');
  expect((await choose([1, 2, 3])).state).toBe('chosen');
  expect((await inspect(page, 'reply', t1)).state).toBe('done');
});
test('没有分组的多选卡在重新渲染后仍按最终勾选提交一次', async ({ page }) => {
  await page.route('**/*', (r) => r.fulfill({ contentType: 'text/html', body: '' }));
  await page.goto(origin + '/agents/agent?cid=test-cid');
  await page.setContent(
    '<main class="message-list__inner">' +
      row('r1', t1.question, '', false) +
      '<section class="ask-user-panel"><h3 class="ask-user-panel__question">需要核对哪些材料？（可多选）</h3>' +
      '<div class="ask-user-panel__options"></div><div class="ask-user-panel__actions"><button>提交回答</button></div></section></main>' +
      chat,
  );
  const panel = page.locator('.ask-user-panel');
  await panel.evaluate((el) => {
    const picks = new Set([1]);
    const list = el.querySelector('.ask-user-panel__options')!;
    function render() {
      list.replaceChildren(
        ...['合同', '收据', '验收单'].map((label, i) => {
          const option = document.createElement('button');
          option.className = 'selection-card';
          option.setAttribute('aria-pressed', String(picks.has(i)));
          option.textContent = label;
          option.onclick = () => {
            if (picks.has(i)) picks.delete(i);
            else picks.add(i);
            render();
          };
          return option;
        }),
      );
    }
    render();
    el.querySelector<HTMLButtonElement>('.ask-user-panel__actions button')!.onclick = () => {
      el.setAttribute('data-delivered', [...picks].sort().join(','));
      el.setAttribute('data-count', String(Number(el.getAttribute('data-count')) + 1));
      el.classList.add('is-dismissed');
    };
  });
  const question = await inspect(page, 'reply', t1);
  expect(question).toMatchObject({
    state: 'choice',
    multiple: true,
    options: ['合同', '收据', '验收单'],
  });
  expect((await actOnChoice(page, 'choose', t1, { ...question, selected: [0, 2] })).state).toBe(
    'changedChoice',
  );
  expect((await submitChoice(page, t1, question, [0, 2])).state).toBe('chosen');
  expect((await actOnChoice(page, 'choose', t1, { ...question, selected: [0, 2] })).state).toBe(
    'changedChoice',
  );
  await expect(panel).toHaveAttribute('data-delivered', '0,2');
  await expect(panel).toHaveAttribute('data-count', '1');
});
test('原生单选与嵌套多选列表共存时，每一题按自己的规则提交', async ({ page }) => {
  await page.route('**/*', (r) => r.fulfill({ contentType: 'text/html', body: '' }));
  await page.goto(origin + '/agents/agent?cid=test-cid');
  await page.setContent(
    '<main class="message-list__inner">' +
      row('r1', t1.question, '', false) +
      '<section class="ask-user-panel"><h3 class="ask-user-panel__question">核对材料</h3>' +
      '<div class="ask-user-section"><h4 class="form-section-header__question">选择顺序</h4>' +
      '<label><input type="radio" name="order">按合同</label><label><input type="radio" name="order">按日期</label></div>' +
      '<div class="ask-user-section"><h4 class="form-section-header__question">选择材料</h4><div role="listbox" aria-multiselectable="true">' +
      '<button role="option" aria-selected="false">合同</button><button role="option" aria-selected="false">收据</button></div></div>' +
      '<div class="ask-user-panel__actions"><button>确认</button></div></section></main>' +
      chat,
  );
  const panel = page.locator('.ask-user-panel');
  await panel.evaluate((el) => {
    for (const opt of el.querySelectorAll<HTMLButtonElement>('[role=option]'))
      opt.onclick = () =>
        opt.setAttribute('aria-selected', String(opt.getAttribute('aria-selected') !== 'true'));
    el.querySelector<HTMLButtonElement>('.ask-user-panel__actions button')!.onclick = () => {
      el.setAttribute('data-count', String(Number(el.getAttribute('data-count')) + 1));
    };
  });
  const choice = await inspect(page, 'reply', t1);
  expect(choice.groups).toEqual([
    { prompt: '选择顺序', start: 0, count: 2, multiple: false },
    { prompt: '选择材料', start: 2, count: 2, multiple: true },
  ]);
  expect((await submitChoice(page, t1, choice, [0, 1, 2])).state).toBe('changedChoice');
  expect((await submitChoice(page, t1, choice, [0, 2, 3])).state).toBe('chosen');
  await expect(panel.getByRole('radio', { name: '按合同' })).toBeChecked();
  await expect(panel.locator('[aria-selected=true]')).toHaveCount(2);
  await expect(panel).toHaveAttribute('data-count', '1');
});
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
test('Word 卡的下载与打开分开，选中某一份时只调用它的下载', async ({ page }) => {
  await page.route('**/*', (route) => route.fulfill({ contentType: 'text/html', body: '' }));
  await page.goto(origin + '/agents/agent?cid=test-cid');
  const card = (name: string) =>
    '<div class="report-file-card is-docx is-ready"><span class="report-file-card__title">' +
    name +
    '</span><button>下载</button><button>打开</button></div>';
  await page.setContent(
    '<main class="message-list__inner">' +
      row('r1', t1.question, '已完成', true) +
      card('意见书') +
      card('审查报告') +
      '</main>' +
      chat,
  );
  await page
    .locator('button')
    .evaluateAll((nodes) =>
      nodes.forEach((el) => (el.onclick = () => el.setAttribute('data-used', 'yes'))),
    );
  const where = { ...t1, cid: 'test-cid' };
  expect((await inspect(page, 'openDocument', where, '审查报告.docx')).state).toBe('opened');
  expect(await page.locator('[data-used]').count()).toBe(0);
  expect((await inspect(page, 'downloadDocument', where, '审查报告.docx')).state).toBe(
    'downloading',
  );
  await expect(page.locator('.report-file-card').last().getByText('下载')).toHaveAttribute(
    'data-used',
    'yes',
  );
  expect(await page.locator('[data-used]').count()).toBe(1);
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
test('空附件栏允许原话题继续，真实草稿、技能或附件保留到独立输入页处理', async ({ page }) => {
  await page.route('**/*', (route) => route.fulfill({ contentType: 'text/html', body: '' }));
  await page.goto(origin + '/agents/agent?cid=test-cid');
  const prompt = { ...t2, question: '早上好' };
  const screen =
    '<main class="message-list__inner">' +
    row('r1', t1.question, '已生成文件', true) +
    '</main>' +
    chat;
  await page.setContent(screen);
  const editor = page.locator('textarea');
  await editor.evaluate((el) =>
    el.insertAdjacentHTML(
      'beforebegin',
      '<div class="file-input-area"><div class="file-list-container" style="height:20px">  </div></div>',
    ),
  );
  expect((await inspect(page, 'fill', prompt)).state).toBe('filled');
  expect((await inspect(page, 'canSend', prompt)).state).toBe('armed');
  await editor.fill('尚未发送的另一份草稿');
  expect((await inspect(page, 'fill', prompt)).state).toBe('dirty');
  await expect(editor).toHaveValue('尚未发送的另一份草稿');
  await editor.fill('');
  const list = page.locator('.file-list-container');
  for (const chip of [
    '<span class="single-file-item">另一份材料.docx</span>',
    '<span class="project-info-item">其他项目</span>',
    '<span class="composer-inline-input__chip">研究</span>',
  ]) {
    await list.evaluate((el, html) => (el.innerHTML = html), chip);
    expect((await inspect(page, 'fill', prompt)).state).toBe('dirty');
    await expect(editor).toBeEmpty();
  }
  const readIsolated = () =>
    page.evaluate(
      '(' + bridge + ')(...' + JSON.stringify(['fill', prompt, [], null, null, null, true]) + ')',
    );
  await list.evaluate((el) => (el.innerHTML = ''));
  await editor.evaluate((el) =>
    el.insertAdjacentHTML(
      'beforebegin',
      '<span class="composer-inline-input__chip">类案检索专家</span>',
    ),
  );
  expect((await readIsolated()).state).toBe('filled');
  await editor.fill('另一份草稿');
  expect((await readIsolated()).state).toBe('dirty');
  await editor.fill('');
  await list.evaluate(
    (el) => (el.innerHTML = '<span class="single-file-item">另一份材料.docx</span>'),
  );
  expect((await readIsolated()).state).toBe('dirty');
});
test('富文本追问能发送带换行的办案指令，一次提交保留每行内容', async ({ page }) => {
  const question = '请继续研究。\n\n用户问题\n早上好';
  const target = { ...t2, question };
  const fixture =
    '<main class="message-list__inner">' +
    row('r1', t1.question, '收到', true) +
    '</main>' +
    '<div class="chat-input"><div class="composer-inline-input__editor" contenteditable="true">\u200b</div><div class="tools-submit"><button class="send-btn is-ready">发送</button></div></div>';
  await page.route('**/*', (route) =>
    route.fulfill({ contentType: 'text/html; charset=utf-8', body: fixture }),
  );
  await page.goto(origin + '/agents/agent?cid=test-cid');
  const submit = page.getByRole('button', { name: '发送' });
  await submit.evaluate((button) =>
    button.addEventListener('click', () => {
      button.dataset.submitted =
        document.querySelector<HTMLElement>('[contenteditable]')!.innerText;
    }),
  );
  expect((await inspect(page, 'fill', target)).state).toBe('filled');
  expect((await inspect(page, 'canSend', target)).state).toBe('armed');
  expect((await inspect(page, 'send', target)).state).toBe('sent');
  await expect(submit).toHaveAttribute('data-submitted', question);
});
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
