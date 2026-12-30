import { samplePdf } from './fixtures/samplePdf';
import { readFileSync } from 'node:fs';
import { test, expect, type Page } from '@playwright/test';
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
async function pair(pc: Page, phone: Page, scan = false) {
  await phone.setViewportSize({ width: 375, height: 720 });
  await Promise.all([
    pc.goto('/tests/ui/fixtures/remote.html'),
    phone.goto('/tests/ui/fixtures/remote.html?phone'),
  ]);
  await button(pc, '生成配对码').click();
  if (scan) {
    const buffer = await pc.locator('.remote-qr svg').screenshot();
    await phone
      .locator('.remote-scan input')
      .setInputFiles({ name: 'pairing.png', mimeType: 'image/png', buffer });
  } else {
    await pc.getByText('改用文字配对码').click();
    const code = await pc.getByLabel('电脑配对码').inputValue();
    await phone.getByText('输入文字配对码').click();
    await phone.getByLabel('配对码', { exact: true }).fill(code);
    await button(phone, '请求连接').click();
  }
  await expect(pc.locator('.remote-code')).toBeVisible();
  await expect(phone.locator('.remote-code')).toHaveText(
    (await pc.locator('.remote-code').textContent())!,
  );
  await button(pc, '数字一致，允许连接').click();
  await expect(phone.getByText('桌面上的会话')).toBeVisible();
}
test('远程工作区 · 同一会话、断线恢复、附件、授权和归档回执', async ({ page, context }, info) => {
  test.setTimeout(60000);
  const phone = await context.newPage();
  await pair(page, phone);
  await expect(page.getByText('已连接', { exact: true })).toBeVisible();
  await phone.screenshot({ path: info.outputPath('list.png') });
  await phone.getByText('桌面上的会话').click();
  await expect(phone.getByText('已有答复')).toBeVisible();
  await phone.getByLabel('上传附件').setInputFiles({
    name: '副本.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('随机'.repeat(75000) + '测试最后六字'),
  });
  await phone.getByLabel('远程消息').fill('手机继续');
  await button(phone, '发送消息').click();
  await expect(phone.locator('.remote-decision')).toBeVisible();
  await phone.screenshot({ path: info.outputPath('approval.png') });
  await phone.reload();
  await phone.getByText('桌面上的会话').click();
  await phone.locator('.remote-decision .dsh-primary').click();
  await expect(phone.getByText('批准成功')).toBeVisible();
  await phone.getByText('成品.txt').first().click();
  await expect(phone.locator('.remote-document pre')).toContainText('最后一段');
  await button(phone, '归入本案材料').click();
  await button(phone, '确认归档').click();
  await expect(phone.getByText(/已归入「隔离样案」/)).toBeVisible();
  await button(phone, '关闭文件').click();
  await phone.screenshot({ path: info.outputPath('reply.png') });
  expect(await page.evaluate(() => Reflect.get(window, 'writes'))).toEqual([
    'attachment:测试最后六字',
    'query:手机继续 C:/tmp/phone.txt',
    'decision:true',
    'archive:sample-case/original',
  ]);
  for (const p of [phone, page])
    expect(
      await p.evaluate(() =>
        Reflect.get(window, 'packets').every(
          (s: string) =>
            s.split('.').length === 5 && !/手机继续|成品|初次提问|sample-case|personal/.test(s),
        ),
      ),
    ).toBe(true);
  await button(page, '解除配对').click();
  await button(page, '确认解除配对').click();
  await expect(phone.getByText('电脑已解除配对')).toBeVisible();
  await expect(phone.getByText('已有答复')).toHaveCount(0);
});
test('远程工作区 · 新建、停止、换账号拒绝读取', async ({ page, context }) => {
  const phone = await context.newPage();
  await pair(page, phone);
  await button(phone, '新建会话 · 隔离样案').click();
  await phone.getByLabel('远程消息').fill('新增会话');
  await button(phone, '发送消息').click();
  await button(phone, '停止任务').click();
  await expect(button(phone, '停止任务')).toHaveCount(0);
  await page.evaluate(() => Reflect.get(window, 'changeOwner')());
  await button(phone, '刷新消息').click();
  await expect(phone.getByRole('alert')).toContainText('已撤销');
});

test('远程工作区 · 扫码后切换模型不创建对话，变更文件必须重新预览', async ({ page, context }) => {
  test.setTimeout(45000);
  const phone = await context.newPage();
  await pair(page, phone, true);
  await phone.getByText('桌面上的会话').click();
  await expect(phone.getByText('已有答复')).toBeVisible();
  await phone.locator('.remote-model').click();
  await phone.getByLabel('选择模型').selectOption('alternate');
  expect(await page.evaluate(() => Reflect.get(window, 'getCount')())).toBe(0);
  await phone.getByLabel('远程消息').fill('保留记录');
  await button(phone, '发送消息').click();
  await phone.locator('.remote-decision .dsh-primary').click();
  await expect(phone.getByText('初次提问')).toBeVisible();
  await phone.getByText('成品.txt').first().click();
  await button(phone, '归入本案材料').click();
  await page.evaluate(() => Reflect.get(window, 'replace')());
  await button(phone, '确认归档').click();
  await expect(phone.getByRole('alert')).toContainText('文件已变化');
  expect(await page.evaluate(() => Reflect.get(window, 'writes'))).toEqual([
    'query:保留记录 ',
    'decision:true',
  ]);
});

test('远程工作区 · 手机按原件显示 Word 和 PDF', async ({ page, context }, info) => {
  test.setTimeout(60000);
  const phone = await context.newPage();
  await pair(page, phone);
  const pdf = samplePdf();
  const doc = readFileSync('tests/native/fixtures/sample-report.docx');
  await page.evaluate(
    ([word, pdf]) => {
      const add = Reflect.get(window, 'provide');
      add('样案.docx', word);
      add('文档.pdf', pdf);
    },
    [doc.toString('base64url'), pdf.toString('base64url')],
  );
  await phone.getByText('桌面上的会话').click();
  await phone.getByText('样案.docx').first().click();
  await expect(phone.locator('.word-viewport')).toBeVisible({ timeout: 16000 });
  await expect
    .poll(() => phone.locator('.word-viewport').evaluate((e) => e.textContent?.length ?? 0), {
      timeout: 14000,
    })
    .toBeGreaterThan(20);
  await phone.screenshot({ path: info.outputPath('mobile-word.png') });
  await button(phone, '放大').click();
  await button(phone, '适合页宽').click();
  await button(phone, '关闭文件').click();
  await phone.getByText('文档.pdf').first().click();
  await expect(phone.locator('.remote-pdf canvas')).toHaveAttribute(
    'height',
    /^[4-9]\d\d|^\d{4}$/,
    { timeout: 10000 },
  );
  await phone.screenshot({ path: info.outputPath('mobile-pdf.png') });
});

test('远程工作区 · 手机选择问询后刷新进度与编辑草稿不丢选项，只答复一次', async ({
  page,
  context,
}) => {
  const phone = await context.newPage();
  await pair(page, phone);
  await phone.getByText('桌面上的会话').click();
  await phone.getByLabel('远程消息').fill('手机问询');
  await button(phone, '发送消息').click();
  const option = phone.getByRole('radio', { name: '按年度' });
  await option.click();
  await expect(option).toBeChecked();
  await phone.getByLabel('远程消息').fill('还未发出的补充');
  const before = await page.evaluate(() => Reflect.get(window, 'packets').length);
  await button(phone, '刷新消息').click();
  await expect
    .poll(() => page.evaluate(() => Reflect.get(window, 'packets').length))
    .toBeGreaterThan(before);
  await expect(option).toBeChecked();
  await button(phone, '提交').click();
  await expect(option).toHaveCount(0);
  await expect(phone.getByLabel('远程消息')).toHaveValue('还未发出的补充');
  expect(await page.evaluate(() => Reflect.get(window, 'writes'))).toEqual([
    'query:手机问询 ',
    'answer:按年度',
  ]);
});
