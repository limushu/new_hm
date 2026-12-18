import { test, expect, type Page } from '@playwright/test';

const composer = (page: Page) => page.getByLabel('向案件助手提问');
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
  await page.getByTitle('切换模型').click();
  await page.getByRole('option').filter({ hasText: service }).first().click();
  await sameShell(page);
  expect(await host!.evaluate((el) => el === document.querySelector('.assistant-layout'))).toBe(
    true,
  );
}
test('从本案切换智合再返回使用同一会话界面，隔离服务草稿并恢复原记录', async ({ page }) => {
  await page.goto('/tests/ui/fixtures/research.html?agent&embedded&newUser');
  await sameShell(page);
  await expect(page.getByTitle('切换模型')).toContainText('synthetic-chat');
  await composer(page).fill('原会话问题');
  await composer(page).press('Enter');
  await expect(page.locator('.dsh-answer')).toContainText('测试答复');
  await composer(page).fill('不要发给智合');
  await change(page, '智合 · 主站普通对话');
  await expect(composer(page)).toHaveValue('');
  await page.getByRole('button', { name: '登录智合' }).click();
  await expect(page.getByRole('button', { name: '主站对话', exact: true })).toBeVisible();
  await composer(page).fill('@');
  await page.getByRole('option').filter({ hasText: '验收条件.docx' }).click();
  await expect(page.getByTitle('预览 验收条件.docx')).toBeVisible();
  await composer(page).fill('请核对');
  await composer(page).press('Enter');
  await expect(page.locator('.dsh-answer')).toContainText('收到');
  await composer(page).fill('智合草稿');
  await change(page, 'DeepSeek');
  await expect(page.locator('.dsh-answer')).toContainText('测试答复');
  await expect(composer(page)).toHaveValue('不要发给智合');
  await change(page, '智合 · 主站普通对话');
  await expect(composer(page)).toHaveValue('智合草稿');
  await expect(page.locator('.dsh-answer')).toContainText('收到');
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
test('从保存的智合偏好启动，窄窗口也保留同一输入区', async ({ page }) => {
  await page.setViewportSize({ width: 720, height: 760 });
  await page.goto('/tests/ui/fixtures/research.html?agent&embedded');
  await sameShell(page);
  await expect(page.getByTitle('切换模型')).toContainText('智合');
  await change(page, 'DeepSeek');
  await expect(page.getByTitle('切换模型')).toContainText('synthetic-chat');
  await page.reload();
  await sameShell(page);
  await expect(page.getByTitle('切换模型')).toContainText('synthetic-chat');
});

test('从模型与服务切到智合，服务问询只接收原请求，切换时保留侧栏', async ({ page }, info) => {
  await page.goto('/tests/ui/fixtures/research.html?agent&embedded&newUser');
  await sameShell(page);
  await page.getByRole('button', { name: '展开本案会话' }).click();
  const sidebar = page.getByRole('navigation', { name: '本案会话' });
  await expect(sidebar).toBeVisible();
  await page.getByTitle('切换模型').click();
  await page.getByRole('option', { name: '模型与服务' }).click();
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
  await page.getByTitle('切换模型').click();
  await page.getByRole('option').filter({ hasText: '智合 · 主站普通对话' }).click();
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

test('切换思考强度保留会话与草稿，子任务和推理不重复计数', async ({ page }) => {
  await page.addInitScript(() =>
    localStorage.setItem('anjian.assistant.primaryProvider', 'chatgpt'),
  );
  await page.goto('/tests/ui/fixtures/research.html?agent&embedded&efforts');
  const picker = page.getByTitle('切换模型');
  await expect(picker).toContainText('gpt-6.3-astra');
  const ask = composer(page);
  async function effort(label: string) {
    await picker.click();
    await expect(page.getByRole('option').filter({ hasText: '关闭' })).toHaveCount(0);
    await page.getByRole('option').filter({ hasText: label }).first().click();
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
