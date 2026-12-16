import { expect, test } from '@playwright/test';

for (const mode of ['stop', 'break']) {
  test('等待重连时保留原问题和新草稿 · ' + mode, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 740 });
    await page.goto('/tests/ui/fixtures/research.html?newUser');
    await page.evaluate((value) => Reflect.set(window, 'retryScenario', value), mode);
    await page.getByRole('button', { name: '案件助手', exact: true }).click();
    const chat = page.getByRole('region', { name: 'DeepSeek普通对话' });
    const input = chat.locator('textarea[aria-autocomplete="list"]');
    const first = '查明签收时间并标明来源，送货单和退货单件数分开统计。';
    const typed = '还没写完的下一条问题';
    await input.fill(first);
    await chat.getByRole('button', { name: '发送给DeepSeek' }).click();
    await expect(chat.getByRole('status').filter({ hasText: '正在重试' })).toContainText('1/2');
    await input.fill(typed);
    if (mode === 'stop') await chat.getByRole('button', { name: '停止接收' }).click();
    else await page.evaluate(() => Reflect.get(window, 'failConnection')());
    const swap = chat.getByRole('group', { name: '保留的草稿' });
    await expect(swap).toContainText(first);
    expect(await swap.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await expect(input).toHaveValue(typed);
    await expect(chat.getByRole('button', { name: '继续接收' })).toHaveCount(0);
    await swap.getByRole('button', { name: '取回问题' }).click();
    await expect(input).toHaveValue(first);
    await swap.getByRole('button', { name: '切回草稿' }).click();
    await expect(input).toHaveValue(typed);
    await swap.getByRole('button', { name: '移除保留的草稿' }).click();
    await expect(swap).toHaveCount(0);
    const calls = await page.evaluate(() =>
      Reflect.get(window, 'researchCalls').filter((c: { name: string }) => c.name === 'model_send'),
    );
    expect(calls).toHaveLength(1);
  });
}
