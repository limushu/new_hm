import { test, expect } from '@playwright/test';
import type { Action, Panel, Manifest } from '../../src/services/connectors';

for (const width of [320, 1366]) {
  test('清单替换、扩展审核、按案授权及调用前复核 · ' + width, async ({ page }) => {
    await page.setViewportSize({ width, height: 780 });
    await page.goto('/tests/ui/fixtures/research.html', { waitUntil: 'domcontentloaded' });
    await page.evaluate((dark) => {
      document.documentElement.dataset.theme = dark ? 'dark' : 'light';
      const native = Reflect.get(window, '__TAURI_INTERNALS__');
      const invoke = native.invoke;
      const panel: Panel = {
        installed: [],
        candidates: [],
        supported: true,
        review: null,
        result: null,
        recent: [],
      };
      native.invoke = async (name: string, args: { action: Action }) => {
        if (name !== 'model_connectors') return invoke(name, args);
        const a = args.action;
        const ext = panel.installed[0];
        if (a.type === 'discover') {
          panel.candidates = (JSON.parse(a.bundle) as Manifest[]).map((manifest, i) => ({
            manifest,
            digest: String(i).repeat(64),
            available: true,
            previous: null,
            oldVersion: null,
            oldEndpoint: null,
          }));
        }
        if (a.type === 'install')
          panel.installed = [
            {
              base: { id: a.manifest.id, version: '1' },
              manifest: a.manifest,
              enabled: false,
              grants: 0,
              grant: null,
              permit: null,
              catalog: null,
            },
          ];
        if (a.type === 'connect') {
          ext.enabled = true;
          ext.base.version = '2';
          ext.catalog = {
            server: '检索目录',
            version: '2',
            protocol: '2025-11-25',
            resources: [
              {
                name: '查看授权资料汇总',
                uri: 'doc://book/' + 'a'.repeat(180),
                mimeType: 'text/plain',
              },
            ],
            tools: [
              {
                name: 'search_by_terms',
                description: '核对登记时间和文件版本',
                inputSchema: { type: 'object', properties: { query: { type: 'string' } } },
              },
            ],
          };
        }
        if (a.type === 'permit') {
          ext.permit = 'p1';
          ext.grants = 1;
          ext.grant = a.grant;
        }
        const view = structuredClone(panel);
        if (a.type === 'preview')
          view.review = {
            endpoint: ext.manifest.endpoint,
            title: '检索登记',
            digest: 'fixture',
            request: { token: 't', op: a.op, binding: a.binding },
          };
        return view;
      };
    }, width === 320);
    await page.getByRole('button', { name: '案件助手', exact: true }).click();
    const chat = page.getByRole('region', { name: '智合普通对话' });
    await chat.getByRole('button', { name: '打开智合官方登录页' }).click();
    if (width === 320) await chat.getByRole('button', { name: '更多会话操作' }).click();
    await chat.getByRole('button', { name: '技能库', exact: true }).click();
    await page
      .getByRole('dialog', { name: '技能库' })
      .getByRole('button', { name: '扩展', exact: true })
      .click();
    const dialog = page.getByRole('dialog', { name: '扩展与 MCP' });
    const btn = (name: string) => dialog.getByRole('button', { name, exact: true });
    const fits = async () =>
      expect(
        await dialog.evaluate((d) =>
          [d, ...d.querySelectorAll('.cx,.dialog-body,.cx section,.cx-row,fieldset,pre')]
            .filter((v) => v.clientWidth)
            .map((v) => [v.className, v.scrollWidth - v.clientWidth] as const)
            .filter(([, x]) => x > 1),
        ),
      ).toEqual([]);
    await btn('发现扩展').click();
    const file = dialog.getByLabel('选择扩展清单');
    const single = {
      name: '查验登记',
      id: 'register',
      version: 2,
      description: '核对公开索引',
      endpoint: 'https://www.example.org/' + 'x'.repeat(90),
    };
    const upload = (data: Buffer) =>
      file.setInputFiles({ name: 'extensions.json', mimeType: 'application/json', buffer: data });
    await upload(
      Buffer.from(JSON.stringify([single, { ...single, name: '核验资料', id: 'another' }])),
    );
    await dialog.getByLabel('过滤扩展').fill('核验');
    await expect(dialog.getByRole('region', { name: '候选扩展 查验登记' })).toHaveCount(0);
    await dialog.getByLabel('已核对来源、版本和服务地址').check();
    await upload(Buffer.alloc(128 * 1024 + 1));
    await expect(dialog.getByRole('alert')).toContainText('128 KiB');
    await expect(dialog.getByLabel('粘贴扩展清单')).toHaveValue('');
    await expect(btn('查找扩展')).toBeDisabled();
    await upload(Buffer.from(JSON.stringify([single])));
    await expect(btn('确认安装')).toBeDisabled();
    await fits();
    await dialog.getByLabel('已核对来源、版本和服务地址').check();
    await btn('确认安装').click();
    await btn('连接服务').click();
    await btn('确认连接并读取目录').click();
    await expect(btn('允许使用所选项')).toBeDisabled();
    await dialog.getByLabel('search_by_terms').check();
    await btn('允许使用所选项').click();
    await expect(btn('核对读取')).toHaveCount(0);
    await expect(btn('更新授权')).toBeDisabled();
    await fits();
    const json = dialog.getByLabel('调用参数（JSON 对象）');
    await json.fill('[]');
    await btn('核对调用').click();
    await expect(dialog.getByRole('alert')).toContainText('JSON 对象');
    await json.fill(JSON.stringify({ query: '查验长名称' + 'a'.repeat(130) + '末段902' }));
    await btn('核对调用').click();
    await expect(dialog.locator('pre:visible')).toContainText('末段902');
    await expect(btn('确认调用一次')).toBeDisabled();
    await fits();
    if (process.env.ANJIAN_NATIVE_VERIFY_DIR)
      await page.screenshot({
        path: process.env.ANJIAN_NATIVE_VERIFY_DIR + '/connectors-' + width + '.png',
      });
    await btn('取消').click();
    await expect(json).toHaveValue(/末段902/);
    await btn('更新配置').click();
    await expect(dialog.getByLabel('版本号')).toHaveValue('3');
    await expect(dialog.getByLabel('标识')).toHaveAttribute('readonly', '');
    await fits();
  });
}
