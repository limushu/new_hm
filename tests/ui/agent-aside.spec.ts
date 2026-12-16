import { expect, test } from '@playwright/test';
import type { Action, Board, BoardRoute } from '../../src/services/workBoard';

for (const width of [320, 1366]) {
  test('单独问只在用户确认后附带文字，保留草稿并拦住已变化的结果 · ' + width, async ({ page }) => {
    await page.setViewportSize({ width, height: 760 });
    await page.goto('/tests/ui/fixtures/research.html?newUser', { waitUntil: 'domcontentloaded' });
    await page.evaluate((dark) => {
      document.documentElement.dataset.theme = dark ? 'dark' : 'light';
      const ipc = Reflect.get(window, '__TAURI_INTERNALS__');
      const invoke = ipc.invoke;
      const board: Board = {
        runs: [],
        saved: [],
        summaries: {},
        origin: null,
        preview: null,
        supported: true,
        model: '示例模型',
        more: false,
      };
      let reads = 0;
      ipc.invoke = async (
        name: string,
        args: BoardRoute & { action: Action; onText: { onmessage: (e: unknown) => void } },
      ) => {
        if (name === 'model_send') {
          args.onText.onmessage({ type: 'ready' });
          args.onText.onmessage({ type: 'running', text: 'fixture-api' });
          await new Promise<void>((resolve) => Reflect.set(window, 'finishMain', resolve));
          return { state: 'complete', answer: '清单核对完成M306', conversationId: 'fixture-api' };
        }
        if (name !== 'model_board') return invoke(name, args);
        const a = args.action;
        if (a.type === 'previewAside') {
          return {
            ...board,
            preview: {
              selection: { request: a.request, digest: 's1', token: 't1' },
              body: '核对资料清单' + 'q'.repeat(160) + '最后一项',
              count: 1,
              earlier: 0,
            },
          };
        }
        if (a.type === 'askAside') {
          if (a.include) throw { code: 'agent_aside_changed' };
          board.runs = [
            {
              base: { id: 't1', version: 'v1' },
              source: args.session,
              provider: args.provider,
              connection: args.connection,
              model: a.model,
              checkpoint: a.selection.request,
              started: 1,
              paused: false,
              aside: { include: false },
              plan: {
                name: '单独提问',
                members: [{ name: '助手', role: '只回答问题' }],
                steps: [{ task: a.question, member: 0, after: [], hold: false }],
              },
              items: [
                {
                  request: 'r1',
                  session: 's2',
                  phase: 'complete',
                  started: 2,
                  ended: 3,
                  error: null,
                  notes: [],
                },
              ],
            },
          ];
        }
        if (a.type === 'readAside') {
          return {
            ...board,
            answer: {
              request: 'r1',
              text: '答复内容' + 'a'.repeat(600) + (++reads === 2 ? '已经变化' : '末行'),
              more: true,
            },
          };
        }
        return structuredClone(board);
      };
    }, width === 320);
    await page.getByRole('button', { name: '案件助手', exact: true }).click();
    const chat = page.getByRole('region', { name: 'DeepSeek普通对话' });
    const input = chat.locator('textarea[aria-autocomplete="list"]');
    const ask = chat.getByRole('button', { name: '单独问', exact: true });
    await input.fill('核对资料清单');
    await chat.getByRole('button', { name: '发送给DeepSeek' }).click();
    const text = '另外核对图片范围X505';
    await input.fill(text);
    await expect(ask).toBeEnabled();
    const fits = async (selector: string) =>
      expect(
        await page
          .locator(selector)
          .evaluateAll(
            (nodes) => nodes.length > 0 && nodes.every((n) => n.scrollWidth <= n.clientWidth + 1),
          ),
      ).toBe(true);
    await fits('.ca-buffer-actions,.ca-composer');
    await ask.click();
    const dialog = page.getByRole('dialog', { name: '单独提问', exact: true });
    const share = dialog.getByRole('checkbox');
    await expect(share).not.toBeChecked();
    await share.check();
    await expect(dialog).toContainText('最后一项');
    await fits('.wb-side-dialog,.wb-side-dialog .wb,.wb-side-dialog pre');
    await dialog.getByRole('button', { name: '单独发送' }).click();
    await expect(dialog.getByRole('alert')).toContainText('单独提问未发送');
    await dialog.getByRole('button', { name: '返回输入框' }).click();
    await expect(input).toHaveValue(text);
    await ask.click();
    await dialog.getByRole('button', { name: '单独发送' }).click();
    await expect(input).toHaveValue('');
    await input.fill('草稿未发送');
    const see = chat.getByRole('button', { name: '查看单独答复' });
    await see.click();
    const reply = page.getByRole('dialog', { name: '单独答复' });
    const insert = reply.getByRole('button', { name: '加入草稿' });
    await expect(reply).toContainText('末行');
    await fits('.wb-side-dialog,.wb-side-dialog .wb,.wb-side-dialog pre');
    await insert.click();
    await expect(reply.getByRole('alert')).toContainText('已变化');
    await reply.getByRole('button', { name: '返回', exact: true }).click();
    await expect(input).toHaveValue('草稿未发送');
    await see.click();
    await insert.click();
    await expect(input).toHaveValue(/草稿未发送[\s\S]*仅部分答复[\s\S]*末行/);
    await page.evaluate(() => Reflect.get(window, 'finishMain')());
    await expect(chat.locator('.ca-answer').last()).toContainText('清单核对完成M306');
    await expect(input).toHaveValue(/草稿未发送[\s\S]*末行/);
  });
}
