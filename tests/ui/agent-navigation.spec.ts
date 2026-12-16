import { expect, test } from '@playwright/test';
for (const width of [320, 1366]) {
  test('会话目录、跳转、选中文字引用和阅读定位 · ' + width, async ({ page }) => {
    test.setTimeout(100000);
    await page.setViewportSize({ width, height: 780 });
    await page.goto('/tests/ui/fixtures/research.html', { waitUntil: 'domcontentloaded' });
    await page.evaluate((light) => {
      if (light) {
        document.documentElement.dataset.theme = 'light';
        document.documentElement.style.colorScheme = 'light';
      }
    }, width > 500);
    await page.getByRole('button', { name: '案件助手', exact: true }).click();
    const chat = page.getByRole('region', { name: '智合普通对话' });
    await chat.getByRole('button', { name: '打开智合官方登录页' }).click();
    const input = chat.locator('textarea[aria-autocomplete="list"]');
    const viewport = chat.locator('.ca-scroll');
    const turns = viewport.locator('.ca-turn');
    const send = async (text: string, i: number) => {
      await input.fill(text);
      await chat.getByRole('button', { name: '发送给智合' }).click();
      await expect(turns).toHaveCount(i);
    };
    for (const [i, q] of ['先核对交货日期', '再看双方邮件', '原卷有没有签收回执'].entries()) {
      await page.evaluate((i) => {
        Reflect.set(window, 'historyExcerpts', i === 0 ? [] : undefined);
        Reflect.set(
          window,
          'mainFixtureAnswer',
          '第 ' +
            (i + 1) +
            ' 组资料。\n\n' +
            Array.from(
              { length: 16 },
              (_, j) =>
                '第 ' + (j + 1) + ' 份材料中，买方尚未签收六箱设备。另有三箱的收据需要核对。',
            ).join('\n\n'),
        );
      }, i);
      await send(q, i + 1);
    }
    await input.fill('待发草稿');
    await input.press('Control+f');
    const outline = chat.getByRole('region', { name: '会话目录与办理记录' });
    const search = outline.getByRole('searchbox');
    await expect(search).toBeFocused();
    await search.fill('本案历史');
    await expect(outline.locator('.ca-outline-jump')).toHaveCount(1);
    await expect(outline.getByRole('button', { name: /搜索本案历史问答/ })).toBeVisible();
    expect(
      await outline.evaluate(
        (e) =>
          e.scrollWidth <= e.clientWidth + 1 &&
          e.getBoundingClientRect().right <= window.innerWidth,
      ),
    ).toBeTruthy();
    if (process.env.ANJIAN_NATIVE_VERIFY_DIR)
      await page.screenshot({
        path: process.env.ANJIAN_NATIVE_VERIFY_DIR + '/outline-' + width + '.png',
      });
    await outline.getByRole('button', { name: /搜索本案历史问答/ }).click();
    await expect(outline).toHaveCount(0);
    const step = turns.first().locator('.ca-agent-steps li').first();
    await expect(step).toBeFocused();
    await expect(step).toBeInViewport();
    await step.press('Alt+ArrowDown');
    await expect(turns.nth(1)).toBeFocused();
    await turns.nth(1).press('Alt+ArrowUp');
    await expect(turns.first()).toBeFocused();
    const answer = turns.first().locator('.ca-answer').first();
    await answer.evaluate((el) => {
      const range = new Range();
      const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      let item = w.nextNode();
      const phrase = '尚未签收六箱设备';
      while (item && !item.textContent?.includes(phrase)) item = w.nextNode();
      if (!item) throw Error('找不到原句');
      const start = item.textContent!.indexOf(phrase);
      range.setStart(item, start);
      range.setEnd(item, start + phrase.length);
      const s = window.getSelection()!;
      s.removeAllRanges();
      s.addRange(range);
      el.dispatchEvent(
        new MouseEvent('contextmenu', {
          clientX: window.innerWidth - 2,
          clientY: window.innerHeight - 2,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    const menu = chat.getByRole('menu', { name: '消息操作' });
    await expect(menu.getByRole('menuitem', { name: '引用选中内容' })).toBeVisible();
    expect(
      await menu.evaluate(
        (e) =>
          e.getBoundingClientRect().right <= window.innerWidth &&
          e.getBoundingClientRect().bottom <= window.innerHeight,
      ),
    ).toBeTruthy();
    await menu.getByRole('menuitem', { name: '引用选中内容' }).click();
    await expect(input).toHaveValue('待发草稿\n第 1 轮答复摘录\n> 尚未签收六箱设备\n\n');
    await expect(chat.getByRole('button', { name: '回到最新' })).toBeVisible();
    const top = await viewport.evaluate((e) => e.scrollTop);
    await send('再核对一项', 4);
    expect(Math.abs((await viewport.evaluate((e) => e.scrollTop)) - top)).toBeLessThan(60);
    await chat.getByRole('button', { name: '回到最新' }).click();
    expect(
      await viewport.evaluate((e) => e.scrollHeight - e.clientHeight - e.scrollTop),
    ).toBeLessThan(3);
    await turns.last().locator('.ca-question').click({ button: 'right' });
    await menu.getByRole('menuitem', { name: '编辑后再问' }).click();
    await expect(input).toHaveValue('再核对一项');
    expect(
      await page.evaluate(
        () =>
          Reflect.get(window, 'researchCalls').filter(
            (r: { name: string }) => r.name === 'model_send',
          ).length,
      ),
    ).toBe(4);
  });
}
