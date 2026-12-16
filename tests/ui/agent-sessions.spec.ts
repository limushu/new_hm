import { expect, test } from '@playwright/test';
test('新话题切换中不吞首句，切换失败保留原草稿', async ({ page }) => {
  await page.goto('/tests/ui/fixtures/research.html', { waitUntil: 'domcontentloaded' });
  await page.evaluate(() => {
    const native = Reflect.get(window, '__TAURI_INTERNALS__');
    const invoke = native.invoke;
    native.invoke = (name: string, args: unknown) =>
      name === 'model_reset'
        ? new Promise<void>((resolve, reject) => {
            Reflect.set(window, 'finishReset', (success: boolean) =>
              success ? resolve() : reject(new Error('切换失败')),
            );
          })
        : invoke(name, args);
  });
  await page.getByRole('button', { name: '案件助手', exact: true }).click();
  const chat = page.getByRole('region', { name: '智合普通对话' });
  await chat.getByRole('button', { name: '打开智合官方登录页' }).click();
  const input = chat.locator('textarea[aria-autocomplete="list"]');
  await input.fill('旧话题第一句');
  await chat.getByRole('button', { name: '发送给智合' }).click();
  await expect(chat.locator('.ca-answer')).toHaveCount(1);
  await input.fill('尚未发送的旧草稿');
  for (const success of [false, true]) {
    await chat.getByRole('button', { name: '新会话', exact: true }).click();
    await expect(input).toBeDisabled();
    await page.evaluate((ok) => Reflect.get(window, 'finishReset')(ok), success);
    if (!success) {
      await expect(input).toBeEnabled();
      await expect(input).toHaveValue('尚未发送的旧草稿');
    }
  }
  await input.fill('新话题第一句');
  await chat.getByRole('button', { name: '发送给智合' }).click();
  await expect(chat.locator('.ca-answer')).toHaveCount(1);
  await expect(chat).toContainText('新话题第一句');
  await expect(chat).not.toContainText('尚未发送的旧草稿');
});
for (const width of [320, 1366]) {
  test('已保存回答纠错、会话改名置顶、归档恢复 · ' + width, async ({ page }) => {
    await page.setViewportSize({ width, height: 780 });
    await page.goto('/tests/ui/fixtures/research.html', { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: '案件助手', exact: true }).click();
    const chat = page.getByRole('region', { name: '智合普通对话' });
    await chat.getByRole('button', { name: '打开智合官方登录页' }).click();
    const input = chat.locator('textarea[aria-autocomplete="list"]');
    const title = '核实 18 万元款项范围';
    const note = '其中 3 万元属于另案，与还款无关。';
    await input.fill(title);
    await chat.getByRole('button', { name: '发送给智合' }).click();
    await expect(chat.locator('.ca-answer')).toHaveCount(1);
    await input.fill('另留追问');
    await chat.getByRole('button', { name: '评价或纠正回答' }).click();
    const form = chat.getByRole('form', { name: '本条回答反馈' });
    await form.getByRole('button', { name: '需要改进' }).click();
    await form.getByLabel('反馈说明').fill(note);
    await form.getByRole('button', { name: '保存反馈' }).click();
    await expect(form).toContainText('已保存在本机');
    await expect(input).toHaveValue('另留追问');
    expect(await form.evaluate((e) => e.scrollWidth <= e.clientWidth + 1)).toBeTruthy();
    await form.getByRole('button', { name: '关闭' }).click();
    await chat.getByRole('button', { name: /查看反馈 · 事实或金额/ }).click();
    await expect(form.getByLabel('反馈说明')).toHaveValue(note);
    await form.getByRole('button', { name: '填入更正' }).click();
    await expect(input).toHaveValue('另留追问\n更正第 1 轮答复：' + note);
    await chat.getByRole('button', { name: '历史对话' }).click();
    const listing = chat.locator('.ca-history').first();
    const row = listing.locator('.ca-session-row').first();
    await expect(row).toContainText(title);
    await row.getByRole('button', { name: /核实/ }).press('F2');
    await row.getByLabel('会话标题').fill('取消的名称');
    await row.getByLabel('会话标题').press('Escape');
    await expect(row).toContainText(title);
    await row.getByRole('button', { name: /核实/ }).click({ button: 'right' });
    await row.getByRole('button', { name: '重命名' }).click();
    const next = '跟进证据差异 ' + '双方确认的对账单仍需核对收到日期和余额'.repeat(4);
    await row.getByLabel('会话标题').fill(next);
    await row.getByRole('button', { name: '保存标题' }).click();
    await expect(row).toContainText(next);
    await listing.getByLabel('搜索历史对话').fill('证据差异');
    expect(
      await listing.locator('.ca-history-filters label').evaluate((e) => e.clientHeight),
    ).toBeLessThanOrEqual(48);
    await row.getByRole('button', { name: '会话操作' }).click();
    await row.getByRole('button', { name: '置顶', exact: true }).click();
    await expect(row.getByLabel('已置顶')).toBeVisible();
    await row.getByRole('button', { name: '会话操作' }).click();
    expect(await listing.evaluate((e) => e.clientWidth + 1 >= e.scrollWidth)).toBeTruthy();
    if (process.env.ANJIAN_NATIVE_VERIFY_DIR)
      await page.screenshot({
        path: process.env.ANJIAN_NATIVE_VERIFY_DIR + '/sessions-' + width + '.png',
      });
    await row.getByRole('button', { name: '归档会话' }).click();
    await expect(row).toHaveCount(0);
    await listing.getByRole('button', { name: '已归档', exact: true }).click();
    await expect(row).toContainText(next);
    await row.getByRole('button', { name: '会话操作' }).click();
    await row.getByRole('button', { name: '恢复会话' }).click();
    await expect(row).toHaveCount(0);
    await listing.getByRole('button', { name: '返回列表' }).click();
    await expect(row).toContainText(next);
    await listing.getByRole('button', { name: '返回当前对话' }).click();
    await expect(input).toHaveValue('另留追问\n更正第 1 轮答复：' + note);
    expect(
      await page.evaluate(
        () =>
          Reflect.get(window, 'researchCalls').filter(
            (r: { name: string }) => r.name === 'model_send',
          ).length,
      ),
    ).toBe(1);
  });
}
