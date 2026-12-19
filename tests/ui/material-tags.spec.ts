import { expect, test, type Page } from '@playwright/test';

async function openMaterials(page: Page) {
  await page.goto('/?preview=1');
  await page.getByRole('button', { name: '案件', exact: true }).click();
  await page.locator('.case-card').first().click();
  await page.getByRole('tab', { name: '材料', exact: true }).click();
  return page.getByRole('region', { name: '案件材料' });
}
const checkedFile = (page: Page, name: string) =>
  page.getByRole('checkbox', { name: '选择材料 ' + name, exact: true });
const all = (page: Page) => page.getByRole('checkbox', { name: '全选当前结果中的文件' });
const actions = (page: Page) => page.getByRole('group', { name: '已选材料操作' });
async function upload(page: Page, ...names: string[]) {
  await page
    .getByLabel('选择材料文件')
    .setInputFiles(
      names.map((name) => ({ name, mimeType: 'text/plain', buffer: Buffer.from('虚构凭据') })),
    );
  for (const name of names) await expect(checkedFile(page, name)).toBeVisible();
}
async function addTag(page: Page, tag: string) {
  await actions(page).getByRole('button', { name: '添加标签' }).click();
  const dialog = page.getByRole('dialog', { name: '添加标签' });
  await dialog.getByLabel('材料标签').fill(tag);
  await dialog.getByRole('button', { name: '添加标签' }).click();
  await expect(dialog).toBeHidden();
}
async function filterTag(page: Page, tag: string) {
  await page.getByRole('combobox', { name: '材料标签筛选' }).click();
  await page.getByRole('option', { name: tag, exact: true }).click();
}

test('跨目录按标签筛选并全选，收窄搜索后只操作可见文件，放宽条件不恢复隐藏选中', async ({
  page,
}) => {
  const panel = await openMaterials(page);
  await upload(page, '收条甲.txt', '无关.txt');
  await panel.getByRole('button', { name: '文件夹', exact: true }).click();
  await page.getByLabel('文件夹名称').fill('证据');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await panel.getByRole('button', { name: '证据', exact: true }).click();
  await upload(page, '收条乙.txt');
  const search = panel.getByLabel('搜索材料');
  await search.fill('收条');
  await all(page).check();
  await expect(actions(page)).toContainText('已选 2 份');
  await addTag(page, ' 核验 ');
  await expect(panel.locator('.material-labels')).toHaveCount(2);
  await actions(page).getByRole('button', { name: '清空选择' }).click();
  await search.fill('');
  await expect(panel.locator('.material-row')).toHaveCount(1);
  await filterTag(page, '核验');
  await expect(panel.locator('.material-row')).toHaveCount(2);
  await expect(panel.locator('.material-parent')).toHaveText('证据');
  await all(page).check();
  await search.fill('甲');
  await expect(actions(page)).toContainText('已选 1 份');
  await actions(page).getByRole('button', { name: '打印', exact: true }).click();
  const print = page.getByRole('dialog', { name: '打印材料 · 1 份' });
  await expect(print).toContainText('收条甲.txt');
  await expect(print).not.toContainText(/收条乙|无关/);
  await print.getByRole('button', { name: '关闭', exact: true }).first().click();
  await addTag(page, '原件');
  await search.fill('');
  await expect(checkedFile(page, '收条甲.txt')).toBeChecked();
  await expect(checkedFile(page, '收条乙.txt')).not.toBeChecked();
  await expect(all(page)).toBeChecked({ indeterminate: true });
  await expect(panel.locator('.material-row').filter({ hasText: '收条乙' })).not.toContainText(
    '原件',
  );
  await all(page).check();
  await actions(page).getByRole('button', { name: '移除标签' }).click();
  const remove = page.getByRole('dialog', { name: '移除标签' });
  await expect(remove.getByRole('combobox', { name: '材料标签' })).toContainText('核验');
  await remove.getByRole('button', { name: '移除标签' }).click();
  await expect(remove).toBeHidden();
  await expect(panel).toContainText('没有匹配的材料');
  await expect(actions(page)).toBeHidden();
  await filterTag(page, '原件');
  await expect(panel.locator('.material-row')).toHaveCount(1);
  await expect(checkedFile(page, '收条甲.txt')).not.toBeChecked();
  await filterTag(page, '全部标签');
  await panel.getByRole('button', { name: '全部材料' }).click();
  await expect(panel.locator('.material-row')).toHaveCount(3);
  await all(page).check();
  await expect(actions(page)).toContainText('已选 2 份');
  await search.fill('不存在');
  await expect(actions(page)).toBeHidden();
});

test('带标签切换程序与共用范围后只显示本范围材料', async ({ page }) => {
  const panel = await openMaterials(page);
  await upload(page, '共用文本.txt');
  const scope = panel.getByRole('navigation', { name: '按流程查看材料' });
  await scope.getByRole('button', { name: /^一审/ }).click();
  await upload(page, '一审文本.txt', '无标签附件.txt');
  await scope.getByRole('button', { name: /^全案材料/ }).click();
  const search = panel.getByLabel('搜索材料');
  await search.fill('文本');
  await all(page).check();
  await addTag(page, '证据');
  await search.fill('');
  await filterTag(page, '证据');
  await expect(actions(page)).toContainText('已选 2 份');
  await scope.getByRole('button', { name: /^一审/ }).click();
  await expect(panel.locator('.material-row')).toHaveCount(1);
  await expect(checkedFile(page, '一审文本.txt')).toBeChecked();
  await expect(actions(page)).toContainText('已选 1 份');
  await scope.getByRole('button', { name: /^案件共用/ }).click();
  await expect(checkedFile(page, '共用文本.txt')).not.toBeChecked();
  await expect(actions(page)).toBeHidden();
});

test('窄屏能全选和取消，标签字数校验保留输入，长标签不撑开材料页', async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const panel = await openMaterials(page);
  await upload(page, '付款凭证与验收单副本（虚构材料）.txt');
  await all(page).check();
  await actions(page).getByRole('button', { name: '添加标签' }).click();
  const dialog = page.getByRole('dialog', { name: '添加标签' });
  const label = dialog.getByLabel('材料标签');
  const long = '验'.repeat(40);
  await label.fill(long + '多');
  await expect(dialog.getByRole('button', { name: '添加标签' })).toBeDisabled();
  await expect(dialog.getByRole('alert')).toContainText('40');
  await label.fill(long);
  await dialog.getByRole('button', { name: '取消' }).click();
  await expect(panel.locator('.material-labels')).toHaveCount(0);
  await addTag(page, long);
  await filterTag(page, long);
  await expect(actions(page)).toContainText('已选 1 份');
  await expect(panel.locator('.material-labels')).toContainText(long);
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    expect(await panel.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await panel.screenshot({ path: info.outputPath(`narrow-tags-${width}.png`) });
  }
  await all(page).uncheck();
  await expect(actions(page)).toBeHidden();
});
