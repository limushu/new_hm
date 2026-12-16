import { expect, test, type Page } from '@playwright/test';
async function openServices(page: Page) {
  if (await page.getByRole('dialog', { name: '模型与服务', exact: true }).isVisible()) return;
  const d = page.getByRole('dialog', { name: '案件助手', exact: true });
  const picker = d.getByRole('button', { name: /连接 · / });
  if (await picker.count()) {
    await picker.click();
    await d.getByRole('button', { name: '服务选项' }).click();
  } else await d.getByRole('button', { name: '服务选项' }).click();
}
test('ChatGPT 套餐连接独立保存代理并可在本案委托智合', async ({ page }) => {
  await page.goto('/tests/ui/fixtures/research.html?newUser', { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: '案件助手', exact: true }).click();
  await openServices(page);
  await page.getByRole('combobox', { name: '研究服务', exact: true }).click();
  await page.getByRole('option', { name: /ChatGPT/ }).click();
  await page.getByRole('button', { name: '连接研究服务', exact: true }).click();
  const settings = page.getByRole('dialog', { name: 'ChatGPT 账号' });
  await expect(settings.getByPlaceholder('http://127.0.0.1:7888')).toBeVisible();
  await settings.getByLabel('ChatGPT 本机 HTTP 代理').fill('http://127.0.0.1:9001');
  await settings.getByRole('button', { name: '使用 ChatGPT 登录' }).click();
  await expect(settings.getByText(/tester@example.test/)).toBeVisible();
  await settings.getByRole('button', { name: '保存连接' }).click();
  const chat = page.getByRole('region', { name: 'ChatGPT · 个人套餐普通对话' });
  await chat.getByRole('checkbox', { name: '先检索类案' }).check();
  await chat.getByRole('button', { name: '连接研究服务' }).click();
  await chat.getByLabel('普通对话问题').fill('检索虚构样案');
  await chat.getByRole('button', { name: '发送给ChatGPT · 个人套餐' }).click();
  await expect(chat.locator('.ca-answer')).toBeVisible();
  const calls = (await page.evaluate(() => Reflect.get(window, 'researchCalls'))) as {
    name: string;
    args?: Record<string, unknown>;
  }[];
  expect(calls.find((c) => c.name === 'chatgpt_configure')?.args?.proxy).toBe(
    'http://127.0.0.1:9001',
  );
  expect(calls.filter((c) => c.name === 'model_send').at(-1)?.args).toMatchObject({
    provider: 'chatgpt',
    researchProvider: 'zhihe-main',
    caseId: 'case-fixture',
    connection: 'plan-connection',
  });
});
test('主模型可以单独委托远端研究并继续留在当前案件对话', async ({ page }) => {
  await page.goto('/tests/ui/fixtures/research.html?newUser', { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: '案件助手', exact: true }).click();
  const chat = page.getByRole('region', { name: 'DeepSeek普通对话' });
  await chat.getByRole('checkbox', { name: '先检索类案' }).check();
  await chat.getByRole('button', { name: '连接研究服务' }).click();
  await chat.getByLabel('普通对话问题').fill('研究验收单的证明力');
  await chat.getByRole('button', { name: '发送给DeepSeek' }).click();
  await expect(chat.locator('.ca-answer')).toBeVisible();
  expect(
    await page.evaluate(
      () =>
        Reflect.get(window, 'researchCalls')
          .filter((c: { name: string }) => c.name === 'model_send')
          .at(-1).args,
    ),
  ).toMatchObject({
    provider: 'deepseek',
    researchProvider: 'zhihe-main',
    researchFirst: true,
    caseId: 'case-fixture',
  });
  await expect(chat.getByRole('checkbox', { name: '先检索类案' })).not.toBeChecked();
});
test('普通对话切换模型不会带走前一个服务的内容，中断时保留可辨认的部分答复', async ({ page }) => {
  await page.goto('/tests/ui/fixtures/research.html', { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: '案件助手', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '案件助手', exact: true });
  const choose = async (label: string) => {
    await openServices(page);
    await page.getByRole('combobox', { name: '研究服务', exact: true }).click();
    await page.getByRole('option', { name: label, exact: true }).click();
  };
  const site = dialog.getByRole('region', { name: '智合普通对话' });
  await site.getByRole('button', { name: '打开智合官方登录页' }).click();
  await site.getByLabel('普通对话问题').fill('只给智合的代号');
  await site.getByRole('button', { name: '发送给智合' }).click();
  await expect(site.locator('.ca-answer')).toHaveText('收到');
  await choose('DeepSeek');
  const api = dialog.getByRole('region', { name: 'DeepSeek普通对话' });
  await expect(api.locator('.research-turn')).toHaveCount(0);
  await api.getByLabel('普通对话问题').fill('只给第二个模型');
  await api.getByRole('button', { name: '发送给DeepSeek' }).click();
  await expect(api.locator('.ca-answer')).toHaveText('第一段。第二段。');
  await api.getByRole('button', { name: '模型上下文，8%' }).click();
  await expect(api.getByRole('region', { name: '上下文用量明细' })).toContainText(
    '480 输入 + 160 输出 tokens',
  );
  await page.keyboard.press('Escape');
  await page.evaluate(() => Reflect.set(window, 'researchStreamMode', 'fail'));
  await api.getByLabel('继续追问').fill('中断测试');
  await api.getByRole('button', { name: '发送给DeepSeek' }).click();
  await expect(api.locator('.research-turn').last()).toContainText('仅收到部分答复');
  await expect(api.locator('.ca-answer').last()).toHaveText('第一段。');
  await expect(
    api.locator('.research-turn').last().getByRole('button', { name: '提取待办' }),
  ).toHaveCount(0);
  const requests = await page.evaluate(() =>
    (Reflect.get(window, 'researchCalls') as { name: string; args: Record<string, unknown> }[])
      .filter((c) => c.name === 'model_send')
      .map((c) => c.args),
  );
  expect(requests).toHaveLength(3);
  expect(requests[1]).toMatchObject({ provider: 'deepseek', conversationId: null, history: [] });
  expect(JSON.stringify(requests.slice(1))).not.toContain('只给智合的代号');
  await choose('智合 · 主站普通对话');
  await expect(site.getByRole('button', { name: /模型上下文，本机 / })).toBeVisible();
  await expect(site.locator('.research-turn')).toHaveCount(1);
  await expect(site.locator('.research-turn')).toContainText('只给智合的代号');
});
test('确认发送、服务隔离与归档', async ({ page }) => {
  await page.goto('/tests/ui/fixtures/research.html', { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: '案件助手', exact: true }).click();
  const d = page.getByRole('dialog', { name: '案件助手', exact: true });
  await openServices(page);
  await page.getByRole('combobox', { name: '研究服务', exact: true }).click();
  await page.getByRole('option', { name: '智合 · 数字员工', exact: true }).click();
  await d.getByRole('button', { name: '梳理争点', exact: true }).click();
  await d.getByText('添加材料摘录', { exact: true }).click();
  await d.getByPlaceholder('也可以粘贴其他材料的相关段落').fill('第一轮的脱敏摘录');
  const logs = () =>
    page.evaluate(
      () =>
        Reflect.get(window, 'researchCalls') as { name: string; args: Record<string, unknown> }[],
    );
  await d.getByRole('button', { name: '预览本次提问' }).click();
  expect(await logs()).toEqual([]);
  await expect(d.locator('.research-preview')).toContainText('第一轮的脱敏摘录');
  await d.getByRole('button', { name: '确认发送' }).click();
  await expect(d.locator('.research-turn')).toContainText('虚构研究答复');
  expect(JSON.stringify((await logs())[0])).not.toContain('不应披露的案名');
  await d.getByRole('button', { name: '保存到本案材料' }).click();
  expect((await logs())[1].name).toBe('create_text_document');
  await openServices(page);
  await page.getByRole('combobox', { name: '研究服务', exact: true }).click();
  await page.getByRole('option', { name: 'DeepSeek', exact: true }).click();
  await openServices(page);
  await page.getByRole('button', { name: '材料研究模式' }).click();
  await expect(d.locator('.research-turn')).toHaveCount(0);
  await d.getByPlaceholder('例如：本案的主要争点是什么？哪些事实还需要举证？').fill('另一个问题');
  await d.getByRole('button', { name: '预览本次提问' }).click();
  await d.getByRole('button', { name: '确认发送' }).click();
  await expect.poll(async () => (await logs()).length).toBe(3);
  expect((await logs())[2].args).toMatchObject({
    provider: 'deepseek',
    history: [],
    input: { question: '另一个问题', files: [] },
  });
  await d.getByRole('button', { name: '用 智合 · 数字员工 复核' }).click();
  await expect(d.getByRole('status')).toContainText('确认后才会发送');
  expect((await logs()).length).toBe(3);
  await d.getByRole('button', { name: '预览本次提问' }).click();
  await expect(d.locator('.research-preview')).toContainText('请复核这份初稿');
  expect((await logs()).length).toBe(3);
});
test('本案材料、停止、手动重发和重启恢复', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const open = async () => {
    await page.getByRole('button', { name: '案件助手', exact: true }).click();
    const d = page.getByRole('dialog', { name: '案件助手', exact: true });
    await openServices(page);
    await page.getByRole('combobox', { name: '研究服务', exact: true }).click();
    await page.getByRole('option', { name: 'DeepSeek', exact: true }).click();
    await openServices(page);
    await page.getByRole('button', { name: '材料研究模式' }).click();
    return d;
  };
  const logs = () =>
    page.evaluate(
      () =>
        Reflect.get(window, 'researchCalls') as {
          name: string;
          args: { input: { files: { name: string }[] }; history: unknown[] };
        }[],
    );
  await page.goto('/tests/ui/fixtures/research.html', { waitUntil: 'domcontentloaded' });
  let d = await open();
  await d.getByLabel('研究问题', { exact: true }).fill('核对验收条款');
  await d.getByText('附加本案材料', { exact: true }).click();
  await d.getByRole('checkbox', { name: /验收条件/ }).check();
  await expect(d.getByRole('checkbox', { name: /不要发送|已删除材料/ })).toHaveCount(0);
  await d.getByRole('button', { name: '预览本次提问' }).click();
  await expect(d.locator('.research-preview')).toContainText('验收条件.docx');
  expect(await logs()).toEqual([]);
  await page.evaluate(() => Reflect.set(window, 'researchStreamMode', 'hold'));
  await d.getByRole('button', { name: '确认发送' }).click();
  await expect(d.locator('.research-turn')).toContainText('第一段。');
  await d.getByRole('button', { name: '停止生成' }).click();
  await expect(d.locator('.research-turn')).toContainText('已停止接收');
  expect((await logs())[0].args.input.files.map((f) => f.name)).toEqual(['验收条件.docx']);
  expect(JSON.stringify(await logs())).not.toContain('不应披露的案名');
  await page.reload();
  d = await open();
  await expect(d.locator('.research-turn')).toContainText('第一段。');
  expect(await logs()).toEqual([]);
  await d.getByRole('button', { name: '重新准备这条提问' }).click();
  await d.getByRole('button', { name: '预览本次提问' }).click();
  await page.evaluate(() => Reflect.set(window, 'researchStreamMode', 'fail'));
  await d.getByRole('button', { name: '确认发送' }).click();
  await expect(d.locator('.research-turn').last()).toContainText('模拟连接中断');
  expect((await logs()).length).toBe(1);
  expect((await logs())[0].args.history).toEqual([]);
  await page.evaluate(() => Reflect.set(window, 'researchStreamMode', 'normal'));
  await d.getByRole('button', { name: '重新准备这条提问' }).click();
  await d.getByRole('button', { name: '预览本次提问' }).click();
  await d.getByRole('button', { name: '确认发送' }).click();
  await expect(d.locator('.research-turn').last()).toContainText('第一段。第二段。');
  await d.getByLabel('研究问题', { exact: true }).fill('继续这一点');
  await d.getByRole('button', { name: '预览本次提问' }).click();
  await expect(d.locator('.research-preview')).toContainText('随本次发送的历史 · 1 轮');
  await d.getByRole('button', { name: '确认发送' }).click();
  await expect.poll(async () => (await logs()).length).toBe(3);
  expect((await logs())[2].args.history).toHaveLength(1);
  await expect(d.getByRole('button', { name: '新对话' })).toBeEnabled();
  await d.getByRole('button', { name: '新对话' }).click();
  await page.getByRole('button', { name: '清除本机对话' }).click();
  await expect(d.locator('.research-turn')).toHaveCount(0);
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
  await page.goto('/tests/ui/fixtures/research.html', { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: '案件助手', exact: true }).click();

  const chat = page.getByRole('region', { name: '智合普通对话' });
  await expect(chat.getByRole('button', { name: '允许智能体查阅本案材料' })).toHaveAttribute(
    'aria-pressed',
    'false',
  );
  await chat.getByLabel('普通对话问题').fill('记住青竹');
  await expect(chat.getByRole('button', { name: '发送给智合' })).toBeDisabled();
  await chat.getByRole('button', { name: '打开智合官方登录页' }).click();
  await chat.getByRole('button', { name: '发送给智合' }).click();
  await expect(chat.locator('.research-turn')).toContainText('收到');
  await chat.getByLabel('继续追问').fill('哪两个字？');
  await chat.getByRole('button', { name: '发送给智合' }).click();
  await expect(chat.locator('.research-turn').last()).toContainText('青竹');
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
  await chat.getByLabel('继续追问').fill('只发送一次');
  await chat.getByRole('button', { name: '发送给智合' }).click();
  await expect(chat.getByRole('log').getByText('思考中', { exact: true })).toBeVisible();
  await expect(chat.locator('.ca-dock').getByRole('alert')).toHaveCount(0);
  await expect(chat.locator('.research-turn')).toHaveCount(2);
  await expect(chat.locator('.ca-answer').last()).toHaveText('稍后完成的原答复');
  await expect(chat.getByText('思考中', { exact: true })).toHaveCount(0);
  const requests = await page.evaluate(() =>
    (Reflect.get(window, 'researchCalls') as { name: string; args: Record<string, unknown> }[])
      .filter((c) => c.name === 'model_send')
      .map((c) => c.args),
  );
  expect(requests[3].collectRequestId).toBe(requests[2].requestId);
  expect(requests.filter((r) => !r.collectRequestId)).toHaveLength(3);
});
