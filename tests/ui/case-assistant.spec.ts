import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
test('用量环区分本轮文字与模型回执，中文草稿和窄屏可核对', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/tests/ui/fixtures/research.html', { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: '案件助手', exact: true }).click();
  const chat = page.getByRole('region', { name: '智合普通对话' });
  const input = chat.getByLabel('普通对话问题');
  await input.fill('案'.repeat(5461) + 'x');
  const toggle = chat.getByRole('button', { name: /模型上下文，本机 / });
  await toggle.click();
  const panel = page.getByRole('region', { name: '上下文用量明细' });

  await expect(panel).toContainText('16,384 / 32,768 字节');
  await expect(panel).toContainText('此连接由服务端维护历史，未返回模型用量');
  const box = await panel.boundingBox();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(390);
  await page.keyboard.press('Escape');
  await expect(toggle).toBeFocused();
  await input.fill('案'.repeat(11000));
  await chat.getByRole('button', { name: /模型上下文，本机 / }).click();

  await expect(panel).toContainText('超出 232 字节');
  await expect(panel.getByText(/空间不足，未带入工具目录/)).toBeVisible();
  await input.fill('a');
  await expect(chat.getByRole('button', { name: /模型上下文，本机 / })).toBeVisible();
});
test('案件工作区可以恢复会话和创建新会话，窄屏导航可收起', async ({ page }) => {
  await page.goto('/tests/ui/fixtures/research.html', { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: '案件助手', exact: true }).click();
  const nav = page.getByRole('navigation', { name: '案件工作区' });
  const chat = page.getByRole('region', { name: '智合普通对话' });
  await expect(nav).toBeVisible();
  await expect(chat.getByRole('button', { name: '允许智能体查阅本案材料' })).toHaveAttribute(
    'aria-pressed',
    'false',
  );
  await chat.getByRole('button', { name: '打开智合官方登录页' }).click();
  await chat.getByLabel('普通对话问题').fill('核对本案材料');
  await chat.getByRole('button', { name: '发送给智合' }).click();
  await expect(nav.getByRole('button', { name: '核对本案材料' })).toBeVisible();
  await nav.getByRole('button', { name: '新会话', exact: true }).click();
  await expect(chat.locator('.ca-answer')).toHaveCount(0);
  await nav.getByLabel('搜索案件或会话').fill('核对');
  await nav.getByRole('button', { name: '核对本案材料' }).click();
  await expect(chat.locator('.ca-answer')).toHaveText('收到');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(nav).toHaveCount(0);
  await chat.getByRole('button', { name: '展开工作区' }).click();
  await expect(nav.getByLabel('搜索案件或会话')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(nav).toHaveCount(0);
  await expect(chat.getByLabel('继续追问')).toBeVisible();
});
test('旧设备偏好不能给新会话授权，扩大本案查阅范围只生效一轮', async ({ page }) => {
  await page.goto('/tests/ui/fixtures/research.html');
  await page.getByRole('button', { name: '案件助手', exact: true }).click();
  const chat = page.getByRole('region', { name: '智合普通对话' });
  await chat.getByRole('button', { name: '打开智合官方登录页' }).click();
  const access = chat.getByRole('button', { name: '允许智能体查阅本案材料' });
  await expect(access).toHaveAttribute('aria-pressed', 'false');
  await access.click();
  const panel = page.getByRole('dialog', { name: '工具权限' });
  await panel.getByRole('button', { name: '仅允许下一次提问' }).click();
  await expect(access).toHaveAttribute('aria-pressed', 'true');
  await chat.getByLabel('普通对话问题').fill('记住青竹');
  const send = chat.getByRole('button', { name: '发送给智合' });
  await send.click();
  await expect(chat.locator('.research-turn')).toContainText('收到');
  await expect(access).toHaveAttribute('aria-pressed', 'false');
  await chat.getByLabel('继续追问').fill('哪两个字？');
  await send.click();
  await expect(chat.locator('.research-turn').last()).toContainText('青竹');
  const sends = await page.evaluate(() =>
    Reflect.get(window, 'researchCalls').filter((c: { name: string }) => c.name === 'model_send'),
  );
  expect(sends[0].args.caseAgent).toBe(true);
  expect(sends[1].args.caseAgent).toBeUndefined();
});
test('同一会话内完成选择、继续追问并从失效的旧回执恢复', async ({ page }) => {
  await page.goto('/tests/ui/fixtures/research.html', { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: '案件助手', exact: true }).click();
  const chat = page.getByRole('region', { name: '智合普通对话' });
  await chat.getByRole('button', { name: '打开智合官方登录页' }).click();
  await page.evaluate(() => Reflect.set(window, 'offerChoice', true));
  await chat.getByLabel('普通对话问题').fill('请我选择');
  await chat.getByRole('button', { name: '发送给智合' }).click();
  await chat.getByRole('radio', { name: '按类型', exact: true }).check();
  await chat.getByRole('button', { name: '提交选择' }).click();
  await expect(chat.locator('.ca-answer').last()).toHaveText('稍后完成的原答复');
  await page.evaluate(() => Reflect.set(window, 'offerChoice', false));
  await chat.getByRole('button', { name: '继续核对' }).click();
  const composer = chat.getByLabel('继续追问');
  await expect(composer).toHaveValue('继续核对');
  await expect(composer).toBeFocused();
  await expect(chat.locator('.ca-answer')).toHaveCount(1);
  await composer.fill('继续核对合同');
  await chat.getByRole('button', { name: '发送给智合' }).click();
  await expect(chat.locator('.ca-answer')).toHaveCount(2);
  await page.evaluate(() => Reflect.set(window, 'mainInterrupted', true));
  await chat.getByLabel('继续追问').fill('旧回执');
  await chat.getByRole('button', { name: '发送给智合' }).click();
  await page.evaluate(() => Reflect.set(window, 'missingReceipt', true));
  await expect(chat.getByRole('log').getByRole('alert')).toContainText('当前会话没有待接收的答复');
  await chat.getByLabel('继续追问').fill('继续工作');
  await expect(chat.getByRole('button', { name: '发送给智合' })).toBeEnabled();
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
  await page.goto('/tests/ui/fixtures/research.html');
  await page.getByRole('button', { name: '案件助手', exact: true }).click();
  const chat = page.getByRole('region', { name: '智合普通对话' });
  await chat.getByRole('button', { name: '打开智合官方登录页' }).click();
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
  await chat.getByLabel('普通对话问题').fill('帮我梳理证据');
  await chat.getByRole('button', { name: '发送给智合' }).click();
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
    await expect(chat.locator('.ca-composer')).toHaveCount(0);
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
  await expect(
    chat.locator('.ca-composer').getByRole('button', { name: '停止接收' }),
  ).toBeVisible();
  await expect(card).toHaveCount(0);
  await expect(chat.getByLabel('继续追问')).toBeVisible();
  expect(await decisions()).toEqual(Array(2).fill({ id: 'mixed-choice', selected: [1, 2, 4] }));
});
test('智合仅在已连接时显示绿色，切换主题及强调色保留状态语义', async ({ page }) => {
  await page.goto('/tests/ui/fixtures/research.html', { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: '案件助手', exact: true }).click();
  const chat = page.getByRole('region', { name: '智合普通对话' });
  const badge = chat.getByRole('button', { name: /^智合连接/ });
  const dot = badge.locator('i');
  await expect(badge).toHaveAccessibleName('智合连接 · 未连接');
  const mockStatus = async (status: 'login' | 'ready') => {
    await page.evaluate((status) => {
      Reflect.get(window, 'setFixtureWebsiteStatus')(status);
      window.dispatchEvent(new Event('focus'));
    }, status);
  };
  await page.evaluate(() => {
    document.documentElement.dataset.theme = 'dark';
    document.documentElement.style.setProperty('--accent-text', 'magenta');
  });
  const neutral = await dot.evaluate((el) => getComputedStyle(el).backgroundColor);
  await mockStatus('login');
  await expect(badge).toHaveAccessibleName('智合连接 · 等待登录');
  await expect(dot).toHaveCSS('background-color', neutral);
  await mockStatus('ready');
  await expect(badge).toHaveAccessibleName('智合连接 · 已连接');
  await expect(dot).toHaveCSS('background-color', 'rgb(98, 187, 139)');
  await page.evaluate(() => {
    document.documentElement.dataset.theme = 'light';
  });
  await expect(dot).toHaveCSS('background-color', 'rgb(73, 148, 107)');
  await badge.click();
  await chat.getByRole('button', { name: '退出并清除本机登录' }).click();
  await expect(badge).toHaveAccessibleName('智合连接 · 未连接');
  await page.evaluate(() => {
    document.documentElement.dataset.theme = 'dark';
  });
  await expect(dot).toHaveCSS('background-color', neutral);
});
test('@ 选择原文件，问句立即归入消息；错误可恢复草稿，答复可复制', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/tests/ui/fixtures/research.html', { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: '案件助手', exact: true }).click();
  const chat = page.getByRole('region', { name: '智合普通对话' });
  await chat.getByRole('button', { name: '打开智合官方登录页' }).click();
  const input = chat.getByLabel('普通对话问题');
  await input.fill('检查@验收');
  await expect(chat.getByRole('option', { name: /验收条件.docx/ })).toBeVisible();
  await expect(chat.getByText('不要发送.pdf')).toHaveCount(0);
  await input.press('Enter');
  await expect(input).toHaveValue('检查');
  await expect(chat.getByRole('button', { name: '预览验收条件.docx' })).toBeVisible();
  await page.evaluate(() => {
    Reflect.set(window, 'rejectUpload', true);
    Reflect.set(window, 'slowWebsiteReply', true);
  });
  await chat.getByRole('button', { name: '发送给智合' }).click();
  await expect(input).toHaveValue('');
  await expect(chat.locator('.ca-live .ca-question')).toHaveText('检查');
  await expect(chat.getByRole('alert')).toContainText('问题未发送');
  await expect(input).toHaveValue('检查');
  await expect(chat.getByRole('button', { name: '移除验收条件.docx' })).toBeVisible();
  await page.evaluate(() => Reflect.set(window, 'rejectUpload', false));
  await chat.getByRole('button', { name: '发送给智合' }).click();
  await expect(chat.locator('.ca-answer')).toHaveText('收到');
  const calls = await page.evaluate(() => Reflect.get(window, 'researchCalls'));
  expect(calls.at(-1).args.input).toMatchObject({
    question: '检查',
    files: [{ name: '验收条件.docx', digest: 'original-contract' }],
  });
  await chat.getByRole('button', { name: '复制回答' }).click();
  await expect(chat.getByRole('button', { name: '已复制' })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('收到');
});
test('原件批注由所选本案文件指定，只有发送才交给智能体', async ({ page }) => {
  await page.goto('/tests/ui/fixtures/research.html');
  await page.getByRole('button', { name: '案件助手', exact: true }).click();
  const chat = page.getByRole('region', { name: '智合普通对话' });
  await chat.getByRole('button', { name: '打开智合官方登录页' }).click();
  const input = chat.getByLabel('普通对话问题');
  await input.fill('@验收');
  await chat.getByRole('option', { name: /验收条件.docx/ }).click();
  const review = chat.getByRole('button', { name: '批注原件：验收条件.docx' });
  await review.click();
  await expect(input).toHaveValue(/添加批注/);
  const edit = chat.getByRole('button', { name: '修改原件：验收条件.docx' });
  await edit.click();
  await expect(input).toHaveValue(/修改原件/);
  await review.click();
  await expect(input).toHaveValue(/添加批注/);
  await chat.getByRole('button', { name: '移除验收条件.docx' }).click();
  await expect(input).toHaveValue('');
  await input.fill('@验收');
  await chat.getByRole('option', { name: /验收条件.docx/ }).click();
  await expect(review).toHaveAttribute('aria-pressed', 'false');
  await review.click();
  await chat.getByRole('checkbox', { name: '先检索类案' }).check();
  await expect(chat.locator('.ca-answer')).toHaveCount(0);
  await chat.getByRole('button', { name: '发送给智合' }).click();
  await expect(chat.locator('.ca-answer')).toHaveCount(1);
  expect(
    await page.evaluate(
      () =>
        Reflect.get(window, 'researchCalls')
          .filter((c: { name: string }) => c.name === 'model_send')
          .at(-1).args,
    ),
  ).toMatchObject({ annotateMaterial: 'file-a', researchFirst: true, input: { files: [] } });
  await chat.getByLabel('继续追问').fill('@验收');
  await chat.getByRole('option', { name: /验收条件.docx/ }).click();
  await expect(review).toHaveAttribute('aria-pressed', 'false');
});
test('网页完成登录后清除上一条连接错误', async ({ page }) => {
  await page.goto('/tests/ui/fixtures/research.html', { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: '案件助手', exact: true }).click();
  const chat = page.getByRole('region', { name: '智合普通对话' });
  await page.evaluate(() => Reflect.set(window, 'connectWindowTransition', true));
  await chat.getByRole('button', { name: '打开智合官方登录页' }).click();
  const banner = chat.getByText(/暂时无法连接模型服务/);
  await expect(banner).toBeVisible();
  await expect(banner).toHaveCount(0);
  await chat.getByLabel('普通对话问题').fill('恢复连接');
  await expect(chat.getByRole('button', { name: '发送给智合' })).toBeEnabled();
});
test('先预览引用和动作，案件待办及记录只在确认后写入', async ({ page }) => {
  await page.goto('/tests/ui/fixtures/research.html', { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: '案件助手', exact: true }).click();
  const chat = page.getByRole('region', { name: '智合普通对话' });
  const logs = () =>
    page.evaluate(() => Reflect.get(window, 'researchCalls') as { name: string; args?: any }[]);
  await chat.getByRole('button', { name: /核对证据缺口/ }).click();
  expect(await logs()).toEqual([]);
  await expect(chat.getByLabel('普通对话问题')).toHaveValue(/待证明/);
  await chat.getByRole('button', { name: '引用本案信息' }).click();
  await chat.getByRole('option', { name: /案件概况/ }).click();
  await page.evaluate(
    () =>
      new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
  );
  await expect(chat.getByLabel('案件概况发送预览')).toBeFocused();
  await chat.getByLabel('案件概况发送预览').fill('虚构的购销合同尚缺签收单');
  await chat.getByRole('button', { name: '收起引用预览' }).click();
  await expect(chat.getByLabel('普通对话问题')).toBeFocused();
  await chat.getByRole('button', { name: '打开智合官方登录页' }).click();
  await page.evaluate(() =>
    Reflect.set(window, 'mainFixtureAnswer', '1. 核对签收单原件\n2. 补充交货时间记录'),
  );
  await chat.getByRole('button', { name: '发送给智合' }).click();
  await expect(chat.locator('.ca-answer')).toContainText('核对签收单原件');
  let calls = await logs();
  expect(calls).toHaveLength(2);
  expect(calls[1].args.input.question).toContain('虚构的购销合同尚缺签收单');
  expect(JSON.stringify(calls)).not.toContain('不应披露的案名');
  await chat.getByRole('button', { name: '提取待办' }).click();
  await expect(chat.getByLabel('待办事项')).toHaveValue('核对签收单原件');
  await chat.getByRole('button', { name: '取消', exact: true }).click();
  expect(await logs()).toHaveLength(2);
  await chat.getByRole('button', { name: '提取待办' }).click();
  await chat.getByLabel('待办事项').fill('核对签收单并联系经办人');
  await chat.getByRole('button', { name: '确认保存' }).click();
  await expect(chat.getByRole('button', { name: '已添加到本案待办' })).toBeDisabled();
  await chat.getByRole('button', { name: '存为工作记录' }).click();
  await chat.getByLabel('记录正文').fill('经办人核对后的记录');
  await chat.getByRole('button', { name: '确认保存' }).click();
  await expect(chat.getByRole('button', { name: '已存为工作记录' })).toBeDisabled();
  calls = await logs();
  expect(calls[2]).toMatchObject({
    name: 'save_chat_work',
    args: {
      caseId: 'case-fixture',
      id: 'fixture-main',
      turn: 0,
      review: {
        kind: 'task',
        requestId: calls[1].args.requestId,
        decision: 'confirm',
        proposalId: null,
        body: '核对签收单并联系经办人',
        due: null,
      },
    },
  });
  expect(calls[3]).toMatchObject({
    name: 'save_chat_work',
    args: {
      caseId: 'case-fixture',
      id: 'fixture-main',
      turn: 0,
      review: {
        kind: 'record',
        requestId: calls[1].args.requestId,
        decision: 'confirm',
        proposalId: null,
        body: '经办人核对后的记录',
        due: null,
      },
    },
  });
  await page.getByRole('button', { name: '关闭', exact: true }).click();
  await page.getByRole('button', { name: '案件助手', exact: true }).click();
  await expect(chat.locator('.ca-answer')).toContainText('核对签收单原件');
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
test('独立对话通过案号进入案件，保留问题并接着引用文件', async ({ page }) => {
  await page.goto('/tests/ui/fixtures/research.html?general=1', { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: '案件助手', exact: true }).click();
  const chat = page.getByRole('region', { name: '智合普通对话' }),
    input = chat.getByLabel('普通对话问题');
  await expect(chat.getByRole('button', { name: '引用案件文件' })).toBeVisible();
  await input.fill('核对以下材料 @128');
  await expect(chat.getByRole('option', { name: /不应披露的案名/ })).toBeVisible();
  await expect(chat.getByRole('option', { name: /回收站案件/ })).toHaveCount(0);
  await input.press('Enter');
  await expect(input).toHaveValue('核对以下材料 ');
  await chat.getByRole('option', { name: /验收条件.docx/ }).click();
  await expect(chat.getByRole('button', { name: '预览验收条件.docx' })).toBeVisible();
  await expect(chat.getByRole('button', { name: '返回独立对话' })).toBeVisible();
  // Selecting a reference prepares its route locally, without a send or an archive.
  expect(await page.evaluate(() => Reflect.get(window, 'researchCalls'))).toEqual([
    {
      name: 'model_prepare_reference',
      args: { caseId: 'case-fixture', id: 'file-a', provider: 'zhihe-main' },
    },
  ]);
});
test('案情栏可查看案号、预览和引用资料，窄屏可收起继续输入', async ({ page }) => {
  await page.goto('/tests/ui/fixtures/research.html', { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: '案件助手', exact: true }).click();
  const panel = page.getByRole('complementary', { name: '本案资料栏' }),
    chat = page.getByRole('region', { name: '智合普通对话' });
  await expect(panel).toContainText('示例案128');
  await panel.getByRole('button', { name: '引用案件概况', exact: true }).click();
  await chat.getByRole('button', { name: '预览案件概况' }).click();
  await expect(chat.getByLabel('案件概况发送预览')).toHaveValue(/示例法院/);
  await chat.getByRole('button', { name: '收起引用预览' }).click();
  await panel.getByRole('button', { name: /查看本案材料/ }).click();
  await panel.getByRole('button', { name: '查看验收条件.docx' }).click();
  await expect(panel).toContainText('虚构材料摘录');
  await expect(chat.getByRole('button', { name: '移除验收条件.docx' })).toHaveCount(0);
  await panel.getByRole('button', { name: '引用验收条件.docx' }).click();
  await expect(chat.getByRole('button', { name: '移除验收条件.docx' })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 800 });
  await expect(panel).toHaveCount(0);
  await chat.getByRole('button', { name: '查看案件概览' }).click();
  await expect(panel).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await expect(chat.getByRole('button', { name: '移除验收条件.docx' })).toBeVisible();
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

test('文件没有落盘时显示失败，归档与重试期间均可追问', async ({ page }) => {
  await page.goto('/tests/ui/fixtures/research.html');
  await page.evaluate(() => Reflect.set(window, 'fixtureDelivery', true));
  await page.getByRole('button', { name: '案件助手', exact: true }).click();
  const chat = page.getByRole('region', { name: '智合普通对话' });
  await chat.getByRole('button', { name: '打开智合官方登录页' }).click();
  await chat.getByLabel('普通对话问题').fill('请给我文件');
  await chat.getByRole('button', { name: '发送给智合' }).click();
  const card = chat.getByRole('button', { name: /验收条件.docx.*(?:取回|归档|已存入)/ });
  await expect(card).toContainText('正在取回');
  await chat.getByLabel('继续追问').fill('请继续');
  await chat.getByRole('button', { name: '发送给智合' }).click();
  await expect(chat.locator('.ca-answer').last()).toHaveText('青竹');
  await page.evaluate(() => Reflect.get(window, 'finishDelivery')(false));
  await expect(card).toContainText('取回失败');
  await card.click();
  await expect(card).toContainText('正在取回');
  await page.evaluate(() => Reflect.get(window, 'finishDelivery')(true));
  await expect(card).toContainText('已存入本案材料');
  await expect(chat.locator('.ca-answer')).toHaveCount(2);
});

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
  await page.goto('/tests/ui/fixtures/research.html');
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
  await page.getByRole('button', { name: '案件助手', exact: true }).click();
  const chat = page.getByRole('region', { name: '智合普通对话' });
  await chat.getByRole('button', { name: '打开智合官方登录页' }).click();
  await chat.getByLabel('普通对话问题').fill('给我文档');
  await chat.getByRole('button', { name: '发送给智合' }).click();
  await expect(chat.getByText('正在取回 · 可继续对话')).toBeVisible();
  await page.evaluate(() => Reflect.get(window, 'finishDelivery')(true));
  const card = chat.getByRole('button', { name: /验收条件.docx.*已存入本案材料/ });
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
  const desk = chat.locator('.ca-work-area');
  const split = chat.getByRole('separator', { name: '调整对话与文档宽度' });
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

test('本案要点可追溯原话，切换授权、更正与撤回不覆盖追问草稿', async ({ page }, testInfo) => {
  await page.goto('/tests/ui/fixtures/research.html');
  await page.getByRole('button', { name: '案件助手', exact: true }).click();
  const chat = page.getByRole('region', { name: '智合普通对话' });
  await chat.getByRole('button', { name: '打开智合官方登录页' }).click();
  await chat
    .getByLabel('普通对话问题')
    .fill('核对这次签收数量和发货单的出库数量是否一致，请列出缺失证据和核查顺序');
  await chat.getByRole('button', { name: '发送给智合' }).click();
  await chat.getByLabel('继续追问').fill('保留此草稿');
  await chat.getByRole('button', { name: '记为本案要点' }).click();
  const panel = page.getByRole('dialog', { name: '本案要点' });
  await panel.getByRole('textbox').fill('发货单列明 6 箱，签收件数待核验。');
  await panel.getByRole('button', { name: '保存要点' }).click();
  await expect(panel.getByText('发货单列明 6 箱，签收件数待核验。')).toBeVisible();
  await panel.getByRole('button', { name: '已允许 · 停用' }).click();
  await panel.getByRole('button', { name: '允许当前连接使用' }).click();
  await panel.getByRole('button', { name: '更正' }).click();
  await panel.getByRole('textbox').fill('签收单确认 5 箱，余下 1 箱核对物流签收凭据。');
  await panel.getByRole('button', { name: '保存要点' }).click();
  await expect(panel.getByText(/签收单确认/)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(chat.getByLabel('继续追问')).toHaveValue('保留此草稿');
  await chat.getByRole('button', { name: '允许智能体查阅本案材料' }).click();
  await page
    .getByRole('dialog', { name: '工具权限' })
    .getByRole('button', { name: '仅允许下一次提问' })
    .click();
  const layoutErrors: string[] = [];
  page.on('pageerror', (error) => {
    if (error.message.includes('ResizeObserver')) layoutErrors.push(error.message);
  });
  await chat.getByRole('button', { name: /模型上下文/ }).click();
  const meter = page.getByRole('region', { name: '上下文用量明细' });
  await meter.getByText('未带入 1 条').click();
  await expect(meter.getByText('已选满 6 条')).toBeVisible();
  await meter.screenshot({ path: testInfo.outputPath('context-note-trace.png') });
  expect(layoutErrors).toEqual([]);
  await expect(meter).toBeInViewport({ ratio: 1 });
  await meter.getByRole('button', { name: '查看要点出处 12345678' }).click();
  await expect(meter).toBeHidden();
  await expect(panel.getByText('本案要点 · 12345678')).toBeVisible();
  await expect(panel.getByText('收到', { exact: true })).toBeVisible();
  await expect(panel.getByText(/签收单确认/)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(chat.getByLabel('继续追问')).toHaveValue('保留此草稿');
  await chat.getByRole('button', { name: '本案要点', exact: true }).click();
  await expect(panel.getByText(/签收单确认/)).toBeVisible();
  await panel.screenshot({ path: testInfo.outputPath('notes-dark.png') });
  await page.setViewportSize({ width: 390, height: 780 });
  await page.evaluate(() => {
    document.documentElement.dataset.theme = 'light';
  });
  expect(await panel.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await panel.screenshot({ path: testInfo.outputPath('notes-light.png') });
  await panel.getByLabel('搜索本案历史原话').fill('收到');
  await panel.getByRole('button', { name: '查看原话' }).click();
  await expect(panel.getByText('收到', { exact: true })).toBeVisible();
  await panel.getByRole('button', { name: '返回要点' }).click();
  await panel.getByLabel('搜索本案历史原话').clear();
  await panel.getByRole('button', { name: '撤回' }).click();
  await panel.getByRole('button', { name: '确认撤回' }).click();
  await expect(panel.getByText('还没有保存要点')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(chat.getByLabel('继续追问')).toHaveValue('保留此草稿');
});

test('待办草稿支持修改后确认，工作记录可拒绝，失败时保留用户输入', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1110, height: 680 });
  await page.goto('/tests/ui/fixtures/research.html', { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: '案件助手', exact: true }).click();
  const chat = page.getByRole('region', { name: '智合普通对话' });
  await chat.getByRole('button', { name: '打开智合官方登录页' }).click();
  const send = async (kind: string) => {
    await page.evaluate((kind) => {
      Reflect.set(window, 'workProposal', {
        kind,
        body: '核对签收单',
        due: kind === 'task' ? '2026-12-18' : null,
        schedule:
          kind === 'event'
            ? {
                startDate: '2026-12-17',
                endDate: '2026-12-17',
                startTime: '13:00',
                endTime: '15:00',
                location: '见证室',
              }
            : null,
        proposalId: kind + '-proposal',
      });
      Reflect.set(window, 'mainFixtureAnswer', '请核对。');
    }, kind);
    await chat
      .locator('textarea')
      .last()
      .fill(kind === 'task' ? '新建待办' : kind === 'event' ? '安排日程' : '记入工作记录');
    await chat.getByRole('button', { name: '发送给智合' }).click();
  };
  const actions = () =>
    page.evaluate(() =>
      (Reflect.get(window, 'researchCalls') as { name: string; args: any }[]).filter(
        (x) => x.name === 'save_chat_work',
      ),
    );
  await send('task');
  const card = chat.getByRole('region', { name: '待办草稿' });
  await expect(card).toContainText('内部计划日期 · 2026-12-18');
  await expect(chat.getByRole('button', { name: '提取待办' })).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath('work-confirm.png') });
  await card.getByRole('button', { name: '核对待办' }).click();
  await expect(chat.getByLabel('待办事项')).toHaveValue('核对签收单');
  await chat.getByLabel('内部计划日期').fill('2026-12-19');
  await chat.getByLabel('待办事项').fill('核对电子签章');
  expect(await actions()).toHaveLength(0);
  await page.evaluate(() => Reflect.set(window, 'failWork', true));
  await chat.getByRole('button', { name: '确认保存' }).click();
  await expect(chat.getByText(/本次操作已有决定/)).toBeVisible();
  await expect(chat.getByLabel('待办事项')).toHaveValue('核对电子签章');
  await page.evaluate(() => Reflect.set(window, 'failWork', false));
  await chat.getByRole('button', { name: '确认保存' }).click();
  const saved = chat.getByRole('region', { name: '已添加到本案待办' });
  await expect(saved).toContainText('核对电子签章');
  await expect(saved).toContainText('2026-12-19');
  await saved.getByRole('button', { name: '查看待办' }).click();
  const details = page.getByRole('dialog', { name: '对象详情' });
  await expect(details).toContainText('核对电子签章');
  await page.keyboard.press('Escape');
  await expect(details).toBeHidden();
  await send('record');
  await chat
    .getByRole('region', { name: '工作记录草稿' })
    .getByRole('button', { name: '拒绝' })
    .click();
  await expect(chat.getByRole('region', { name: '已拒绝，未保存' })).toBeVisible();
  const calls = await actions();
  expect(calls).toHaveLength(3);
  expect(calls[0].args).toEqual(calls[1].args);
  expect(calls[1].args.review).toMatchObject({
    proposalId: 'task-proposal',
    kind: 'task',
    decision: 'confirm',
    body: '核对电子签章',
    due: '2026-12-19',
  });
  expect(calls[2].args).toMatchObject({
    turn: 1,
    review: {
      proposalId: 'record-proposal',
      kind: 'record',
      decision: 'reject',
      body: '',
      due: null,
    },
  });

  await send('event');
  const event = chat.getByRole('region', { name: '日程草稿' });
  await expect(event).toContainText('13:00');
  await event.getByRole('button', { name: '核对日程' }).click();
  const confirm = chat.getByRole('button', { name: '确认保存' });
  await chat.getByLabel('结束时间').fill('12:00');
  await expect(confirm).toBeDisabled();
  await chat.getByLabel('结束时间').fill('16:00');
  await chat.getByLabel('开始日期').fill('2026-12-18');
  await expect(chat.getByLabel('结束日期')).toHaveValue('2026-12-18');
  await chat.getByLabel('地点（可选）').fill('核对室');
  await confirm.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath('review-event.png') });
  await confirm.click();
  const savedEvent = chat.getByRole('region', { name: '已添加到本案日程' });
  await expect(savedEvent).toContainText('16:00');
  await expect(savedEvent).toContainText('核对室');
  await savedEvent.getByRole('button', { name: '查看日程' }).click();
  await expect(details).toContainText('核对签收单');
  await page.keyboard.press('Escape');
  await expect(details).toBeHidden();
});

test('主动澄清可多选、补充或跳过，始终接续原任务', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1110, height: 670 });
  await page.goto('/tests/ui/fixtures/research.html', { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: '案件助手', exact: true }).click();
  const chat = page.getByRole('region', { name: '智合普通对话' });
  await chat.getByRole('button', { name: '打开智合官方登录页' }).click();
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
    await chat.locator('textarea').last().fill('请先向我确认');
    await chat.getByRole('button', { name: '发送给智合' }).click();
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
    await expect(chat.locator('.ca-answer').last()).toHaveText('稍后完成的原答复');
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

test('历史查原话和助手查看已选片段都不切换会话或丢失草稿', async ({ page }) => {
  await page.goto('/tests/ui/fixtures/research.html');
  await page.getByRole('button', { name: '案件助手', exact: true }).click();
  const chat = page.getByRole('region', { name: '智合普通对话' });
  await chat.getByRole('button', { name: '打开智合官方登录页' }).click();
  await page.evaluate(() => Reflect.set(window, 'mainFixtureAnswer', '预付款 5 万，尚待核实。'));
  await chat.getByLabel('普通对话问题').fill('核对银行回执');
  await chat.getByRole('button', { name: '发送给智合' }).click();
  await chat.getByLabel('继续追问').fill('这次我先不发');
  await chat.getByRole('button', { name: '历史对话' }).click();
  await chat.getByLabel('搜索历史对话').fill('预付款');
  await chat.getByRole('button', { name: '搜本案原话' }).click();
  const panel = page.getByRole('dialog', { name: '本案要点' });
  await expect(panel.getByText(/助手 · 预付款/)).toBeVisible();
  await panel.getByRole('button', { name: '查看原话' }).click();
  await expect(panel.getByText('预付款 5 万，尚待核实。')).toBeVisible();
  await page.keyboard.press('Escape');
  await chat.getByRole('button', { name: '返回当前对话' }).click();
  await expect(chat.getByLabel('继续追问')).toHaveValue('这次我先不发');
  await page.evaluate(() => {
    Reflect.set(window, 'mainFixtureAnswer', '上次金额来自未核实答复。');
    Reflect.set(window, 'historyExcerpts', [
      {
        role: 'assistant',
        quote: '预付款 5 万',
        reference: 'H3456abed',
        session: 'fixture-main',
        turn: 0,
      },
    ]);
  });
  await chat.getByLabel('继续追问').fill('找回上次的金额');
  await chat.getByRole('button', { name: '发送给智合' }).click();
  await chat.getByText(/办理记录 · 1 步/).click();
  await chat.getByRole('button', { name: /H3456abed · 助手答复，待核实/ }).click();
  await expect(panel.getByText('预付款 5 万，尚待核实。')).toBeVisible();
  await expect(panel.getByRole('button', { name: '记为本案要点' })).toBeVisible();
});

test('仅拟计划由用户勾选下一步，保留草稿并按原会话继续', async ({ page }) => {
  await page.goto('/tests/ui/fixtures/research.html');
  await page.getByRole('button', { name: '案件助手', exact: true }).click();
  const chat = page.getByRole('region', { name: '智合普通对话' });
  await chat.getByRole('button', { name: '打开智合官方登录页' }).click();
  const prompt = chat.getByLabel('普通对话问题');
  await prompt.fill('整理买卖合同争议，添加批注并发到微信');
  const selectPlan = async () => {
    await chat.getByRole('button', { name: '引用本案信息' }).click();
    await chat.getByRole('button', { name: '仅拟计划', exact: true }).click();
    await expect(chat.getByRole('button', { name: '工作模式 · 计划' })).toBeVisible();
    await expect(prompt).toHaveValue('整理买卖合同争议，添加批注并发到微信');
  };
  await selectPlan();
  await chat.getByRole('button', { name: '退出仅拟计划' }).click();
  await expect(prompt).toHaveValue('整理买卖合同争议，添加批注并发到微信');
  await selectPlan();
  await page.evaluate(() => {
    Reflect.set(window, 'mainFixtureAnswer', '已拟好计划。');
    Reflect.set(window, 'workPlan', {
      proposed: true,
      items: [
        { text: '核对签收单上的日期和签字', state: 'pending' },
        { text: '列出付款依据', state: 'pending' },
        { text: '起草争议摘要', state: 'pending' },
      ],
    });
  });
  const send = chat.getByRole('button', { name: '发送给智合' });
  await send.click();
  const plan = chat.locator('.ca-plan');
  await expect(plan).toContainText('尚未执行');
  const calls = () =>
    page.evaluate(() =>
      Reflect.get(window, 'researchCalls')
        .filter((r: { name: string }) => r.name === 'model_send')
        .map((r: { args: unknown }) => r.args),
    );
  const requests = await calls();
  expect(requests).toHaveLength(1);
  expect(requests[0].planOnly).toBe(true);
  for (const flag of ['wechat', 'editMaterial', 'annotateMaterial', 'workspaceRead', 'caseAgent'])
    expect(requests[0][flag]).toBeUndefined();
  const input = chat.getByLabel('继续追问');
  await input.fill('先看第二批次');
  await page.setViewportSize({ width: 405, height: 820 });
  await expect
    .poll(() => plan.evaluate((el) => el.scrollWidth - el.clientWidth))
    .toBeLessThanOrEqual(1);
  await plan.getByRole('checkbox', { name: /列出付款依据/ }).uncheck();
  await plan.getByRole('button', { name: '填入输入框 · 2 项' }).click();
  await expect(input).toHaveValue(
    /^先看第二批次[\s\S]+1\. 核对签收单上的日期和签字\n2\. 起草争议摘要/,
  );
  await expect(input).not.toHaveValue(/列出付款依据|添加批注|微信/);
  expect(await calls()).toHaveLength(1);
  await page.evaluate(() =>
    Reflect.set(window, 'workPlan', {
      items: [
        { text: '已核对签收单上的日期和签字', state: 'completed' },
        { text: '起草争议摘要', state: 'blocked' },
      ],
    }),
  );
  await input.fill('仅核对日期和签字');
  await send.click();
  await expect(plan).toHaveCount(2);
  const next = (await calls())[1];
  expect(next.planOnly).toBeUndefined();
  expect(next.conversationId).toEqual('fixture-main');
  await plan.last().locator('summary').click();
  await expect(plan.last()).toContainText('待补充');
  await expect(plan.last().getByRole('checkbox')).toHaveCount(1);
});

for (const [theme, width, height] of [
  ['light', 1280, 720],
  ['dark', 390, 844],
] as const) {
  test('切换工作模式保留草稿，批量入库后可从原轮打开 · ' + theme, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto('/tests/ui/fixtures/research.html');
    await page.evaluate((v) => {
      document.documentElement.dataset.theme = v;
      Reflect.set(window, 'localCollection', {
        action: 'collect',
        inventory: false,
        location: 'D:\\项目\\' + '很长的工作目录'.repeat(12),
        session: 'selection',
      });
      Reflect.set(
        window,
        'mainFixtureAnswer',
        '查到 4 份候选文件，合并 1 份重复内容。其中 2 份有复用线索。',
      );
    }, theme);
    await page.getByRole('button', { name: '案件助手', exact: true }).click();
    const chat = page.getByRole('region', { name: '智合普通对话' });
    await chat.getByRole('button', { name: '打开智合官方登录页' }).click();
    const prompt = chat.getByLabel('普通对话问题');
    const goal = '在 D 盘找可复用的文书，建库后供下次使用。';
    await prompt.fill(goal);
    const mode = chat.getByRole('button', { name: /工作模式 ·/ });
    await mode.click();
    const menu = page.getByRole('group', { name: '工作模式' });
    const fits = async (locator: import('@playwright/test').Locator) => {
      await expect(locator).toBeVisible();
      await expect
        .poll(() =>
          locator.evaluate((el) => {
            const rect = el.getBoundingClientRect();
            return (
              rect.left >= -1 &&
              rect.right <= innerWidth + 1 &&
              rect.top >= -1 &&
              rect.bottom <= innerHeight + 1 &&
              el.scrollWidth <= el.clientWidth + 1
            );
          }),
        )
        .toBe(true);
    };
    await fits(menu);
    const dir = process.env.ANJIAN_NATIVE_VERIFY_DIR;
    if (dir) await page.screenshot({ path: dir + '/mode-' + theme + '.png' });
    await menu.getByRole('button', { name: /^计划/ }).click();
    await expect(mode).toHaveAccessibleName('工作模式 · 计划');
    await mode.click();
    await menu.getByRole('button', { name: /自动查阅/ }).click();
    await expect(prompt).toHaveValue(goal);
    await chat.getByRole('button', { name: '发送给智合' }).click();
    const review = chat.getByRole('button', { name: '核对并入库' });
    await fits(review);
    const first = await page.evaluate(
      () =>
        Reflect.get(window, 'researchCalls').find((x: { name: string }) => x.name === 'model_send')
          .args,
    );
    expect(first.autoLocal).toBe(true);
    expect(first.planOnly).toBeFalsy();
    await review.click();
    const dialog = page.getByRole('dialog', { name: '整理本机资料' });
    await dialog.getByRole('button', { name: '选择当前列表' }).click();
    await fits(dialog);
    await fits(dialog.locator('.ca-resource-stack'));
    if (dir) await page.screenshot({ path: dir + '/collection-' + theme + '.png' });
    await dialog.getByRole('button', { name: /保存到本案库/ }).click();
    await expect(dialog).toContainText('本案资料库共 2 份');
    await dialog.getByRole('button', { name: '关闭', exact: true }).click();
    const receipt = chat.getByRole('button', { name: '打开资料库' });
    await expect(receipt).toContainText('已收录 2 份');
    await receipt.click();
    await expect(page.getByRole('dialog', { name: '资料库' })).toContainText('常用模板.docx');
  });
}
