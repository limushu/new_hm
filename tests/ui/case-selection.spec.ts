import { expect, test } from '@playwright/test';

test.describe.configure({ timeout: 90_000 });

for (const theme of ['light', 'dark'] as const) {
  test(`材料在${theme}主题下通过下划线与文件名标出选择`, async ({ page }, info) => {
    await page.emulateMedia({ colorScheme: theme });
    await page.addInitScript((color) => localStorage.setItem('hm-theme', color), theme);
    await page.goto('/?preview=1');
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await page.getByRole('button', { name: '案件', exact: true }).click();
    await page.locator('.case-card').first().click();
    await page.getByRole('tab', { name: '材料', exact: true }).click();
    await page.getByLabel('选择材料文件').setInputFiles({
      name: '样案签收清单.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('验收用的虚构样案'),
    });
    await expect(page.getByRole('button', { name: '样案签收清单.txt', exact: true })).toBeVisible();
    await page.keyboard.press('Control+k');
    await page.getByLabel('全局搜索', { exact: true }).fill('样案签收清单');
    await page
      .getByRole('dialog')
      .getByRole('button', { name: /样案签收清单/ })
      .click();
    const scopes = page.getByRole('navigation', { name: '按流程查看材料' });
    const shared = scopes.getByRole('button', { name: /案件共用/ });
    await shared.click();
    await expect(shared).toHaveAttribute('aria-pressed', 'true');
    await expect(shared).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    await expect(shared).not.toHaveCSS('box-shadow', 'none');
    const row = page.locator('.material-row.is-focused');
    await expect(row).toContainText('样案签收清单.txt');
    await expect(row).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    await expect(row).toHaveCSS('outline-style', 'none');
    await expect(row.locator('.material-name')).toHaveCSS('font-weight', '600');
    await page.keyboard.press('Shift+Tab');
    await expect(scopes.getByRole('button', { name: /全案材料/ })).toHaveCSS(
      'outline-style',
      'solid',
    );
    await shared.click();
    await page.mouse.move(0, 0);
    await page.locator('.case-page').screenshot({ path: info.outputPath('materials.png') });
  });

  test(`案件助手在${theme}主题中展开案卷并收起`, async ({ page }, info) => {
    await page.goto('/tests/ui/fixtures/research.html?agent&embedded&newUser', {
      waitUntil: 'domcontentloaded',
    });
    await page.evaluate((color) => (document.documentElement.dataset.theme = color), theme);
    const assistant = page.locator('.ca-inline-chat');
    await assistant.evaluate((node) => {
      node.style.height = '80vh';
    });
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await expect(assistant.locator('.dsh-empty .assistant-mark')).toHaveCSS(
      'background-color',
      'rgba(0, 0, 0, 0)',
    );
    const drawer = assistant.getByRole('button', { name: '案卷', exact: true });
    const scope = assistant.getByRole('button', { name: /本次对话的案卷 · 青榆供货案/ });
    const panel = assistant.getByLabel('本案资料栏');
    const input = assistant.getByLabel('向案件助手提问');
    const usage = assistant.locator('.assistant-usage');
    await expect(usage.getByRole('button', { name: '用量明细' })).toBeVisible();
    await expect(usage.getByRole('button', { name: '上下文', exact: true })).toBeVisible();
    await expect(usage).not.toContainText('暂无');
    await input.fill('未发送的草稿');
    await expect(scope).toHaveAttribute('aria-expanded', 'true');
    await expect(panel).toContainText('示例案128');
    await expect(drawer).toHaveAttribute('aria-expanded', 'true');
    await expect(drawer).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    await drawer.click();
    await expect(panel).toHaveCount(0);
    await expect(drawer).toHaveAttribute('aria-expanded', 'false');
    await expect(scope).toHaveAttribute('aria-expanded', 'false');
    await scope.focus();
    await page.keyboard.press('Enter');
    await expect(panel).toContainText('示例案128');
    await expect(drawer).toHaveAttribute('aria-expanded', 'true');
    await expect(input).toHaveValue('未发送的草稿');
    await expect(assistant.locator('.dsh-answer')).toHaveCount(0);
    await assistant.screenshot({ path: info.outputPath('assistant.png') });
  });
}
