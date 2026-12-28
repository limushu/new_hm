import { test, expect, type Page } from '@playwright/test';

const composer = (page: Page) => page.getByLabel('向案件助手提问');
test('会话列表和案卷可分别调宽、收起再展开和复位，窄屏不挤占正文', async ({ page }) => {
  await page.setViewportSize({ width: 1510, height: 850 });
  await page.goto('/tests/ui/fixtures/research.html?agent&embedded&newUser');
  await sameShell(page);
  const left = page.getByRole('separator', { name: '调整会话列表宽度' });
  const right = page.getByRole('separator', { name: '调整案卷宽度' });
  const size = (selector: string) =>
    page.locator(selector).evaluate((el) => Math.round(el.getBoundingClientRect().width));
  const open = async () => {
    if (!(await left.isVisible())) await page.getByRole('button', { name: '展开本案会话' }).click();
    if (!(await right.isVisible()))
      await page.getByRole('button', { name: '案卷', exact: true }).click();
    await expect(left).toBeVisible();
    await expect(right).toBeVisible();
  };
  await open();
  const start = await size('.assistant-workspaces'),
    width = await size('.ca-inspector');
  const box = (await left.boundingBox())!;
  const x = box.x + box.width / 2,
    y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 60, y, { steps: 6 });
  await page.mouse.up();
  await expect.poll(() => size('.assistant-workspaces')).toBe(start + 60);
  await right.press('ArrowLeft');
  await expect.poll(() => size('.ca-inspector')).toBe(width + 10);
  await page.reload();
  await sameShell(page);
  await open();
  await expect.poll(() => size('.assistant-workspaces')).toBe(start + 60);
  await expect.poll(() => size('.ca-inspector')).toBe(width + 10);
  await left.dblclick();
  await expect.poll(() => size('.assistant-workspaces')).toBe(start);
  await right.press('End');
  await left.press('End');
  await expect.poll(() => size('.dsh')).toBeGreaterThanOrEqual(427);
  await page.setViewportSize({ width: 720, height: 810 });
  await expect(left).toHaveCount(0);
  await expect(right).toHaveCount(0);
  await expect(composer(page)).toBeVisible();
});
async function sameShell(page: Page) {
  await expect(page.locator('.assistant-layout')).toHaveCount(1);
  await expect(page.locator('.case-assistant,.ca-welcome,.ca-dock,.research-turn')).toHaveCount(0);
  await expect(composer(page)).toBeVisible();
  await expect(page.getByRole('button', { name: '案卷', exact: true })).toBeVisible();
  await expect(page.locator('.dsh-current')).toContainText('青榆供货案（演示）');
  await expect(page.locator('.dsh-bottom')).toBeVisible();
}
async function change(page: Page, service: string) {
  const host = await page.locator('.assistant-layout').elementHandle();
  await page.locator('[data-model-seat] button').first().click();
  await page.getByRole('menuitem').filter({ hasText: service }).first().click();
  await sameShell(page);
  expect(await host!.evaluate((el) => el === document.querySelector('.assistant-layout'))).toBe(
    true,
  );
}
test('从本案切换智合再返回，同一对话保留草稿和消息，服务之间不自动转发', async ({ page }) => {
  await page.goto('/tests/ui/fixtures/research.html?agent&embedded&newUser');
  await sameShell(page);
  await expect(page.locator('[data-model-seat] button').first()).toContainText('synthetic-chat');
  await composer(page).fill('原会话问题');
  await composer(page).press('Enter');
  await expect(page.locator('.dsh-answer')).toContainText('测试答复');
  await composer(page).fill('不要发给智合');
  await change(page, '智合 · 主站普通对话');
  await expect(composer(page)).toHaveValue('不要发给智合');
  await expect(page.locator('.dsh-answer')).toHaveText(['测试答复']);
  await page.getByRole('button', { name: '登录智合' }).click();
  await expect(page.getByRole('button', { name: '主站对话', exact: true })).toBeVisible();
  await composer(page).fill('@');
  await page.getByRole('option').filter({ hasText: '验收条件.docx' }).click();
  await expect(page.getByTitle('预览 验收条件.docx')).toBeVisible();
  await composer(page).fill('请核对');
  await composer(page).press('Enter');
  await expect(page.locator('.dsh-answer')).toHaveText(['测试答复', '收到']);
  await composer(page).fill('智合草稿');
  await change(page, 'DeepSeek');
  await expect(page.locator('.dsh-answer')).toHaveText(['测试答复', '收到']);
  await expect(composer(page)).toHaveValue('智合草稿');
  await change(page, '智合 · 主站普通对话');
  await expect(composer(page)).toHaveValue('智合草稿');
  await expect(page.locator('.dsh-answer')).toHaveText(['测试答复', '收到']);
  await composer(page).press('Enter');
  await expect(page.locator('.dsh-answer').last()).toContainText('青竹');
  await change(page, '智合 · 数字员工');
  await expect(page.getByRole('button', { name: 'dispatch_task' })).toBeVisible();
  await composer(page).fill('核对条件');
  await composer(page).press('Enter');
  await expect(page.locator('.dsh-answer')).toContainText('虚构研究答复');
  const calls = (await page.evaluate(() => Reflect.get(window, 'researchCalls'))) as {
    name: string;
    args: Record<string, unknown>;
  }[];
  const sent = calls.filter((c) => c.name === 'model_send');
  expect(sent).toHaveLength(2);
  expect(sent[0].args).toMatchObject({
    provider: 'zhihe-main',
    caseId: 'case-fixture',
    connection: 'official-web',
    input: { question: '请核对', files: [{ id: 'file-a' }] },
  });
  expect(JSON.stringify(sent)).not.toContain('不要发给智合');
  expect(sent[1].args.conversationId).toBe('fixture-main');
  expect(calls.filter((c) => c.name === 'dsh_dispatch')).toHaveLength(1);
  expect(calls.filter((c) => c.name === 'research_call')).toHaveLength(1);
  expect(
    calls
      .filter((c) => c.name === 'dsh_history')
      .every((c) => !(c.args.route as { kind?: string }).kind),
  ).toBe(true);
});

test('本案 ChatGPT → 智合 → ChatGPT → 智合，历史只列一次，重开不重发', async ({ page }) => {
  await page.addInitScript(() =>
    localStorage.setItem('anjian.assistant.primaryProvider', 'chatgpt'),
  );
  await page.goto('/tests/ui/fixtures/research.html?agent&embedded&efforts&topics');
  const prompt = composer(page);
  const users = page.locator('.dsh-user');
  const answers = page.locator('.dsh-answer');
  const nav = page.getByRole('navigation', { name: '本案会话' });
  const events = () =>
    page.evaluate(
      () =>
        Reflect.get(window, 'researchCalls') as { name: string; args: Record<string, unknown> }[],
    );
  const post = async (text: string, n: number) => {
    await prompt.fill(text);
    await prompt.press('Enter');
    await expect(answers).toHaveCount(n);
    await expect(prompt).toHaveValue('');
  };
  await post('核对演示订单', 1);
  await prompt.fill('再查一下交货日');
  await change(page, '智合 · 主站普通对话');
  await expect(prompt).toHaveValue('再查一下交货日');
  await expect(users).toHaveText(['核对演示订单']);
  await page.getByRole('button', { name: '登录智合' }).click();
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.getByRole('button', { name: '主站对话', exact: true })).toBeVisible();
  expect((await events()).filter((c) => c.name === 'model_send')).toHaveLength(0);
  await post('再查一下交货日', 2);
  await change(page, 'ChatGPT');
  await expect(answers).toHaveText(['测试答复', '收到']);
  await post('列出待核事项', 3);
  await change(page, '智合 · 主站普通对话');
  await expect(page.getByRole('button', { name: '主站对话', exact: true })).toBeVisible();
  await post('查找合同条款', 4);
  const order = ['核对演示订单', '再查一下交货日', '列出待核事项', '查找合同条款'];
  await expect(users).toHaveText(order);
  await expect(answers).toHaveText(['测试答复', '收到', '测试答复', '青竹']);
  const calls = await events();
  expect(calls.filter((c) => c.name === 'model_send').map((c) => c.args.conversationId)).toEqual([
    null,
    'fixture-main',
  ]);
  expect(calls.filter((c) => c.name === 'dsh_open').map((c) => c.args.session)).toEqual([
    undefined,
    'fixture-agent',
  ]);
  expect(calls.filter((c) => c.name === 'dsh_dispatch' && c.args.type === 'query')).toHaveLength(2);
  const index = await page.evaluate(() =>
    localStorage.getItem('anjian.assistant.topics.v1.case-fixture'),
  );
  expect(index).toContain('fixture-agent');
  expect(index).not.toMatch(/演示订单|交货日|待核事项|查找合同|测试答复|青竹/);
  await page.reload();
  await page.getByRole('button', { name: '展开本案会话' }).click();
  await expect(nav.locator('.aw-topic')).toHaveCount(2);
  await nav.getByText('模拟会话', { exact: true }).click();
  await expect(users).toHaveText(order);
  await expect(answers).toHaveText(['测试答复', '收到', '测试答复', '青竹']);
  await expect(nav.locator('.aw-topic')).toHaveCount(2);
  await nav.getByText('另一个网页会话', { exact: true }).click();
  await expect(users).toHaveText(['另一段会话的提问']);
  await page.getByRole('button', { name: '新会话', exact: true }).last().click();
  await expect(users).toHaveCount(0);
  await change(page, 'ChatGPT');
  await expect(answers).toHaveCount(0);
  expect(
    (await events()).filter((c) => c.name === 'model_send' || c.name === 'dsh_dispatch'),
  ).toHaveLength(0);
});

test('智合切 ChatGPT，需本人引用上一轮才进入可编辑草稿，切换和引用均不调用模型', async ({
  page,
}) => {
  await page.goto('/tests/ui/fixtures/research.html?agent&embedded&efforts');
  const prompt = composer(page);
  await page.getByRole('button', { name: '登录智合' }).click();
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.getByRole('button', { name: '主站对话', exact: true })).toBeVisible();
  await prompt.fill('演示第一轮');
  await prompt.press('Enter');
  await expect(page.locator('.dsh-answer')).toHaveCount(1);
  await prompt.fill('演示第二轮');
  await prompt.press('Enter');
  await expect(page.locator('.dsh-answer')).toHaveCount(2);
  await prompt.fill('请接着核对');
  await change(page, 'ChatGPT');
  await expect(prompt).toHaveValue('请接着核对');
  await expect(page.getByText('ChatGPT 还看不到上一轮')).toBeVisible();
  await page.getByRole('button', { name: '引用上轮问答' }).click();
  const quoted = await prompt.inputValue();
  expect(quoted).toContain('演示第二轮');
  expect(quoted).toContain('青竹');
  expect(quoted).not.toContain('演示第一轮');
  expect(quoted.endsWith('请接着核对')).toBeTruthy();
  const requests = () =>
    page.evaluate(() =>
      Reflect.get(window, 'researchCalls').filter(
        (c: { name: string; args: { type: string } }) =>
          c.name === 'dsh_dispatch' && c.args.type === 'query',
      ),
    );
  expect(await requests()).toEqual([]);
  await prompt.fill(quoted.replace('青竹', '[已编辑]'));
  await prompt.press('Enter');
  await expect(page.locator('.dsh-answer')).toHaveCount(3);
  const sent = await requests();
  expect(sent).toHaveLength(1);
  expect(sent[0].args.text).toBe(quoted.replace('青竹', '[已编辑]'));
  await expect(page.getByRole('button', { name: '引用上轮问答' })).toHaveCount(0);
  await change(page, '智合 · 主站普通对话');
  await page.getByRole('button', { name: '引用上轮问答' }).click();
  const second = await prompt.inputValue();
  expect(second).toContain('请接着核对');
  expect(second).not.toContain('演示第二轮');
  expect(second).not.toContain('[已编辑]');
  await prompt.clear();
  expect(await requests()).toHaveLength(1);
});

test('同一草稿换服务时附件留在原连接，新建会话和换案都不带入旧附件', async ({ page }) => {
  await page.goto('/tests/ui/fixtures/research.html?agent&embedded&newUser&twoCases');
  const input = composer(page);
  await input.fill('@');
  await page.getByRole('option').filter({ hasText: '验收条件.docx' }).click();
  const attachment = page.getByTitle('预览 验收条件.docx');
  await expect(attachment).toBeVisible();
  await input.fill('尚未发送的问题');
  await change(page, '智合 · 主站普通对话');
  await expect(input).toHaveValue('尚未发送的问题');
  await expect(attachment).toHaveCount(0);
  await change(page, 'DeepSeek');
  await expect(attachment).toBeVisible();
  await change(page, '智合 · 主站普通对话');
  await page.getByRole('button', { name: '新会话', exact: true }).last().click();
  await change(page, 'DeepSeek');
  await expect(input).toHaveValue('');
  await expect(attachment).toHaveCount(0);
  await input.fill('只属于第一案');
  await change(page, '智合 · 主站普通对话');
  await page.getByRole('button', { name: '切换样案' }).click();
  await expect(page.locator('.dsh-current')).not.toContainText('青榆供货案');
  await expect(input).toHaveValue('');
  await expect(attachment).toHaveCount(0);
  expect(
    await page.evaluate(() =>
      Reflect.get(window, 'researchCalls').filter(
        (c: { name: string }) => c.name === 'model_send' || c.name === 'dsh_dispatch',
      ),
    ),
  ).toHaveLength(0);
});

test('独立对话从智合切到 ChatGPT，在同一时间线续问并保留草稿', async ({ page }) => {
  await page.goto('/tests/ui/fixtures/research.html?agent&general&efforts');
  await page.getByRole('button', { name: '案件助手', exact: true }).click();
  const input = composer(page);
  await page.getByRole('button', { name: '登录智合' }).click();
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.getByRole('button', { name: '主站对话', exact: true })).toBeVisible();
  await input.fill('独立提问');
  await input.press('Enter');
  await expect(page.locator('.dsh-answer')).toHaveText(['收到']);
  await input.fill('第二问');
  await page.locator('[data-model-seat] button').first().click();
  await page.getByRole('menuitem').filter({ hasText: 'ChatGPT' }).first().click();
  await expect(input).toHaveValue('第二问');
  await input.press('Enter');
  await expect(page.locator('.dsh-answer')).toHaveText(['收到', '测试答复']);
  await expect(page.locator('.dsh-user')).toHaveText(['独立提问', '第二问']);
});
test('从保存的智合偏好启动，窄窗口也保留同一输入区', async ({ page }) => {
  await page.setViewportSize({ width: 720, height: 760 });
  await page.goto('/tests/ui/fixtures/research.html?agent&embedded');
  await sameShell(page);
  await expect(page.locator('[data-model-seat] button').first()).toContainText('智合');
  await change(page, 'DeepSeek');
  await expect(page.locator('[data-model-seat] button').first()).toContainText('synthetic-chat');
  await page.reload();
  await sameShell(page);
  await expect(page.locator('[data-model-seat] button').first()).toContainText('synthetic-chat');
});

test('从模型与服务切到智合，服务问询只接收原请求，切换时保留侧栏', async ({ page }, info) => {
  await page.goto('/tests/ui/fixtures/research.html?agent&embedded&newUser');
  await sameShell(page);
  await page.getByRole('button', { name: '展开本案会话' }).click();
  const sidebar = page.getByRole('navigation', { name: '本案会话' });
  await expect(sidebar).toBeVisible();
  await page.locator('[data-model-seat] button').first().click();
  await page.getByRole('menuitem', { name: '模型与服务' }).click();
  await page.getByRole('combobox', { name: '研究服务' }).click();
  await page.getByRole('option', { name: /主站普通对话/ }).click();
  await sameShell(page);
  await expect(sidebar).toBeVisible();
  await page.getByRole('button', { name: '登录智合' }).click();
  await page.evaluate(() => {
    Reflect.set(window, 'offerChoice', true);
    window.dispatchEvent(new Event('focus'));
  });
  await expect(page.getByRole('button', { name: '主站对话', exact: true })).toBeVisible();
  await expect(page.locator('.ca-inspector')).not.toContainText('NaN');
  await page.screenshot({ path: info.outputPath('site.png') });
  await composer(page).fill('整理材料');
  await composer(page).press('Enter');
  await page.getByText('按类型', { exact: true }).click();
  await page.getByRole('button', { name: '提交选择' }).click();
  await expect(page.locator('.dsh-answer')).toContainText('稍后完成的原答复');
  const calls = await page.evaluate(() =>
    Reflect.get(window, 'researchCalls').filter((c: { name: string }) => c.name === 'model_send'),
  );
  expect(calls).toHaveLength(2);
  expect(calls[1].args.collectRequestId).toBe(calls[0].args.requestId);
  expect(calls[1].args.decision).toEqual({ id: 'test-choice', selected: [1] });
  await page.getByRole('button', { name: '新会话', exact: true }).last().click();
  await expect(page.locator('.dsh-answer')).toHaveCount(0);
});
test('独立助手开关智合不会挂载旧发送栏，未支持的本地指令不会发给服务', async ({ page }) => {
  await page.goto('/tests/ui/fixtures/research.html?agent&general&newUser');
  await page.getByRole('button', { name: '案件助手', exact: true }).click();
  await page.locator('[data-model-seat] button').first().click();
  await page.getByRole('menuitem').filter({ hasText: '智合 · 主站普通对话' }).click();
  await expect(page.locator('.assistant-layout')).toHaveCount(1);
  await expect(page.locator('.case-assistant')).toHaveCount(0);
  await page.getByRole('button', { name: '登录智合' }).click();
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.getByRole('button', { name: '主站对话', exact: true })).toBeVisible();
  await composer(page).fill('/usage');
  await composer(page).press('Enter');
  await expect(page.getByText('当前服务不支持此指令。可通过发送栏切换模型与服务。')).toBeVisible();
  expect(
    await page.evaluate(() =>
      Reflect.get(window, 'researchCalls').filter((c: { name: string }) => c.name === 'model_send'),
    ),
  ).toHaveLength(0);
});

test('浅色主题从智合新建会话后可重新打开同案历史', async ({ page }, info) => {
  await page.goto('/tests/ui/fixtures/research.html?agent&embedded');
  await sameShell(page);
  await page.evaluate(() => {
    document.documentElement.dataset.theme = 'light';
  });
  await page.getByRole('button', { name: '登录智合' }).click();
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.getByRole('button', { name: '主站对话', exact: true })).toBeVisible();
  await composer(page).fill('原始提问');
  await composer(page).press('Enter');
  await expect(page.locator('.dsh-answer')).toContainText('收到');
  await page.getByRole('button', { name: '新会话', exact: true }).click();
  await expect(page.locator('.dsh-answer')).toHaveCount(0);
  await page.getByRole('button', { name: '展开本案会话' }).click();
  const nav = page.getByRole('navigation', { name: '本案会话' });
  await nav.getByText('原始提问', { exact: true }).click();
  await expect(page.locator('.dsh-answer')).toContainText('收到');
  await page.screenshot({ path: info.outputPath('light.png') });
});

test('从已保存的案件进入助手时复用本案准备，切案不沿用原来的连接', async ({ page }) => {
  await page.addInitScript(() =>
    localStorage.setItem('anjian.assistant.primaryProvider', 'chatgpt'),
  );
  await page.goto(
    '/tests/ui/fixtures/research.html?agent&embedded&efforts&warm&standby&twoCases&newUser',
  );
  const events = () =>
    page.evaluate(() =>
      Reflect.get(window, 'researchCalls').flatMap(
        (event: { name: string; args: { type?: string; caseId?: string } }) =>
          event.name === 'dsh_open'
            ? [event.args.caseId]
            : event.name === 'dsh_dispatch'
              ? [event.args.type]
              : [],
      ),
    );
  await expect.poll(async () => (await events()).length).toBe(1);
  const [initial] = await events();
  expect(initial).toBeTruthy();
  expect(initial).not.toBe('case-other');
  await page.getByText('切换样案').click();
  await expect.poll(events).toEqual([initial, 'case-other']);
  await page.getByText('打开本案助手').click();
  const ask = composer(page);
  await ask.fill('请整理本案材料');
  expect(await events()).toEqual([initial, 'case-other']);
  await ask.press('Enter');
  await expect(page.locator('.dsh-answer')).toContainText('测试答复');
  expect(await events()).toEqual([initial, 'case-other', 'activate', 'query']);
});

test('案件助手预热只准备本地环境，回车才激活并发送一次', async ({ page }) => {
  await page.addInitScript(() =>
    localStorage.setItem('anjian.assistant.primaryProvider', 'chatgpt'),
  );
  await page.goto('/tests/ui/fixtures/research.html?agent&embedded&efforts&warm');
  const ask = composer(page);
  await ask.fill('保留正在输入的草稿');
  const events = () =>
    page.evaluate(() =>
      Reflect.get(window, 'researchCalls').flatMap(
        (event: { name: string; args: { type?: string } }) =>
          event.name === 'dsh_open'
            ? ['open']
            : event.name === 'dsh_dispatch'
              ? [event.args.type]
              : [],
      ),
    );
  await expect.poll(events).toEqual(['open']);
  await expect(ask).toHaveValue('保留正在输入的草稿');
  await expect(page.locator('.dsh-answer')).toHaveCount(0);
  await ask.press('Enter');
  await expect(page.locator('.dsh-answer')).toContainText('测试答复');
  expect(await events()).toEqual(['open', 'activate', 'query']);
});

test('切换思考强度保留会话与草稿，子任务和推理不重复计数', async ({ page }) => {
  await page.addInitScript(() =>
    localStorage.setItem('anjian.assistant.primaryProvider', 'chatgpt'),
  );
  await page.goto('/tests/ui/fixtures/research.html?agent&embedded&efforts');
  const picker = page.locator('[data-model-seat] button').first();
  await expect(picker).toContainText('gpt-6.3-astra');
  const ask = composer(page);
  async function effort(label: string) {
    await picker.click();
    await page.getByRole('menuitem', { name: /推理等级/ }).click();
    await expect(page.getByRole('menuitemradio').filter({ hasText: '关闭' })).toHaveCount(0);
    await page.getByRole('menuitemradio').filter({ hasText: label }).first().click();
    await expect(picker).toBeEnabled();
  }
  await effort('最大');
  await ask.fill('第一轮');
  await ask.press('Enter');
  await expect(page.locator('.dsh-answer')).toContainText('测试答复');
  await expect(page.locator('.assistant-usage')).toContainText('80.00%');
  await page.getByTitle('本次提问含子任务，点击查看明细').click();
  const dialog = page.getByRole('dialog', { name: '模型用量' });
  await expect(dialog.getByRole('row').filter({ hasText: '其中推理' })).toContainText('14');
  await expect(dialog.getByRole('row').filter({ hasText: '合计 Token' })).toContainText('140');
  await page.keyboard.press('Escape');
  await ask.fill('第二轮');
  await effort('低');
  await expect(ask).toHaveValue('第二轮');
  await ask.press('Enter');
  await expect(page.locator('.dsh-answer')).toHaveCount(2);
  await effort('模型默认');
  await ask.fill('第三轮');
  await ask.press('Enter');
  await expect(page.locator('.dsh-answer')).toHaveCount(3);
  const calls = (await page.evaluate(() => Reflect.get(window, 'researchCalls'))) as {
    name: string;
    args: { session?: string; route: { reasoningEffort?: string } };
  }[];
  const opens = calls.filter((c) => c.name === 'dsh_open');
  expect(opens.map((c) => c.args.route.reasoningEffort)).toEqual(['max', 'low', undefined]);
  expect(opens.slice(1).map((c) => c.args.session)).toEqual(['fixture-agent', 'fixture-agent']);
  expect(calls.filter((c) => c.name === 'dsh_dispatch')).toHaveLength(3);
});

test('本案切模型只换下一问的路由，保留原会话和草稿，推理等级不串用', async ({ page }) => {
  await page.addInitScript(() =>
    localStorage.setItem('anjian.assistant.primaryProvider', 'chatgpt'),
  );
  await page.goto('/tests/ui/fixtures/research.html?agent&embedded&efforts');
  const picker = page.locator('[data-model-seat] button').first();
  const ask = composer(page);
  const send = async (text: string, n: number) => {
    await ask.fill(text);
    await ask.press('Enter');
    await expect(page.locator('.dsh-answer')).toHaveCount(n);
  };
  const choose = async (id: string) => {
    await picker.click();
    await page.getByRole('menuitem', { name: /^模型 / }).click();
    await page.getByRole('menuitemradio').filter({ hasText: id }).click();
    await expect(picker).toContainText(id);
    await expect(picker).toBeEnabled();
  };
  await picker.click();
  await page.getByRole('menuitem', { name: /推理等级/ }).click();
  await page.getByRole('menuitemradio').filter({ hasText: '最大' }).first().click();
  await send('请保留第一轮', 1);
  await ask.fill('我还没有发送');
  await choose('gpt-6-sol');
  await expect(page.locator('.dsh-answer')).toHaveCount(1);
  await expect(ask).toHaveValue('我还没有发送');
  await send('第二轮', 2);
  await choose('gpt-6.3-astra');
  await send('第三轮', 3);
  const calls = (await page.evaluate(() => Reflect.get(window, 'researchCalls'))) as {
    name: string;
    args: {
      session?: string;
      route: { model: string; connection: string; reasoningEffort?: string };
    };
  }[];
  const opens = calls.filter((c) => c.name === 'dsh_open').map((c) => c.args);
  expect(opens.map((c) => c.session)).toEqual([undefined, 'fixture-agent', 'fixture-agent']);
  expect(opens.map((c) => c.route.connection)).toEqual([
    'plan-connection',
    'second-connection',
    'plan-connection',
  ]);
  expect(opens.map((c) => c.route.reasoningEffort)).toEqual(['max', undefined, 'max']);
  expect(calls.filter((c) => c.name === 'dsh_dispatch')).toHaveLength(3);
});

test('主办模型从连接设置更改后，原对话、草稿和材料保留并按原 ID 续接', async ({ page }) => {
  await page.addInitScript(() =>
    localStorage.setItem('anjian.assistant.primaryProvider', 'chatgpt'),
  );
  await page.goto('/tests/ui/fixtures/research.html?agent&embedded&efforts');
  const picker = page.locator('[data-model-seat] button').first();
  const ask = composer(page);
  await ask.fill('原会话');
  await ask.press('Enter');
  await expect(page.locator('.dsh-answer')).toHaveCount(1);
  await ask.fill('@');
  await page.getByRole('option').filter({ hasText: '验收条件.docx' }).click();
  await ask.fill('请继续');
  await picker.click();
  await page.getByRole('menuitem', { name: '模型与服务' }).click();
  await page.getByRole('button', { name: '连接设置' }).click();
  const settings = page.getByRole('dialog', { name: 'ChatGPT 账号' });
  await settings.getByRole('combobox', { name: 'ChatGPT 主办模型' }).click();
  await page.getByRole('option', { name: 'gpt-6-sol' }).click();
  await settings.getByRole('button', { name: '保存连接' }).click();
  await expect(settings).not.toBeVisible();
  await page.keyboard.press('Escape');
  await expect(picker).toContainText('gpt-6-sol');
  await expect(page.locator('.dsh-answer')).toHaveCount(1);
  await expect(ask).toHaveValue('请继续');
  await ask.press('Enter');
  await expect(page.locator('.dsh-answer')).toHaveCount(2);
  const calls = (await page.evaluate(() => Reflect.get(window, 'researchCalls'))) as {
    name: string;
    args: unknown;
  }[];
  const opens = calls.filter((c) => c.name === 'dsh_open');
  expect(opens).toHaveLength(2);
  expect(opens[1].args).toMatchObject({
    session: 'fixture-agent',
    route: { model: 'gpt-6-sol', connection: 'second-connection' },
  });
  const messages = calls.filter((c) => c.name === 'dsh_dispatch');
  expect(messages).toHaveLength(2);
  expect(JSON.stringify(messages[1].args)).toContain('file-a');
});
test('旧版自动化会话换模型时更新原记录，不开新助手会话', async ({ page }) => {
  await page.goto('/tests/ui/fixtures/research.html?agent&embedded&efforts&legacyChat');
  const picker = page.locator('[data-model-seat] button').first();
  await expect(page.locator('.dsh-answer')).toContainText('原来保存的回复');
  await composer(page).fill('保留旧会话草稿');
  await picker.click();
  await page.getByRole('menuitem', { name: /^模型 / }).click();
  await page.getByRole('menuitemradio').filter({ hasText: 'gpt-6-sol' }).click();
  await expect(picker).toContainText('gpt-6-sol');
  await expect(page.locator('.dsh-answer')).toContainText('原来保存的回复');
  await expect(composer(page)).toHaveValue('保留旧会话草稿');
  const calls = (await page.evaluate(() => Reflect.get(window, 'researchCalls'))) as {
    name: string;
    args: unknown;
  }[];
  const changes = calls.filter((c) => c.name === 'model_switch');
  expect(changes).toHaveLength(1);
  expect(changes[0].args).toMatchObject({
    edit: {
      session: 'saved-chat',
      caseId: 'case-fixture',
      connection: 'plan-connection',
      targetConnection: 'second-connection',
      model: 'gpt-6-sol',
    },
  });
  expect(calls.filter((c) => ['model_send', 'dsh_dispatch', 'dsh_open'].includes(c.name))).toEqual(
    [],
  );
});

test('独立对话切模型和账号边界分开，其他账号不带入原会话及草稿', async ({ page }) => {
  await page.addInitScript(() =>
    localStorage.setItem('anjian.assistant.primaryProvider', 'chatgpt'),
  );
  await page.goto('/tests/ui/fixtures/research.html?agent&general&efforts');
  await page.getByRole('button', { name: '案件助手', exact: true }).click();
  const picker = page.locator('[data-model-seat] button').first();
  const ask = composer(page);
  await ask.fill('独立会话测试');
  await ask.press('Enter');
  await expect(page.locator('.dsh-answer')).toHaveCount(1);
  await ask.fill('我的草稿');
  await picker.click();
  await page.getByRole('menuitem', { name: /^模型 / }).click();
  await page.getByRole('menuitemradio').filter({ hasText: 'gpt-6-sol' }).click();
  await expect(picker).toContainText('gpt-6-sol');
  await expect(page.locator('.dsh-answer')).toHaveCount(1);
  await expect(ask).toHaveValue('我的草稿');
  await picker.click();
  await page.getByRole('menuitem', { name: '模型与服务' }).click();
  await page.getByRole('button', { name: '连接设置' }).click();
  const settings = page.getByRole('dialog', { name: 'ChatGPT 账号' });
  await page.evaluate(() => Reflect.set(window, 'testAccount', 'different'));
  await settings.getByRole('button', { name: '保存连接' }).click();
  await expect(settings).not.toBeVisible();
  await page.keyboard.press('Escape');
  await expect(ask).toHaveValue('');
  await expect(page.locator('.dsh-answer')).toHaveCount(0);
  expect(
    await page.evaluate(
      () =>
        Reflect.get(window, 'researchCalls').filter(
          (c: { name: string }) => c.name === 'dsh_dispatch',
        ).length,
    ),
  ).toEqual(1);
});

async function openDecision(page: Page, questions: unknown[], failAnswerOnce = false) {
  await page.goto('/tests/ui/fixtures/research.html?agent&embedded&newUser');
  await composer(page).fill('选择模板');
  await composer(page).press('Enter');
  await expect(page.locator('.dsh-answer')).toContainText('测试答复');
  await page.evaluate(
    ({ questions, failAnswerOnce }) => {
      const send = Reflect.get(window, 'emitAgentEvent');
      Reflect.set(window, 'failAnswerOnce', failAnswerOnce);
      send({ type: 'status', status: 'running' });
      send({
        type: 'ask',
        kind: 'question',
        id: 'question-1',
        detail: { sessionId: 'fixture-agent', questions },
      });
    },
    { questions, failAnswerOnce },
  );
  await expect(page.getByText('等待你回答')).toBeVisible();
}
const method = {
  id: 'method',
  question: '按哪种方式归类？',
  options: [
    { label: '按文种', description: '同一类放在一起' },
    { label: '按年度' },
    { label: '按案件' },
  ],
};
const files = {
  id: 'files',
  question: '选择要加入的底本',
  multiSelect: true,
  options: [{ label: '答辩状' }, { label: '起诉状' }, { label: '委托书' }],
};
const readAnswers = (page: Page) =>
  page.evaluate(() =>
    Reflect.get(window, 'researchCalls')
      .filter(
        (c: { name: string; args?: { type?: string } }) =>
          c.name === 'dsh_dispatch' && c.args?.type === 'answer',
      )
      .map((c: { args: unknown }) => c.args),
  );

test('问询单选连续改选后只提交最后的答案', async ({ page }) => {
  await openDecision(page, [method]);
  const radios = page.getByRole('radio');
  await radios.nth(0).getByText('同一类放在一起').click();
  await expect(radios.nth(0)).toBeChecked();
  await radios.nth(1).click({ position: { x: 18, y: 20 } });
  await expect(radios.nth(1)).toBeChecked({ timeout: 1200 });
  await expect(radios.nth(0)).not.toBeChecked();
  await radios.nth(2).click();
  await expect(radios.nth(2)).toBeChecked();
  expect(await readAnswers(page)).toHaveLength(0);
  await page.getByRole('button', { name: '提交', exact: true }).click();
  await expect(composer(page)).toBeVisible();
  expect(await readAnswers(page)).toEqual([
    {
      type: 'answer',
      id: 'question-1',
      value: { answers: [{ id: 'method', selected: ['按案件'] }] },
    },
  ]);
});

test('问询多选能连续勾选和取消，输入补充后翻页再返回不丢答案', async ({ page }) => {
  await openDecision(page, [files, method]);
  const boxes = page.getByRole('checkbox');
  await boxes.nth(0).click();
  await boxes.nth(1).click();
  await expect(boxes.nth(1)).toBeChecked({ timeout: 1200 });
  await boxes.nth(0).click();
  await expect(boxes.nth(0)).not.toBeChecked();
  await boxes.nth(2).press('Space');
  await expect(boxes.nth(2)).toBeChecked();
  const field = page.getByPlaceholder('输入你的答案');
  await field.pressSequentially('example');
  await expect(field).toHaveValue('example');
  await page.getByRole('button', { name: '下一题', exact: true }).last().click();
  await expect(page.getByRole('radio')).toHaveCount(3);
  await page.getByRole('button', { name: '上一题' }).click();
  await expect(boxes.nth(1)).toBeChecked();
  await expect(boxes.nth(2)).toBeChecked();
  await expect(field).toHaveValue('example');
  await page.getByRole('button', { name: '下一题', exact: true }).last().click();
  await page.getByRole('radio', { name: '按文种' }).click();
  await page.getByRole('button', { name: '提交', exact: true }).click();
  await expect(composer(page)).toBeVisible();
  expect(await readAnswers(page)).toEqual([
    {
      type: 'answer',
      id: 'question-1',
      value: {
        answers: [
          { id: 'files', selected: ['起诉状', '委托书'], custom: 'example' },
          { id: 'method', selected: ['按文种'] },
        ],
      },
    },
  ]);
});

test('问询发送失败后保留选择，允许修改和重试', async ({ page }) => {
  await openDecision(page, [method], true);
  await page.getByRole('radio', { name: '按案件' }).click();
  const confirm = page.getByRole('button', { name: '提交', exact: true });
  await confirm.click();
  await expect(page.getByText(/回答未送达/)).toBeVisible();
  await expect(page.getByRole('radio', { name: '按案件' })).toBeChecked();
  await expect(confirm).toBeEnabled({ timeout: 1200 });
  await page.getByRole('radio', { name: '按年度' }).click();
  await confirm.click();
  await expect(composer(page)).toBeVisible();
  expect((await readAnswers(page)).at(-1)).toMatchObject({
    id: 'question-1',
    value: { answers: [{ id: 'method', selected: ['按年度'] }] },
  });
});

test('SDK 接收前冻结发送，拒收保留原稿，重试后只有对应的回执能清空', async ({ page }) => {
  await page.goto('/tests/ui/fixtures/research.html?agent&embedded&newUser');
  const input = composer(page);
  await page.evaluate(() => Reflect.set(window, 'holdQuery', true));
  await input.fill('隔离样案的新消息');
  await input.press('Enter');
  await expect(input).not.toBeEditable();
  await input.press('Enter');
  const queries = () =>
    page.evaluate(() =>
      Reflect.get(window, 'researchCalls')
        .filter(
          (v: { name: string; args: { type: string } }) =>
            v.name === 'dsh_dispatch' && v.args.type === 'query',
        )
        .map((v: { args: { id: string } }) => v.args.id),
    );
  await expect.poll(queries).toHaveLength(1);
  const [first] = await queries();
  // The channel may announce readiness again while a receipt is still outstanding.
  await page.evaluate(() => Reflect.get(window, 'emitAgentEvent')({ type: 'ready' }));
  expect(await queries()).toEqual([first]);
  await page.evaluate(() =>
    Reflect.get(window, 'emitAgentEvent')({ type: 'failure', text: '模拟连接拒收' }),
  );
  await expect(input).toBeEditable();
  await expect(input).toHaveValue('隔离样案的新消息');
  await input.press('Enter');
  await expect.poll(queries).toHaveLength(2);
  const [, second] = await queries();
  await page.evaluate(
    (id) => Reflect.get(window, 'emitAgentEvent')({ type: 'accepted', id }),
    first,
  );
  await expect(input).not.toBeEditable();
  await expect(input).toHaveValue('隔离样案的新消息');
  await page.evaluate(
    (id) => Reflect.get(window, 'emitAgentEvent')({ type: 'accepted', id }),
    second,
  );
  await expect(input).toHaveValue('');
  await expect(input).toBeEditable();
});

test('会话排版沿用上游正文、工具行、气泡和输入区，宽表格与长代码不挤出窄屏', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 1280, height: 1080 });
  await page.addInitScript(() =>
    localStorage.setItem('anjian.assistant.primaryProvider', 'chatgpt'),
  );
  await page.goto('/tests/ui/fixtures/research.html?agent&embedded&newUser&efforts');
  const picker = page.locator('[data-model-seat] button').first();
  const menu = page.getByRole('menuitem', { name: /推理等级/ });
  await expect(picker).toContainText('gpt-6.3-astra');
  await picker.click();
  await menu.click();
  await page.getByRole('menuitemradio', { name: '高', exact: true }).click();
  await expect(picker).toContainText('高');
  const input = composer(page);
  await input.fill('请按材料清单整理可复用的模板，列出待核对的项目。');
  await input.press('Enter');
  await expect(page.locator('.dsh-answer')).toContainText('测试答复');
  await page.evaluate(() => {
    const emit = Reflect.get(window, 'emitAgentEvent');
    const row = (kind: string, values: object) =>
      emit({ type: 'entry', kind, time: Date.now(), ...values });
    row('artifacts', { paths: ['样案报告.docx'] });
    row('tool', { name: 'skill', text: 'office', call: 'office' });
    row('result', { call: 'office', text: '已加载' });
    row('tool', { name: 'pwsh', text: '核对副本并检查原件是否发生变化', call: 'check' });
    row('result', { call: 'check', code: 0 });
    row('assistant', {
      text: [
        '已核对 **21 份底本**，可从 `catalog.json` 查看每份文件的来源和状态。',
        '## 1. 模板库',
        '- **文书模板** 包含 6 份可用文档封面，均已删除样案中的姓名和联系方式。\n- **演示主题** 共有 7 份，保留原版式和页眉页脚。\n- 另有 2 份仅供参考，6 份 WPS 文件需要先转换格式。',
        '### 2. 核对结果',
        '| 类型 | 数量 | 用途 | 处理建议 |\n| --- | --- | --- | --- |\n| Word | 6 | 法律文书 | 使用副本 |\n| PPT | 7 | 汇报 | 检查备注 |',
        '原件保持不变。详情见 [样案报告.docx](样案报告.docx)。',
      ].join('\n\n'),
    });
  });
  const answer = page.locator('.dsh-answer').last();
  const first = page.locator('[data-tool="skill"]');
  const second = page.locator('[data-tool="pwsh"]');
  await expect(first).toBeVisible();
  await expect(answer.locator('table')).toBeVisible();
  const link = answer.getByRole('button', { name: '样案报告.docx' });
  await expect(link).toBeEnabled();
  await expect(page.locator('.assistant-usage')).toContainText('80.00%');
  await expect(first.getByText('office')).toHaveCSS('font-size', '13px');
  for (const theme of ['dark', 'light']) {
    await page.evaluate((value) => (document.documentElement.dataset.theme = value), theme);
    const actionTone = await page
      .locator('.dsh-output .out-primary')
      .evaluate((el) => getComputedStyle(el).color);
    await expect(link).toHaveCSS('color', actionTone);
    expect(actionTone).not.toBe(await answer.evaluate((el) => getComputedStyle(el).color));
    await expect(link).toHaveCSS('font-size', '14px');
    await input.focus();
    await page.screenshot({ path: info.outputPath(theme + '.png') });
    const high = picker.locator('[data-anjian-effort="high"]');
    const ink = await high.evaluate((el) => getComputedStyle(el).color);
    expect(ink).not.toBe(await picker.evaluate((el) => getComputedStyle(el).color));
    await picker.click();
    await expect(menu.locator('[data-anjian-effort]')).toHaveCSS('color', ink);
    await menu.click();
    const choices = page.getByRole('menuitemradio');
    await expect(choices).toHaveCount(6);
    const selected = choices.filter({ has: page.locator('[data-anjian-effort="high"]') });
    await expect(selected).toHaveAttribute('aria-checked', 'true');
    await expect(selected.locator('[data-anjian-effort]')).toHaveCSS('color', ink);
    const marks = await choices.locator('[data-anjian-effort]').evaluateAll((els) =>
      els.map((el) => {
        const icon = getComputedStyle(el, '::before');
        return { label: getComputedStyle(el).color, bar: icon.backgroundImage, tone: icon.color };
      }),
    );
    expect(new Set(marks.map((m) => m.label)).size).toBe(1);
    expect(new Set(marks.map((m) => m.bar)).size).toBe(6);
    expect(new Set(marks.slice(1).map((m) => m.tone)).size).toBe(5);
    expect(await high.evaluate((el) => getComputedStyle(el, '::before').backgroundImage)).toBe(
      marks[3].bar,
    );
    await page.screenshot({ path: info.outputPath('effort-' + theme + '.png') });
    await selected.click();
    const body = answer.locator('p').first();
    await expect(body).toHaveCSS('font-family', /Segoe UI.*Microsoft YaHei/);
    await expect(body).toHaveCSS('font-size', '14px');
    await expect(body).toHaveCSS('line-height', '24px');
    await expect(body).toHaveCSS(
      'color',
      theme === 'dark' ? 'rgb(229, 231, 235)' : 'rgb(39, 46, 55)',
    );
    await expect(body.locator('strong')).toHaveCSS('font-weight', '600');
    await expect(body.locator('code')).toHaveCSS('font-family', /Consolas/);
    await expect(body.locator('code')).toHaveCSS('font-size', '12.25px');
    await expect(answer.locator('h2')).toHaveCSS('font-size', '19px');
    await expect(answer.locator('h3')).toHaveCSS('font-size', '18px');
    await expect(answer.locator('li').nth(1)).toHaveCSS('margin-top', '6px');
    await expect(answer.locator('td').first()).toHaveCSS('line-height', '22px');
    await expect(answer.locator('td').first()).toHaveCSS('font-size', '13px');
    await expect(page.locator('.dsh-user').first()).toHaveCSS('line-height', '22px');
    await expect(input).toHaveCSS('font-size', '14px');
    await expect(input).toHaveCSS('line-height', '24px');
    const tool = (await first.boundingBox())!;
    const next = (await second.boundingBox())!;
    expect(next.y - tool.y - tool.height).toBeCloseTo(4, 0);
    expect((await answer.boundingBox())!.y - next.y - next.height).toBeCloseTo(12, 0);
  }
  await page.setViewportSize({ width: 420, height: 780 });
  await page.evaluate(() =>
    Reflect.get(
      window,
      'emitAgentEvent',
    )({
      type: 'entry',
      kind: 'assistant',
      time: Date.now(),
      text: '`' + 'segment/'.repeat(42) + '`\n\n```\n' + 'result '.repeat(35) + '\n```',
    }),
  );
  await expect(page.locator('.dsh-answer pre')).toBeVisible();
  await expect(input).toBeInViewport();
  const voice = page.locator('[data-composer-card] .chat-voice').first();
  for (const width of [320, 375, 420]) {
    await page.setViewportSize({ width, height: 780 });
    await expect
      .poll(async () => {
        const model = await picker.boundingBox();
        const mic = await voice.boundingBox();
        return !!model && !!mic && model.x + model.width <= mic.x && mic.x + mic.width <= width;
      })
      .toBe(true);
    await expect(picker).toBeInViewport();
  }
  await input.focus();
  await page.screenshot({ path: info.outputPath('narrow.png') });
  const latest = page.getByRole('button', { name: '回到底部' });
  await page.locator('.dsh-scroll').evaluate((el) => {
    el.scrollTop = 0;
  });
  await expect(latest).toBeInViewport();
  const arrow = (await latest.boundingBox())!;
  expect(arrow.y + arrow.height).toBeLessThan(
    (await page.locator('[data-composer-card]').boundingBox())!.y,
  );
  await page.screenshot({ path: info.outputPath('scroll.png') });
  await latest.click();
  await expect(latest).toHaveCount(0);
  await expect(page.locator('.dsh-answer pre')).toBeInViewport();
  expect(
    await page.locator('.dsh-scroll').evaluate((node) => node.scrollWidth - node.clientWidth),
  ).toBeLessThanOrEqual(1);
  expect(
    await page.locator('.dsh-table').evaluate((node) => node.scrollWidth > node.clientWidth),
  ).toBe(true);
});

test('SDK 任务清单可展开，结束后只跟随原对话，目标错误保留上游原因', async ({ page }) => {
  await page.goto('/tests/ui/fixtures/research.html?agent&embedded&newUser');
  const input = composer(page);
  await input.fill('测试任务');
  await input.press('Enter');
  await expect(page.locator('.dsh-answer')).toContainText('测试答复');
  await page.evaluate(() => {
    const emit = Reflect.get(window, 'emitAgentEvent');
    const row = (kind: string, values: object) =>
      emit({ type: 'entry', kind, time: Date.now(), ...values });
    emit({ type: 'status', status: 'running' });
    row('user', { text: '机构样案核对' });
    row('tool', { name: 'update_goal', call: 'update' });
    row('result', {
      call: 'update',
      failed: true,
      text: 'Error: complete and blocked require a direct human turn or the current goal round',
    });
    row('plan', { items: [{ content: '核对成品清单', status: 'in_progress' }] });
  });
  await expect(page.getByText('更新目标', { exact: true })).toBeVisible();
  const tool = page.locator('[data-tool="update_goal"]');
  await expect(tool).toHaveAttribute('data-state', 'error');
  await expect(tool.getByText('失败')).toBeAttached();
  await expect(page.getByText(/direct human turn/)).toHaveCount(0);
  await tool.getByRole('button', { name: '更新目标' }).click();
  await expect(page.getByText(/direct human turn/)).toBeVisible();
  const tasks = page.getByTestId('todo-panel');
  await expect(tasks).toHaveCount(1);
  await tasks.getByRole('button').click();
  await expect(tasks.getByText('核对成品清单')).toBeVisible();
  const panel = (await tasks.boundingBox())!;
  const card = (await page.locator('[data-composer-card]').boundingBox())!;
  expect(card.y - panel.y - panel.height).toBeCloseTo(6, 0);
  expect(panel.x - card.x).toBeCloseTo(16, 0);
  await page.evaluate(() => {
    const emit = Reflect.get(window, 'emitAgentEvent');
    emit({
      type: 'entry',
      kind: 'plan',
      time: Date.now(),
      items: [{ content: '核对成品清单', status: 'completed' }],
    });
    emit({ type: 'status', status: 'idle' });
  });
  await expect(page.locator('.dsh-bottom [data-testid="todo-panel"]')).toHaveCount(0);
  await expect(page.locator('.dsh-content [data-testid="todo-panel"]')).toContainText('1 已完成');
});

test('问询窄窗口深浅主题勾选可见，下一次请求没有上次的答案', async ({ page }) => {
  await page.setViewportSize({ width: 720, height: 680 });
  await openDecision(page, [files]);
  const chosen = page.getByRole('checkbox', { name: '答辩状' });
  for (const theme of ['dark', 'light']) {
    await page.evaluate((value) => {
      document.documentElement.dataset.theme = value;
    }, theme);
    await chosen.click();
    await expect(chosen).toBeChecked();
    const [ink, bg] = await chosen
      .locator('svg')
      .evaluate((svg) => [
        getComputedStyle(svg).color,
        getComputedStyle(svg.parentElement!, '::before').backgroundColor,
      ]);
    expect(ink).not.toBe(bg);
    await chosen.click();
    await expect(chosen).not.toBeChecked();
  }
  await chosen.click();
  await page.getByRole('button', { name: '提交', exact: true }).click();
  await expect(composer(page)).toBeVisible();
  await page.evaluate((files) => {
    const send = Reflect.get(window, 'emitAgentEvent');
    send({
      type: 'ask',
      kind: 'question',
      id: 'second',
      detail: { sessionId: 'fixture-agent', questions: [files] },
    });
  }, files);
  await expect(chosen).not.toBeChecked();
  await page.evaluate(() =>
    Reflect.get(window, 'emitAgentEvent')({ type: 'cancel', id: 'second' }),
  );
  await expect(composer(page)).toBeVisible();
  expect(await readAnswers(page)).toHaveLength(1);
});

test('审批只响应当前请求，不重复回答，发送失败后可以拒绝', async ({ page }) => {
  await page.goto('/tests/ui/fixtures/research.html?agent&embedded&newUser');
  await composer(page).fill('测试审批');
  await composer(page).press('Enter');
  await expect(page.locator('.dsh-answer')).toContainText('测试答复');
  await page.evaluate(() => {
    Reflect.set(window, 'failAnswerOnce', true);
    Reflect.get(
      window,
      'emitAgentEvent',
    )({
      type: 'ask',
      kind: 'approval',
      id: 'consent-1',
      detail: { toolName: 'read', reason: '读取模拟目录', args: { path: '样本文件' } },
    });
  });
  await expect(page.getByText('读取模拟目录')).toBeVisible();
  await page.getByRole('button', { name: '允许一次' }).click();
  await expect(page.getByText(/回答未送达/)).toBeVisible();
  await page.getByRole('button', { name: '拒绝' }).click();
  await expect(composer(page)).toBeVisible();
  expect(await readAnswers(page)).toEqual([
    { type: 'answer', id: 'consent-1', value: { allow: true } },
    { type: 'answer', id: 'consent-1', value: { allow: false } },
  ]);
});

async function agentQueries(page: Page) {
  return page.evaluate(() =>
    (
      Reflect.get(window, 'researchCalls') as {
        name: string;
        args: { type: string; id: string; text: string };
      }[]
    )
      .filter((v) => v.name === 'dsh_dispatch' && v.args.type === 'query')
      .map((v) => v.args),
  );
}
async function project(page: Page, event: Record<string, unknown>) {
  await page.evaluate((e) => Reflect.get(window, 'emitAgentEvent')(e), event);
}
async function openFixture(page: Page) {
  await page.goto('/tests/ui/fixtures/research.html?agent&embedded&newUser');
  const input = composer(page);
  await input.fill('开始隔离测试');
  await input.press('Enter');
  await expect(page.locator('.dsh-answer')).toContainText('测试答复');
  await page.evaluate(() => Reflect.set(window, 'holdQuery', true));
  return input;
}
test('独立助手的权限菜单可点击，完全权限须明确确认，取消不发送', async ({ page }) => {
  await page.goto('/tests/ui/fixtures/research.html?agent&general&newUser');
  await page.getByRole('button', { name: '案件助手', exact: true }).click();
  const trigger = page.locator('[data-permission-seat] button').first();
  await trigger.click();
  await expect(page.getByText('仅可查看', { exact: true })).toBeVisible();
  await page.getByText('完全权限', { exact: true }).click();
  const dialog = page
    .locator('[aria-modal=true]')
    .filter({ has: page.getByRole('checkbox') })
    .last();
  const confirm = dialog.getByRole('button', { name: '启用完全权限' });
  await expect(confirm).toBeDisabled();
  await dialog.getByText(/我已了解风险/).click();
  await expect(confirm).toBeEnabled();
  await dialog.getByRole('button', { name: '取消' }).click();
  await expect(trigger).toContainText('工作区内修改');
  expect(await agentQueries(page)).toHaveLength(0);
  await trigger.click();
  await page.getByText('仅可查看', { exact: true }).click();
  await expect
    .poll(async () => (await agentQueries(page)).map((q) => q.text))
    .toEqual(['/permission read-only']);
});
test('加号、斜线、技能和材料共用候选菜单，按光标替换，保留前后文', async ({ page }) => {
  await page.goto('/tests/ui/fixtures/research.html?agent&embedded&newUser');
  const input = composer(page);
  const options = page.getByRole('option');
  await page.getByRole('button', { name: '会话工具' }).click();
  await expect(options.filter({ hasText: '计划' })).toBeVisible();
  await input.press('Escape');
  await expect(options).toHaveCount(0);
  await input.fill('/sam');
  await expect(options.filter({ hasText: 'sample-only' })).toBeVisible();
  await expect(page.getByText('技能正文不应出现在菜单')).toHaveCount(0);
  await input.press('Tab');
  await expect(input).toHaveValue('/sample-only ');
  await input.fill('核对 末段');
  await input.evaluate((el) => (el as HTMLTextAreaElement).setSelectionRange(3, 3));
  await input.pressSequentially('@');
  await expect(options.filter({ hasText: '不要发送.pdf' })).toHaveCount(0);
  await options.filter({ hasText: '验收条件.docx' }).click();
  await expect(input).toHaveValue('核对 末段');
  await expect(page.locator('[data-composer-card] .dsh-mention-chip')).toContainText(
    '验收条件.docx',
  );
  await input.fill('');
  await page.getByRole('button', { name: '技能', exact: true }).click();
  await options.filter({ hasText: 'sample-only' }).click();
  await expect(input).toHaveValue('/sample-only ');
  expect(await agentQueries(page)).toHaveLength(0);
});
test('同文排队按消息编号移除，失败保留草稿及正在进行的任务', async ({ page }) => {
  const input = await openFixture(page);
  await project(page, { type: 'status', status: 'running' });
  const dock = page.locator('[data-queue-dock]');
  const stop = page.getByRole('button', { name: '停止任务', exact: true });
  const send = page.getByRole('button', { name: '排队发送', exact: true });
  await expect(stop).toBeVisible();
  for (const [n, message] of ['echo-1', 'echo-2'].entries()) {
    await input.fill('重复消息');
    await expect(stop).toHaveCount(0);
    await expect(send).toBeEnabled();
    if (n === 0) await send.click();
    else await input.press('Enter');
    await expect(page.getByRole('button', { name: '正在发送消息' })).toBeDisabled();
    await expect.poll(async () => (await agentQueries(page)).length).toBe(n + 2);
    const { id } = (await agentQueries(page))[n + 1];
    await project(page, { type: 'accepted', id, message });
    await expect(input).toHaveValue('');
  }
  await dock.getByRole('button').click();
  await expect(dock.getByRole('listitem')).toHaveCount(2);
  await project(page, {
    type: 'entry',
    kind: 'user',
    message: 'echo-2',
    text: '重复消息',
    time: Date.now(),
  });
  await expect(dock.getByRole('listitem')).toHaveCount(1);
  await expect(stop).toBeVisible();
  await input.fill('保留草稿');
  await input.press('Enter');
  await expect.poll(async () => (await agentQueries(page)).length).toBe(4);
  await project(page, { type: 'failure', id: (await agentQueries(page))[3].id, text: '本次拒收' });
  await expect(send).toBeEnabled();
  await page.evaluate(() => Reflect.set(window, 'failDispatchOnce', true));
  await input.press('Enter');
  await expect.poll(async () => (await agentQueries(page)).length).toBe(5);
  await expect(send).toBeEnabled();
  await expect(input).toHaveValue('保留草稿');
  await expect(dock.getByRole('listitem')).toHaveCount(1);
  await project(page, {
    type: 'entry',
    kind: 'user',
    message: 'echo-1',
    text: '重复消息',
    time: Date.now(),
  });
  await expect(dock).toHaveCount(0);
  await project(page, { type: 'status', status: 'idle' });
  await expect(input).toHaveValue('保留草稿');
});
test('目标编辑以指令回执为准，拒收能重试，完成后撤下目标栏', async ({ page }) => {
  const input = await openFixture(page);
  await input.fill('当前草稿');
  const goal = { id: 'mock-goal', objective: '核对原件', phase: 'active', revision: 1 };
  const dock = page.locator('[data-goal-bar]');
  await project(page, { type: 'goal', goal, activation: 'armed' });
  await dock.getByRole('button', { name: '编辑目标' }).click();
  await dock.locator('textarea').fill('改为核对副本');
  await dock.locator('textarea').press('Enter');
  await expect
    .poll(async () => (await agentQueries(page)).at(-1)?.text)
    .toBe('/goal edit 改为核对副本');
  await project(page, {
    type: 'accepted',
    id: (await agentQueries(page))[1].id,
    rejected: '拒收模拟',
  });
  await expect(dock).toContainText('拒收模拟');
  await expect(dock.locator('textarea')).toHaveValue('改为核对副本');
  await project(page, { type: 'status', status: 'idle' });
  await dock.getByRole('button', { name: '保存目标' }).click();
  await expect.poll(async () => (await agentQueries(page)).length).toBe(3);
  await project(page, { type: 'accepted', id: (await agentQueries(page))[2].id });
  await project(page, {
    type: 'goal',
    goal: { ...goal, objective: '改为核对副本', revision: 2 },
    activation: 'armed',
  });
  await project(page, { type: 'status', status: 'idle' });
  await expect(dock).toContainText('改为核对副本');
  await expect(input).toHaveValue('当前草稿');
  await project(page, {
    type: 'goal',
    goal: { ...goal, phase: 'complete', revision: 3 },
    activation: 'disarmed',
  });
  await expect(dock).toHaveCount(0);
});

test('本案引用只交文件标识，停止后迟到的答复不串入手动续问', async ({ page }) => {
  const input = await openFixture(page);
  await input.fill('@');
  await page.getByRole('option').filter({ hasText: '验收条件.docx' }).click();
  await expect(page.getByTitle('预览 验收条件.docx')).toBeVisible();
  await input.fill('请核对原件');
  await input.press('Enter');
  await expect.poll(async () => (await agentQueries(page)).length).toBe(2);
  const request = (await agentQueries(page))[1];
  expect(request).toMatchObject({
    text: '请核对原件',
    attachments: [{ id: 'file-a', digest: 'a'.repeat(64) }],
    paths: [],
  });
  expect(JSON.stringify(request)).not.toContain('虚构材料摘录');
  await project(page, { type: 'accepted', id: request.id, message: 'q1' });
  const entry = { type: 'entry', turn: 2, step: 1, time: Date.now() };
  await project(page, { ...entry, kind: 'user', text: '请核对原件', message: 'q1' });
  await project(page, { ...entry, kind: 'boundary', boundary: 'turn/start' });
  await project(page, { ...entry, kind: 'boundary', boundary: 'step/start' });
  await project(page, {
    ...entry,
    kind: 'tool',
    name: 'skill',
    text: 'sample-only',
    call: 'read-1',
  });
  await expect(page.locator('[data-tool=skill]')).toContainText('加载技能');
  await project(page, { ...entry, kind: 'result', call: 'read-1', text: '已加载' });
  await project(page, { ...entry, kind: 'assistant', text: '已收到第一段', message: 'r1' });
  await expect(page.locator('.dsh-answer').last()).toContainText('已收到第一段');
  await page.getByRole('button', { name: '停止任务', exact: true }).click();
  await project(page, { ...entry, kind: 'assistant', text: '旧连接的迟到消息', message: 'stale' });
  await expect(page.getByText('旧连接的迟到消息')).toHaveCount(0);
  expect(await agentQueries(page)).toHaveLength(2);
  await page.evaluate(() => Reflect.set(window, 'holdQuery', false));
  await input.fill('继续核对');
  await input.press('Enter');
  await expect(page.locator('.dsh-answer').last()).toContainText('测试答复');
  await expect(page.getByText('已收到第一段', { exact: true })).toBeVisible();
  const requests = await agentQueries(page);
  expect(requests).toHaveLength(3);
  expect(requests[2]).toMatchObject({ text: '继续核对', attachments: [], paths: [] });
  const sessions = await page.evaluate(() =>
    (Reflect.get(window, 'researchCalls') as { name: string; args: { session?: string } }[])
      .filter((c) => c.name === 'dsh_open')
      .map((c) => c.args.session),
  );
  // Cancel now keeps the original SDK process and its inbox, with no cold reopen.
  expect(sessions).toHaveLength(1);
  expect(
    await page.evaluate(() =>
      Reflect.get(window, 'researchCalls').filter(
        (c: { args: { operation?: string } }) => c.args.operation === 'cancel',
      ),
    ),
  ).toHaveLength(1);
});

test('案件内右栏显示本案概览、当事人和材料，切案后不串案，不自动发送', async ({ page }, info) => {
  await page.setViewportSize({ width: 1340, height: 850 });
  await page.goto('/tests/ui/fixtures/research.html?agent&embedded&newUser&twoCases');
  const panel = page.getByLabel('本案资料栏');
  await expect(panel).toContainText('青榆供货案（演示）');
  for (const field of [
    '示例案128',
    '示例法院',
    '示例承办法官',
    '模拟委托单位（被告）',
    '仅本案可见的核对说明',
  ]) {
    await expect(panel).toContainText(field);
  }
  await expect(panel).not.toContainText('乙案专属当事人');
  await expect(composer(page)).toHaveValue('');
  await page.screenshot({ path: info.outputPath('overview.png') });
  await panel.getByRole('button', { name: /查看本案材料/ }).click();
  await expect(panel).toContainText('验收条件.docx');
  await expect(panel).not.toContainText('不要发送.pdf');
  await page.getByRole('button', { name: '切换样案' }).click();
  await expect(panel).toContainText('乙案专属当事人');
  await expect(panel).toContainText('另一份案件摘要');
  await expect(panel).not.toContainText(/示例案128|模拟委托单位|验收条件|仅本案可见/);
  await page.setViewportSize({ width: 390, height: 800 });
  await expect(panel).toHaveCount(0);
  await page.getByRole('button', { name: '案卷', exact: true }).click();
  await expect(panel).toContainText('另一隔离样案');
  await panel.getByRole('button', { name: '收起案情栏' }).click();
  await expect(panel).toHaveCount(0);
  expect(await agentQueries(page)).toEqual([]);
});

test('编辑、删除与插话由真实编号回执决定，停止保留排队消息', async ({ page }) => {
  const input = await openFixture(page);
  await project(page, { type: 'status', status: 'running' });
  const dock = page.locator('[data-queue-dock]');
  for (const [n, message] of ['a', 'b', 'c'].entries()) {
    await input.fill('相同的补充');
    await input.press('Enter');
    await expect.poll(async () => (await agentQueries(page)).length).toBe(n + 2);
    await project(page, { type: 'accepted', id: (await agentQueries(page))[n + 1].id, message });
    await expect(input).toHaveValue('');
  }
  await dock.getByRole('button', { name: '3 条排队消息' }).click();
  const rows = dock.getByRole('listitem');
  await rows.first().getByLabel('编辑排队消息').click();
  const editor = dock.getByRole('textbox');
  await editor.fill('更改补充');
  await editor.press('Enter');
  await expect(rows.first()).toContainText('更改补充');
  await page.evaluate(() => Reflect.set(window, 'rejectControlOnce', true));
  await rows.nth(1).getByLabel('删除排队消息').click();
  await expect(page.getByText(/删除失败：/)).toBeVisible();
  await expect(rows).toHaveCount(3);
  await rows.nth(1).getByLabel('删除排队消息').click();
  await expect(rows).toHaveCount(2);
  await rows.last().getByLabel('插话发送').click();
  await expect(rows).toHaveCount(1);
  await page.getByRole('button', { name: '停止任务', exact: true }).click();
  await expect(rows.first()).toContainText('更改补充');
  await expect(rows.first().getByLabel('插话发送')).toBeDisabled();
  expect(await agentQueries(page)).toHaveLength(4);
  const controls = await page.evaluate(() =>
    Reflect.get(window, 'researchCalls')
      .filter((c: { args: { type?: string } }) => c.args.type === 'control')
      .map((c: { args: { operation: string; message: string } }) => [
        c.args.operation,
        c.args.message ?? '',
      ]),
  );
  expect(controls).toEqual([
    ['edit', 'a'],
    ['remove', 'b'],
    ['remove', 'b'],
    ['steer', 'c'],
    ['cancel', ''],
  ]);
});
