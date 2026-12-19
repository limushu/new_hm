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
  await page.locator('[data-model-seat] button').first().click();
  await page.getByRole('menuitem').filter({ hasText: service }).first().click();
  await sameShell(page);
  expect(await host!.evaluate((el) => el === document.querySelector('.assistant-layout'))).toBe(
    true,
  );
}
test('从本案切换智合再返回使用同一会话界面，隔离服务草稿并恢复原记录', async ({ page }) => {
  await page.goto('/tests/ui/fixtures/research.html?agent&embedded&newUser');
  await sameShell(page);
  await expect(page.locator('[data-model-seat] button').first()).toContainText('synthetic-chat');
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
