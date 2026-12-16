import { expect, test } from '@playwright/test';
for (const width of [320, 1366]) {
  test('会话目标、补充要求和多轮排队 · ' + width, async ({ page }) => {
    await page.setViewportSize({ width, height: 768 });
    await page.goto('/tests/ui/fixtures/research.html', { waitUntil: 'domcontentloaded' });
    await page.evaluate(() => Reflect.set(window, 'controlScenario', true));
    await page.getByRole('button', { name: '案件助手', exact: true }).click();
    const chat = page.getByRole('region', { name: '智合普通对话' });
    await chat.getByRole('button', { name: '打开智合官方登录页' }).click();
    const input = chat.locator('textarea[aria-autocomplete="list"]');
    await input.fill('/goal 核对本案签章和交付条件，审查三份验收函并列明未确认事项');
    await chat.getByRole('button', { name: '发送给智合' }).click();
    const bar = chat.getByRole('region', { name: '会话目标' });
    await expect(bar).toContainText('核对本案签章');
    await input.fill('不要把另案的三万元计入');
    await input.press('Control+Enter');
    const dock = chat.getByRole('region', { name: '待发送消息' });
    await expect(dock).toContainText('当前补充 1');
    await expect(input).toHaveValue('');
    await input.fill('下一轮核对送货单');
    await input.press('Enter');
    await expect(dock).toContainText('排队 1');
    await input.fill('再检查签收日期');
    await chat.getByRole('button', { name: '排到下一轮' }).click();
    await expect(dock).toContainText('排队 2');
    await dock.getByRole('button', { name: /当前补充/ }).click();
    await dock.getByRole('button', { name: '编辑消息' }).last().click();
    await dock.getByLabel('编辑排队内容').fill('最后检查签收日期');
    await dock.getByRole('button', { name: '保存', exact: true }).click();
    await expect(dock).toContainText('最后检查签收日期');
    await input.fill('保留的未发送草稿');
    for (const el of [bar, dock, chat.locator('.ca-composer')]) {
      expect(await el.evaluate((e) => e.scrollWidth <= e.clientWidth + 1)).toBe(true);
    }
    if (process.env.ANJIAN_NATIVE_VERIFY_DIR)
      await page.screenshot({
        path: process.env.ANJIAN_NATIVE_VERIFY_DIR + '/busy-' + width + '.png',
      });
    await page.evaluate(() => Reflect.get(window, 'returnTestStep')());
    await expect(chat.locator('.ca-answer')).toHaveCount(3);
    await expect(input).toHaveValue('保留的未发送草稿');
    await expect(dock).toHaveCount(0);
    await bar.getByRole('button', { name: '暂停目标' }).click();
    await expect(bar).toContainText('已暂停');
    await bar.getByRole('button', { name: '继续目标' }).click();
    await bar.getByRole('button', { name: '结束目标' }).click();
    await expect(bar).toContainText('已结束');
    const requests = await page.evaluate(() =>
      Reflect.get(window, 'researchCalls')
        .filter((r: { name: string }) => r.name === 'model_send')
        .map((r: { args: unknown }) => r.args),
    );
    expect(requests.map((r: { display: { question: string } }) => r.display.question)).toEqual([
      '核对本案签章和交付条件，审查三份验收函并列明未确认事项',
      '下一轮核对送货单',
      '最后检查签收日期',
    ]);
    expect(requests[1].queueRevision).toBeTruthy();
    expect(requests[1].caseAgent).toBeUndefined();
    expect(requests[1].input.files).toEqual([]);
  });
}
