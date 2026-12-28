import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { PNG } from 'pngjs';
import jsQR from 'jsqr';

test.describe.configure({ timeout: 90_000 });

test('从全页或侧页进入主导航，取消或保存名称后再前往目标', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto('/?preview=1', { waitUntil: 'domcontentloaded' });
  const nav = page.locator('.sidebar nav');
  const detail = page.getByRole('region', { name: '案件详情' });
  await nav.getByRole('button', { name: '案件', exact: true }).click();
  await page.locator('.case-card').first().click();
  await nav.getByRole('button', { name: '设置' }).click();
  await expect(detail).toHaveCount(0);
  await expect(page.getByRole('heading', { name: '外观' })).toBeVisible();
  await nav.getByRole('button', { name: '案件', exact: true }).click();
  await page.locator('.case-card').first().click();
  await page.getByRole('button', { name: '收起为侧页' }).click();
  const title = detail.getByLabel('案件名称');
  await title.fill('改名后返回案件看板');
  await nav.getByRole('button', { name: '设置' }).click();
  const guard = page.getByRole('dialog', { name: '离开前保存修改？' });
  await guard.getByRole('button', { name: '取消', exact: true }).click();
  await expect(title).toHaveValue('改名后返回案件看板');
  await nav.getByRole('button', { name: '案件', exact: true }).click();
  await guard.getByRole('button', { name: '保存并离开' }).click();
  await expect(detail).toHaveCount(0);
  await expect(page.locator('.case-card').filter({ hasText: '改名后返回案件看板' })).toBeVisible();
});

async function desktopPreview(page: Page, documentContent: string | null = null) {
  await page.addInitScript(
    (content) =>
      Object.assign(window, {
        isTauri: true,
        __TAURI_INTERNALS__: {
          invoke: async (name: string, args: unknown) => {
            if (content && name === 'open_word_document')
              return {
                content: Reflect.get(window, 'savedWord') || content,
                digest: Reflect.get(window, 'savedWord') ? 'edited' : 'original',
                comments: [],
              };
            if (content && name === 'save_word_document') {
              Reflect.set(window, 'savedWord', (args as { content: string }).content);
              return 'edited';
            }
            if (name === 'dsh_plugins') {
              const input = args as {
                caseId: string;
                scope?: string;
                request: { kind: string; name?: string; version?: string };
              };
              if (input.caseId !== '00000000-0000-0000-0000-000000000000')
                throw Error('wrong workspace');
              const scope = 'isolated-plugins';
              if (
                input.request.kind === 'detail' &&
                input.request.name === '@xmanrui/dsh-im' &&
                input.request.version === '5.14.1' &&
                input.scope === scope
              )
                return {
                  scope,
                  document: '# 使用说明\n\n![跟踪图片](https://example.invalid/i.png)\n\n说明末段',
                };
              if (input.request.kind !== 'list') throw Error('unexpected write');
              return {
                scope,
                market: false,
                indexes: [],
                bundles: [
                  {
                    name: '@xmanrui/dsh-im',
                    title: 'IM 机器人',
                    description: '微信和飞书',
                    version: '5.14.1',
                    client: 'web-only',
                    enabled: true,
                    removable: true,
                    rows: [{ title: 'IM 机器人', enabled: true, phase: 'active' }],
                  },
                  {
                    name: 'other',
                    title: '实验扩展',
                    description: '可选插件',
                    more: true,
                    official: true,
                    enabled: false,
                    rows: [],
                  },
                ],
              };
            }
            if (name === 'subsystem_manifest') {
              return {
                version: 1,
                subsystems: [
                  {
                    id: 'maintenance',
                    state: 'ready',
                    capabilities: [
                      'background-maintenance',
                      'daily-task-digest',
                      'agent-task-scheduling',
                      'personal-wechat',
                    ],
                  },
                  { id: 'host', state: 'ready', capabilities: ['assistant-plugins'] },
                  { id: 'identity', state: 'ready', capabilities: ['account-login'] },
                  { id: 'documents', state: 'ready', capabilities: ['external-open'] },
                  { id: 'modelChat', state: 'ready', capabilities: ['model-conversation'] },
                ],
              };
            }
            if (
              [
                'scheduled_task_status',
                'configure_daily_digest',
                'run_daily_digest',
                'digest_sms_settings',
              ].includes(name)
            ) {
              const state = Reflect.get(window, 'testDigest') ?? {
                schedule: { enabled: false, time: '08:00' },
                runs: [],
                nextRun: null,
                recipient: null,
                deliveries: [],
              };
              if (name === 'configure_daily_digest') {
                state.schedule = args;
                state.nextRun = state.schedule.enabled ? '2026-12-14 ' + state.schedule.time : null;
              }
              if (name === 'digest_sms_settings') {
                const { request } = args as {
                  request: { action: string; enabled: boolean; code: string };
                };
                if (request.action === 'challenge') return { challenge: 'fixture' };
                if (request.action === 'verify') {
                  if (request.code !== '654321') throw 'sms_invalid_code';
                  state.recipient = { masked: '139****0001', enabled: true };
                }
                if (request.action === 'enable') state.recipient.enabled = request.enabled;
                if (request.action === 'unlink') state.recipient = null;
              }
              if (name === 'run_daily_digest')
                state.runs = [
                  {
                    day: '2026-12-13',
                    generatedAt: '2026-12-13 09:45',
                    overdue: 0,
                    today: 1,
                    upcoming: 0,
                    undated: 0,
                    items: [
                      {
                        caseId: 'case-demo',
                        caseTitle: '摘要样案',
                        title: '核对签收材料',
                        dueDate: '2026-12-13',
                      },
                    ],
                  },
                ];
              Reflect.set(window, 'testDigest', state);
              return state;
            }
            if (name === 'identity_status')
              return {
                installed: true,
                providers: [],
                account: { id: 'fixture' },
                cloudSyncAvailable: false,
              };
            if (name === 'personal_wechat') {
              const state = Reflect.get(window, 'testWechat') ?? {
                paired: false,
                active: false,
                enabled: false,
                receipts: [],
              };
              Reflect.set(window, 'testWechat', state);
              const { request } = args as {
                request: { action: string; enabled?: boolean; pin?: string };
              };
              if (request.action === 'start')
                return {
                  stage: 'scan',
                  id: 'fixture',
                  content: 'https://liteapp.weixin.qq.com/example',
                };
              if (request.action === 'poll') {
                if (request.pin !== '123456') return { stage: 'pin' };
                state.paired = true;
                return { stage: 'connected' };
              }
              if (request.action === 'authorize') state.enabled = request.enabled;
              if (request.action === 'test')
                return { state: state.active ? 'accepted' : 'activate' };
              if (request.action === 'unlink')
                Object.assign(state, {
                  paired: false,
                  enabled: false,
                  active: false,
                  receipts: [],
                });
              return state;
            }
            if (name === 'automation_tasks') {
              const { request } = args as { request: { action: string; spec?: unknown } };
              if (request.action === 'providers') return ['deepseek', 'zhihe-main'];
              if (request.action === 'digestProviders') return ['deepseek'];
              if (request.action === 'list') return Reflect.get(window, 'fixtureTasks') ?? [];
              if (request.action === 'runs') return Reflect.get(window, 'fixtureRuns') ?? [];
              if (request.action === 'save') {
                Reflect.set(window, 'savedAutomation', request.spec);
                return 'saved';
              }
              return [];
            }
            if (Reflect.get(window, 'fixtureRuns')) {
              if (name === 'model_history_open') return [];
              if (name === 'model_pending_turn') {
                const { conversationId } = args as { conversationId: string };
                const row = Reflect.get(window, 'fixtureRuns').find(
                  (run: { session: string }) => run.session === conversationId,
                );
                if (!row || row.state === 'complete') return null;
                return {
                  requestId: row.id,
                  conversationId,
                  text: '复核今日待办',
                  labels: [],
                  interaction:
                    row.state === 'waiting'
                      ? {
                          id: 'sort',
                          prompt: '按什么顺序整理？',
                          options: ['案件名称', '截止时间'],
                          multiple: false,
                        }
                      : null,
                };
              }
              if (name === 'model_send') {
                const { request } = args as {
                  request: { collectRequestId: string; conversationId: string };
                };
                Reflect.get(window, 'continuedRuns').push(request);
                const row = Reflect.get(window, 'fixtureRuns').find(
                  (run: { id: string }) => run.id === request.collectRequestId,
                );
                if (!row || row.session !== request.conversationId) throw 'model_thread_changed';
                row.state = 'complete';
                return {
                  conversationId: row.session,
                  historySaved: true,
                  state: 'complete',
                  answer: '已完成待办复核 ' + row.id,
                };
              }
            }
            if (Reflect.get(window, 'activeCaseChat')) {
              if (name === 'model_status')
                return { status: 'ready', connection: 'official-web', model: null };
              if (name === 'model_send') {
                return {
                  conversationId: 'current-session',
                  state: 'complete',
                  answer:
                    '根据两份材料，建议先检查签收人身份和交付日期。\n\n1. 确认交付数量。\n2. 核对付款的银行凭证。\n3. 确认另一方是否收到。',
                  suggestions: [
                    '补充签收凭证的来源',
                    '如何核实付款凭证',
                    '列出后续需要核实的事项并检查存在的分歧',
                  ],
                  historySaved: true,
                };
              }
            }
            if (name === 'model_status' && Reflect.get(window, 'taskModels')) {
              const { provider } = args as { provider: string };
              if (provider === 'zhihe-main')
                return Reflect.get(window, 'webReady')
                  ? { status: 'ready', connection: 'official-web', model: null }
                  : { status: 'login', connection: null, model: null };
              return { status: 'ready', connection: 'api', model: 'fixture-chat' };
            }
            if (name === 'model_choices') {
              const { provider, connection } = args as { provider: string; connection: string };
              return provider === 'zhihe-main'
                ? [{ id: 'device-route', name: '主站自动选择', connection }]
                : [{ id: 'fixture-chat', name: 'fixture-chat', connection }];
            }
            if (name === 'model_catalog') return [];
            if (name === 'research_status') return { installed: false, configured: false };
            if (name === 'research_model_profile' || name === 'research_thread') return null;
            if (name === 'model_history_list') return [];
            if (name === 'model_status') return { status: 'closed', connection: null, model: null };
            if (name === 'plugin:event|listen' || name === 'plugin:event|unlisten') return 0;
            const { previewCommand } = await import('/src/services/preview.ts');
            const data = await previewCommand(name, args);
            if (content && name === 'load_workspace')
              return {
                ...data,
                materials: [
                  ...data.materials,
                  ...data.cases.map((c: { id: string }) => ({
                    id: 'word-' + c.id,
                    caseId: c.id,
                    name: '导航样件.docx',
                    kind: 'file',
                    size: 1024,
                    notes: '',
                    createdAt: '2026-12-01',
                    deletedAt: null,
                    recordId: null,
                    proceedingId: null,
                    parentId: null,
                  })),
                ],
              };
            return data;
          },
          transformCallback: () => 1,
          unregisterCallback: () => {},
        },
      }),
    documentContent,
  );
}

test('运行记录区分等人、接收答复和投递未确认，继续入口跟随原请求', async ({ page }) => {
  await desktopPreview(page);
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto('/?preview=1');
  await page.evaluate(() => {
    const common = {
      caseId: '00000000-0000-0000-0000-000000000000',
      provider: 'deepseek',
      connection: 'api',
    };
    Reflect.set(window, 'taskModels', true);
    Reflect.set(window, 'continuedRuns', []);
    Reflect.set(window, 'fixtureTasks', [
      {
        id: 'demo',
        state: 'active',
        nextAt: 1800000000,
        spec: {
          ...common,
          name: '整理案卷进度',
          prompt: '复核今日待办',
          calendar: { repeat: 'daily', time: '09:00:00', zone: 'system' },
          reuse: true,
        },
      },
    ]);
    Reflect.set(
      window,
      'fixtureRuns',
      ['partial', 'waiting', 'receiving'].map((state, index) => ({
        ...common,
        id: String(index),
        session: 'session-' + index,
        state,
        started: 1799000000 - index * 86400,
        issue: null,
        delivery: index === 0 ? 'unconfirmed' : null,
      })),
    );
  });
  await page.locator('.sidebar nav').getByRole('button', { name: '自动化任务' }).click();
  await page.getByRole('button', { name: /整理案卷进度/ }).click();
  const details = page.getByRole('complementary', { name: '任务详情' });
  const partial = details.locator('.task-run').filter({ hasText: '发送结果未确认' });
  await expect(partial).toContainText('答复已保存，投递未完成');
  await expect(partial).not.toContainText('已完成');
  await expect(partial.getByRole('button', { name: '打开会话' })).toBeEnabled();
  await expect(details.getByRole('button', { name: '继续回答' })).toBeEnabled();
  await expect(details.getByRole('button', { name: '继续接收' })).toBeEnabled();
  await details.getByRole('button', { name: '继续回答' }).click();
  await page.getByText('截止时间', { exact: true }).click();
  await page.getByRole('button', { name: '提交选择' }).click();
  await expect(page.getByText('已完成待办复核 1', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '关闭案件助手', exact: true }).click();
  await expect(details.getByRole('button', { name: '继续回答' })).toHaveCount(0);
  await expect(details.getByText('已完成', { exact: true })).toHaveCount(1);
  await details.getByRole('button', { name: '继续接收' }).click();
  await expect(page.getByText('已完成待办复核 2', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '关闭案件助手', exact: true }).click();
  await expect(details.getByText('已完成', { exact: true })).toHaveCount(2);
  const requests = await page.evaluate(() => Reflect.get(window, 'continuedRuns'));
  expect(requests).toMatchObject([
    { collectRequestId: '1', conversationId: 'session-1', decision: { id: 'sort', selected: [1] } },
    { collectRequestId: '2', conversationId: 'session-2' },
  ]);
  expect(requests[1].decision).toBeUndefined();
  await expect(partial).toContainText('投递未完成');
});

test('自定义任务在连接智合后选中托管模型，保存真实连接和路由', async ({ page }, info) => {
  await desktopPreview(page);
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto('/?preview=1');
  await page.evaluate(() => Reflect.set(window, 'taskModels', true));
  await page.locator('.sidebar nav').getByRole('button', { name: '自动化任务' }).click();
  await page.getByRole('button', { name: '新建', exact: true }).click();
  await page.getByLabel('任务名称').fill('按周核对');
  await page.getByLabel('任务内容').fill('查阅授权案件台账');
  const provider = page.getByRole('combobox', { name: '模型供应商' });
  const model = page.getByRole('combobox', { name: '具体模型' });
  const create = page.getByRole('button', { name: '创建', exact: true });
  await expect(model).toContainText('fixture-chat');
  await provider.click();
  await page.getByRole('option', { name: /智合/ }).click();
  await expect(create).toBeDisabled();
  await expect(model).toContainText('请先连接供应商');
  await page.getByRole('button', { name: '管理连接' }).click();
  const account = page.getByRole('dialog', { name: '智合账号' });
  await expect(account).toBeVisible();
  await page.evaluate(() => Reflect.set(window, 'webReady', true));
  await account.getByRole('button', { name: '关闭', exact: true }).click();
  await expect(model).toContainText('主站自动选择');
  await expect(create).toBeEnabled();
  await page.screenshot({ path: info.outputPath('task-web.png') });
  await create.click();
  await expect
    .poll(() => page.evaluate(() => Reflect.get(window, 'savedAutomation')))
    .toMatchObject({
      provider: 'zhihe-main',
      model: 'device-route',
      connection: 'official-web',
      name: '按周核对',
    });
});

test('本机微信扫码和手机确认后可独立授权定时技能、查看受理状态及断开', async ({ page }) => {
  await desktopPreview(page);
  await page.goto('/?preview=1');
  await page.locator('.sidebar nav').getByRole('button', { name: '自动化任务' }).click();
  await page.getByRole('button', { name: '微信提醒', exact: true }).click();
  const card = page.getByRole('region', { name: '个人微信提醒', exact: true });
  await card.getByRole('button', { name: '扫码连接微信' }).click();
  const modal = page.getByRole('dialog', { name: '连接本人的微信' });
  await expect(modal.getByRole('img')).toBeVisible();
  for (const [width, height] of [
    [1366, 768],
    [390, 844],
  ]) {
    await page.setViewportSize({ width, height });
    const box = await modal.getByRole('img').boundingBox();
    expect(box!.width).toBeGreaterThanOrEqual(240);
    expect(box!.width).toBe(box!.height);
    const shot = PNG.sync.read(await modal.screenshot());
    const decoded = jsQR(new Uint8ClampedArray(shot.data), shot.width, shot.height, {
      inversionAttempts: 'dontInvert',
    });
    expect(decoded?.data).toBe('https://liteapp.weixin.qq.com/example');
  }
  await page.setViewportSize({ width: 1366, height: 768 });
  await modal.getByLabel('微信确认数字').fill('123456');
  await modal.getByRole('button', { name: '确认数字' }).click();
  await expect(modal).toHaveCount(0);
  await card.getByRole('button', { name: '发送测试消息' }).click();
  await expect(card).toContainText('重新激活');
  await card.getByRole('button', { name: '授权定时发送' }).click();
  await page
    .getByRole('dialog', { name: '授权定时发送到本人微信' })
    .getByRole('button', { name: '保存授权' })
    .click();
  await expect(card.getByRole('button', { name: '暂停微信提醒' })).toBeVisible();
  await page.evaluate(() => {
    Reflect.get(window, 'testWechat').active = true;
    window.dispatchEvent(new Event('focus'));
  });
  await card.getByRole('button', { name: '发送测试消息' }).click();
  await expect(card).toContainText('微信已受理');
  await card.getByRole('button', { name: '断开微信' }).click();
  await page
    .getByRole('dialog', { name: '断开本人微信' })
    .getByRole('button', { name: '断开连接' })
    .click();
  await expect(card.getByRole('button', { name: '扫码连接微信' })).toBeVisible();
});
test('主导航可调宽并记忆，双击恢复，移动布局不保留拖动条', async ({ page }) => {
  await desktopPreview(page);
  await page.setViewportSize({ width: 1366, height: 850 });
  await page.goto('/?preview=1');
  const bar = page.getByRole('separator', { name: '调整主导航宽度' });
  const width = () =>
    page.locator('#main-navigation').evaluate((el) => Math.round(el.getBoundingClientRect().width));
  await expect(bar).toBeVisible();
  const before = await width();
  await bar.press('ArrowRight');
  await expect.poll(width).toBe(before + 10);
  await page.reload();
  await expect.poll(width).toBe(before + 10);
  await bar.dblclick();
  await expect.poll(width).toBe(before);
  await page.setViewportSize({ width: 480, height: 780 });
  await expect(bar).toHaveCount(0);
});
test('主导航不显示插件和机器人，从助手管理插件和工作区，返回保留筛选', async ({ page }) => {
  await desktopPreview(page);
  await page.setViewportSize({ width: 1280, height: 820 });
  await page.goto('/?preview=1');
  const main = page.locator('.sidebar nav');
  await expect(main.getByRole('button', { name: /插件|IM 机器人/ })).toHaveCount(0);
  await page.locator('.sidebar-bottom').getByRole('button', { name: '案件助手' }).click();
  await page.getByRole('button', { name: '插件', exact: true }).click();
  const plugins = page.getByRole('dialog', { name: '插件', exact: true });
  await expect(plugins.getByRole('button', { name: 'IM 机器人 详情' })).toBeVisible();
  await plugins.getByRole('button', { name: '更多' }).click();
  await expect(plugins.getByText('实验扩展', { exact: true })).toBeVisible();
  await plugins.getByLabel('搜索插件').fill('机器人');
  await plugins.getByRole('button', { name: 'IM 机器人 详情' }).click();
  await expect(plugins).toContainText('启动并打开机器人面板');
  await expect(plugins).toContainText('微信扫码');
  await expect(plugins.getByLabel('机器人工作区')).toHaveValue(
    '00000000-0000-0000-0000-000000000000',
  );
  await plugins.getByRole('button', { name: '查看使用说明' }).click();
  await expect(plugins).toContainText('说明末段');
  await expect(plugins.locator('.plug-readme img')).toHaveCount(0);
  await plugins.getByRole('button', { name: '返回已安装' }).click();
  await expect(plugins.getByLabel('搜索插件')).toHaveValue('机器人');
  await expect(plugins.getByText('实验扩展', { exact: true })).toHaveCount(0);
});
test('机器人内嵌表单可以保存，运行状态仅出现在助手侧栏', async ({ page }) => {
  await desktopPreview(page);
  await page.route('https://anjian-im.localhost/**', (route) =>
    route.fulfill({
      contentType: 'text/html; charset=utf-8',
      headers: { 'Content-Security-Policy': "form-action 'none'" },
      body: `<form><button type="submit">保存访问设置</button><output></output></form>
        <script>
          let saved = 0;
          document.querySelector('form').onsubmit = event => {
            event.preventDefault();
            document.querySelector('output').value = '已保存 ' + ++saved;
          };
          parent.postMessage('anjian-im-ready', '*');
        </script>`,
    }),
  );
  await page.goto('/?preview=1');
  await page.locator('.sidebar-bottom').getByRole('button', { name: '案件助手' }).click();
  await page.evaluate(async () => {
    const { assistantRobot } = await import('/src/services/assistantRobot.ts');
    const { harness } = await import('/src/services/dsh.ts');
    const id = '00000000-0000-0000-0000-000000000000';
    harness.open = async (
      _case: string,
      _route: unknown,
      _resume: unknown,
      receive: (e: unknown) => void,
    ) => {
      receive({ type: 'ready', panel: 'https://anjian-im.localhost/' + id + '/' });
      return { id };
    };
    await assistantRobot.start({
      caseId: id,
      title: '独立工作区',
      route: { model: 'fixture' },
      scope: 'isolated',
      version: '5.14.1',
    });
  });
  const frame = page.frameLocator('iframe[title="机器人账号与渠道"]');
  await frame.getByRole('button', { name: '保存访问设置' }).click();
  await expect(frame.locator('output')).toHaveText('已保存 1');
  await page.getByRole('dialog', { name: 'IM 机器人', exact: true }).getByLabel('关闭').click();
  await expect(
    page.locator('.sidebar nav').getByRole('button', { name: /插件|IM 机器人/ }),
  ).toHaveCount(0);
  await page
    .getByRole('group', { name: '常用插件' })
    .getByRole('button', { name: /IM 机器人.*运行中/ })
    .click();
  await expect(frame.getByRole('button', { name: '保存访问设置' })).toBeVisible();
});
test('笔记本今天侧栏固定助手入口，最近案件在独立区域滚动', async ({ page }) => {
  await desktopPreview(page);
  await page.setViewportSize({ width: 1093, height: 575 });
  await page.goto('/?preview=1');
  const trigger = page.locator('.sidebar-bottom').getByRole('button', { name: '案件助手' });
  await expect(trigger).toBeInViewport({ ratio: 1 });
  const box = await trigger.boundingBox();
  const context = page.locator('.sidebar-context');
  await expect
    .poll(() => context.evaluate((n) => n.scrollHeight - n.clientHeight))
    .toBeGreaterThan(0);
  await context.evaluate((n) => (n.scrollTop = n.scrollHeight));
  expect((await trigger.boundingBox())!.y).toBe(box!.y);
  await trigger.click();
  await expect(page.getByRole('dialog', { name: '案件助手', exact: true })).toBeVisible();
});

for (const [theme, width, height] of [
  ['light', 1366, 768],
  ['dark', 1110, 620],
] as const) {
  test('案件助手重复唤醒保留草稿，追问随消息滚动，' + theme, async ({ page }, info) => {
    await desktopPreview(page);
    await page.setViewportSize({ width, height });
    await page.goto('/?preview=1', { waitUntil: 'domcontentloaded' });
    await page.evaluate((t) => {
      Reflect.set(window, 'activeCaseChat', true);
      document.documentElement.dataset.theme = t;
    }, theme);
    await page.locator('.sidebar nav').getByRole('button', { name: '案件', exact: true }).click();
    await page.locator('.case-card').first().click();
    const tab = page.getByRole('tab', { name: '案件助手' });
    await tab.click();
    const chat = page.locator('#case-conversation-panel');
    const q = chat.getByLabel('普通对话问题');
    await expect(q).toBeFocused();
    await q.fill('请核对目前进展');
    await chat.getByRole('button', { name: '历史对话' }).click();
    await page.locator('.sidebar-bottom').getByRole('button', { name: '案件助手' }).click();
    await expect(q).toBeFocused();
    await expect(q).toHaveValue('请核对目前进展');
    await page.getByRole('button', { name: /展开案件信息/ }).click();
    await expect(page.getByLabel('案件名称', { exact: true })).toBeVisible();
    await tab.click();
    await expect(q).toBeFocused();
    await q.press('Enter');
    const stream = chat.locator('.ca-scroll');
    await expect(stream.getByRole('group', { name: '建议追问' })).toBeVisible();
    const logSize = await stream.boundingBox();
    expect(logSize!.height).toBeGreaterThan(height * 0.52);
    await expect(chat.locator('.ca-send')).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: info.outputPath('case-chat.png') });
    await stream.getByRole('button', { name: '如何核实付款凭证' }).click();
    const follow = chat.getByLabel('继续追问');
    await expect(follow).toHaveValue('如何核实付款凭证');
    await expect(follow).toBeFocused();
    await expect(chat.locator('.ca-turn')).toHaveCount(1);
  });
}

test('修改原件全选后仍需单独核对跨格式项目，暂不写入保留原件', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 480, height: 820 });
  await page.goto('/tests/ui/fixtures/research.html?newUser');
  await page.evaluate(() => {
    Reflect.set(window, 'mixedReviewScenario', true);
  });
  await page.getByRole('button', { name: '案件助手', exact: true }).click();
  const chat = page.getByRole('region', { name: 'DeepSeek普通对话' });
  const q = chat.getByLabel('普通对话问题');
  await q.fill('@验收');
  await chat.getByRole('option', { name: /验收条件.docx/ }).click();
  await chat.getByRole('button', { name: '修改原件：验收条件.docx' }).click();
  await q.fill('修改原句中的收款要求');
  await chat.getByRole('button', { name: '发送给DeepSeek' }).click();
  const card = chat.getByRole('region', { name: '原件修改建议' });
  const write = card.getByRole('button', { name: /写入所选修改/ });
  const committed = () =>
    page.evaluate(() =>
      Reflect.get(window, 'researchCalls').filter(
        (v: { name: string }) => v.name === 'apply_chat_word_edit',
      ),
    );
  await expect(write).toBeDisabled();
  await card.getByRole('checkbox', { name: '采纳第 1 条修改' }).check();
  await expect(write).toBeEnabled();
  await card.getByRole('button', { name: '全选' }).click();
  await expect(write).toBeDisabled();
  await card.getByRole('button', { name: '暂不写入' }).click();
  expect(await committed()).toEqual([]);
  await card.getByRole('button', { name: /审核 2 条修改/ }).click();
  const consent = card.getByRole('checkbox', { name: /第 2 条跨越不同样式/ });
  await consent.check();
  await expect(write).toBeEnabled();
  await card.getByRole('button', { name: '清除选择' }).click();
  await card.getByRole('checkbox', { name: '采纳第 2 条修改' }).check();
  await expect(write).toBeDisabled();
  const consentBox = await consent.boundingBox();
  const labelBox = await card.locator('.review-style-confirm span').boundingBox();
  expect(consentBox!.x + consentBox!.width).toBeLessThan(labelBox!.x);
  expect(Math.abs(consentBox!.y - labelBox!.y)).toBeLessThan(8);
  await card.screenshot({ path: testInfo.outputPath('format-review.png') });
  await consent.check();
  await write.click();
  await expect(card).toContainText('1 条修改已写入原件');
  expect(await committed()).toMatchObject([
    { args: { selected: [1], confirmedMixed: [1], caseId: 'case-fixture' } },
  ]);
});

test('复制提问与编辑后再问保留原轮次和未发草稿', async ({ page }) => {
  await page.goto('/tests/ui/fixtures/research.html?newUser');
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: async (text: string) => Reflect.set(window, 'justCopied', text) },
    });
  });
  await page.getByRole('button', { name: '案件助手', exact: true }).click();
  const chat = page.getByRole('region', { name: 'DeepSeek普通对话' });
  await chat.getByLabel('普通对话问题').fill('确认日期\n以及数量');
  await chat.getByRole('button', { name: '发送给DeepSeek' }).click();
  const q = chat.getByLabel('继续追问');
  await q.fill('草稿，稍后处理');
  await chat.getByRole('button', { name: '复制问题' }).click();
  expect(await page.evaluate(() => Reflect.get(window, 'justCopied'))).toBe('确认日期\n以及数量');
  const edit = chat.getByRole('button', { name: '编辑后再问' }).first();
  await edit.click();
  await expect(q).toHaveValue('确认日期\n以及数量');
  await expect(q).toBeFocused();
  await chat.getByRole('button', { name: '取消并返回草稿' }).click();
  await expect(q).toHaveValue('草稿，稍后处理');
  await edit.click();
  await q.fill('只确认日期');
  await q.press('Enter');
  await expect(chat.locator('.ca-turn')).toHaveCount(2);
  await expect(chat.locator('.ca-question').first()).toContainText('以及数量');
  await expect(chat.locator('.ca-question').last()).toContainText('只确认日期');
  await expect(q).toHaveValue('草稿，稍后处理');
});

test('文档仍在侧边编辑时，导航可取消，也可将修改写入原材料后再离开', async ({ page }) => {
  const sample = readFileSync('tests/native/fixtures/sample-report.docx').toString('base64');
  await desktopPreview(page, sample);
  await page.setViewportSize({ width: 1700, height: 920 });
  await page.goto('/?preview=1', { waitUntil: 'domcontentloaded' });
  const nav = page.locator('.sidebar nav');
  await nav.getByRole('button', { name: '案件', exact: true }).click();
  await page.locator('.case-card').first().click();
  await page.getByRole('tab', { name: '案件助手', exact: true }).click();
  const panel = page.getByRole('complementary', { name: '本案资料栏' });
  await expect(panel).toBeVisible();
  await panel.getByRole('button', { name: /^材料\s*1$/ }).click();
  await panel.getByRole('button', { name: '查看导航样件.docx' }).click();
  await panel.getByRole('button', { name: '打开 Word 文档' }).click();
  const word = page.getByRole('dialog', { name: 'Word 文档 · 导航样件.docx' });
  await word.getByRole('button', { name: '编辑', exact: true }).click();
  const body = word
    .locator('[contenteditable=true]')
    .filter({ hasText: 'Sample for local archive test.' })
    .first();
  await body.click();
  await page.keyboard.press('Control+End');
  await page.keyboard.insertText('导航验收');
  await nav.getByRole('button', { name: '设置' }).click();
  const guard = page.getByRole('dialog', { name: '文档中有未保存的修改' });
  await guard.getByRole('button', { name: '继续编辑' }).click();
  await expect(body).toContainText('导航验收');
  await nav.getByRole('button', { name: '设置' }).click();
  await guard.getByRole('button', { name: '保存并继续' }).click();
  await expect(page.getByRole('heading', { name: '外观' })).toBeVisible();
  await expect(word).toHaveCount(0);
  expect(await page.evaluate(() => !!Reflect.get(window, 'savedWord'))).toBe(true);
});

for (const theme of ['light', 'dark']) {
  test(`首轮和追问均能区分两侧气泡，${theme}主题`, async ({ page }, info) => {
    await page.setViewportSize({ width: theme === 'dark' ? 1366 : 390, height: 768 });
    await page.goto('/tests/ui/fixtures/research.html?agent&newUser');
    await page.evaluate((value) => (document.documentElement.dataset.theme = value), theme);
    await page.getByRole('button', { name: '案件助手', exact: true }).click();
    const chat = page.getByRole('region', { name: '案件助手', exact: true });
    const questions = chat.locator('.dsh-user');
    const answers = chat.locator('.dsh-answer');
    for (const [i, text] of ['哪些材料可以证明签收？', '请再列一项。'].entries()) {
      await chat.getByLabel('向案件助手提问').fill(text);
      await chat.getByRole('button', { name: '发送', exact: true }).click();
      await expect(questions).toHaveCount(i + 1);
      await expect(answers).toHaveCount(i + 1);
      const question = questions.nth(i);
      const answer = answers.nth(i);
      await expect(question).toHaveText(text);
      await expect(answer).toContainText('测试答复');
      await expect(question).toHaveCSS('font-size', '14px');
      await expect(answer.locator('p').first()).toHaveCSS('font-size', '14px');
      await expect(question).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
      const userBox = (await question.boundingBox())!;
      const replyBox = (await answer.boundingBox())!;
      expect(replyBox.x).toBeLessThan(userBox.x);
      expect(replyBox.y).toBeGreaterThanOrEqual(userBox.y + userBox.height);
      expect(replyBox.y + replyBox.height - userBox.y).toBeLessThan(180);
    }
    await chat.screenshot({ path: info.outputPath('conversation.png') });
  });
}

for (const [label, index] of [
  ['拒绝', 1],
  ['仅允许这一次', 0],
  ['允许 30 分钟', 2],
] as const) {
  test(`本机读取申请在原会话显示范围和去向，${label}后只提交本地决定`, async ({ page }) => {
    await page.goto('/tests/ui/fixtures/research.html?newUser');
    await page.evaluate(() => {
      Reflect.set(window, 'permissionScenario', true);
    });
    await page.getByRole('button', { name: '案件助手', exact: true }).click();
    const chat = page.getByRole('region', { name: 'DeepSeek普通对话' });
    await chat.getByLabel('普通对话问题').fill('请核对本案当事人');
    await chat.getByRole('button', { name: '发送给DeepSeek' }).click();
    const prompt = chat.locator('.ca-turn-choice');
    await expect(prompt).toContainText('本案当事人姓名和立场');
    await expect(prompt).toContainText('当前模型（DeepSeek）');
    if (index === 2) {
      await prompt.getByRole('button', { name: '管理授权' }).click();
      const access = page.getByRole('dialog', { name: '工具权限' });
      await expect(access).toContainText('暂无临时授权');
      await access.getByRole('button', { name: '关闭', exact: true }).click();
      await prompt.getByLabel(/记住 30 分钟/).check();
    }
    await prompt.getByRole('button', { name: label, exact: true }).click();
    await expect(chat.locator('.ca-turn')).toHaveCount(1);
    await expect(chat.locator('.ca-answer-bubble')).toContainText('第二段');
    const calls = await page.evaluate(
      () =>
        Reflect.get(window, 'researchCalls') as { name: string; args: Record<string, unknown> }[],
    );
    const sends = calls.filter((c) => c.name === 'model_send');
    expect(sends).toHaveLength(2);
    expect(sends[1].args).toMatchObject({
      conversationId: 'fixture-api',
      decision: { id: 'local-approval', selected: [index] },
    });
    if (index === 2) {
      await page.setViewportSize({ width: 414, height: 740 });
      await chat.locator('.ca-mode').click();
      const access = page.getByRole('dialog', { name: '工具权限' });
      await expect(access).toContainText('当前会话 · DeepSeek · model-test');
      expect(await access.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      await access.getByRole('button', { name: '撤销 查看当事人及立场' }).click();
      await expect(access).toContainText('暂无临时授权');
    }
  });
}

test('新来源先授权检索再预览多选，问题和未选名称不混入确认回执', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 434, height: 760 });
  await page.goto('/tests/ui/fixtures/research.html?newUser');
  await page.evaluate(() => {
    Reflect.set(window, 'stagedScenario', true);
  });
  await page.getByRole('button', { name: '案件助手', exact: true }).click();
  const chat = page.getByRole('region', { name: 'DeepSeek普通对话' });
  await chat.getByLabel('普通对话问题').fill('检索文件夹里的合同');
  await chat.getByRole('button', { name: '发送给DeepSeek' }).click();
  const panel = chat.locator('.ca-turn-choice');
  await expect(panel).toContainText('检索词「合同」');
  await expect(panel.locator('input')).toHaveCount(0);
  await panel.getByRole('button', { name: '允许并预览' }).click();
  await expect(panel).toContainText('列出 3 项，未读取正文');
  await expect(panel).toContainText('读取正文时会再次询问');
  await expect(panel).toContainText('仅将勾选的名称和引用编号发送给 DeepSeek');
  const submit = panel.getByRole('button', { name: /发送.*名称/ });
  await expect(submit).toBeDisabled();
  await panel.getByRole('button', { name: '全选本页' }).click();
  await expect(panel).toContainText('已选 3 / 3 项');
  await panel.getByRole('button', { name: '清空选择' }).click();
  await expect(submit).toBeDisabled();
  await expect(panel.getByRole('checkbox', { name: '提供第 3 项' })).toHaveAccessibleDescription(
    /客户提供的版本/,
  );
  await panel.getByRole('checkbox', { name: '提供第 3 项' }).check();
  await panel.getByRole('checkbox', { name: '提供第 1 项' }).check();
  await expect(submit).toContainText('2');
  expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  expect(
    await panel
      .locator('.ca-share-row')
      .first()
      .evaluate((row) => {
        const button = row.querySelector('input')!.getBoundingClientRect();
        const label = row.querySelector('span')!.getBoundingClientRect();
        return button.right < label.left && Math.abs(button.y - label.y) < 8;
      }),
  ).toBe(true);
  await panel.screenshot({ path: testInfo.outputPath('staged-approval.png') });
  await submit.click();
  await expect(chat.locator('.ca-answer-bubble')).toContainText('第二段');
  const sends = await page.evaluate(() =>
    Reflect.get(window, 'researchCalls').filter((c: { name: string }) => c.name === 'model_send'),
  );
  expect(sends).toHaveLength(3);
  expect(sends[1].args.decision).toEqual({ id: 'find-sources', selected: [0] });
  expect(sends[2].args.decision).toEqual({ id: 'choose-sources', selected: [1, 3] });
  expect(JSON.stringify(sends[2])).not.toContain('隐私记录');
});
test('助手起草、审核、保存、引用指定版本和停用技能都由用户控制', async ({ page }, info) => {
  await page.setViewportSize({ width: 420, height: 740 });
  await page.goto('/tests/ui/fixtures/research.html?newUser');
  await page.evaluate(() => {
    Reflect.set(window, 'skillScenario', true);
  });
  await page.getByRole('button', { name: '案件助手', exact: true }).click();
  const chat = page.getByRole('region', { name: 'DeepSeek普通对话' });
  const question = chat.getByLabel('普通对话问题');
  await question.fill('把方法整理成技能');
  const send = chat.getByRole('button', { name: '发送给DeepSeek' });
  await send.click();
  await chat.getByRole('button', { name: /审阅技能草案/ }).click();
  const dialog = page.getByRole('dialog').last();
  await expect(dialog.getByLabel('操作步骤')).toHaveValue('逐项比对内容再列出不同');
  await dialog.getByLabel('操作步骤').fill('先检查来源，逐项比对内容再列出不同');
  await dialog.getByLabel(/在其他案件/).check();
  const save = dialog.getByRole('button', { name: '保存技能' });
  await expect(save).toBeDisabled();
  await dialog.getByLabel(/已检查并移除/).check();
  await save.click();
  await dialog.getByRole('button', { name: '编辑技能 逐项核对' }).click();
  await dialog.getByLabel('交付标准').fill('列出原文和出处');
  await dialog.getByLabel('仅手动使用').check();
  await dialog.getByLabel(/已检查并移除/).check();
  await dialog.getByRole('button', { name: '保存新版本' }).click();
  await expect(dialog).toContainText('第 2 版');
  await dialog.getByRole('button', { name: '关闭', exact: true }).click();
  const follow = chat.getByLabel('继续追问');
  await follow.fill('请核对');
  await chat.getByRole('button', { name: '技能库' }).click();
  await dialog.getByRole('button', { name: '使用', exact: true }).click();
  await expect(follow).toHaveValue('请核对');
  await expect(chat).toContainText('逐项核对 · v2');
  await chat.getByRole('button', { name: '移除逐项核对 · v2' }).click();
  const methods = chat.getByRole('listbox', { name: '技能与命令' });
  await follow.fill('https://example.org/核对');
  await expect(methods).toHaveCount(0);
  await follow.fill('/逐项');
  const choice = methods.getByRole('option', { name: /逐项核对/ });
  await expect(choice).toContainText('个人 · v2 · 手动');
  await page.screenshot({ path: info.outputPath('methods.png') });
  await follow.press('Escape');
  await expect(methods).toHaveCount(0);
  await follow.fill('请核对');
  await follow.press('Home');
  await follow.press('Space');
  await follow.press('Home');
  await follow.press('/');
  await expect(choice).toBeVisible();
  await follow.press('Tab');
  await expect(follow).toHaveValue('请核对');
  await expect(chat).toContainText('逐项核对 · v2');
  await expect(methods).toHaveCount(0);
  await send.click();
  await expect(chat).toContainText('第二段');
  const request = await page.evaluate(
    () =>
      Reflect.get(window, 'researchCalls')
        .filter((c: { name: string }) => c.name === 'model_send')
        .at(-1).args,
  );
  expect(request.skill).toEqual({ id: 'skill-a', revision: 'revision-2' });
  expect(JSON.stringify(request)).not.toContain('先检查来源');
  await follow.fill('新草稿');
  await chat.locator('.ca-agent-steps summary').last().click();
  const repeatMethod = chat.getByRole('button', { name: '再次选用' });
  await repeatMethod.click();
  await expect(chat.getByRole('button', { name: '移除逐项核对 · v2' })).toBeVisible();
  await expect(follow).toHaveValue('新草稿');
  await chat.getByRole('button', { name: '技能库' }).click();
  await dialog.getByRole('button', { name: '停用' }).click();
  await expect(dialog.getByRole('button', { name: '使用', exact: true })).toBeDisabled();
  await dialog.getByRole('button', { name: '编辑技能 逐项核对' }).click();
  await dialog.getByRole('button', { name: '删除技能' }).click();
  await dialog.getByRole('button', { name: '确认删除' }).click();
  await expect(dialog).toContainText('还没有保存技能');
  await dialog.getByRole('button', { name: '关闭', exact: true }).click();
  await repeatMethod.click();
  await expect(chat.getByText(/该版技能已更改或不可用/)).toBeVisible();
  await expect(follow).toHaveValue('新草稿');
  await expect(chat.getByRole('button', { name: '移除逐项核对 · v2' })).toHaveCount(0);
  await follow.fill('/逐项');
  await expect(methods).toContainText('没有匹配的技能');
  await expect(choice).toHaveCount(0);
  await follow.press('Escape');
  await follow.fill('/计划');
  await methods.getByRole('option', { name: /仅拟计划/ }).click();
  await expect(follow).toHaveValue('');
  await expect(chat.getByRole('button', { name: '工作模式 · 计划' })).toBeVisible();
});

test('模型配置从本案进入对应服务，切换供应商保持草稿并用已存密钥选模型', async ({ page }, info) => {
  await page.setViewportSize({ width: 1100, height: 650 });
  await page.goto('/tests/ui/fixtures/research.html');
  await page.getByRole('button', { name: '案件助手', exact: true }).click();
  await page.getByRole('button', { name: /智合连接 ·/ }).click();
  await page.getByRole('button', { name: '服务选项' }).click();
  await page.getByRole('button', { name: '连接设置', exact: true }).click();
  await expect(page.getByRole('dialog', { name: '智合账号' })).toContainText('主站普通对话与研究');
  const switcher = page.getByRole('navigation', { name: '切换模型供应商' });
  await switcher.getByRole('button', { name: 'DeepSeek' }).click();
  await expect(page.getByRole('dialog', { name: 'DeepSeek', exact: true })).toBeVisible();
  await switcher.getByRole('button', { name: '智合', exact: true }).click();
  await switcher.getByRole('button', { name: 'OpenAI API' }).click();
  const draft = page.getByLabel('API 密钥', { exact: true });
  await draft.fill('fixture-key');
  await switcher.getByRole('button', { name: '智合', exact: true }).click();
  await switcher.getByRole('button', { name: 'OpenAI API' }).click();
  await expect(draft).toHaveValue('fixture-key');
  await expect(draft).toHaveAttribute('type', 'password');
  await page.evaluate(() => (document.documentElement.dataset.theme = 'light'));
  const directory = page.locator('.model-settings-dialog');
  await expect(directory.getByRole('region', { name: '主办模型' }).getByRole('button')).toHaveCount(
    4,
  );
  await expect(directory.getByRole('region', { name: '法律研究' }).getByRole('button')).toHaveCount(
    2,
  );
  await directory.screenshot({ path: info.outputPath('model-settings.png') });
  await switcher.getByRole('button', { name: 'DeepSeek' }).click();
  await expect(switcher.getByRole('button', { name: 'DeepSeek' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await page.setViewportSize({ width: 390, height: 760 });
  await expect.poll(() => directory.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  await page.setViewportSize({ width: 1100, height: 650 });
  const editor = page.getByRole('dialog', { name: 'DeepSeek', exact: true });
  await expect(editor.getByLabel('API 密钥')).toHaveValue('');
  await editor.getByRole('button', { name: '读取可用模型' }).click();
  await editor.getByRole('combobox', { name: '选择模型' }).click();
  await page.getByRole('option', { name: 'fixture-review', exact: true }).click();
  await editor.getByRole('button', { name: '验证并保存' }).click();
  await expect(editor).toHaveCount(0);
  expect(
    await page.evaluate(
      () =>
        Reflect.get(window, 'researchCalls')
          .filter((v: { name: string }) => v.name === 'research_model_save')
          .at(-1)?.args,
    ),
  ).toEqual({ provider: 'deepseek', token: '', model: 'fixture-review' });
});

test('在输入框切换服务保留草稿，模型窗口与正在编辑的预算分别显示', async ({ page }, info) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto('/tests/ui/fixtures/research.html?newUser');
  await page.getByRole('button', { name: '案件助手', exact: true }).click();
  const deep = page.getByRole('region', { name: 'DeepSeek普通对话' });
  const question = deep.getByLabel('普通对话问题');
  await question.fill('案笺的微信提醒在哪里设置？');
  await deep.getByRole('button', { name: '功能入口 · 自动化任务 → 微信提醒' }).click();
  const help = page.getByRole('dialog', { name: '功能地图与使用指南' });
  await expect(help).toContainText('逐条确认');
  await expect(help).not.toContainText('管理对象信息');
  await help.locator('.dialog-close').click();
  await expect(question).toHaveValue('案笺的微信提醒在哪里设置？');
  await deep.getByLabel('普通对话问题').fill('保留原来的草稿');
  await expect(deep.locator('.ca-capability-hint')).toHaveCount(0);
  await deep
    .locator('.ca-composer')
    .getByRole('button', { name: /DeepSeek连接/ })
    .click();
  const menu = page.getByRole('group', { name: '选择对话模型' });
  await expect(menu).toBeInViewport();
  await menu.getByRole('button', { name: 'DeepSeek', exact: true }).click();
  await expect(menu.getByRole('button', { name: 'fixture-review' })).toBeVisible();
  await menu.getByRole('button', { name: 'DeepSeek', exact: true }).click();
  await expect(menu.getByRole('button', { name: 'fixture-review' })).toHaveCount(0);
  await menu.getByRole('button', { name: '选择 DeepSeek 的模型' }).click();
  await expect(menu.getByRole('button', { name: 'fixture-review' })).toBeVisible();
  await expect(menu.getByRole('button', { name: '返回模型供应商' })).toHaveCount(0);
  await menu.screenshot({ path: info.outputPath('model-picker.png') });
  await menu.getByRole('button', { name: '智合', exact: true }).click();
  const other = page.getByRole('region', { name: '智合普通对话' });
  await expect(other.getByLabel('普通对话问题')).toHaveValue('');
  await other.getByRole('button', { name: /智合连接/ }).click();
  await menu.getByRole('button', { name: 'DeepSeek', exact: true }).click();
  await expect(deep.getByLabel('普通对话问题')).toHaveValue('保留原来的草稿');
  await deep.getByRole('button', { name: '发送给DeepSeek' }).click();
  await expect(deep.getByRole('button', { name: '模型上下文，8%' })).toBeVisible();
  await deep.getByLabel('继续追问').fill('后续草稿');
  await deep.getByRole('button', { name: /模型上下文，本机/ }).click();
  const breakdown = page.getByRole('region', { name: '上下文用量明细' });
  await expect(breakdown).toContainText('上轮最后一次模型回执8%');
  await expect(breakdown).toContainText('窗口容量 8,000 tokens');
  await expect(breakdown).toContainText('其中功能索引 320 字节');
  await breakdown.getByText('上轮实际请求 · 1 步').click();
  await expect(breakdown.getByText('已保留工具说明，省略产品帮助。')).toBeVisible();
  await expect(breakdown.getByText(/未带入切换模型前的问答摘录/)).toBeVisible();
  await expect(breakdown.getByText('带入历史 0 轮，省略 0 轮')).toBeVisible();
  await expect(breakdown).toContainText('带入最近 1 轮');
  await expect(breakdown.getByRole('progressbar', { name: '本机发送预算' })).toBeVisible();
});
test('大文件从侧栏和 @ 引用均留在本机按需查阅，发消息不夹带原件和开头摘录', async ({ page }) => {
  await page.setViewportSize({ width: 1500, height: 850 });
  await page.addInitScript(() => {
    Reflect.set(window, 'longMaterial', true);
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (text: string) => {
          if (Reflect.get(window, 'denyCopy')) throw Error('clipboard blocked');
          Reflect.set(window, 'citationCopied', text);
        },
      },
    });
  });
  await page.goto('/tests/ui/fixtures/research.html?embedded&newUser');
  const chat = page.getByRole('region', { name: 'DeepSeek普通对话' });
  const q = chat.getByLabel('普通对话问题');
  const side = page.getByRole('complementary', { name: '本案资料栏' });
  await expect(side).toBeVisible();
  if (!(await side.getByRole('button', { name: '操作材料 验收条件.docx' }).count()))
    await side.getByRole('button', { name: /^材料/ }).click();
  await side.getByRole('button', { name: '引用验收条件.docx', exact: true }).click();
  const label = chat.getByText(/本机查阅 · 321,456 字/);
  await chat.getByRole('button', { name: '预览验收条件.docx' }).click();
  await expect(label).toBeVisible();
  await expect(label).toContainText('查找或读取正文前，会向你申请授权');
  await chat.getByRole('button', { name: '收起引用预览' }).click();
  await chat.getByRole('button', { name: '移除验收条件.docx' }).click();
  await expect(label).toHaveCount(0);
  await q.fill('@验收');
  await chat.getByRole('option', { name: /验收条件.docx/ }).click();
  await chat.getByRole('button', { name: '预览验收条件.docx' }).click();
  await expect(label).toBeVisible();
  await expect(label).toContainText('查找或读取正文前，会向你申请授权');
  await chat.getByRole('button', { name: '收起引用预览' }).click();
  await q.fill('查找文末交付条款');
  await chat.getByRole('button', { name: '发送给DeepSeek' }).click();
  await expect(chat.locator('.ca-answer-bubble')).toContainText('第二段');
  const calls = await page.evaluate(
    () =>
      Reflect.get(window, 'researchCalls') as {
        name: string;
        args: { input: Record<string, unknown>; localFiles?: unknown[] };
      }[],
  );
  expect(calls.filter((c) => c.name === 'model_prepare_reference')).toHaveLength(2);
  expect(
    calls.filter((c) => ['model_original_file', 'model_material_excerpt'].includes(c.name)),
  ).toHaveLength(0);
  const send = calls.find((c) => c.name === 'model_send')!.args;
  expect(send.localFiles).toEqual([
    expect.objectContaining({ id: 'file-a', size: 35123456, digest: 'a'.repeat(64) }),
  ]);
  expect(send.input.files).toEqual([]);
  expect(JSON.stringify(send)).not.toContain('虚构材料摘录');
  await chat.getByLabel('继续追问').fill('接下来补充什么？');
  await chat.locator('.ca-agent-steps summary').click();
  const source = chat.getByRole('button', { name: /验收条件.docx · 第/ });
  await source.click();
  const excerpt = chat.getByRole('region', { name: '核对原文' });
  await expect(excerpt).toContainText('正文第 121 行 · 第 12561 字');
  await expect(excerpt.locator('mark')).toHaveText('验收须签字。');
  await expect(excerpt).toContainText('款项另行结算。');
  const copy = excerpt.getByRole('button', { name: '复制引文', exact: true });
  await page.evaluate(() => Reflect.set(window, 'denyCopy', true));
  await copy.click();
  await expect(excerpt.getByRole('alert')).toContainText('未能写入剪贴板');
  await page.evaluate(() => Reflect.set(window, 'denyCopy', false));
  await copy.click();
  await expect(excerpt.getByRole('button', { name: '已复制引文' })).toBeVisible();
  expect(await page.evaluate(() => Reflect.get(window, 'citationCopied'))).toBe(
    '验收须签字。\n《验收条件.docx》 · 正文第 121 行 · 第 12561 字 · 原件 SHA-256 前 12 位 aaaaaaaaaaaa',
  );
  await page.evaluate(() => {
    Reflect.set(window, 'sourceChanged', true);
    Reflect.set(window, 'citationCopied', '不应再次写入');
  });
  await excerpt.getByRole('button', { name: '已复制引文' }).click();
  await expect(excerpt).toHaveCount(0);
  expect(await page.evaluate(() => Reflect.get(window, 'citationCopied'))).toBe('不应再次写入');
  await source.click();
  await source.click();
  await expect(chat.getByRole('alert')).toContainText('案件材料已更改');
  await expect(excerpt).toHaveCount(0);
  await expect(chat.locator('blockquote')).toHaveText('验收须签字。');
  await expect(chat.getByLabel('继续追问')).toHaveValue('接下来补充什么？');
});

async function renameAttachedMaterial(page: Page) {
  await page.setViewportSize({ width: 1500, height: 850 });
  await page.goto('/tests/ui/fixtures/research.html?agent&embedded&newUser');
  const side = page.getByRole('complementary', { name: '本案资料栏' });
  await expect(side).toBeVisible();
  if (!(await side.getByRole('button', { name: '操作材料 验收条件.docx' }).count()))
    await side.getByRole('button', { name: /^材料/ }).click();
  await side.getByRole('button', { name: '引用验收条件.docx', exact: true }).click();
  await expect(page.getByRole('button', { name: '移除 验收条件.docx' })).toBeVisible();
  await side.getByRole('button', { name: '操作材料 验收条件.docx' }).click();
  await side.getByRole('menuitem', { name: '重命名' }).click();
  const rename = page.getByRole('dialog', { name: '重命名材料' });
  await rename.getByLabel('材料名称').fill('改名样件.docx');
  await rename.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.getByRole('button', { name: '移除 改名样件.docx' })).toBeVisible();
  return side;
}

test('侧栏可引用、改名、取消删除及确认回收，当前草稿保持一致', async ({ page }) => {
  const side = await renameAttachedMaterial(page);
  const remove = async () => {
    await side.getByRole('button', { name: '操作材料 改名样件.docx' }).click();
    await side.getByRole('menuitem', { name: '移入回收站' }).click();
  };
  await remove();
  const confirm = page.getByRole('dialog', { name: '移入回收站' });
  await confirm.getByRole('button', { name: '取消', exact: true }).click();
  await expect(side.getByRole('button', { name: '已引用改名样件.docx' })).toBeVisible();
  await remove();
  await confirm.getByRole('button', { name: '移入回收站', exact: true }).click();
  await expect(page.getByRole('button', { name: '移除 改名样件.docx' })).toHaveCount(0);
  await expect(side.getByRole('button', { name: '操作材料 改名样件.docx' })).toHaveCount(0);
});

test('材料改名后发送仍以原件大小和指纹校验，只附一份引用', async ({ page }) => {
  await renameAttachedMaterial(page);
  const input = page.getByLabel('向案件助手提问');
  await input.fill('核对这份材料');
  await input.press('Enter');
  await expect
    .poll(() =>
      page.evaluate(() => {
        const calls = Reflect.get(window, 'researchCalls') as {
          name: string;
          args: { type: string; text: string; attachments: unknown[] };
        }[];
        return {
          pins: calls.filter((v) => v.name === 'dsh_pin_material').length,
          queries: calls
            .filter((v) => v.name === 'dsh_dispatch' && v.args.type === 'query')
            .map(({ args }) => ({ text: args.text, attachments: args.attachments })),
        };
      }),
    )
    .toEqual({
      pins: 1,
      queries: [
        {
          text: '核对这份材料',
          attachments: [
            {
              id: 'file-a',
              name: '改名样件.docx',
              digest: 'a'.repeat(64),
              size: 3072,
              mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            },
          ],
        },
      ],
    });
});

test('需求地图分别展示本轮办案验收、已发布版本和候选需求', async ({ page }) => {
  await desktopPreview(page);
  await page.goto('/?preview=1');
  await page.locator('.sidebar nav').getByRole('button', { name: '设置' }).click();
  await page.getByRole('button', { name: '功能地图与使用指南' }).click();
  const guide = page.getByRole('dialog', { name: '功能地图与使用指南' });
  await guide.getByRole('button', { name: '版本与计划' }).click();
  await expect(guide.getByRole('heading', { name: '下一周期', exact: true })).toBeVisible();
  const plan = guide.getByRole('table').filter({ hasText: '开发顺序' });
  const candidates = guide.getByRole('table').filter({ hasText: '候选，待排期' });
  const requirements = (text: string) => new Set(text.match(/\b[A-Z]{2,}-\d{2,}\b/g) ?? []);
  const active = requirements(await plan.innerText());
  const backlog = requirements(await candidates.innerText());
  for (const id of ['ARCH-02', 'PERM-01', 'SKILL-01', 'RAG-01', 'KG-01'])
    expect(active.has(id)).toBe(true);
  expect(active.has('SKILL-02')).toBe(true);
  expect(backlog.has('SKILL-03')).toBe(true);
  expect(active.has('SKILL-04')).toBe(true);
  await expect(guide.getByRole('heading', { name: 'Windows 1.10.38' })).toBeVisible();
  await expect(guide.getByRole('heading', { name: 'Windows 1.10.37' })).toBeVisible();
  expect([...active].filter((id) => backlog.has(id))).toEqual([]);
  await expect(guide.getByRole('heading', { name: 'Windows 1.10.31' })).toBeVisible();
  await expect(guide.getByRole('heading', { name: 'Windows 1.10.30' })).toBeVisible();
  await expect(guide.getByRole('heading', { name: 'Windows 1.10.29' })).toBeVisible();
});

test('主导航管理任务和短信，铃铛直接返回，需求地图可查两项交付', async ({ page }) => {
  await desktopPreview(page);
  await page.goto('/?preview=1');
  const nav = page.locator('.sidebar nav');
  await nav.getByRole('button', { name: '自动化任务' }).click();
  const scheduler = page.getByRole('region', { name: '自动化任务', exact: true });
  await scheduler.getByRole('button', { name: '已暂停', exact: true }).click();
  await scheduler.getByRole('button', { name: /每日待办摘要/ }).click();
  await scheduler.getByRole('button', { name: '编辑时间' }).click();
  const time = page.getByRole('dialog', { name: '编辑执行时间' });
  await time.getByLabel('每天执行的本机时间').fill('09:45');
  await time.getByRole('button', { name: '保存时间' }).click();
  await scheduler.getByRole('button', { name: '启用任务' }).click();
  await expect(scheduler).toContainText('2026-12-14 09:45');
  await scheduler.getByRole('button', { name: '绑定手机号' }).click();
  const bind = page.getByRole('dialog', { name: '绑定短信通知' });
  await bind.getByRole('textbox', { name: /中国大陆手机号/ }).fill('13900000001');
  await bind.getByRole('button', { name: '获取验证码', exact: true }).click();
  await bind.getByLabel('短信验证码').fill('111111');
  await bind.getByRole('button', { name: '验证并启用短信' }).click();
  await expect(bind.getByRole('alert')).toContainText('验证码有误');
  await bind.getByLabel('短信验证码').fill('654321');
  await bind.getByRole('button', { name: '验证并启用短信' }).click();
  await expect(scheduler).toContainText('139****0001');
  await scheduler.getByRole('button', { name: '暂停短信' }).click();
  await expect(scheduler.getByRole('button', { name: '恢复短信' })).toBeVisible();
  await scheduler.getByRole('button', { name: '解绑', exact: true }).click();
  await page
    .getByRole('dialog', { name: '解除手机号绑定' })
    .getByRole('button', { name: '确认解绑' })
    .click();
  await expect(scheduler.getByRole('button', { name: '绑定手机号' })).toBeVisible();
  await scheduler.getByRole('button', { name: '立即生成' }).click();
  await scheduler.getByText(/2026-12-13 · 1 项未完成/).click();
  await expect(scheduler).toContainText('核对签收材料');
  await nav.getByRole('button', { name: '设置' }).click();
  await expect(scheduler).toHaveCount(0);
  await page.getByRole('button', { name: '功能地图与使用指南' }).click();
  const guide = page.getByRole('dialog', { name: '功能地图与使用指南' });
  await guide.getByRole('button', { name: '功能索引' }).click();
  const search = guide.getByRole('searchbox', { name: '搜索案笺功能' });
  await search.fill('chatrob');
  await expect(guide).toContainText('自动化任务 → 微信提醒');
  await search.fill('核销');
  await expect(guide).toContainText('案件 → 费用');
  await expect(guide).not.toContainText('ClawBot');
  await guide.getByRole('button', { name: '版本与计划' }).click();
  await expect(guide).toContainText('AUTO-01 每日待办摘要');
  await expect(guide).toContainText('AUTO-02 手机短信投递');
  await page.keyboard.press('Escape');
  await page.locator('.sidebar nav').getByRole('button', { name: '今天' }).click();
  await page.getByRole('button', { name: '日程提醒', exact: true }).click();
  const inbox = page.getByRole('region', { name: '每日待办摘要' });
  await inbox.getByText(/2026-12-13 · 1 项未完成/).click();
  await expect(inbox).toContainText('核对签收材料');
  await expect(inbox.getByRole('button', { name: '摘要样案' })).toHaveCount(0);
  await page.getByRole('button', { name: '管理自动化任务' }).click();
  await expect(scheduler).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(
    page.locator('.mobile-utilities').getByRole('button', { name: '自动化任务' }),
  ).toBeInViewport();
  expect(await scheduler.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
});

test('在办案件须授权查阅，微信草稿须确认投递，刷新回执不会重复发送', async ({ page }) => {
  await page.goto('/tests/ui/fixtures/research.html?newUser');
  await page.getByRole('button', { name: '案件助手', exact: true }).click();
  const chat = page.getByRole('region', { name: 'DeepSeek普通对话' });
  await chat.getByLabel('普通对话问题').fill('请汇总所有在办案件并发到我的微信');
  await chat.getByRole('button', { name: '发送给DeepSeek' }).click();
  const confirm = page.getByRole('dialog', { name: '查阅在办案件台账' });
  await confirm.getByRole('button', { name: '查阅并发送' }).click();
  const draft = chat.getByRole('region', { name: '微信消息草稿' });
  await expect(draft).toContainText('早安，今日有一项待办。');
  const sends = () =>
    page.evaluate(
      () =>
        Reflect.get(window, 'researchCalls').filter(
          (c: { name: string }) => c.name === 'personal_wechat',
        ).length,
    );
  expect(await sends()).toBe(0);
  await draft.getByRole('button', { name: '确认发送' }).click();
  await expect(draft).toContainText('微信已受理');
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(draft.getByRole('button', { name: '确认发送' })).toHaveCount(0);
  expect(await sends()).toBe(1);
});

test('技能文件只在审核后保存，更新核对依赖差异，回退和导出只针对已保存版本', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 420, height: 740 });
  await page.goto('/tests/ui/fixtures/research.html?newUser');
  await page.getByRole('button', { name: '案件助手', exact: true }).click();
  await page.getByRole('button', { name: '技能库' }).click();
  const panel = page.getByRole('dialog').last();
  const choose = panel.getByRole('button', { name: '导入', exact: true });
  await choose.click();
  await expect(panel).toContainText('还没有保存技能');
  const stage = async (update: boolean) =>
    page.evaluate((isUpdate) => {
      Reflect.set(window, 'skillFile', {
        source: {
          license: 'MIT',
          compatibility: '仅桌面',
          digest: (isUpdate ? 'b' : 'a').repeat(64),
        },
        originalName: 'proof-check',
        declaredTools: 'example-tool',
        draft: {
          name: '证据核对',
          description: '确认来源',
          inputs: '原件',
          instructions: isUpdate ? '核对原件和付款凭证' : '先核对原件',
          outcome: '列明待核实项',
          dependencies: isUpdate ? ['case.find'] : ['case.read'],
        },
      });
    }, update);
  await stage(false);
  await choose.click();
  await expect(panel).toContainText('已忽略文件中的预授权声明');
  await expect(panel.getByLabel('启用技能')).not.toBeChecked();
  const save = panel.getByRole('button', { name: '保存技能' });
  await expect(save).toBeDisabled();
  await panel.getByRole('button', { name: '取消' }).click();
  await expect(panel).toContainText('还没有保存技能');
  await choose.click();
  await expect(save).toBeInViewport();
  await panel.screenshot({ path: info.outputPath('skill-import.png') });
  await panel.getByLabel(/已核对来源/).check();
  await save.click();
  await expect(panel.getByRole('button', { name: '使用', exact: true })).toBeDisabled();
  const open = panel.getByRole('button', { name: '编辑技能 证据核对' });
  await stage(true);
  await choose.click();
  await panel.getByRole('button', { name: /更新本案/ }).click();
  await expect(panel.getByRole('button', { name: '保存新版本' })).toBeInViewport();
  await expect(panel).toContainText('新增依赖　case.find');
  await expect(panel).toContainText('移除依赖　case.read');
  await panel.getByText('对照原步骤').click();
  await expect(panel.locator('details')).toContainText('先核对原件');
  await panel.getByLabel(/已核对来源/).check();
  await panel.getByLabel('启用技能').check();
  const saveNext = panel.getByRole('button', { name: '保存新版本' });
  await expect(saveNext).toBeDisabled();
  await panel.getByLabel(/已核对来源/).check();
  await saveNext.click();
  await open.click();
  await panel.getByRole('button', { name: '第 2 版' }).click();
  await panel.getByRole('button', { name: /第 1 版/ }).click();
  await expect(panel.getByLabel('操作步骤')).toHaveValue('先核对原件');
  await saveNext.click();
  await open.click();
  await panel.getByLabel('操作步骤').fill('尚未保存，不导出');
  await panel.getByRole('button', { name: '导出', exact: true }).click();
  await expect(panel).toContainText('未保存的改动不会导出');
  await panel.getByRole('button', { name: '另存为 SKILL.md' }).click();
  await expect(panel).toContainText('已导出第 3 版');
  await expect(panel.getByLabel('操作步骤')).toHaveValue('尚未保存，不导出');
  const calls = await page.evaluate(
    () =>
      Reflect.get(window, 'researchCalls') as {
        name: string;
        args: { base?: { revision: string } };
      }[],
  );
  expect(calls.filter((c) => c.name === 'model_send')).toHaveLength(0);
  const exports = calls.filter((c) => c.name === 'export_skill_file');
  expect(exports).toHaveLength(1);
  expect(exports[0].args.base?.revision).toBe('revision-3');
  expect(JSON.stringify(exports)).not.toContain('尚未保存');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(420);
});

test('桌面四个工作区共用紧凑新建入口，任务模板与主按钮各自独立', async ({ page }) => {
  await desktopPreview(page);
  await page.goto('/?preview=1');
  const nav = page.locator('.sidebar nav');
  for (const width of [1024, 1280, 1920]) {
    await page.setViewportSize({ width, height: 800 });
    for (const name of ['今天', '案件', '联系对象', '自动化任务']) {
      await nav.getByRole('button', { name, exact: true }).click();
      const header = page.locator('.page-header:visible');
      await expect(header.locator('.page-header-title')).toHaveCSS('font-size', '20px');
      const main = header.locator('.page-create > button');
      await expect(main).toHaveCSS('font-size', '13px');
      await expect(main.locator('svg')).toHaveCSS('width', '15px');
      const bounds = await main.boundingBox();
      expect(bounds?.height).toBe(32);
      expect((await header.locator('.create-options').boundingBox())?.y).toBe(bounds!.y);
      expect(
        await header.evaluate((node) => node.scrollWidth - node.clientWidth),
      ).toBeLessThanOrEqual(1);
    }
  }
  await page.getByRole('button', { name: '任务模板', exact: true }).click();
  await page.locator('.page-create-list').getByRole('button', { name: '每日待办摘要' }).click();
  await expect(page.getByRole('complementary', { name: '任务详情' })).toContainText('每日待办摘要');
  await page.getByRole('button', { name: '新建', exact: true }).click();
  await expect(page.getByRole('complementary', { name: '新建自动化任务' })).toBeVisible();
});
