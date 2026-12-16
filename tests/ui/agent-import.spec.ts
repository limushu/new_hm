import { expect, test } from '@playwright/test';
for (const width of [320, 1366]) {
  test('本机导入须核对范围、重新选择或取消，预览不会发送 ' + width, async ({ page }) => {
    await page.setViewportSize({ width, height: 780 });
    await page.goto('/tests/ui/fixtures/research.html', { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: '案件助手', exact: true }).click();
    const chat = page.getByRole('region', { name: '智合普通对话' });
    await chat.getByRole('button', { name: '打开智合官方登录页' }).click();
    await page.evaluate(() => {
      const native = Reflect.get(window, '__TAURI_INTERNALS__');
      const invoke = native.invoke;
      const calls: unknown[] = [];
      Reflect.set(window, 'archiveCalls', calls);
      let counter = 0;
      native.invoke = async (name: string, args: Record<string, unknown>) => {
        if (!name.endsWith('_chat_import')) return invoke(name, args);
        calls.push({ name, args });
        if (name === 'preview_chat_import')
          return {
            ticket: 'record' + ++counter,
            bytes: 2834,
            expanded: 9124,
            digest: 'f'.repeat(64),
            file: 'archive-12-16.zip',
            skipped: 2,
            sessions: ['第一份记录', '第二份原件'].map((title) => ({
              title: title + '长标题核验'.repeat(6),
              kind: 'deepseek',
              turns: 2,
              omitted: 3,
              date: '2024-10-30T08:00:00Z',
              question: '什么时间交付',
              ending: '从第二份对账单核对。尾段',
            })),
          };
        if (name === 'confirm_chat_import') return { added: 1, duplicates: 0 };
      };
    });
    const input = chat.locator('textarea[aria-autocomplete="list"]');
    await input.fill('核对时保留这段草稿');
    await chat.getByRole('button', { name: '历史对话' }).click();
    const listing = chat.locator('.ca-history').first();
    const form = chat.getByRole('region', { name: '导入历史对话' });
    for (let attempt = 0; attempt < 2; attempt++) {
      await listing.getByRole('button', { name: '导入会话' }).click();
      await form.getByRole('button', { name: '选择导出文件' }).click();
      await expect(form).toContainText('跳过 2 个');
      const submit = form.getByRole('button', { name: /导入所选/ });
      await expect(submit).toBeDisabled();
      await form.getByRole('button', { name: '全选' }).click();
      await expect(submit).toContainText('2');
      if (!attempt) {
        await form.getByRole('button', { name: '取消', exact: true }).click();
        continue;
      }
      await form.getByRole('button', { name: '重新选择文件' }).click();
      await expect(submit).toBeDisabled();
      await form.getByLabel(/第二份原件/).check();
      await expect(submit).toContainText('1');
      expect(await form.evaluate((e) => e.scrollWidth <= e.clientWidth + 1)).toBeTruthy();
      if (process.env.ANJIAN_NATIVE_VERIFY_DIR)
        await page.screenshot({
          path: process.env.ANJIAN_NATIVE_VERIFY_DIR + '/import-' + width + '.png',
        });
      await submit.click();
    }
    await expect(listing).toContainText('已导入 1 个会话');
    await listing.getByRole('button', { name: '返回当前对话' }).click();
    await expect(input).toHaveValue('核对时保留这段草稿');
    const calls = await page.evaluate(() => Reflect.get(window, 'archiveCalls'));
    expect(calls.filter((c: { name: string }) => c.name === 'cancel_chat_import')).toHaveLength(2);
    expect(calls.at(-1)).toMatchObject({
      name: 'confirm_chat_import',
      args: {
        caseId: 'case-fixture',
        request: {
          provider: 'zhihe-main',
          connection: 'official-web',
          ticket: 'record3',
          selected: [1],
        },
      },
    });
    expect(
      await page.evaluate(() =>
        Reflect.get(window, 'researchCalls').some((c: { name: string }) => c.name === 'model_send'),
      ),
    ).toBe(false);
  });
}
