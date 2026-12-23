import { expect, test, type Page } from '@playwright/test';
async function open(page: Page) {
  await page.goto('/tests/ui/fixtures/research.html?agent&embedded&newUser');
  await expect(page.getByRole('button', { name: '插件', exact: true })).toBeEnabled();
  await page.evaluate(() => {
    const driver = Reflect.get(window, '__TAURI_INTERNALS__');
    const invoke = driver.invoke;
    const calls: unknown[] = [];
    Reflect.set(window, 'pluginCalls', calls);
    let enabled = false;
    let indexes: string[] = [];
    driver.invoke = async (
      cmd: string,
      args: { scope?: string; request: { kind: string; enabled: boolean; urls: string[] } },
    ) => {
      if (cmd !== 'dsh_plugins') return invoke(cmd, args);
      calls.push(args.request);
      const { kind } = args.request;
      if (kind !== 'list' && args.scope !== 'isolated') throw Error('wrong account');
      if (kind === 'bundle') enabled = args.request.enabled;
      if (kind === 'indexes') indexes = args.request.urls;
      if (kind === 'install') return { problem: 'incompatible-version', scope: 'isolated' };
      if (kind === 'search')
        return {
          page: {
            entries: [
              {
                name: 'example',
                title: '样例插件',
                version: '1.0.0',
                spec: 'example@1.0.0',
                status: 'not-installed',
              },
            ],
            total: 1,
            offset: 0,
            next: null,
          },
          scope: 'isolated',
        };
      return {
        scope: 'isolated',
        market: enabled,
        indexes: indexes.map((url) => ({ url })),
        bundles: [
          {
            name: 'sample-index',
            official: true,
            enabled,
            title: '自定义插件索引',
            description: '自定义插件来源',
            market: true,
            rows: [],
          },
        ],
        change: kind === 'bundle' ? { application: 'restart-required', changed: true } : undefined,
      };
    };
  });
  return page.getByRole('dialog', { name: '插件', exact: true });
}
test('插件从真实案件助手入口打开，取消不保存，确认后读取账户状态，不发起模型请求', async ({
  page,
}) => {
  const panel = await open(page);
  const input = page.locator('.dsh-bottom textarea').first();
  await input.fill('保留我的草稿');
  await page.getByRole('button', { name: '插件', exact: true }).click();
  const entry = panel.getByRole('switch', { name: '自定义插件索引' });
  await entry.click();
  const confirmation = page.getByRole('dialog', { name: '启用 自定义插件索引' });
  await confirmation.getByRole('button', { name: '取消' }).click();
  await expect(entry).not.toBeChecked();
  expect(await page.evaluate(() => Reflect.get(window, 'pluginCalls'))).toEqual([{ kind: 'list' }]);
  await entry.click();
  await confirmation.getByRole('button', { name: '确认' }).click();
  await expect(panel.getByRole('status')).toContainText('重启案笺');
  await expect(entry).toBeChecked();
  await panel.getByRole('button', { name: '关闭' }).click();
  await expect(input).toHaveValue('保留我的草稿');
  await input.fill('/plugins');
  await input.press('Enter');
  await expect(entry).toBeChecked();
  await panel.getByRole('button', { name: '发现' }).click();
  await panel.getByLabel('插件源地址').fill('https://example.com/index.json');
  await panel.getByRole('button', { name: '添加源' }).click();
  await page
    .getByRole('dialog', { name: '添加插件源' })
    .getByRole('button', { name: '确认' })
    .click();
  await panel.getByRole('button', { name: '搜索', exact: true }).click();
  await panel.locator('.plug-listing').getByRole('button', { name: '安装' }).click();
  const install = page.getByRole('dialog', { name: '安装并启用 样例插件' });
  await expect(install).toContainText('example@1.0.0');
  await install.getByRole('button', { name: '安装并启用' }).click();
  await expect(panel.getByRole('alert')).toContainText('不兼容');
  expect(await page.evaluate(() => Reflect.get(window, 'pluginCalls').at(-1))).toMatchObject({
    kind: 'install',
    spec: 'example@1.0.0',
    expected: { name: 'example', version: '1.0.0' },
  });
  expect(
    await page.evaluate(() =>
      Reflect.get(window, 'researchCalls').some(
        (call: { name: string; args: { type?: string } }) =>
          call.name === 'model_send' || call.args.type === 'query',
      ),
    ),
  ).toBe(false);
});
test('窄屏插件管理保留来源和安装确认，长路径不撑宽窗口', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 720 });
  const panel = await open(page);
  await page.getByRole('button', { name: '插件', exact: true }).click();
  await panel.getByRole('button', { name: '安装', exact: true }).click();
  await panel.getByLabel('插件包名或本地路径').fill('file:D:/' + '测试插件'.repeat(14));
  await expect(panel.getByLabel('插件包名或本地路径')).toBeVisible();
  expect(
    await panel.locator('.dialog-body').evaluate((el) => el.scrollWidth - el.clientWidth),
  ).toBeLessThanOrEqual(1);
  await panel.getByRole('button', { name: '检查安装信息' }).click();
  const confirm = page.getByRole('dialog', { name: '安装并启用插件' });
  await expect(confirm).toBeVisible();
  expect(
    await confirm.locator('.dialog-body').evaluate((el) => el.scrollWidth - el.clientWidth),
  ).toBeLessThanOrEqual(1);
  await page.keyboard.press('Escape');
  await expect(confirm).toBeHidden();
  await expect(panel).toBeVisible();
});
