import { expect, test } from '@playwright/test';
import { mkdirSync } from 'node:fs';
const shots = 'docs/design/current';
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
  await chat.getByRole('button', { name: '断开本机连接' }).click();
  await expect(badge).toHaveAttribute('title', '未连接');
  await page.evaluate(() => {
    document.documentElement.dataset.theme = 'dark';
  });
  await expect(dot).toHaveCSS('background-color', neutral);
});
test('本案文件摘录可在发送前编辑，其他案件及回收站文件不出现', async ({ page }) => {
  await page.goto('/tests/ui/fixtures/research.html', { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: '案件助手', exact: true }).click();
  const chat = page.getByRole('region', { name: '智合普通对话' });
  await chat.getByRole('button', { name: '打开智合官方登录页' }).click();
  await chat.getByRole('button', { name: '引用本案信息' }).click();
  await chat.getByText('引用本案文件', { exact: false }).click();
  await chat.getByRole('checkbox', { name: '验收条件.docx' }).check();
  await expect(chat.getByText('不要发送.pdf')).toHaveCount(0);
  await expect(chat.getByText('已删除材料.txt')).toHaveCount(0);
  const preview = chat.getByLabel('验收条件.docx发送预览');
  await expect(preview).toHaveValue('虚构材料摘录');
  await preview.fill('只发送核对过的条款');
  await chat.getByRole('button', { name: '收起引用预览' }).click();
  await chat.getByLabel('普通对话问题').fill('请核对');
  await chat.getByRole('button', { name: '发送给智合' }).click();
  await expect(chat.locator('.ca-answer')).toHaveText('收到');
  const calls = await page.evaluate(() => Reflect.get(window, 'researchCalls'));
  const input = calls.find((entry: { name: string }) => entry.name === 'model_send').args.input;
  expect(input.question).toContain('只发送核对过的条款');
  expect(input.question).toContain('验收条件.docx');
  expect(input.question).not.toContain('虚构材料摘录');
  expect(input.files).toEqual([]);
});
test('网页完成登录后清除上一条连接错误', async ({ page }) => {
  await page.goto('/tests/ui/fixtures/research.html', { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: '案件助手', exact: true }).click();
  const chat = page.getByRole('region', { name: '智合普通对话' });
  await page.evaluate(() => Reflect.set(window, 'connectWindowTransition', true));
  await chat.getByRole('button', { name: '打开智合官方登录页' }).click();
  const banner = chat.getByText(/无法连接智合窗口/);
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
  await chat.getByRole('checkbox', { name: '案件概况' }).check();
  await chat.getByLabel('案件概况发送预览').fill('虚构的购销合同尚缺签收单');
  await chat.getByRole('button', { name: '收起引用预览' }).click();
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
    name: 'save_work_task',
    args: {
      input: { task: { title: '核对签收单并联系经办人', caseId: 'case-fixture', dueDate: null } },
    },
  });
  expect(calls[3]).toMatchObject({
    name: 'save_work_record',
    args: { input: { caseId: 'case-fixture', body: '经办人核对后的记录' } },
  });
  await page.getByRole('button', { name: '关闭', exact: true }).click();
  await page.getByRole('button', { name: '案件助手', exact: true }).click();
  await expect(chat.locator('.ca-answer')).toContainText('核对签收单原件');
});
test('助手在桌面、手机和深浅主题保持输入框可见', async ({ page }) => {
  await page.goto('/tests/ui/fixtures/research.html', { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: '案件助手', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '案件助手' }),
    chat = dialog.getByRole('region', { name: '智合普通对话' });
  await chat.getByRole('button', { name: '打开智合官方登录页' }).click();
  for (const [w, h, theme] of [
    [1080, 800, 'light'],
    [390, 844, 'dark'],
    [320, 640, 'light'],
  ] as const) {
    await page.setViewportSize({ width: w, height: h });
    await page.evaluate((theme) => {
      document.documentElement.dataset.theme = theme;
    }, theme);
    const box = await chat.getByRole('button', { name: '发送给智合' }).boundingBox();
    const suggestion = await chat.getByRole('button', { name: /梳理案件争点/ }).boundingBox();
    const composer = await chat.locator('.ca-composer').boundingBox();
    expect(suggestion).not.toBeNull();
    expect(composer).not.toBeNull();
    expect(suggestion!.y + suggestion!.height).toBeLessThanOrEqual(composer!.y);
    expect(box).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(w);
    expect(box!.y + box!.height).toBeLessThanOrEqual(h);
    expect(await chat.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    if (process.env.CASE_ASSISTANT_PREVIEWS && w !== 320) {
      await page.evaluate(() => {
        const el = document.querySelector('.ca-identity>div>span');
        if (el) el.textContent = '示例 · 借款合同纠纷';
      });
      mkdirSync(shots, { recursive: true });
      await dialog.screenshot({
        path: shots + '/case-assistant-' + (w === 390 ? 'mobile' : 'desktop') + '.png',
      });
    }
  }
});
