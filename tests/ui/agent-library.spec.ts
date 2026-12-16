import { test, expect } from '@playwright/test';
import type { LibraryCursor, LibraryView } from '../../src/services/modelChat';

for (const width of [320, 1366]) {
  test('资料库在本机搜索、标出原句、保留草稿 · ' + width, async ({ page }) => {
    await page.setViewportSize({ width, height: 780 });
    await page.goto('/tests/ui/fixtures/research.html', { waitUntil: 'domcontentloaded' });
    await page.evaluate((dark) => {
      document.documentElement.dataset.theme = dark ? 'dark' : 'light';
      const base = { id: 'library', revision: 'v1' };
      Reflect.set(window, 'localCollection', { action: 'browse', base });
      const native = Reflect.get(window, '__TAURI_INTERNALS__');
      const invoke = native.invoke;
      let reads = 0;
      native.invoke = async (
        name: string,
        args: { request: LibraryCursor & { action: string } },
      ) => {
        if (name !== 'assistant_resources') return invoke(name, args);
        if (args.request.action === 'browse')
          return {
            kind: 'library',
            base,
            rows: [
              {
                name: '交付凭证-'.repeat(5) + '签收异议.pdf',
                key: 'asset',
                origin: 'D:/' + '已复核'.repeat(12),
                category: 'PDF · 查阅文字层',
                enabled: true,
                creatable: false,
              },
            ],
          };
        if (args.request.action === 'passage') {
          const { find, page } = args.request;
          Reflect.set(window, 'readingRequests', ++reads);
          const prefix = '第六批 · 🧾 买方并未';
          const text =
            page === 2
              ? ''
              : find
                ? prefix + '签收。本案文件号 9126，需查原件。' + '后续条目'.repeat(70)
                : '整理清单 614';
          const view: LibraryView = {
            digest: 'e'.repeat(64),
            coverage: 'PDF 共 3 页，按文件物理页计。第 2 页未提取到可读文字。',
            pages: 3,
            page: page ?? (find ? 3 : 1),
            start: 0,
            end: Array.from(text).length,
            text,
            next: find ? null : 16,
            hit: find ? Array.from(prefix).length : null,
            findNext: find ? Array.from(prefix).length + 2 : null,
          };
          return { kind: 'passage', view };
        }
        return invoke(name, args);
      };
    }, width === 320);
    await page.getByRole('button', { name: '案件助手', exact: true }).click();
    const chat = page.getByRole('region', { name: '智合普通对话' });
    await chat.getByRole('button', { name: '打开智合官方登录页' }).click();
    const composer = chat.locator('textarea[aria-autocomplete="list"]');
    await composer.fill('请打开本案资料库');
    await chat.getByRole('button', { name: '发送给智合' }).click();
    await expect(chat.locator('.ca-answer')).toHaveCount(1);
    await composer.fill('未发出的施工款核对问题');
    await chat.getByRole('button', { name: '打开资料库' }).click();
    const dialog = page.getByRole('dialog', { name: '资料库', exact: true });
    const button = (name: string) => dialog.getByRole('button', { name, exact: true });
    await dialog.getByRole('button', { name: /查阅留存副本/ }).click();
    const search = dialog.getByLabel('查找资料正文');
    await expect(dialog.locator('pre')).toContainText('整理清单');
    await search.fill('签收');
    await search.dispatchEvent('keydown', { key: 'Enter', isComposing: true, keyCode: 229 });
    expect(await page.evaluate(() => Reflect.get(window, 'readingRequests'))).toBe(1);
    await search.press('Enter');
    await expect(dialog.locator('mark')).toHaveText('签收');
    await expect(dialog.locator('pre')).toContainText('买方并未签收');
    await expect(dialog.getByLabel('PDF 物理页码')).toHaveValue('3');
    expect(
      await dialog.evaluate((d) =>
        [d, ...d.querySelectorAll('.dialog-body,.ca-reader-row,.ca-library-reader,pre')]
          .filter((v) => v.scrollWidth > v.clientWidth + 1)
          .map((v) => v.className),
      ),
    ).toEqual([]);
    if (process.env.ANJIAN_NATIVE_VERIFY_DIR)
      await page.screenshot({
        path: process.env.ANJIAN_NATIVE_VERIFY_DIR + '/library-reader-' + width + '.png',
      });
    const number = dialog.getByLabel('PDF 物理页码');
    await number.fill('4');
    await expect(button('跳到该页')).toBeDisabled();
    await number.fill('2');
    await number.press('Enter');
    await expect(dialog).toContainText('第 2 页没有提取到可读文字');
    await button('返回上处').click();
    await expect(dialog.locator('mark')).toHaveText('签收');
    await button('资料列表').click();
    await button('关闭').click();
    await expect(composer).toHaveValue('未发出的施工款核对问题');
  });
}
