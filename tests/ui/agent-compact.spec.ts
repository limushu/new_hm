import { test, expect } from '@playwright/test';

test('压缩会话在本机预览、取消、确认和恢复，保留输入草稿', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await page.goto('/tests/ui/fixtures/research.html?newUser');
  await page.getByRole('button', { name: '案件助手', exact: true }).click();
  const chat = page.getByRole('region', { name: 'DeepSeek普通对话' });
  await chat.getByLabel('普通对话问题').fill('整理时间线');
  await chat.getByRole('button', { name: '发送给DeepSeek' }).click();
  const entry = chat.getByLabel('继续追问');
  await entry.fill('/compact');
  await chat.getByRole('option', { name: /压缩会话/ }).click();
  const panel = page.getByRole('dialog', { name: '压缩会话', exact: true });
  await expect(panel).toContainText('3 万元属于另案');
  await expect(panel).toContainText('引用位置');
  await panel.getByRole('button', { name: '取消', exact: true }).click();
  await entry.fill('/compact 未发送的问题');
  await entry.press('Enter');
  await panel.getByRole('button', { name: '使用这份摘录' }).click();
  await expect(entry).toHaveValue('未发送的问题');
  await entry.fill('/compact 未发送的问题');
  await chat.getByRole('button', { name: '发送给DeepSeek' }).click();
  await expect(panel).toContainText('已启用手动压缩');
  if (process.env.ANJIAN_NATIVE_VERIFY_DIR)
    await page.screenshot({ path: process.env.ANJIAN_NATIVE_VERIFY_DIR + '/compact-320.png' });
  expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await panel.getByRole('button', { name: '恢复自动选择' }).click();
  await expect(entry).toHaveValue('未发送的问题');
  const calls = await page.evaluate(
    () =>
      Reflect.get(window, 'researchCalls') as {
        name: string;
        args: { command?: { action: string } };
      }[],
  );
  expect(calls.filter((c) => c.name === 'model_send')).toHaveLength(1);
  expect(
    calls.filter((c) => c.name === 'model_compact').map((c) => c.args.command?.action),
  ).toEqual(['preview', 'preview', 'apply', 'preview', 'reset']);
});
