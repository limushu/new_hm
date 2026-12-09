import { expect, test } from '@playwright/test';
test('确认发送、服务隔离与归档', async ({ page }) => {
  await page.goto('/tests/ui/fixtures/research.html');
  await page.getByRole('button', { name: '法律研究', exact: true }).click();
  const d = page.getByRole('dialog', { name: '案件研究', exact: true });
  await d.getByRole('button', { name: '梳理争点', exact: true }).click();
  await d.getByText('添加材料摘录', { exact: true }).click();
  await d.getByPlaceholder('也可以粘贴其他材料的相关段落').fill('第一轮的脱敏摘录');
  const logs = () =>
    page.evaluate(
      () =>
        Reflect.get(window, 'researchCalls') as { name: string; args: Record<string, unknown> }[],
    );
  await d.getByRole('button', { name: '预览本次提问' }).click();
  expect(await logs()).toEqual([]);
  await expect(d.locator('.research-preview')).toContainText('第一轮的脱敏摘录');
  await d.getByRole('button', { name: '确认发送' }).click();
  await expect(d.locator('.research-turn')).toContainText('虚构研究答复');
  expect(JSON.stringify((await logs())[0])).not.toContain('不应披露的案名');
  await d.getByRole('button', { name: '保存到本案材料' }).click();
  expect((await logs())[1].name).toBe('create_text_document');
  await d.getByRole('combobox', { name: '研究服务', exact: true }).click();
  await page.getByRole('option', { name: 'DeepSeek', exact: true }).click();
  await expect(d.locator('.research-turn')).toHaveCount(0);
  await d.getByPlaceholder('例如：本案的主要争点是什么？哪些事实还需要举证？').fill('另一个问题');
  await d.getByRole('button', { name: '预览本次提问' }).click();
  await d.getByRole('button', { name: '确认发送' }).click();
  await expect.poll(async () => (await logs()).length).toBe(3);
  expect((await logs())[2].args).toEqual({
    provider: 'deepseek',
    history: [],
    question: '另一个问题',
  });
  await d.getByRole('button', { name: '用 智合 · 数字员工 复核' }).click();
  await expect(d.getByRole('status')).toContainText('确认后才会发送');
  expect((await logs()).length).toBe(3);
  await d.getByRole('button', { name: '预览本次提问' }).click();
  await expect(d.locator('.research-preview')).toContainText('请复核这份初稿');
  expect((await logs()).length).toBe(3);
});
