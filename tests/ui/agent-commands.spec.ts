import { expect, test } from '@playwright/test';
import type { ToolScope } from '../../src/services/modelChat';

for (const width of [320, 1366]) {
  test('本机命令定位工具和本案面板，保留草稿与模型请求数 · ' + width, async ({ page }) => {
    await page.setViewportSize({ width, height: 780 });
    await page.goto('/tests/ui/fixtures/research.html?newUser');
    await page.evaluate((dark) => {
      document.documentElement.dataset.theme = dark ? 'dark' : 'light';
      const ipc = Reflect.get(window, '__TAURI_INTERNALS__');
      const invoke = ipc.invoke;
      ipc.invoke = async (name: string, args: ToolScope) => {
        if (name === 'model_tool_catalog') {
          Reflect.set(window, 'previewedDraft', args.draft);
          return [
            {
              id: 'case.evidence.search',
              title: '检索本案证据摘录',
              grant: '交互会话',
              requestable: false,
              available: false,
              blocked: 'settings',
            },
            {
              id: 'source.directory',
              title: '检索本机目录',
              grant: '交互会话',
              requestable: true,
              available: false,
            },
            {
              id: 'user.ask',
              title: '中途确认',
              grant: '交互会话',
              question: true,
              available: true,
            },
          ];
        }
        if (name === 'model_evidence') return { rows: [], more: false, excerpt: null };
        return invoke(name, args);
      };
    }, width === 320);
    await page.getByRole('button', { name: '案件助手', exact: true }).click();
    const chat = page.getByRole('region', { name: 'DeepSeek普通对话' });
    const input = chat.getByLabel('普通对话问题');
    await input.fill('/tools/store/notes');
    await expect(chat.getByRole('listbox')).toHaveCount(0);
    await input.fill('/工具');
    await expect(chat.getByRole('option', { name: /内置工具/ })).toBeEnabled();
    await input.press('Tab');
    const panel = page.getByRole('dialog', { name: '功能地图与使用指南' });
    await expect(panel).toContainText('已在工作设置中停用');
    await panel.getByLabel('工具可用范围').selectOption('ask');
    await expect(panel.locator('section')).toHaveCount(1);
    await expect(panel).toContainText('检索本机目录');
    expect(
      await panel.evaluate((node) =>
        [
          node,
          ...node.querySelectorAll('.dialog-body,.ca-tool-filter,.ca-tool-directory,section'),
        ].every((e) => e.scrollWidth <= e.clientWidth + 1),
      ),
    ).toBe(true);
    await panel.locator('footer').getByRole('button', { name: '关闭', exact: true }).click();
    await input.fill('／tools 先看是否有冲突');
    await input.dispatchEvent('keydown', { key: 'Enter', isComposing: true, keyCode: 229 });
    await expect(panel).toHaveCount(0);
    await input.press('Enter');
    await expect(panel.getByRole('searchbox')).toBeVisible();
    expect(await page.evaluate(() => Reflect.get(window, 'previewedDraft')?.question)).toBe(
      '先看是否有冲突',
    );
    await panel.locator('footer').getByRole('button', { name: '关闭', exact: true }).click();
    await expect(input).toHaveValue('先看是否有冲突');
    await input.fill('/evidence 继续核对');
    await chat.getByRole('button', { name: '打开本案证据摘录' }).click();
    const ledger = page.getByRole('dialog', { name: '证据摘录' });
    await expect(ledger).toContainText('本案还没有摘录');
    await ledger.getByRole('button', { name: '关闭', exact: true }).click();
    await expect(input).toHaveValue('继续核对');
    const sent = await page.evaluate(() =>
      Reflect.get(window, 'researchCalls').filter((c: { name: string }) => c.name === 'model_send'),
    );
    expect(sent).toEqual([]);
  });
}
