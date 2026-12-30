import { composer, agentQueries, openFixture, project } from './fixtures/assistant';
import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
for (const width of [320, 1366]) {
  test('搜索本案会话、恢复历史和新建会话不重发旧问题 · ' + width, async ({ page }) => {
    await page.setViewportSize({ width, height: 780 });
    await page.goto('/tests/ui/fixtures/research.html?agent&embedded&newUser');
    const input = composer(page);
    await input.fill('检查合同中的签字');
    await input.press('Enter');
    await expect(page.locator('.dsh-answer')).toHaveText('测试答复');
    await page.getByRole('button', { name: '新会话', exact: true }).click();
    await expect(page.locator('.dsh-user')).toHaveCount(0);
    await page.getByRole('button', { name: '展开本案会话' }).click();
    const panel = page.getByRole('navigation', { name: '本案会话' });
    const search = panel.getByRole('searchbox', { name: '搜索本案会话' });
    const row = panel.getByText('模拟会话', { exact: true });
    await expect(row).toBeVisible();
    await search.fill('绝不匹配');
    await expect(row).toBeHidden();
    await expect(panel).toContainText('没有匹配的会话');
    await panel.getByRole('button', { name: '清空搜索' }).click();
    await row.click();
    await expect(page.locator('.dsh-user')).toHaveText('检查合同中的签字');
    await expect(page.locator('.dsh-answer')).toHaveText('测试答复');
    await expect(input).toBeEditable();
    if (width === 320) await expect(panel).toBeHidden();
    expect(await agentQueries(page)).toHaveLength(1);
    await input.fill('再核对合同日期');
    await input.press('Enter');
    await expect(page.locator('.dsh-user')).toHaveText(['检查合同中的签字', '再核对合同日期']);
    expect(await agentQueries(page)).toMatchObject([
      { text: '检查合同中的签字' },
      { text: '再核对合同日期' },
    ]);
  });
}
test('同一会话内完成选择、继续追问并从失效的旧回执恢复', async ({ page }) => {
  await page.goto('/tests/ui/fixtures/research.html?agent&embedded');
  const chat = page.getByRole('region', { name: '案件助手', exact: true });
  await chat.getByRole('button', { name: '登录智合' }).click();
  await expect(page.getByRole('button', { name: '主站对话', exact: true })).toBeVisible();
  await page.evaluate(() => Reflect.set(window, 'offerChoice', true));
  await composer(page).fill('请我选择');
  await chat.getByRole('button', { name: '发送', exact: true }).click();
  await chat.getByRole('radio', { name: '按类型', exact: true }).check();
  await chat.getByRole('button', { name: '提交选择' }).click();
  await expect(chat.locator('.dsh-answer').last()).toHaveText('稍后完成的原答复');
  await page.evaluate(() => Reflect.set(window, 'offerChoice', false));
  await expect(chat.locator('.dsh-answer')).toHaveCount(1);
  await composer(page).fill('继续核对合同');
  await chat.getByRole('button', { name: '发送', exact: true }).click();
  await expect(chat.locator('.dsh-answer')).toHaveCount(2);
  await page.evaluate(() => Reflect.set(window, 'mainInterrupted', true));
  await composer(page).fill('旧回执');
  await chat.getByRole('button', { name: '发送', exact: true }).click();
  await page.evaluate(() => Reflect.set(window, 'missingReceipt', true));
  await expect(chat.getByRole('alert')).toContainText('当前会话没有待接收的答复');
  await composer(page).fill('继续工作');
  await expect(chat.getByRole('button', { name: '发送', exact: true })).toBeEnabled();
  await expect(chat.getByText('查看智合工作台')).toHaveCount(0);
  const requests = await page.evaluate(() =>
    Reflect.get(window, 'researchCalls')
      .filter((c: { name: string }) => c.name === 'model_send')
      .map((c: { args: unknown }) => c.args),
  );
  expect(requests[1]).toMatchObject({
    collectRequestId: requests[0].requestId,
    decision: { id: 'test-choice', selected: [1] },
  });
  expect(requests[2].input.question).toBe('继续核对合同');
});
test('多题在案内逐题作答，勾选可以修改，提交失败可原样重试', async ({ page }, testInfo) => {
  await page.goto('/tests/ui/fixtures/research.html?agent&embedded');
  const chat = page.getByRole('region', { name: '案件助手', exact: true });
  await chat.getByRole('button', { name: '登录智合' }).click();
  await expect(page.getByRole('button', { name: '主站对话', exact: true })).toBeVisible();
  const question = {
    id: 'mixed-choice',
    prompt: '补充检索条件',
    options: ['按时间', '按材料类型', '购销合同', '付款凭证', '双方签字的验收单与补充交付记录'],
    groups: [
      { prompt: '按什么顺序梳理？', start: 0, count: 2, multiple: false },
      { prompt: '需要核对哪些材料？', start: 2, count: 3, multiple: true },
    ],
    multiple: true,
  };
  await page.evaluate((choice) => Reflect.set(window, 'offerChoice', choice), question);
  await composer(page).fill('帮我梳理证据');
  await chat.getByRole('button', { name: '发送', exact: true }).click();
  const next = chat.getByRole('button', { name: '下一题' });
  await expect(next).toBeDisabled();
  await chat.getByLabel('按时间', { exact: true }).check();
  await chat.getByLabel('按材料类型', { exact: true }).check();
  await expect(chat.getByLabel('按时间', { exact: true })).not.toBeChecked();
  await next.click();
  const submit = chat.getByRole('button', { name: '提交选择' });
  await expect(submit).toBeDisabled();
  const contract = chat.getByRole('checkbox', { name: '购销合同' });
  const receipt = chat.getByRole('checkbox', { name: '付款凭证' });
  const delivery = chat.getByRole('checkbox', { name: /验收单/ });
  await contract.check();
  await receipt.check();
  await delivery.focus();
  await page.keyboard.press('Space');
  await receipt.uncheck();
  await chat.getByRole('button', { name: '上一题' }).click();
  await expect(chat.getByLabel('按材料类型', { exact: true })).toBeChecked();
  await next.click();
  await expect(contract).toBeChecked();
  await expect(delivery).toBeChecked();
  await expect(receipt).not.toBeChecked();
  const card = chat.getByRole('region', { name: '需要核对哪些材料？' });
  const decisions = () =>
    page.evaluate(() =>
      Reflect.get(window, 'researchCalls')
        .filter((c: { args?: { decision?: unknown } }) => c.args?.decision)
        .map((c: { args: { decision: unknown } }) => c.args.decision),
    );
  for (const [width, theme] of [
    [1100, 'light'],
    [320, 'dark'],
  ] as const) {
    await page.setViewportSize({ width, height: width === 320 ? 590 : 800 });
    await page.evaluate((t) => {
      document.documentElement.dataset.theme = t;
    }, theme);
    await expect(card.getByRole('status')).toHaveText('已选 2 项');
    await expect(composer(page)).toHaveCount(0);
    const bounds = await submit.boundingBox();
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width);
    expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(width === 320 ? 590 : 800);
    expect(await card.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await card.screenshot({ path: testInfo.outputPath('choice-' + theme + '.png') });
  }
  expect(await decisions()).toEqual([]);
  await page.evaluate(() => Reflect.set(window, 'choiceUnready', true));
  await submit.click();
  await expect(chat.getByRole('alert')).toContainText('已保留你的勾选');
  await expect(contract).toBeChecked();
  await expect(delivery).toBeChecked();
  await page.evaluate(() => {
    Reflect.set(window, 'choiceUnready', false);
    Reflect.set(window, 'slowWebsiteReply', true);
  });
  await submit.click();
  await expect(card).toHaveCount(0);
  await expect(chat.locator('.dsh-answer')).toHaveText('稍后完成的原答复');
  await expect(composer(page)).toBeVisible();
  expect(await decisions()).toEqual(Array(2).fill({ id: 'mixed-choice', selected: [1, 2, 4] }));
});
test('@ 选择原文件，拒收可重发，复制答复不会覆盖下一条草稿', async ({ page }) => {
  await page.addInitScript(() =>
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (text: string) => Reflect.set(window, 'copyResult', text),
      },
    }),
  );
  await page.goto('/tests/ui/fixtures/research.html?agent&embedded&newUser');
  const input = composer(page);
  await input.fill('检查 @验收');
  await page.getByRole('option').filter({ hasText: '验收条件.docx' }).click();
  await expect(input).toHaveValue('检查 ');
  await page.evaluate(() => Reflect.set(window, 'failDispatchOnce', true));
  await input.press('Enter');
  await expect(page.locator('.dsh').getByRole('alert')).toBeVisible();
  await expect(input).toBeEditable();
  await expect(input).toHaveValue('检查 ');
  await expect(page.getByTitle('预览 验收条件.docx')).toBeVisible();
  await input.press('Enter');
  await expect(page.locator('.dsh-user')).toHaveCount(1);
  await expect(page.locator('.dsh-answer')).toHaveText('测试答复');
  await input.fill('不应覆盖');
  await page.getByRole('button', { name: '复制回答' }).click();
  await expect.poll(() => page.evaluate(() => Reflect.get(window, 'copyResult'))).toBe('测试答复');
  await expect(input).toHaveValue('不应覆盖');
  expect(await agentQueries(page)).toMatchObject(
    Array(2).fill({ text: '检查', attachments: [{ id: 'file-a' }] }),
  );
});

for (const outcome of ['停止', '中断']) {
  test('重连期间' + outcome + '保留当前问题和追问草稿，不主动重发', async ({ page }) => {
    const input = await openFixture(page);
    const first = '原问题第一行\n第二行';
    await input.fill(first);
    await input.press('Enter');
    await expect.poll(async () => (await agentQueries(page)).length).toBe(2);
    const query = (await agentQueries(page))[1];
    await project(page, { type: 'accepted', id: query.id, message: 'q2' });
    await project(page, {
      type: 'entry',
      kind: 'user',
      text: first,
      message: 'q2',
      time: Date.now(),
      turn: 2,
    });
    await project(page, { type: 'status', status: 'running' });
    await project(page, { type: 'phase', text: '正在重试 1/2' });
    await expect(page.getByText(/正在重试 1\/2/)).toBeVisible();
    await input.fill('新的追问草稿');
    if (outcome === '停止') {
      // A nonempty composer shows the queue action. The SDK accepts two distinct Escape presses.
      await page.keyboard.press('Escape');
      await page.keyboard.press('Escape');
      await expect
        .poll(() =>
          page.evaluate(
            () =>
              Reflect.get(window, 'researchCalls').filter(
                (c: { name: string; args?: { operation?: string } }) =>
                  c.name === 'dsh_dispatch' && c.args?.operation === 'cancel',
              ).length,
          ),
        )
        .toBe(1);
    } else {
      await project(page, { type: 'fatal', text: '模拟连接中断' });
      await expect(page.getByRole('alert')).toBeVisible();
    }
    await expect(page.getByRole('button', { name: '发送', exact: true })).toBeEnabled();
    await expect(input).toHaveValue('新的追问草稿');
    await expect(page.locator('.dsh-user').last()).toHaveText(first);
    expect(await agentQueries(page)).toHaveLength(2);
  });
}
test('主站完成登录后清除上一条连接错误，登录过程中保留问题且不自动发送', async ({ page }) => {
  await page.goto('/tests/ui/fixtures/research.html?agent&embedded');
  const input = composer(page);
  await input.fill('恢复连接');
  await page.evaluate(() => Reflect.set(window, 'connectWindowTransition', true));
  await page.getByRole('button', { name: '登录智合' }).click();
  const banner = page.locator('.dsh').getByRole('alert');
  await expect(banner).toContainText(/暂时无法连接模型服务/);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.getByRole('button', { name: '主站对话', exact: true })).toBeVisible();
  await expect(banner).toHaveCount(0);
  await expect(input).toHaveValue('恢复连接');
  expect(await page.evaluate(() => Reflect.get(window, 'researchCalls'))).toEqual([
    { name: 'model_connect' },
  ]);
  await input.press('Enter');
  await expect(page.locator('.dsh-answer')).toHaveText('收到');
});
test('助手在桌面、手机和深浅主题保持输入框可见', async ({ page }, testInfo) => {
  await page.goto('/tests/ui/fixtures/research.html?agent', { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: '案件助手', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '案件助手' }),
    chat = dialog.getByRole('region', { name: '案件助手', exact: true });
  await expect(chat.locator('[data-model-seat] button').first()).toContainText('智合');
  for (const [w, h, theme] of [
    [1080, 800, 'light'],
    [390, 844, 'dark'],
    [320, 640, 'light'],
  ] as const) {
    await page.setViewportSize({ width: w, height: h });
    await page.evaluate((theme) => {
      document.documentElement.dataset.theme = theme;
    }, theme);
    await expect(chat.getByRole('button', { name: '发送' })).toBeVisible();
    await expect(chat.getByLabel('向案件助手提问')).toBeInViewport({ ratio: 1 });
    // Compare one frame. Separate browser round trips can straddle a resize or font load.
    const layout = await chat.evaluate(async (el) => {
      await document.fonts.ready;
      await new Promise(requestAnimationFrame);
      const send = el.querySelector('[aria-label="发送"]')!.getBoundingClientRect();
      const composer = el.querySelector('.dsh-bottom')!.getBoundingClientRect();
      const canvas = el.getBoundingClientRect();
      return {
        gap: canvas.bottom - composer.bottom,
        left: send.left,
        right: send.right,
        top: send.top,
        bottom: send.bottom,
        overflow: el.scrollWidth - el.clientWidth,
      };
    });
    expect(layout.gap).toBeGreaterThanOrEqual(-1);
    expect(layout.left).toBeGreaterThanOrEqual(0);
    expect(layout.top).toBeGreaterThanOrEqual(0);
    expect(layout.right).toBeLessThanOrEqual(w);
    expect(layout.bottom).toBeLessThanOrEqual(h);
    expect(layout.overflow).toBeLessThanOrEqual(1);
    if (process.env.CASE_ASSISTANT_PREVIEWS && w !== 320) {
      await page.evaluate(() => {
        const el = document.querySelector('.dsh-current');
        if (el) el.textContent = '示例 · 借款合同纠纷';
      });
      await dialog.screenshot({
        path: testInfo.outputPath('case-assistant-' + (w === 390 ? 'mobile' : 'desktop') + '.png'),
      });
    }
  }
});
test('独立对话经案号切到指定案件，回收站和其他案件不出现在文件候选中', async ({ page }) => {
  await page.goto('/tests/ui/fixtures/research.html?agent&general&newUser&twoCases');
  await page.getByRole('button', { name: '案件助手', exact: true }).click();
  const input = composer(page);
  await input.fill('@128');
  const options = page.getByRole('option');
  await expect(options.filter({ hasText: '青榆供货案' })).toBeVisible();
  await expect(options.filter({ hasText: '回收站案件' })).toHaveCount(0);
  await options.filter({ hasText: '青榆供货案' }).click();
  await expect(page.locator('.dsh-current')).toContainText('青榆供货案');
  await input.fill('请核对 @');
  await expect(options.filter({ hasText: '不要发送.pdf' })).toHaveCount(0);
  await options.filter({ hasText: '验收条件.docx' }).click();
  await expect(input).toHaveValue('请核对 ');
  await expect(page.getByTitle('预览 验收条件.docx')).toBeVisible();
  expect(await agentQueries(page)).toEqual([]);
});
test('案卷从桌面切到窄屏可收起继续输入，保留草稿和已引用的本案文件', async ({ page }) => {
  await page.goto('/tests/ui/fixtures/research.html?agent&embedded&newUser');
  const panel = page.getByRole('complementary', { name: '本案资料栏' });
  await expect(panel).toContainText('示例案128');
  await expect(panel).toContainText('示例法院');
  const input = composer(page);
  await input.fill('仅核对指定材料');
  await panel.getByRole('button', { name: /查看本案材料/ }).click();
  await panel.getByRole('button', { name: '引用验收条件.docx' }).click();
  const attachment = page.getByTitle('预览 验收条件.docx');
  await expect(attachment).toBeVisible();
  await page.setViewportSize({ width: 390, height: 800 });
  await expect(panel).toBeHidden();
  await page.getByRole('button', { name: '案卷', exact: true }).click();
  await expect(panel).toBeVisible();
  await panel.getByRole('button', { name: '收起案情栏' }).click();
  await expect(panel).toBeHidden();
  await expect(attachment).toBeVisible();
  await expect(input).toHaveValue('仅核对指定材料');
  expect(await agentQueries(page)).toEqual([]);
});
test('口述追加到最新问题，拒绝权限可继续打字，转录不自动发送', async ({ page }) => {
  await page.goto('/tests/ui/fixtures/research.html?agent', { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: '案件助手', exact: true }).click();
  const chat = page.getByRole('region', { name: '案件助手', exact: true }),
    input = chat.getByLabel('向案件助手提问');
  await input.fill('手写');
  await page.evaluate(() => Reflect.set(window, 'denyMic', true));
  await chat.getByRole('button', { name: '语音输入', exact: true }).click();
  await expect(chat.getByRole('alert')).toContainText(/麦克风/);
  await page.evaluate(() => Reflect.set(window, 'denyMic', false));
  await chat.getByRole('button', { name: '语音输入', exact: true }).click();
  await input.fill('边录边写');
  await chat.getByRole('button', { name: '结束并转文字' }).click();
  await expect(input).toHaveValue('边录边写\n\n请核对签收单');
  expect(
    await page.evaluate(() =>
      Reflect.get(window, 'researchCalls').filter(
        (call: { name: string }) => call.name !== 'dsh_history',
      ),
    ),
  ).toEqual([]);
});

test('智合文件取回失败可以继续追问，换模型后仍可重试原件且不重发问题', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 820 });
  await page.goto('/tests/ui/fixtures/research.html?agent&embedded');
  await page.evaluate(() => Reflect.set(window, 'fixtureDelivery', true));
  await page.getByRole('button', { name: '登录智合' }).click();
  await expect(page.getByRole('button', { name: '主站对话', exact: true })).toBeVisible();
  const input = composer(page);
  await input.fill('请给我文件');
  await input.press('Enter');
  const card = page.locator('.dsh-receipt');
  await expect(card).toContainText('正在取回');
  await input.fill('请继续');
  await input.press('Enter');
  await expect(page.locator('.dsh-answer').last()).toHaveText('青竹');
  await page.evaluate(() => Reflect.get(window, 'finishDelivery')(false));
  await expect(card.getByRole('alert')).toContainText('文件下载未完成');
  await expect(card.getByRole('button', { name: '查看归档件' })).toHaveCount(0);
  await input.fill('保留待核对的草稿');
  await page.locator('[data-model-seat] button').first().click();
  await page.getByRole('menuitem').filter({ hasText: 'DeepSeek' }).first().click();
  await expect(page.locator('[data-model-seat] button').first()).toContainText('synthetic-chat');
  const retry = card.getByRole('button', { name: '重新取回' });
  await expect(retry).toBeInViewport();
  await retry.click();
  await expect(card).toContainText('正在取回');
  await expect(retry).toHaveCount(0);
  await page.evaluate(() => Reflect.get(window, 'finishDelivery')(true));
  await expect(card).toContainText('已归入「青榆供货案（演示）」材料 · 验收条件.docx');
  await expect(card.getByRole('button', { name: '查看归档件' })).toBeVisible();
  await expect(input).toHaveValue('保留待核对的草稿');
  const calls = await page.evaluate(
    () => Reflect.get(window, 'researchCalls') as { name: string; args: unknown }[],
  );
  expect(calls.filter((c) => c.name === 'archive_chat_document').map((c) => c.args)).toEqual(
    Array(2).fill({ caseId: 'case-fixture', id: 'fixture-main', turn: 0, name: '验收条件.docx' }),
  );
  expect(calls.filter((c) => c.name === 'model_send')).toHaveLength(2);
  expect(await agentQueries(page)).toEqual([]);
});

for (const verified of [true, false]) {
  test(
    '重开智合失败回执不自动下载 · ' + (verified ? '允许手动重试原件' : '无可核实来源时不试取'),
    async ({ page }) => {
      await page.addInitScript((verifiedOutputs) => {
        sessionStorage.setItem(
          'sample.site',
          JSON.stringify([
            { question: '第一问', refs: [], answer: '没有附件', state: 'complete' },
            {
              question: '交付文档',
              refs: [],
              answer: '报告',
              state: 'complete',
              documents: ['验收条件.docx'],
              fileErrors: { '验收条件.docx': 'model_document_invalid' },
              verifiedOutputs,
            },
          ]),
        );
      }, verified);
      await page.goto('/tests/ui/fixtures/research.html?agent&embedded&topics');
      const login = page.getByRole('button', { name: '登录智合' });
      await login.click();
      await expect(page.getByRole('button', { name: '主站对话', exact: true })).toBeVisible();
      const history = page.getByRole('navigation', { name: '本案会话' });
      await page.getByRole('button', { name: '展开本案会话' }).click();
      await history.getByText('第一问', { exact: true }).click();
      await expect(page.locator('.dsh-answer')).toHaveText(['没有附件', '报告']);
      const error = page.locator('.dsh-receipt').getByRole('alert');
      await expect(error).toContainText('无法验证为完整的 Word 文档');
      const archives = () =>
        page.evaluate(() =>
          Reflect.get(window, 'researchCalls')
            .filter((v: { name: string }) => v.name === 'archive_chat_document')
            .map((v: { args: unknown }) => v.args),
        );
      expect(await archives()).toEqual([]);
      const retry = page.getByRole('button', { name: '重新取回' });
      if (verified) {
        await retry.click();
        await expect
          .poll(archives)
          .toEqual([
            { caseId: 'case-fixture', id: 'fixture-main', turn: 1, name: '验收条件.docx' },
          ]);
        await page.evaluate(() => Reflect.get(window, 'finishDelivery')(true));
        await expect(page.getByRole('button', { name: '查看归档件' })).toBeVisible();
      } else {
        await expect(retry).toHaveCount(0);
      }
      expect(
        await page.evaluate(() =>
          Reflect.get(window, 'researchCalls').filter(
            (v: { name: string }) => v.name === 'model_send',
          ),
        ),
      ).toEqual([]);
    },
  );
}
test('在案件助手打开真实 DOCX，在同一文件保存修改并重新打开', async ({ page }) => {
  test.setTimeout(120000);
  const sample = readFileSync('tests/native/fixtures/sample-report.docx').toString('base64');
  let resume!: () => void;
  const hold = new Promise<void>((resolve) => {
    resume = resolve;
  });
  await page.route(/\/WordEngine\.tsx(?:\?.*)?$/, async (route) => {
    await hold;
    await route.continue();
  });
  await page.goto('/tests/ui/fixtures/research.html?agent&embedded&wordPreview');
  await page.evaluate((content) => {
    Reflect.set(window, 'fixtureDelivery', true);
    Reflect.set(window, 'wordSnapshot', {
      content,
      digest: 'original',
      comments: [
        {
          id: 'comment-1',
          quote: 'Sample for local archive test.',
          paragraph: 0,
          offset: 0,
          text: '查看收货凭证',
          author: '核对人',
        },
      ],
    });
  }, sample);
  await page.getByRole('button', { name: '登录智合' }).click();
  await expect(page.getByRole('button', { name: '主站对话', exact: true })).toBeVisible();
  await composer(page).fill('给我文档');
  await composer(page).press('Enter');
  await expect(page.locator('.dsh-receipt')).toContainText('正在取回');
  await page.evaluate(() => Reflect.get(window, 'finishDelivery')(true));
  const card = page.getByRole('button', { name: '查看归档件' });
  const document = page.getByRole('dialog', { name: 'Word 文档 · 验收条件.docx' });
  try {
    await card.click();
    await expect(document.getByRole('status')).toHaveText('正在加载 Word 编辑器…');
    await expect(document.getByRole('button', { name: '编辑', exact: true })).toBeDisabled();
    const toggle = document.getByRole('button', { name: '文档批注（1）' });
    if ((await toggle.getAttribute('aria-expanded')) === 'false') await toggle.click();
    const note = document.getByRole('button', { name: '查看第 1 条批注' });
    await expect(note).toContainText('查看收货凭证');
    await expect(note).toBeDisabled();
    await document.getByRole('button', { name: '关闭 Word 文档' }).click();
    await expect(document).toHaveCount(0);
    expect(await page.evaluate(() => Reflect.get(window, 'wordSnapshot').digest)).toBe('original');
    await card.click();
    await expect(document).toBeVisible();
  } finally {
    resume();
  }
  await page.setViewportSize({ width: 2200, height: 1000 });
  const desk = page.locator('.assistant-layout');
  const split = page.getByRole('separator', { name: '调整对话与文档宽度' });
  await expect(document).toBeVisible();
  await expect(split).toBeVisible();
  await expect.poll(async () => (await desk.boundingBox())!.width).toBeGreaterThan(2000);
  const initial = (await document.boundingBox())!.width;
  await split.focus();
  await page.keyboard.press('ArrowLeft');
  await expect
    .poll(async () => (await document.boundingBox())!.width)
    .toBeGreaterThan(initial + 20);
  await document
    .getByRole('combobox', { name: '文档缩放' })
    .selectOption('1.25', { timeout: 60000 });
  await expect(document.getByRole('combobox', { name: '文档缩放' })).toHaveValue('1.25');
  await document.getByRole('combobox', { name: '文档缩放' }).selectOption('fit');
  const toggle = document.getByRole('button', { name: '文档批注（1）' });
  if ((await toggle.getAttribute('aria-expanded')) === 'false') await toggle.click();
  await document.getByRole('button', { name: '查看第 1 条批注' }).click();
  await expect(document.locator('.docx-text-highlight--active').first()).toBeVisible();
  await document.getByRole('button', { name: '收起文档批注' }).click();
  await document.getByRole('button', { name: '编辑', exact: true }).click();
  const body = document
    .locator('[contenteditable=true]')
    .filter({ hasText: 'Sample for local archive test.' })
    .first();
  await body.click();
  await page.keyboard.press('Control+End');
  await page.keyboard.insertText(' 已核对。');
  await document.getByRole('button', { name: '关闭 Word 文档' }).click();
  const unsaved = page.getByRole('dialog', { name: '文档中有未保存的修改' });
  await unsaved.getByRole('button', { name: '继续编辑' }).click();
  await document.getByRole('button', { name: '保存', exact: true }).click();
  await expect(document.getByRole('button', { name: '编辑', exact: true })).toBeEnabled();
  await document.getByRole('button', { name: '关闭 Word 文档' }).click();
  await card.click();
  await expect(document.getByText(/已核对。/).first()).toBeAttached();
});

test('主动澄清可多选、补充或跳过，始终接续原任务', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1110, height: 670 });
  await page.goto('/tests/ui/fixtures/research.html?agent&embedded', {
    waitUntil: 'domcontentloaded',
  });
  const chat = page.getByRole('region', { name: '案件助手', exact: true });
  await chat.getByRole('button', { name: '登录智合' }).click();
  await expect(page.getByRole('button', { name: '主站对话', exact: true })).toBeVisible();
  const submit = chat.getByRole('button', { name: '继续办理' });
  const note = chat.getByLabel('补充回答');
  for (const id of ['choose', 'note', 'skip']) {
    await page.evaluate(
      (id) =>
        Reflect.set(window, 'offerChoice', {
          id,
          clarification: true,
          multiple: true,
          prompt: '先核对哪部分？',
          options: id === 'choose' ? ['签收', '对账', '付款'] : [],
        }),
      id,
    );
    await composer(page).fill('请先向我确认');
    await chat.getByRole('button', { name: '发送', exact: true }).click();
    await expect(submit).toBeDisabled();
    await expect(chat.getByText('补充给智合 · 仅作答，不授予操作权限')).toBeVisible();
    if (id === 'choose') {
      await chat.getByRole('checkbox', { name: '付款' }).check();
      await chat.getByRole('checkbox', { name: '签收' }).check();
      await note.fill('限六月');
      await page.screenshot({ path: testInfo.outputPath('ask.png') });
    } else {
      await note.fill('只看发票');
    }
    if (id === 'skip') await chat.getByRole('button', { name: '跳过', exact: true }).click();
    else await submit.click();
    await expect(note).toHaveCount(0);
    await expect(chat.locator('.dsh-answer').last()).toHaveText('稍后完成的原答复');
  }
  const calls = await page.evaluate(() =>
    (Reflect.get(window, 'researchCalls') as { name: string; args: any }[])
      .filter((c) => c.name === 'model_send')
      .map((c) => c.args),
  );
  expect(calls).toHaveLength(6);
  for (const n of [1, 3, 5]) expect(calls[n].collectRequestId).toBe(calls[n - 1].requestId);
  expect(calls[1].decision).toEqual({ id: 'choose', selected: [0, 2], answer: { note: '限六月' } });
  expect(calls[3].decision).toEqual({ id: 'note', selected: [], answer: { note: '只看发票' } });
  expect(calls[5].decision).toEqual({ id: 'skip', selected: [], answer: { skip: true } });
});
