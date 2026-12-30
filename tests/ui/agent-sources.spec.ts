import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';

for (const width of [320, 1366]) {
  test('本机检索按范围筛选、翻页并保留真实选择 · ' + width, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 768 });
    await page.goto('/tests/ui/fixtures/research.html?agent&embedded&efforts&legacyChat');
    await page.evaluate(
      ({ dark, png }) => {
        Reflect.set(window, 'stagedScenario', 'large');
        document.documentElement.dataset.theme = dark ? 'dark' : 'light';
        const native = Reflect.get(window, '__TAURI_INTERNALS__');
        const invoke = native.invoke;
        native.invoke = async (name: string, args: { address: { row: number } }) => {
          if (name !== 'model_directory_photo') return invoke(name, args);
          if (args.address.row === 53) throw { code: 'agent_source_changed' };
          return Uint8Array.from(atob(png), (c) => c.charCodeAt(0)).buffer;
        };
      },
      { dark: width === 320, png: readFileSync('src-tauri/icons/128x128.png').toString('base64') },
    );
    await expect(page.locator('.dsh-answer')).toContainText('原来保存的回复');
    const chat = page.getByRole('region', { name: '案件助手', exact: true });
    await chat.getByLabel('向案件助手提问').fill('查找回执');
    await chat.getByRole('button', { name: '发送', exact: true }).click();
    const card = chat.locator('.ca-turn-choice');
    await card.getByRole('button', { name: '允许并预览' }).click();
    const next = card.getByRole('button', { name: '下一页' });
    const all = card.getByRole('button', { name: '全选本页' });
    const filter = card.getByRole('combobox', { name: '筛选范围' });
    const read = card.getByLabel(/本轮允许模型/);
    await expect(read).toBeDisabled();
    await expect(read).toBeInViewport({ ratio: 1 });
    await all.click();
    await next.click();
    await all.click();
    await next.click();
    await all.click();
    await expect(card.getByRole('alert')).toContainText('32 项');
    await expect(card).toContainText('已选 24 / 32 项');
    await card.getByLabel('提供第 26 项', { exact: true }).check();
    await filter.selectOption('names');
    await expect(card).toContainText('现场51.jpg');
    await filter.selectOption('photo');
    await card.getByRole('button', { name: '本机看图 · 第 51 项' }).click();
    const photo = page.getByRole('dialog', { name: '本机看图' });
    await expect(photo).toContainText('128 × 128');
    await photo.getByRole('button', { name: '勾选名称' }).click();
    await photo.getByRole('button', { name: '下一张' }).click();
    await expect(photo).toContainText('字节相同');
    expect(
      await photo.evaluate((el) =>
        [el, ...el.querySelectorAll('.dialog-body,.photo-nav,.photo-stage')].every(
          (n) => n.scrollWidth <= n.clientWidth + 1,
        ),
      ),
    ).toBe(true);
    await photo.getByRole('button', { name: '下一张' }).click();
    await expect(photo.getByRole('alert')).toContainText('文件已变化');
    await photo.getByRole('button', { name: '关闭' }).click();
    await expect(filter).toHaveValue('photo');
    await expect(card.getByLabel('提供第 51 项', { exact: true })).toBeChecked();
    await filter.selectOption('readable');
    const search = card.getByRole('searchbox');
    await search.fill('回执49');
    await expect(card.locator('.ca-share-row')).toHaveCount(1);
    await card.getByLabel('提供第 49 项', { exact: true }).check();
    await search.fill('');
    await filter.selectOption('selected');
    await card.getByRole('button', { name: '取消本页' }).click();
    await card.getByRole('button', { name: '取消本页' }).click();
    await expect(card.locator('.ca-share-row')).toHaveCount(3);
    await expect(card).toContainText('回执49.docx');
    await expect(card).toContainText('现场51.jpg');
    await expect(card.getByRole('alert')).toHaveCount(0);
    for (const el of [
      card,
      card.locator('.ca-choice-content'),
      card.locator('.ca-choice-footer'),
    ]) {
      expect(await el.evaluate((e) => e.scrollWidth <= e.clientWidth + 1)).toBe(true);
    }
    if (process.env.ANJIAN_NATIVE_VERIFY_DIR)
      await page.screenshot({
        path: process.env.ANJIAN_NATIVE_VERIFY_DIR + '/directory-' + width + '.png',
      });
    await expect(chat.locator('.dsh-user').last()).toContainText('查找回执');
    await read.check();
    await expect(read).toBeInViewport({ ratio: 1 });
    const submit = card.getByRole('button', { name: '允许阅读所选文件' });
    await expect(submit).toBeInViewport({ ratio: 1 });
    const label = card.locator('.ca-share-row > span').first();
    expect(await label.evaluate((el) => el.clientWidth)).toBeGreaterThan(140);
    await page.screenshot({ path: testInfo.outputPath('files-' + width + '.png') });
    if (width === 320) {
      await page.setViewportSize({ width: 320, height: 480 });
      await expect(submit).toBeInViewport({ ratio: 1 });
      await expect(read).toBeInViewport({ ratio: 1 });
      const list = card.locator('.ca-choice-content');
      await list.evaluate((el) => {
        el.scrollTop = el.scrollHeight;
      });
      await expect(card.getByLabel('提供第 51 项', { exact: true })).toBeInViewport({ ratio: 1 });
      await page.screenshot({ path: testInfo.outputPath('files-short.png') });
    }
    await submit.click();
    await expect(chat.locator('.dsh-answer').last()).toContainText('第二段');
    const requests = await page.evaluate(() =>
      Reflect.get(window, 'researchCalls')
        .filter((r: { name: string }) => r.name === 'model_send')
        .map((r: { args: unknown }) => r.args),
    );
    expect(requests).toHaveLength(3);
    expect(requests[2].decision).toEqual({ id: 'choose-sources', selected: [26, 49, 51, 129] });
    expect(JSON.stringify(requests[2])).not.toContain('现场');
  });
}
