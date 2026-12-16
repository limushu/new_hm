import { expect, test } from '@playwright/test';
import type { ComponentAction, ComponentEntry } from '../../src/services/localPanels';

for (const width of [320, 1366]) {
  test('本机组件逐次确认、版本变化和原文保留 · ' + width, async ({ page }) => {
    await page.setViewportSize({ width, height: 780 });
    await page.goto('/tests/ui/fixtures/research.html?newUser&localPanels');
    await page.evaluate((dark) => {
      document.documentElement.dataset.theme = dark ? 'dark' : 'light';
      const ipc = Reflect.get(window, '__TAURI_INTERNALS__');
      const invoke = ipc.invoke;
      const id = 'fixture.local.long-name.' + 't'.repeat(24);
      const row: ComponentEntry = {
        key: { id, revision: 'local-v1' },
        mode: 'manual',
        info: {
          id,
          name: '整理发票原文行序并保留最后一页的批注与修改记录供初核',
          description: '示例用途。' + '行尾'.repeat(70),
          version: 1,
          digest: 'd'.repeat(64),
          places: ['composer', 'answer'],
          bytes: 7985,
          layout: 'text',
        },
      };
      ipc.invoke = async (name: string, args: { action: ComponentAction }) => {
        if (name !== 'model_panels') return invoke(name, args);
        const action = args.action;
        if (action.type === 'run') {
          if (action.receipt) throw { code: 'panel_changed' };
          return {
            rows: [row],
            output: {
              key: row.key,
              text: '<img src="test" />' + action.input + '✓',
              receipt: 'checked',
            },
          };
        }
        return { rows: [row] };
      };
    }, width === 320);
    await page.getByRole('button', { name: '案件助手', exact: true }).click();
    const chat = page.getByRole('region', { name: 'DeepSeek普通对话' });
    const input = chat.getByLabel('普通对话问题');
    const fits = async () =>
      expect(
        await page
          .locator('dialog.lp-dialog[open]')
          .evaluate((node) =>
            [node, ...node.querySelectorAll('.lp,.dialog-body,section,.lp-row')].every(
              (n) => n.scrollWidth <= n.clientWidth + 1,
            ),
          ),
      ).toBe(true);
    await input.fill('/panels 原先的批注');
    await input.press('Enter');
    const panel = page.getByRole('dialog', { name: '本机组件' });
    await expect(panel).toContainText('整理发票');
    await panel.locator('summary').click();
    await fits();
    await panel.getByRole('button', { name: '允许助手申请' }).click();
    await expect(panel).toContainText('每次处理需要你的许可');
    await fits();
    await panel.getByRole('button', { name: '取消' }).click();
    await panel.getByRole('button', { name: '关闭' }).click();
    await expect(input).toHaveValue('原先的批注');
    await input.fill(' 原先的批注');
    await input.press('Home');
    await page.keyboard.insertText('/整理发票');
    await chat.getByRole('option', { name: /整理发票/ }).click();
    const run = page.getByRole('dialog', { name: /整理发票/ });
    const area = run.getByLabel('处理文字');
    await expect(area).toHaveValue('原先的批注');
    const start = run.getByRole('button', { name: '仅在本机运行' });
    await area.fill('款'.repeat(11000));
    await expect(start).toBeDisabled();
    await area.fill('附言\n末行');
    await start.click();
    const insert = run.getByRole('button', { name: '加入草稿' });
    await expect(run.locator('pre')).toContainText('末行✓');
    await expect(run.locator('img')).toHaveCount(0);
    await fits();
    await area.fill('下一条');
    await expect(insert).toHaveCount(0);
    await start.click();
    await insert.click();
    await expect(run.getByRole('alert')).toContainText('预览已变化');
    await expect(insert).toHaveCount(0);
    await run.getByRole('button', { name: '取消' }).click();
    await expect(input).toHaveValue('原先的批注');
    expect(
      await page.evaluate(() =>
        Reflect.get(window, 'researchCalls').filter(
          (c: { name: string }) => c.name === 'model_send',
        ),
      ),
    ).toEqual([]);
  });
}
