import { expect, test } from '@playwright/test';

test('案件和联系对象的搜索区域都可点击图标聚焦，焦点变化不挤动列表', async ({ page }) => {
  await page.goto('/?preview=1');
  for (const name of ['案件', '联系对象']) {
    await page.locator('.sidebar nav').getByRole('button', { name, exact: true }).click();
    const search = page.locator('.workspace-search:visible');
    await expect(search).toHaveCount(1);
    const bounds = await search.boundingBox();
    await search.locator('svg').first().click();
    await expect(search.locator('input')).toBeFocused();
    await expect(search).not.toHaveCSS('box-shadow', 'none');
    expect(await search.boundingBox()).toEqual(bounds);
    await page.keyboard.press('Tab');
    await expect(search).toHaveCSS('box-shadow', 'none');
  }
});

test('日历的下拉选项可退出并恢复焦点，全天日程复用当前选中日期', async ({ page }) => {
  await page.goto('/?preview=1');
  await page.clock.setFixedTime(new Date(2026, 11, 22, 9, 30));
  await page.getByRole('button', { name: '今天', exact: true }).last().click();
  await page.getByRole('button', { name: '下一周', exact: true }).click();
  const arrow = page.getByRole('button', { name: '更多新建选项' });
  await arrow.press('ArrowDown');
  const allDay = page.getByRole('button', { name: '新建全天日程' });
  await expect(allDay).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(arrow).toBeFocused();
  await expect(allDay).toHaveCount(0);
  await arrow.click();
  await page.locator('.page-header-title:visible').click();
  await expect(allDay).toHaveCount(0);
  await arrow.click();
  await allDay.click();
  await expect(page.getByLabel('开始日期', { exact: true })).toHaveValue('2026-12-29');
  await expect(page.getByRole('checkbox', { name: '全天日程' })).toBeChecked();
  await page.getByRole('button', { name: '取消', exact: true }).click();
  await expect(page.locator('dialog[open],:popover-open')).toHaveCount(0);
  await page.getByRole('button', { name: '新建日程', exact: true }).click();
  await expect(page.getByRole('checkbox', { name: '全天日程' })).not.toBeChecked();
});

test('案件按所选状态创建，类型菜单可用键盘进入法院表单', async ({ page }) => {
  await page.goto('/?preview=1');
  await page.getByRole('button', { name: '联系对象', exact: true }).click();
  await page.getByRole('button', { name: '按类型新建对象' }).press('Enter');
  await page.keyboard.press('End');
  await page.keyboard.press('ArrowUp');
  await expect(page.getByRole('button', { name: '新建法院' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('combobox', { name: '对象类型', exact: true })).toHaveAttribute(
    'data-value',
    'court',
  );
  await page.getByRole('button', { name: '取消', exact: true }).click();
  await page.getByRole('button', { name: '案件', exact: true }).click();
  await page.getByRole('button', { name: '按状态新建案件' }).click();
  await page.getByRole('button', { name: '在「进行中」中新建' }).click();
  await expect(page.getByRole('combobox', { name: '案件状态', exact: true })).toHaveAttribute(
    'data-value',
    'in_progress',
  );
  await page.getByLabel('案件名称', { exact: true }).fill('隔离样案');
  await page.getByLabel('案件名称', { exact: true }).press('Enter');
  await page.getByRole('button', { name: '返回看板', exact: true }).click();
  await expect(
    page.getByRole('region', { name: '进行中案件' }).getByText('隔离样案'),
  ).toBeVisible();
});

test.describe('触屏', () => {
  test.use({ hasTouch: true, viewport: { width: 320, height: 754 } });
  test('页头与下拉菜单在窄屏完整可用，保留两个独立的触控区域', async ({ page }) => {
    await page.goto('/?preview=1');
    for (const width of [320, 390, 430]) {
      await page.setViewportSize({ width, height: 754 });
      for (const name of ['今天', '案件', '联系对象']) {
        await page.locator('.sidebar nav').getByRole('button', { name, exact: true }).tap();
        const group = page.locator('.page-create:visible');
        const header = page.locator('.page-header:visible');
        await expect(group).toBeVisible();
        expect(await header.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(
          1,
        );
        for (const button of await group.getByRole('button').all()) {
          const box = (await button.boundingBox())!;
          expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
        }
        await group.locator('.create-options').tap();
        const menu = group.locator('.page-create-list');
        await expect(menu).toBeInViewport({ ratio: 1 });
        await expect(menu.getByRole('button').first()).toHaveCSS('min-height', '44px');
        await group.locator('.create-options').tap();
        await expect(menu).toHaveCount(0);
      }
    }
  });
});
