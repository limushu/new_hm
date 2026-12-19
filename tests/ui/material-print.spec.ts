import { expect, test, type Page } from '@playwright/test';

const actions = (page: Page) => page.getByRole('group', { name: '已选材料操作' });
const selectAll = (page: Page) => page.getByRole('checkbox', { name: '全选当前结果中的文件' });
const selected = (page: Page, name: string) =>
  page.getByRole('checkbox', { name: '选择材料 ' + name, exact: true });
const printCalls = (page: Page) => page.evaluate(() => Reflect.get(window, 'printCalls'));

const external = /^https?:\/\/(?!127\.0\.0\.1:1420\/)/;
test.beforeEach(async ({ page }) => {
  // Intercept the top-level window and every preview frame before the app can call print().
  await page.addInitScript(() => {
    const root = window.top!;
    if (window === root) Reflect.set(root, 'printCalls', []);
    const intercept = () =>
      Reflect.get(root, 'printCalls').push({
        main: window === root,
        pages: document.images.length,
      });
    window.print = Object.assign(intercept, { intercepted: true });
  });
  await page.route(external, (route) => route.abort());
});

test.afterEach(async ({ page }) => {
  expect((await page.requests()).filter((request) => external.test(request.url()))).toHaveLength(0);
});

type Upload = { name: string; mimeType: string; buffer: Buffer };

async function openMaterials(page: Page, files: Upload[]) {
  await page.goto('/?preview=1');
  await page.getByRole('button', { name: '案件', exact: true }).click();
  await page.locator('.case-card').first().click();
  await page.getByRole('tab', { name: '材料', exact: true }).click();
  await page.getByLabel('选择材料文件').setInputFiles(files);
  for (const file of files) await expect(selected(page, file.name)).toBeVisible();
}

async function printSelection(page: Page, total: number) {
  await actions(page).getByRole('button', { name: '打印', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '打印材料 · ' + total + ' 份' });
  await expect(dialog).toBeVisible();
  return dialog;
}

async function png(page: Page, name: string, color: string) {
  await page.setContent('<body style="background:' + color + '">');
  const buffer = await page.screenshot({ clip: { x: 0, y: 0, width: 72, height: 48 } });
  return { name, mimeType: 'image/png', buffer };
}

test('按标签全选打印，预览保留 PDF 末页和图片顺序，关闭预览不打印', async ({ page }) => {
  await page.setContent(`
    <style>@page { size: 160px 160px; margin: 0 } body { margin: 0 }
    div { height: 150px; background: red } div + div { break-before: page; background: lime }</style>
    <div></div><div></div>`);
  const pdf = await page.pdf({ preferCSSPageSize: true, printBackground: true });
  await openMaterials(page, [
    { name: '01 笔录.pdf', mimeType: 'application/pdf', buffer: pdf },
    await png(page, '未选中.png', 'yellow'),
    await png(page, '02 回执.png', 'blue'),
  ]);
  await selected(page, '01 笔录.pdf').check();
  await selected(page, '02 回执.png').check();
  await actions(page).getByRole('button', { name: '添加标签' }).click();
  const tag = page.getByRole('dialog', { name: '添加标签' });
  await tag.getByLabel('材料标签').fill('庭审用');
  await tag.getByRole('button', { name: '添加标签' }).click();
  await expect(tag).toBeHidden();
  await actions(page).getByRole('button', { name: '清空选择' }).click();
  await page.getByRole('combobox', { name: '材料标签筛选' }).click();
  await page.getByRole('option', { name: '庭审用', exact: true }).click();
  await expect(selected(page, '未选中.png')).toHaveCount(0);
  await selectAll(page).check();
  const dialog = await printSelection(page, 2);
  await expect(dialog).toContainText('01 笔录.pdf、02 回执.png');
  await expect(dialog).not.toContainText('未选中');
  const frame = dialog.getByTitle('打印页面预览');
  await expect(frame).toBeVisible({ timeout: 12000 });
  await expect(dialog).toContainText('2 份 · 3 页');
  const sheets = frame.contentFrame().locator('body > section > img');
  await expect(sheets).toHaveCount(3);
  // The PDF's last sheet is green. A stale or duplicated first page is red.
  const pixels = await sheets.evaluateAll((images) => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const ctx = canvas.getContext('2d')!;
    return images.map((el) => {
      const img = el as HTMLImageElement;
      ctx.drawImage(img, img.naturalWidth / 2, img.naturalHeight / 2, 1, 1, 0, 0, 1, 1);
      return [...ctx.getImageData(0, 0, 1, 1).data];
    });
  });
  expect(pixels).toEqual([
    [255, 0, 0, 255],
    [0, 255, 0, 255],
    [0, 0, 255, 255],
  ]);
  await expect(frame.contentFrame().locator('body')).toHaveText('');
  await dialog.getByRole('button', { name: '关闭', exact: true }).first().click();
  await expect(dialog).toBeHidden();
  expect(await printCalls(page)).toEqual([]);
  await expect(selectAll(page)).toBeChecked();

  await printSelection(page, 2);
  await expect(frame).toBeVisible();
  // Fail closed if the browser did not install the test interception in this frame.
  expect(
    await frame.evaluate((el: HTMLIFrameElement) =>
      Reflect.get(el.contentWindow!.print, 'intercepted'),
    ),
  ).toBe(true);
  await dialog.getByRole('button', { name: '打开打印窗口', exact: true }).click();
  expect(await printCalls(page)).toEqual([{ main: false, pages: 3 }]);
});

test('混合选择时说明本机应用不可用，损坏的 PDF 阻止打印部分页面', async ({ page }) => {
  await openMaterials(page, [
    await png(page, '先读图片.png', 'blue'),
    { name: '损坏的附件.pdf', mimeType: 'application/pdf', buffer: Buffer.from('broken PDF') },
    { name: '备注.txt', mimeType: 'text/plain', buffer: Buffer.from('本地文本') },
  ]);
  await selectAll(page).check();
  const dialog = await printSelection(page, 3);
  await expect(dialog).toContainText('备注.txt');
  await expect(dialog).toContainText('当前设备不支持通过本机应用提交打印');
  await expect(dialog.getByRole('alert')).toContainText('损坏的附件.pdf');
  await expect(dialog.getByTitle('打印页面预览')).toBeHidden();
  await expect(dialog.getByRole('button', { name: /打开打印窗口|确认打印/ })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  expect(await printCalls(page)).toEqual([]);
});

test('模拟本机打印仅在确认后提交有文件关联的材料，明确显示部分失败', async ({ page }) => {
  await page.addInitScript(() => {
    const jobs: unknown[] = [];
    Object.assign(window, {
      isTauri: true,
      printJobs: jobs,
      __TAURI_INTERNALS__: {
        invoke: async (
          name: string,
          args: { caseId: string; ids: string[]; files: { id: string }[] },
        ) => {
          if (name === 'subsystem_manifest')
            return {
              version: 1,
              subsystems: [
                {
                  id: 'documents',
                  state: 'ready',
                  capabilities: ['file-picker', 'material-print'],
                },
              ],
            };
          const { previewCommand } = await import('/src/services/preview.ts');
          if (name === 'prepare_material_print') {
            const workspace = await previewCommand('load_workspace', {});
            const files = args.ids.map((id) => {
              const file = workspace.materials.find(
                (m: { id: string; caseId: string }) => m.id === id && m.caseId === args.caseId,
              );
              return {
                id,
                name: file.name,
                digest: 'version-' + id,
                available: !file.name.endsWith('.bin'),
              };
            });
            const job = { printer: '模拟打印机', files };
            Reflect.set(window, 'prepared', { caseId: args.caseId, ...job });
            return job;
          }
          if (name === 'print_materials') {
            jobs.push(args);
            return args.files.map(({ id }, index) => ({ id, submitted: index === 0 }));
          }
          return previewCommand(name, args);
        },
      },
    });
  });
  await openMaterials(
    page,
    ['签收单.txt', '说明.txt', '无关联.bin'].map((name) => ({
      name,
      mimeType: 'application/octet-stream',
      buffer: Buffer.from('虚构材料'),
    })),
  );
  await selectAll(page).check();
  const dialog = await printSelection(page, 3);
  await expect(dialog).toContainText('模拟打印机');
  await expect(dialog.getByRole('listitem').filter({ hasText: '无关联.bin' })).toContainText(
    '未找到打印操作',
  );
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  expect(await page.evaluate(() => Reflect.get(window, 'printJobs'))).toEqual([]);

  await printSelection(page, 3);
  await dialog.getByRole('button', { name: '确认打印 2 份' }).click();
  await expect(dialog.getByRole('status')).toContainText('已向本机应用提交 1 份');
  await expect(dialog.getByRole('listitem').filter({ hasText: '说明.txt' })).toContainText(
    '未提交',
  );
  const { jobs, prepared } = await page.evaluate(() => ({
    jobs: Reflect.get(window, 'printJobs'),
    prepared: Reflect.get(window, 'prepared'),
  }));
  expect(jobs).toEqual([
    { ...prepared, files: prepared.files.filter((f: { available: boolean }) => f.available) },
  ]);
  expect(await printCalls(page)).toEqual([]);
});
