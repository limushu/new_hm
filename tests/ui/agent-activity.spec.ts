import { test, expect } from '@playwright/test';
test.use({ hasTouch: true, viewport: { width: 320, height: 730 } });
test('触控打开会话运行统计，区分拒绝和失败，跳转原轮次', async ({ page }) => {
  await page.goto('/tests/ui/fixtures/research.html', { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: '案件助手', exact: true }).tap();
  const chat = page.getByRole('region', { name: '智合普通对话' });
  await chat.getByRole('button', { name: '打开智合官方登录页' }).tap();
  await chat.getByLabel('普通对话问题').fill('核对第一份文书');
  await chat.getByRole('button', { name: '发送给智合' }).tap();
  await expect(chat.locator('.ca-turn')).toHaveCount(1);
  await chat.getByRole('button', { name: '更多会话操作' }).tap();
  await chat.getByRole('button', { name: '会话目录' }).tap();
  const outline = chat.getByRole('region', { name: '会话目录与办理记录' });
  await outline.getByRole('button', { name: '运行', exact: true }).tap();
  const panel = outline.getByRole('region', { name: '本机会话运行记录' });
  await expect(panel).toContainText('132 tokens');
  await expect(panel).toContainText('1 失败 · 50.0%');
  await expect(panel).toContainText('已拒绝');
  expect(await panel.evaluate((e) => e.scrollWidth <= e.clientWidth + 1)).toBeTruthy();
  if (process.env.ANJIAN_NATIVE_VERIFY_DIR)
    await page.screenshot({ path: process.env.ANJIAN_NATIVE_VERIFY_DIR + '/activity-touch.png' });
  await panel.getByRole('button', { name: /阅读材料/ }).tap();
  await expect(chat.locator('.ca-turn')).toBeFocused();
});
