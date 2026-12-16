import { expect, test } from '@playwright/test';
import type { Action, Entry } from '../../src/services/evidence';

for (const width of [320, 1366]) {
  test('证据摘录可核对原句、编辑意见并在草稿前拦截过期版本 · ' + width, async ({ page }) => {
    await page.setViewportSize({ width, height: 760 });
    await page.goto('/tests/ui/fixtures/research.html?newUser', { waitUntil: 'domcontentloaded' });
    await page.evaluate((dark) => {
      document.documentElement.dataset.theme = dark ? 'dark' : 'light';
      const native = Reflect.get(window, '__TAURI_INTERNALS__');
      const invoke = native.invoke;
      let requests = 0;
      let entry: Entry = {
        target: {
          at: { session: 's', turn: 0, step: 1 },
          key: { id: 'one', version: 'v1' },
          seal: 'saved',
        },
        source: {
          name: '长期供货结算-'.repeat(7) + '回单.pdf',
          page: 19,
          id: 'a',
          quote: '只有两份结算单经逐笔确认。' + '目'.repeat(60),
          offset: 320,
          version: '1'.repeat(64),
        },
        form: {
          issue: '结算资料是否完整且与买方签收回单逐笔对应'.repeat(3),
          review: 'pending',
          relation: 'unclear',
          reason: '结算单未逐项核对',
          gap: '签收明细',
          date: '2026-11-12',
        },
        updated: 5,
        proof: 'unchecked',
      };
      native.invoke = async (name: string, args: { action: Action }) => {
        if (name !== 'model_evidence') return invoke(name, args);
        Reflect.set(window, 'evidenceRequests', ++requests);
        const a = args.action;
        if (a.type === 'excerpt') throw { code: 'agent_evidence_changed' };
        if (a.type === 'save') entry = { ...entry, form: a.items[0].form };
        return {
          rows: [{ ...entry, proof: a.type === 'check' ? 'original' : 'unchecked' }],
          more: false,
          excerpt: null,
        };
      };
    }, width === 320);
    await page.getByRole('button', { name: '案件助手', exact: true }).click();
    const chat = page.getByRole('region', { name: 'DeepSeek普通对话' });
    const input = chat.locator('textarea[aria-autocomplete="list"]');
    await input.fill('未发出的追问');
    if (width === 320) await chat.getByRole('button', { name: '更多会话操作' }).click();
    await chat.getByRole('button', { name: '本案要点', exact: true }).click();
    await page.getByRole('button', { name: '证据摘录', exact: true }).click();
    const d = page.getByRole('dialog', { name: '证据摘录' });
    const button = (name: string) => d.getByRole('button', { name, exact: true });
    const fit = async () =>
      expect(
        await d.evaluate((node) =>
          [
            node,
            ...node.querySelectorAll(
              '.dialog-body,.eb,article,.eb-select,.eb-line,.eb-filters,.eb-editor,.eb-fields,.eb-bar,blockquote',
            ),
          ]
            .filter((e) => e.scrollWidth > e.clientWidth + 1)
            .map((e) => e.className),
        ),
      ).toEqual([]);
    await expect(d).toContainText('签收明细');
    await fit();
    await d
      .getByRole('searchbox')
      .dispatchEvent('keydown', { key: 'Enter', isComposing: true, keyCode: 229 });
    expect(await page.evaluate(() => Reflect.get(window, 'evidenceRequests'))).toBe(1);
    await button('编辑标注').click();
    await expect(d).toContainText('已匹配案卷原件');
    await d.getByLabel('核查意见').selectOption('disputed');
    await d.getByLabel('理由').fill('装运记录有争议');
    await fit();
    await button('取消').click();
    await button('继续编辑').click();
    await button('保存摘录').click();
    await expect(d).toContainText('装运记录有争议');
    await d.getByRole('checkbox').check();
    await button('加入草稿').click();
    await expect(d.getByRole('alert')).toContainText('重新选择');
    await button('关闭').click();
    await expect(input).toHaveValue('未发出的追问');
  });
}
