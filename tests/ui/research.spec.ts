import { expect, test, type Page } from '@playwright/test';
async function openServices(page: Page) {
  if (await page.getByRole('dialog', { name: '模型与服务', exact: true }).isVisible()) return;
  await page.locator('[data-model-seat] button').first().click();
  await page.getByRole('menuitem').filter({ hasText: '模型与服务' }).click();
}
test('ChatGPT 套餐连接独立保存代理，智合接续原对话时不默认转发消息', async ({ page }) => {
  await page.goto('/tests/ui/fixtures/research.html?agent&embedded&newUser');
  const choose = async (service: string) => {
    await page.locator('[data-model-seat] button').first().click();
    await page.getByRole('menuitem').filter({ hasText: service }).first().click();
  };
  await choose('ChatGPT');
  const settings = page.getByRole('dialog', { name: 'ChatGPT 账号' });
  await expect(settings.getByPlaceholder('http://127.0.0.1:7888')).toBeVisible();
  await settings.getByLabel('ChatGPT 本机 HTTP 代理').fill('http://127.0.0.1:9001');
  await settings.getByRole('button', { name: '使用 ChatGPT 登录' }).click();
  await expect(settings.getByText(/tester@example.test/)).toBeVisible();
  await settings.getByRole('button', { name: '保存连接' }).click();
  await expect(settings).not.toBeVisible();
  await choose('ChatGPT');
  const ask = page.getByLabel('向案件助手提问');
  await expect(page.locator('[data-model-seat] button').first()).toContainText('plan-model');
  await ask.fill('只给套餐模型的提问');
  await ask.press('Enter');
  await expect(page.locator('.dsh-answer')).toContainText('测试答复');
  await choose('智合 · 主站普通对话');
  await page.getByRole('button', { name: '登录智合' }).click();
  await expect(page.getByRole('button', { name: '主站对话', exact: true })).toBeVisible();
  await ask.fill('查找类案');
  await ask.press('Enter');
  await expect(page.locator('.dsh-answer')).toHaveText(['测试答复', '收到']);
  const calls = (await page.evaluate(() => Reflect.get(window, 'researchCalls'))) as {
    name: string;
    args?: Record<string, unknown>;
  }[];
  expect(calls.find((c) => c.name === 'chatgpt_configure')?.args?.proxy).toBe(
    'http://127.0.0.1:9001',
  );
  expect(calls.find((c) => c.name === 'dsh_open')?.args).toMatchObject({
    route: { provider: 'chatgpt', connection: 'plan-connection' },
    caseId: 'case-fixture',
  });
  const site = calls.filter((c) => c.name === 'model_send');
  expect(site).toHaveLength(1);
  expect(site[0].args).toMatchObject({
    provider: 'zhihe-main',
    caseId: 'case-fixture',
    input: { question: '查找类案', files: [] },
    history: [],
  });
  expect(JSON.stringify(site)).not.toContain('只给套餐模型的提问');
});
async function selectService(page: Page, service: string) {
  await page.locator('[data-model-seat] button').first().click();
  await page.getByRole('menuitem').filter({ hasText: service }).first().click();
}
const activity = (page: Page) =>
  page.evaluate(
    () => Reflect.get(window, 'researchCalls') as { name: string; args: Record<string, unknown> }[],
  );
async function emit(page: Page, event: Record<string, unknown>) {
  await page.evaluate((e) => Reflect.get(window, 'emitAgentEvent')(e), event);
}
const queries = async (page: Page) =>
  (await activity(page)).filter((c) => c.name === 'dsh_dispatch' && c.args.type === 'query');

test('在当前案件显式选择数字员工检索，回到原模型保留原草稿与会话', async ({ page }) => {
  await page.goto('/tests/ui/fixtures/research.html?agent&embedded&newUser');
  const ask = page.getByLabel('向案件助手提问');
  await ask.fill('只在主模型中保存');
  await ask.press('Enter');
  await expect(page.locator('.dsh-answer')).toContainText('测试答复');
  await ask.fill('待核验的原草稿');
  await selectService(page, '智合 · 数字员工');
  await expect(page.getByRole('button', { name: 'dispatch_task' })).toBeVisible();
  expect((await activity(page)).filter((c) => c.name === 'research_call')).toHaveLength(0);
  await ask.fill('研究验收单的证明力');
  await ask.press('Enter');
  await expect(page.locator('.dsh-answer')).toContainText('虚构研究答复');
  const tools = (await activity(page)).filter((c) => c.name === 'research_call');
  expect(tools).toHaveLength(1);
  expect(JSON.stringify(tools[0].args)).toContain('研究验收单的证明力');
  expect(JSON.stringify(tools[0].args)).not.toMatch(/只在主模型|待核验的原草稿|青榆供货案/);
  await selectService(page, 'DeepSeek');
  await expect(ask).toHaveValue('待核验的原草稿');
  await expect(page.locator('.dsh-answer')).toContainText('测试答复');
  await expect(page.locator('.dsh-current')).toContainText('青榆供货案');
  expect(await queries(page)).toHaveLength(1);
});

test('服务切换隔离，连接中断保留已接收答复并明确标记失败', async ({ page }) => {
  await page.goto('/tests/ui/fixtures/research.html?agent&embedded');
  const ask = page.getByLabel('向案件助手提问');
  await page.getByRole('button', { name: '登录智合' }).click();
  await expect(page.getByRole('button', { name: '主站对话', exact: true })).toBeVisible();
  await ask.fill('只给智合的代号');
  await ask.press('Enter');
  await expect(page.locator('.dsh-answer')).toContainText('收到');
  await selectService(page, 'DeepSeek');
  await page.evaluate(() => Reflect.set(window, 'holdQuery', true));
  await ask.fill('中断测试');
  await ask.press('Enter');
  await expect.poll(async () => (await queries(page)).length).toBe(1);
  const [query] = await queries(page);
  expect(JSON.stringify(query)).not.toContain('只给智合的代号');
  await emit(page, { type: 'accepted', id: query.args.id, message: 'one' });
  await emit(page, {
    type: 'entry',
    kind: 'user',
    message: 'one',
    text: '中断测试',
    time: Date.now(),
  });
  await emit(page, {
    type: 'entry',
    kind: 'assistant',
    message: 'two',
    text: '第一段。',
    time: Date.now(),
  });
  await emit(page, { type: 'fatal', text: '模拟连接中断' });
  await expect(page.locator('.dsh-answer').last()).toContainText('第一段。');
  await expect(page.getByText(/模拟连接中断|服务异常|连接失败|未能完成/).first()).toBeVisible();
  await selectService(page, '智合 · 主站普通对话');
  await expect(page.locator('.dsh-answer')).toHaveText(['收到', '第一段。']);
  await expect(page.locator('.dsh-user')).toHaveText(['只给智合的代号', '中断测试']);
  expect((await activity(page)).filter((c) => c.name === 'model_send')).toHaveLength(1);
});

test('成品须核对本案和文件版本，取消后可重试，仅成功回执显示归档', async ({ page }) => {
  await page.goto('/tests/ui/fixtures/research.html?agent&embedded&newUser');
  const ask = page.getByLabel('向案件助手提问');
  await ask.fill('制作隔离样案报告');
  expect(await queries(page)).toEqual([]);
  await ask.press('Enter');
  await expect(page.locator('.dsh-answer')).toContainText('测试答复');
  await emit(page, {
    type: 'entry',
    kind: 'artifacts',
    paths: ['样案报告.docx'],
    time: Date.now(),
  });
  const button = page.getByRole('button', { name: /归入「青榆供货案/ });
  await expect(button).toBeEnabled();
  const archived = async () =>
    (await activity(page)).filter((c) => c.name === 'archive_assistant_output');
  expect(await archived()).toEqual([]);
  await page.evaluate(() => Reflect.set(window, 'declineArchive', true));
  await button.click();
  await expect(page.locator('.dsh-receipt')).toHaveCount(0);
  await expect(button).toBeEnabled();
  await page.evaluate(() => Reflect.set(window, 'declineArchive', false));
  await button.click();
  await expect(page.locator('.dsh-receipt')).toContainText('已归入「青榆供货案（演示）」材料');
  await expect(
    page.locator('.dsh-receipt').getByRole('button', { name: '查看归档件' }),
  ).toBeVisible();
  expect(await archived()).toHaveLength(2);
  expect((await archived())[1].args).toMatchObject({
    caseId: 'case-fixture',
    session: 'fixture-agent',
    caseTitle: '青榆供货案（演示）',
    file: { name: '样案报告.docx', sha256: 'b'.repeat(64) },
  });
  expect(await queries(page)).toHaveLength(1);
});

test('窄屏只引用本案材料，拒收保留原草稿，手动重发并恢复历史不重发', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/tests/ui/fixtures/research.html?agent&embedded&newUser');
  const ask = page.getByLabel('向案件助手提问');
  await ask.fill('@');
  await expect(page.getByRole('option').filter({ hasText: /不要发送|已删除材料/ })).toHaveCount(0);
  await page.getByRole('option').filter({ hasText: '验收条件.docx' }).click();
  await expect(page.getByTitle('预览 验收条件.docx')).toBeVisible();
  await ask.fill('核对验收条款');
  await page.evaluate(() => Reflect.set(window, 'failDispatchOnce', true));
  await ask.press('Enter');
  await expect.poll(async () => (await queries(page)).length).toBe(1);
  await expect(ask).toHaveValue('核对验收条款');
  await expect(page.getByTitle('预览 验收条件.docx')).toBeVisible();
  await ask.press('Enter');
  await expect(page.locator('.dsh-answer')).toContainText('测试答复');
  const requests = await queries(page);
  expect(requests).toHaveLength(2);
  for (const request of requests)
    expect(request.args).toMatchObject({
      text: '核对验收条款',
      attachments: [{ id: 'file-a', digest: 'a'.repeat(64) }],
    });
  expect(JSON.stringify(requests)).not.toMatch(/虚构材料摘录|青榆供货案/);
  await selectService(page, '智合 · 数字员工');
  await expect(page.locator('.dsh-answer')).toHaveCount(0);
  await selectService(page, 'DeepSeek');
  await expect(page.locator('.dsh-answer')).toContainText('测试答复');
  expect(await queries(page)).toHaveLength(2);
});

test('主站的本机草稿可以独立保存，不转发给数字员工', async ({ page }) => {
  await page.goto('/tests/ui/fixtures/research.html', { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: '案件助手', exact: true }).click();
  await openServices(page);
  const dialog = page.getByRole('dialog', { name: '模型与服务' });
  await dialog.getByText('本机提问草稿', { exact: true }).click();
  await expect(dialog.getByRole('note')).toContainText('不会从这里发送');
  await dialog.getByPlaceholder('写下希望智合研究的问题').fill('请梳理这份材料');
  await dialog.getByText('附加本案材料', { exact: true }).click();
  await dialog.getByRole('checkbox', { name: /验收条件/ }).check();
  await dialog.getByRole('button', { name: '预览提问草稿' }).click();
  await expect(dialog.locator('.research-preview')).toContainText('虚构材料摘录');
  await expect(dialog.getByRole('button', { name: '确认发送' })).toHaveCount(0);
  expect(await page.evaluate(() => Reflect.get(window, 'researchCalls'))).toEqual([]);
  await dialog.getByRole('button', { name: '保存草稿到本案材料' }).click();
  await expect(dialog.getByLabel('智合主站提问草稿').getByRole('status')).toContainText(
    '尚未向智合发送',
  );
  expect(
    await page.evaluate(() =>
      (Reflect.get(window, 'researchCalls') as { name: string }[]).map((c) => c.name),
    ),
  ).toEqual(['create_text_document']);
});
test('主站在一次登录后用同一个会话追问，只发当前文字', async ({ page }) => {
  await page.goto('/tests/ui/fixtures/research.html?agent&embedded');
  const chat = page.locator('.dsh');
  const ask = chat.getByLabel('向案件助手提问');
  const send = chat.getByRole('button', { name: '发送', exact: true });
  await ask.fill('记住青竹');
  await chat.getByRole('button', { name: '登录智合' }).click();
  await expect(chat.getByRole('button', { name: '主站对话', exact: true })).toBeVisible();
  await send.click();
  await expect(chat.locator('.dsh-answer')).toContainText('收到');
  await ask.fill('哪两个字？');
  await send.click();
  await expect(chat.locator('.dsh-answer').last()).toContainText('青竹');
  expect(await page.evaluate(() => Reflect.get(window, 'researchCalls'))).toEqual([
    { name: 'model_connect' },
    {
      name: 'model_send',
      args: {
        caseId: 'case-fixture',
        conversationId: null,
        provider: 'zhihe-main',
        connection: 'official-web',
        requestId: expect.any(String),
        display: { question: '记住青竹', refs: [] },
        input: { question: '记住青竹', files: [] },
        history: [],
      },
    },
    {
      name: 'model_send',
      args: {
        caseId: 'case-fixture',
        conversationId: 'fixture-main',
        provider: 'zhihe-main',
        connection: 'official-web',
        requestId: expect.any(String),
        display: { question: '哪两个字？', refs: [] },
        input: { question: '哪两个字？', files: [] },
        history: [],
      },
    },
  ]);
  await page.evaluate(() => Reflect.set(window, 'mainInterrupted', true));
  await ask.fill('只发送一次');
  await send.click();
  await expect(chat.locator('.dsh-answer').last()).toContainText('稍后完成的原答复');
  await expect(chat.locator('.dsh-answer')).toHaveCount(3);
  const requests = await page.evaluate(() =>
    (Reflect.get(window, 'researchCalls') as { name: string; args: Record<string, unknown> }[])
      .filter((c) => c.name === 'model_send')
      .map((c) => c.args),
  );
  expect(requests[3].collectRequestId).toBe(requests[2].requestId);
  expect(requests.filter((r) => !r.collectRequestId)).toHaveLength(3);
});
