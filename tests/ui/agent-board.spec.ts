import { test, expect } from '@playwright/test';
import type { Action, Board } from '../../src/services/workBoard';

for (const width of [320, 1366]) {
  test('从指定回答分支，核对范围、人员和前置关系 · ' + width, async ({ page }) => {
    await page.setViewportSize({ width, height: 780 });
    await page.goto('/tests/ui/fixtures/research.html', { waitUntil: 'domcontentloaded' });
    await page.evaluate((dark) => {
      document.documentElement.dataset.theme = dark ? 'dark' : 'light';
      const native = Reflect.get(window, '__TAURI_INTERNALS__');
      const invoke = native.invoke;
      const panel: Board = {
        runs: [],
        saved: [],
        more: false,
        model: '测试专用连接',
        preview: null,
        supported: true,
        origin: null,
        summaries: {},
      };
      native.invoke = async (name: string, args: { action: Action }) => {
        if (name !== 'model_board') return invoke(name, args);
        const a = args.action;
        const view = structuredClone(panel);
        if (a.type === 'preview')
          view.preview = {
            selection: { request: a.request, digest: '1', token: 'r1' },
            body: '已选第一轮。' + '长'.repeat(90) + '末行证据301',
            count: 1,
            earlier: 0,
          };
        if (a.type === 'start') {
          panel.runs = [
            {
              plan: a.plan,
              base: { id: 'r1', version: 'v2' },
              source: 'fixture-main',
              provider: 'zhihe',
              connection: 'test',
              checkpoint: a.selection.request,
              started: Date.now(),
              paused: false,
              model: a.model,
              items: a.plan.steps.map((s, i) => ({
                request: 'item' + i,
                session: 'session' + i,
                phase: i ? 'complete' : 'truncated',
                started: 0,
                ended: 1000,
                error: null,
                notes: [],
              })),
            },
          ];
          panel.summaries.item0 = '核对原始收据'.repeat(24) + '编号尾句H812';
          return structuredClone(panel);
        }
        return view;
      };
    }, width === 320);
    await page.getByRole('button', { name: '案件助手', exact: true }).click();
    const chat = page.getByRole('region', { name: '智合普通对话' });
    await chat.getByRole('button', { name: '打开智合官方登录页' }).click();
    const input = chat.locator('textarea[aria-autocomplete="list"]');
    for (const [i, question] of ['核对金额', '后续话题'].entries()) {
      await input.fill(question);
      await chat.getByRole('button', { name: '发送给智合' }).click();
      await expect(chat.locator('.ca-answer')).toHaveCount(i + 1);
    }
    await input.fill('未发送的主会话草稿');
    await chat.locator('.ca-answer').first().click({ button: 'right' });
    await chat.getByRole('menuitem', { name: '从这里分支' }).click();
    const dialog = page.getByRole('dialog', { name: '任务与分支' });
    const btn = (name: string) => dialog.getByRole('button', { name, exact: true });
    const fits = async () =>
      expect(
        await dialog.evaluate((d) =>
          [d, ...d.querySelectorAll('.wb,.dialog-body,.wb-run,li,.wb-stage')].every(
            (v) => v.scrollWidth <= v.clientWidth + 1,
          ),
        ),
      ).toBeTruthy();
    await btn('并行核对示例').click();
    await expect(dialog.getByLabel('从哪一轮继续').locator('option:checked')).toContainText(
      '核对金额',
    );
    await expect(btn('移除步骤 1')).toBeDisabled();
    await dialog.getByLabel('工作名称').fill('签收、款项与凭证复核'.repeat(5));
    await fits();
    const shot = async (kind: string) => {
      if (process.env.ANJIAN_NATIVE_VERIFY_DIR)
        await page.screenshot({
          path: process.env.ANJIAN_NATIVE_VERIFY_DIR + '/board-' + kind + '-' + width + '.png',
        });
    };
    await shot('edit');
    await btn('核对发送范围').click();
    await expect(dialog.locator('pre')).toContainText('末行证据301');
    await expect(dialog).not.toContainText('后续话题');
    await fits();
    await btn('确认启动 3 步').click();
    await expect(dialog).toContainText('答复截断');
    await expect(dialog).toContainText('编号尾句H812');
    await fits();
    await shot('runs');
    await btn('关闭').click();
    await expect(input).toHaveValue('未发送的主会话草稿');
    await input.press('Control+f');
    await chat.getByRole('button', { name: '任务与分支' }).click();
    await expect(dialog).toContainText('答复截断');
  });
}
