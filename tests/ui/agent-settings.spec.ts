import { test, expect } from '@playwright/test';
for (const [width, theme] of [
  [320, 'light'],
  [1366, 'dark'],
] as const) {
  test('个人与案件工作设置独立暂存、重置和校验 · ' + width, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto('/tests/ui/fixtures/research.html', { waitUntil: 'domcontentloaded' });
    await page.evaluate((theme) => {
      document.documentElement.dataset.theme = theme;
      const native = Reflect.get(window, '__TAURI_INTERNALS__');
      const invoke = native.invoke;
      const empty = { role: null, rule: '', retry: null, steps: null, planned: null, disabled: [] };
      const report = {
        model: '连接模型',
        workspace: empty,
        local: empty,
        version: 'version1',
        effective: { label: '通用协作', source: '默认设置', steps: 6, planned: 24, disabled: [] },
        roles: [
          ['general', '通用协作', '处理一般任务'],
          ['evidence', '证据核查', '逐项核对主张、相反证据与待补材料。区分另案归属和还款。'],
        ],
        capabilities: {
          history: 'messages',
          streaming: true,
          originals: true,
          collectReply: false,
        },
        tools: [
          { id: 'case.task.draft', title: '拟定待办', available: true },
          { id: 'user.ask', title: '请求补充' },
        ],
        adjustable: ['case.task.draft'],
      };
      native.invoke = async (name: string, args: Record<string, unknown>) => {
        if (name !== 'agent_settings') return invoke(name, args);
        const command = args.command as { action: string };
        if (command.action === 'save') {
          Reflect.set(window, 'settingsSaved', args);
          Object.assign(report, command);
        }
        return structuredClone(report);
      };
    }, theme);
    await page.getByRole('button', { name: '案件助手', exact: true }).click();
    const chat = page.getByRole('region', { name: '智合普通对话' });
    await chat.getByRole('button', { name: '打开智合官方登录页' }).click();
    const input = chat.getByLabel('普通对话问题');
    await input.fill('尚未发送');
    const dialog = page.getByRole('dialog', { name: '工作设置' });
    async function open() {
      await chat.getByRole('button', { name: /工作模式 ·/ }).click();
      await page.getByRole('button', { name: /工作设置/ }).click();
      await expect(dialog.getByLabel('工作规则')).toBeVisible();
    }
    await open();
    await dialog.getByLabel('工作规则').fill('不保存这句');
    await dialog.getByRole('button', { name: '取消' }).click();
    await open();
    await expect(dialog.getByLabel('工作规则')).toHaveValue('');
    await dialog.getByLabel(/工作角色/).selectOption('evidence');
    await dialog.getByLabel('工作规则').fill('逐笔还原本案转账');
    if (process.env.ANJIAN_NATIVE_VERIFY_DIR)
      await page.screenshot({
        path: process.env.ANJIAN_NATIVE_VERIFY_DIR + '/profile-' + width + '.png',
      });
    await dialog.getByLabel('自定义执行上限').check();
    await dialog.getByLabel('普通任务', { exact: true }).fill('7');
    await dialog.getByLabel('分步任务', { exact: true }).fill('5');
    const save = dialog.getByRole('button', { name: '保存设置' });
    await expect(save).toBeDisabled();
    await dialog.getByLabel('分步任务', { exact: true }).fill('11');
    await dialog.getByRole('button', { name: '个人设置' }).click();
    await dialog.getByLabel('发送前连接失败').selectOption('false');
    await dialog.getByText(/模型能力与工具/).click();
    await expect(dialog.getByLabel(/user\.ask/)).toBeDisabled();
    await dialog.getByLabel(/case\.task\.draft/).uncheck();
    await dialog.getByRole('button', { name: '本案设置' }).click();
    await expect(dialog.getByLabel(/case\.task\.draft/)).toBeDisabled();
    await expect(dialog.getByLabel('工作规则')).toHaveValue('逐笔还原本案转账');
    expect(
      await dialog.locator('.dialog-body').evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
    ).toBeTruthy();
    await save.click();
    expect(await page.evaluate(() => Reflect.get(window, 'settingsSaved'))).toMatchObject({
      caseId: 'case-fixture',
      provider: 'zhihe-main',
      connection: 'official-web',
      command: {
        version: 'version1',
        workspace: { disabled: ['case.task.draft'], retry: false },
        local: { role: 'evidence', rule: '逐笔还原本案转账', steps: 7, planned: 11 },
      },
    });
    await open();
    await dialog.getByRole('button', { name: '重置此页' }).click();
    await expect(dialog.getByLabel('工作规则')).toHaveValue('');
    await expect(dialog.getByLabel('自定义执行上限')).not.toBeChecked();
    await dialog.getByRole('button', { name: '取消' }).click();
    await expect(input).toHaveValue('尚未发送');
  });
}
