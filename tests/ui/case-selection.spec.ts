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
    await page.goto('/tests/ui/fixtures/research.html?embedded', { waitUntil: 'domcontentloaded' });
    await page.evaluate((color) => (document.documentElement.dataset.theme = color), theme);
    const assistant = page.locator('.ca-inline-chat');
    await assistant.evaluate((node) => {
      node.style.height = '80vh';
    });
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await expect(assistant.locator('.ca-welcome-mark')).toHaveCSS(
      'background-color',
      'rgba(0, 0, 0, 0)',
    );
    const drawer = assistant.getByRole('button', { name: '隐藏案件概览' });
    await expect(drawer).toHaveAttribute('aria-expanded', 'true');
    await expect(drawer).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    await drawer.click();
    await expect(assistant.getByRole('button', { name: '查看案件概览' })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    await assistant.getByRole('button', { name: '查看案件概览' }).click();
    await assistant.screenshot({ path: info.outputPath('assistant.png') });
  });
}
