import { expect, test, type Page } from '@playwright/test';
async function open(page: Page, community = false, missingRuntime = false) {
  await page.goto('/tests/ui/fixtures/research.html?agent&embedded&newUser');
  await expect(page.getByRole('button', { name: '插件', exact: true })).toBeEnabled();
  await page.evaluate(
    ({ withMarket, failOnce }) => {
      const driver = Reflect.get(window, '__TAURI_INTERNALS__');
      const invoke = driver.invoke;
      const calls: unknown[] = [];
      Reflect.set(window, 'pluginCalls', calls);
      let enabled = false;
      let available = withMarket;
      let offline = true;
      let indexes: string[] = [];
      driver.invoke = async (
        cmd: string,
        args: {
          scope?: string;
          request: {
            kind: string;
            enabled: boolean;
            urls: string[];
            name?: string;
            offset: number;
          };
        },
      ) => {
        if (cmd !== 'dsh_plugins') return invoke(cmd, args);
        calls.push(args.request);
        const { kind } = args.request;
        if (failOnce && kind === 'list') {
          failOnce = false;
          throw { kind: 'invalid-state', code: 'dsh_runtime_missing' };
        }
        if (kind !== 'list' && args.scope !== 'isolated') throw Error('wrong account');
        if (kind === 'bundle') {
          if (args.request.name === 'dshmarket') available = args.request.enabled;
          else enabled = args.request.enabled;
        }
        if (kind === 'community-detail')
          return {
            scope: 'isolated',
            document: '## 使用方法\n选择文字后翻译。![外部图片](https://example.invalid/b.png)',
          };
        if (kind === 'community') {
          if (offline) {
            offline = false;
            return { problem: 'market-unavailable', scope: 'isolated' };
          }
          return {
            scope: 'isolated',
            page: {
              categories: [{ id: 'tools', title: '实用工具' }],
              entries: [
                {
                  name: 'sample-translation',
                  title: '翻译工具',
                  description: '在会话中选中文字并翻译。',
                  downloads: 20,
                  author: '样例作者',
                  version: '1.2.0',
                  status: 'not-installed',
                  category: '实用工具',
                  stars: 123,
                  spec: 'sample-translation@1.2.0',
                },
              ],
              offset: args.request.offset,
              total: 21,
              next: args.request.offset ? null : 20,
            },
          };
        }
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
            ...(withMarket
              ? [
                  {
                    name: 'dshmarket',
                    title: '插件市场',
                    description: '逛一逛，点一下，装好。',
                    community: available,
                    enabled: available,
                    version: '1.88.8',
                    removable: true,
                    rows: [
                      {
                        id: 'include:dsh-market',
                        title: '插件市场',
                        enabled: available,
                        phase: 'active',
                      },
                    ],
                  },
                ]
              : []),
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
          change:
            kind === 'bundle' ? { application: 'restart-required', changed: true } : undefined,
        };
      };
    },
    { withMarket: community, failOnce: missingRuntime },
  );
  return page.getByRole('dialog', { name: '插件', exact: true });
}
test('缺少本机组件时切换标签仍显示原因，补齐后只重读插件列表', async ({ page }) => {
  const panel = await open(page, true, true);
  await page.getByRole('button', { name: '插件', exact: true }).click();
  const alert = panel.getByRole('alert');
  await expect(alert).toContainText('助手组件缺失');
  for (const name of ['已启用', '发现', '已安装', '已启用']) {
    await panel.getByRole('button', { name, exact: true }).click();
    await expect(alert).toContainText('已安装的快捷方式');
  }
  await panel.getByRole('button', { name: '重新加载插件' }).click();
  await expect(panel.getByRole('button', { name: '打开市场' })).toBeVisible();
  await expect(alert).toHaveCount(0);
  expect(await page.evaluate(() => Reflect.get(window, 'pluginCalls'))).toEqual([
    { kind: 'list' },
    { kind: 'list' },
  ]);
});
test('升级后直接打开已启用的社区市场，失败可重试，不必修改自定义来源', async ({ page }) => {
  const panel = await open(page, true);
  await page.getByRole('button', { name: '插件', exact: true }).click();
  const enter = panel.getByRole('button', { name: '打开市场' });
  await expect(enter).toBeVisible();
  await expect(page.evaluate(() => Reflect.get(window, 'pluginCalls'))).resolves.toEqual([
    { kind: 'list' },
  ]);
  await enter.click();
  await expect(panel.getByRole('alert')).toContainText('检查网络');
  await panel.getByRole('button', { name: '重试' }).click();
  await expect(panel.getByText('21 个插件')).toBeVisible();
  const query = panel.getByLabel('搜索社区插件');
  await query.fill('翻译');
  await query.press('Enter');
  await expect(panel.getByLabel('市场排序')).toHaveValue('relevance');
  await panel
    .getByRole('group', { name: '按用途浏览' })
    .getByRole('button', { name: '实用工具' })
    .click();
  await expect(panel.getByLabel('市场分类')).toHaveValue('tools');
  await panel.getByRole('button', { name: '翻译工具 详情' }).click();
  await expect(panel.locator('.plug-market-detail')).toContainText('样例作者');
  await panel.getByRole('button', { name: '查看使用说明' }).click();
  await expect(panel.locator('.plug-readme')).toContainText('选择文字后翻译');
  await expect(panel.locator('.plug-readme img')).toHaveCount(0);
  await panel.getByRole('button', { name: '返回市场' }).click();
  await expect(query).toHaveValue('翻译');
  await panel.getByLabel('市场分类').selectOption('tools');
  await panel.getByRole('button', { name: '下一页' }).click();
  await expect(panel.getByText('2 / 2')).toBeVisible();
  const calls = await page.evaluate(() => Reflect.get(window, 'pluginCalls'));
  expect(calls.at(-1)).toMatchObject({
    kind: 'community',
    text: '翻译',
    category: 'tools',
    offset: 20,
  });
  expect(
    calls
      .slice(1)
      .every((c: { kind: string }) => ['community', 'community-detail'].includes(c.kind)),
  ).toBe(true);
  expect(calls).toContainEqual({
    kind: 'community-detail',
    name: 'sample-translation',
    version: '1.2.0',
  });
  await panel.locator('.plug-listing').getByRole('button', { name: '安装' }).click();
  const confirm = page.getByRole('dialog', { name: '安装并启用 翻译工具' });
  await expect(confirm).toContainText('sample-translation@1.2.0');
  await confirm.getByRole('button', { name: '取消' }).click();
  expect(await page.evaluate(() => Reflect.get(window, 'pluginCalls'))).toEqual(calls);
  await panel.locator('.plug-listing').getByRole('button', { name: '安装' }).click();
  await confirm.getByRole('button', { name: '安装并启用' }).click();
  await expect(panel.getByRole('alert')).toContainText('不兼容');
  expect(await page.evaluate(() => Reflect.get(window, 'pluginCalls').at(-1))).toMatchObject({
    kind: 'install',
    spec: 'sample-translation@1.2.0',
    expected: { name: 'sample-translation', version: '1.2.0' },
  });
  await panel.getByRole('button', { name: '已安装', exact: true }).click();
  await panel.getByRole('switch', { name: '插件市场', exact: true }).click();
  await page
    .getByRole('dialog', { name: '停用 插件市场' })
    .getByRole('button', { name: '确认' })
    .click();
  await expect(enter).toHaveCount(0);
  await expect(panel.getByRole('button', { name: '市场', exact: true })).toHaveCount(0);
});
test('窄窗口从市场页签浏览，切回自定义来源和聊天后保留草稿', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 720 });
  const panel = await open(page, true);
  const input = page.locator('.dsh-bottom textarea').first();
  await input.fill('未发送的内容');
  await page.getByRole('button', { name: '插件', exact: true }).click();
  await panel.getByRole('button', { name: '市场', exact: true }).click();
  await panel.getByRole('button', { name: '重试' }).click();
  await expect(panel.getByText('翻译工具')).toBeVisible();
  expect(
    await panel.locator('.dialog-body').evaluate((el) => el.scrollWidth - el.clientWidth),
  ).toBeLessThanOrEqual(1);
  await panel.getByRole('button', { name: '发现' }).click();
  await expect(panel.getByRole('button', { name: '启用索引' })).toBeVisible();
  await panel.getByRole('button', { name: '关闭' }).click();
  await expect(input).toHaveValue('未发送的内容');
});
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
  await panel.getByRole('button', { name: '添加插件', exact: true }).click();
  const adding = page.getByRole('dialog', { name: '添加插件' });
  await adding.getByLabel('插件包名或本地路径').fill('file:D:/' + '测试插件'.repeat(14));
  await expect(adding.getByLabel('插件包名或本地路径')).toBeVisible();
  expect(
    await adding.locator('.dialog-body').evaluate((el) => el.scrollWidth - el.clientWidth),
  ).toBeLessThanOrEqual(1);
  await adding.getByRole('button', { name: '检查安装信息' }).click();
  const confirm = page.getByRole('dialog', { name: '安装并启用插件' });
  await expect(confirm).toBeVisible();
  expect(
    await confirm.locator('.dialog-body').evaluate((el) => el.scrollWidth - el.clientWidth),
  ).toBeLessThanOrEqual(1);
  await page.keyboard.press('Escape');
  await expect(confirm).toBeHidden();
  await expect(panel).toBeVisible();
});

test('有记录的方案经本人点击创建，入口跟随安装状态并可从会话重新打开', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page);
  await beginTurn(page);
  await page.route('https://anjian-page.localhost/**', (route) =>
    route.fulfill({
      contentType: 'text/html; charset=utf-8',
      body: `<meta charset="utf-8"><script>
      addEventListener("message",e=>{
        if(e.data.type!=='anjian-page')return;
        const port=e.ports[0];
        port.postMessage({type:"ready",items:[{key:"entry",title:"样案清单"}]});
        document.body.textContent=e.data.seed.item||"首次打开";
        port.postMessage({type:"save",values:{item:"重新打开"}});
      })
    </script><body></body>`,
    }),
  );
  await page.evaluate(() => {
    const driver = Reflect.get(window, '__TAURI_INTERNALS__');
    const invoke = driver.invoke;
    const emit = Reflect.get(window, 'emitAgentEvent');
    const entry = {
      name: 'sample-view',
      title: '样案清单',
      slot: 'sidebar-left',
      digest: 'current',
    };
    let installed = false;
    const controls: unknown[] = [];
    Reflect.set(window, 'pageControls', controls);
    driver.invoke = async (
      name: string,
      args: {
        message?: {
          operation: string;
          id: string;
          message: string;
          text: { verb: string; slot: string };
        };
        request?: { kind: string };
        scope?: string;
      },
    ) => {
      const m = args.message;
      if (name === 'dsh_dispatch' && m?.operation === 'page') {
        controls.push(m);
        installed = m.text.verb === 'create';
        emit({
          type: 'page-status',
          cardId: m.message,
          bundleName: entry.name,
          phase: installed ? 'installed' : 'removed',
          slot: m.text.slot,
        });
        emit({ type: 'controlled', id: m.id });
        return;
      }
      if (name === 'dsh_plugins' && args.request?.kind === 'pages')
        return { scope: 'sample', pages: installed ? [entry] : [] };
      if (
        name === 'dsh_plugins' &&
        args.request?.kind === 'client' &&
        installed &&
        args.scope === 'sample'
      )
        return { scope: 'sample', client: 'isolated' };
      return invoke(name, args);
    };
    emit({
      type: 'entry',
      kind: 'assistant',
      message: 'card-5',
      time: Date.now(),
      text: [
        '```action-card',
        JSON.stringify({
          action: 'create_personalized_page',
          title: entry.title,
          brief: '供本机检索',
          details: { slot: 'sidebar-right' },
        }),
        '```',
      ].join('\n'),
    });
    emit({ type: 'status', status: 'idle' });
  });
  const card = page.getByRole('region', { name: '个性化页面方案' });
  await expect(card).toContainText('使用当前模型额度');
  expect(await page.evaluate(() => Reflect.get(window, 'pageControls'))).toHaveLength(0);
  await card.getByLabel('页面位置').selectOption('sidebar-left');
  await card.getByRole('button', { name: '创建', exact: true }).click();
  await expect(card).toContainText('已安装');
  const link = page
    .getByRole('group', { name: '常用插件' })
    .getByRole('button', { name: '样案清单' });
  await expect(link).toBeVisible();
  const input = page.getByLabel('向案件助手提问');
  await input.fill('待补充的内容');
  await link.click();
  const surface = page.getByRole('region', { name: '插件页面' });
  await expect(surface.locator('iframe')).toHaveAttribute('sandbox', 'allow-scripts');
  await expect(surface.frameLocator('iframe').locator('body')).toContainText('首次打开');
  await surface.getByLabel('返回对话').click();
  await expect(input).toHaveValue('待补充的内容');
  await card.getByRole('button', { name: '打开页面' }).click();
  await expect(surface.frameLocator('iframe').locator('body')).toContainText('重新打开');
  await surface.getByLabel('返回对话').click();
  await card.getByRole('button', { name: '移除页面' }).click();
  await expect(link).toHaveCount(0);
  expect(await page.evaluate(() => Reflect.get(window, 'pageControls'))).toMatchObject([
    { message: 'card-5', text: { verb: 'create', slot: 'sidebar-left' } },
    { message: 'card-5', text: { verb: 'undo' } },
  ]);
});

test('旧会话操作卡片显示方案和可用入口，不执行建议中的指令或丢失普通代码', async ({ page }) => {
  const panel = await open(page, true);
  await beginTurn(page);
  await page.evaluate(() => {
    const emit = Reflect.get(window, 'emitAgentEvent');
    const body = [
      '下面是页面方案。',
      '```action-card',
      JSON.stringify({
        action: 'create_personalized_page',
        title: '检索清单',
        brief: '在左栏整理检索记录。',
        details: { slot: 'sidebar-left', initialContent: '仅供演示' },
      }),
      '```',
      '',
      '```json',
      '{"other":"保留示例"}',
      '```',
    ].join('\n');
    emit({ type: 'entry', kind: 'assistant', text: body, time: Date.now() });
    emit({ type: 'status', status: 'idle' });
  });
  const proposal = page.getByRole('region', { name: '个性化页面方案' });
  await expect(proposal).toContainText('检索清单');
  await expect(proposal).toContainText('尚未执行');
  await expect(page.locator('.dsh-answer')).not.toContainText('create_personalized_page');
  await expect(page.locator('.dsh-answer pre')).toContainText('保留示例');
  expect(await page.evaluate(() => Reflect.get(window, 'pluginCalls'))).toEqual([]);
  await proposal.getByRole('button', { name: '浏览插件市场' }).click();
  await expect(panel.getByRole('alert')).toContainText('检查网络');
});

async function beginTurn(page: Page) {
  await page.evaluate(() => Reflect.set(window, 'holdQuery', true));
  const input = page.getByLabel('向案件助手提问');
  await input.fill('给我的微信发一句准备好了');
  await input.press('Enter');
  await expect
    .poll(() =>
      page.evaluate(() =>
        Reflect.get(window, 'researchCalls').some(
          (x: { name: string; args: { type?: string } }) =>
            x.name === 'dsh_dispatch' && x.args.type === 'query',
        ),
      ),
    )
    .toBe(true);
  await page.evaluate(() => {
    const emit = Reflect.get(window, 'emitAgentEvent');
    const msg = Reflect.get(window, 'researchCalls').find(
      (x: { name: string; args: { type?: string } }) =>
        x.name === 'dsh_dispatch' && x.args.type === 'query',
    ).args;
    emit({ type: 'accepted', id: msg.id, message: 'u1' });
    emit({ type: 'entry', kind: 'user', text: msg.text, time: Date.now(), message: 'u1' });
    emit({ type: 'status', status: 'running' });
    emit({ type: 'phase', text: '正在等待模型响应…' });
  });
  return input;
}

test('首问等待跟随消息，处理时打开插件和技能保留对话和补充草稿', async ({ page }) => {
  const panel = await open(page, true);
  const input = await beginTurn(page);
  const status = page.locator('.dsh-scroll .dsh-activity');
  await expect(status).toContainText('正在等待模型响应');
  await expect(page.locator('.dsh-bottom .dsh-activity')).toHaveCount(0);
  const bubble = await page.locator('.dsh-user').last().boundingBox();
  const gap = (await status.boundingBox())!.y - bubble!.y - bubble!.height;
  expect(gap).toBeGreaterThanOrEqual(0);
  expect(gap).toBeLessThan(96);
  await input.fill('补充草稿');
  await page.getByRole('button', { name: '插件', exact: true }).click();
  await expect(panel.getByRole('button', { name: '打开市场' })).toBeVisible();
  await panel.getByRole('button', { name: '关闭' }).click();
  await page.getByRole('button', { name: '技能', exact: true }).click();
  await expect(page.getByRole('option').filter({ hasText: 'sample-only' })).toBeVisible();
  await input.press('Escape');
  expect(
    await page.evaluate(() =>
      window.dispatchEvent(new Event('anjian-open-assistant-plugins', { cancelable: true })),
    ),
  ).toBe(false);
  await expect(panel).toBeVisible();
  await page.evaluate(() => {
    const emit = Reflect.get(window, 'emitAgentEvent');
    emit({ type: 'entry', kind: 'assistant', text: '处理已结束', time: Date.now() });
    emit({ type: 'status', status: 'idle' });
  });
  await panel.getByRole('button', { name: '关闭' }).click();
  await expect(page.locator('.dsh-answer')).toContainText('处理已结束');
  await expect(input).toHaveValue('补充草稿');
  await expect(status).toHaveCount(0);
});

test('会话侧栏常用插件能直接到达市场和机器人安装入口', async ({ page }) => {
  const panel = await open(page, true);
  const list = page.getByRole('group', { name: '常用插件' });
  const expand = page.getByRole('button', { name: '展开本案会话' });
  if (!(await list.isVisible())) await expand.click();
  await list.getByRole('button', { name: '插件市场' }).click();
  await expect(panel.getByRole('alert')).toContainText('检查网络');
  await panel.getByRole('button', { name: '关闭' }).click();
  if (!(await list.isVisible())) await expand.click();
  await list.getByRole('button', { name: 'IM 机器人' }).click();
  await expect(page.getByLabel('插件包名或本地路径')).toHaveValue('@xmanrui/dsh-im');
});

test('技能预载共用，菜单重开不重读，目录更新后再读取', async ({ page }) => {
  await open(page);
  const count = () =>
    page.evaluate(
      () =>
        Reflect.get(window, 'researchCalls').filter(
          (x: { name: string; args: { skillsOnly?: boolean } }) =>
            x.name === 'dsh_history' && x.args.skillsOnly,
        ).length,
    );
  await expect.poll(count).toBe(1);
  for (let i = 0; i < 2; i++) {
    await page.getByRole('button', { name: '技能', exact: true }).click();
    await expect(page.getByRole('option').filter({ hasText: 'sample-only' })).toBeVisible();
    await page.getByLabel('向案件助手提问').press('Escape');
  }
  expect(await count()).toBe(1);
  await beginTurn(page);
  const before = await count();
  await page.evaluate(() => Reflect.get(window, 'emitAgentEvent')({ type: 'skill-catalog' }));
  await expect.poll(count).toBe(before + 1);
});

test('粘贴截图只附加文件，不吞普通文本粘贴、不自动向模型发送', async ({ page }) => {
  await open(page);
  const input = page.getByLabel('向案件助手提问');
  await input.fill('原草稿');
  const normal = await input.evaluate((el) => {
    const driver = Reflect.get(window, '__TAURI_INTERNALS__');
    const invoke = driver.invoke;
    driver.invoke = (name: string, bytes: Uint8Array, ...args: unknown[]) => {
      if (name !== 'dsh_paste_image') return invoke(name, bytes, ...args);
      Reflect.set(window, 'imageBytes', Array.from(bytes));
      return Promise.resolve('C:/fixture/截图-1.png');
    };
    const data = new DataTransfer();
    data.setData('text/plain', '纯文字');
    const normal = el.dispatchEvent(
      new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }),
    );
    data.clearData();
    data.items.add(
      new File([new Uint8Array([137, 80, 78, 71])], 'image.png', { type: 'image/png' }),
    );
    el.dispatchEvent(
      new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }),
    );
    return normal;
  });
  expect(normal).toBe(true);
  await expect(page.locator('[data-composer-card] .dsh-mention-chip')).toContainText('截图-1.png');
  expect(await page.evaluate(() => Reflect.get(window, 'imageBytes'))).toEqual([137, 80, 78, 71]);
  await expect(input).toHaveValue('原草稿');
  const queries = () =>
    page.evaluate(() =>
      Reflect.get(window, 'researchCalls')
        .filter(
          (x: { name: string; args: { type?: string } }) =>
            x.name === 'dsh_dispatch' && x.args.type === 'query',
        )
        .map((x: { args: unknown }) => x.args),
    );
  expect(await queries()).toEqual([]);
  await input.press('Enter');
  await expect
    .poll(queries)
    .toEqual([expect.objectContaining({ text: '原草稿', paths: ['C:/fixture/截图-1.png'] })]);
});

for (const allow of [false, true])
  test(
    'IM 发送需要选择和确认，' + (allow ? '仅回传勾选项' : '取消时不回传收件人'),
    async ({ page }) => {
      await open(page);
      await beginTurn(page);
      await page.evaluate(() =>
        Reflect.get(
          window,
          'emitAgentEvent',
        )({
          type: 'ask',
          kind: 'delivery',
          id: 'd1',
          detail: {
            title: '通过 IM 机器人发送消息',
            text: '准备好了',
            rows: [{ key: 'r1', name: '微信 · 私聊 · 测试' }],
          },
        }),
      );
      const confirm = page.getByRole('button', { name: '确认发送', exact: true });
      await expect(confirm).toBeDisabled();
      await page.getByRole('radio', { name: /微信/ }).check();
      await expect(confirm).toBeEnabled();
      await (allow ? confirm : page.getByRole('button', { name: '取消', exact: true })).click();
      await expect(confirm).toHaveCount(0);
      const answer = await page.evaluate(
        () =>
          Reflect.get(window, 'researchCalls').find(
            (x: { name: string; args: { type?: string } }) =>
              x.name === 'dsh_dispatch' && x.args.type === 'answer',
          ).args,
      );
      expect(answer).toMatchObject({
        id: 'd1',
        value: allow ? { allow: true, key: 'r1' } : { allow: false },
      });
      if (!allow) expect(answer.value.key).toBeUndefined();
    },
  );
