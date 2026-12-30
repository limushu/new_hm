import { expect, test } from '@playwright/test';
import { agentQueries, openFixture, project, readAnswers } from './fixtures/assistant';

for (const allow of [false, true]) {
  test(
    '查阅本案只回应当前申请，不向模型重发问题 · ' + (allow ? '允许一次' : '拒绝'),
    async ({ page }) => {
      const input = await openFixture(page);
      await input.fill('还没发出的补充要求');
      const title = '提供案件索引给当前模型？（1 项）';
      const provide = {
        type: 'ask',
        kind: 'provide',
        detail: { title, text: '仅供核对的隔离样案' },
      };
      await project(page, { ...provide, id: 'obsolete', call: 'read-1' });
      await project(page, { ...provide, id: 'current', call: 'read-2' });
      await project(page, { type: 'cancel', id: 'read-1' });
      const panel = page.getByRole('group', { name: title });
      await expect(panel).toContainText('仅向');
      await expect(panel).toContainText('本次请求');
      await expect(panel.getByText('仅供核对的隔离样案')).toBeHidden();
      await panel.getByText('查看内容').click();
      await expect(panel.getByText('仅供核对的隔离样案')).toBeVisible();
      expect(await readAnswers(page)).toEqual([]);
      await panel.getByRole('button', { name: allow ? '同意提供' : '不提供' }).click();
      await expect(input).toHaveValue('还没发出的补充要求');
      expect(await readAnswers(page)).toEqual([
        { type: 'answer', id: 'current', value: { allow } },
      ]);
      expect(await agentQueries(page)).toHaveLength(1);
    },
  );
}

for (const width of [320, 1366]) {
  test(
    '按材料名筛选，不可用项不能选，申请失败后可改选并只回传编号 · ' + width,
    async ({ page }) => {
      await page.setViewportSize({ width, height: 780 });
      const input = await openFixture(page);
      const title = '选择「隔离样案」的材料';
      await project(page, {
        type: 'ask',
        kind: 'material',
        id: 'choice',
        detail: {
          title,
          rows: [
            { key: 'unavailable', name: '附件/失效合同.doc', available: false },
            { key: 'a', name: '甲/合同.docx' },
            { key: 'b', name: '乙/签收单.pdf' },
          ],
        },
      });
      const panel = page.getByRole('group', { name: title });
      const search = panel.getByRole('searchbox', { name: '搜索本案材料' });
      const accept = panel.getByRole('button', { name: '使用文件副本并继续' });
      await expect(accept).toBeDisabled();
      await search.fill('合同');
      await expect(panel.getByRole('radio')).toHaveCount(2);
      await expect(panel.getByRole('radio', { name: /失效/ })).toBeDisabled();
      await panel.getByRole('radio', { name: /合同.docx/ }).check();
      await page.evaluate(() => Reflect.set(window, 'failAnswerOnce', true));
      await accept.click();
      await expect(panel.getByRole('alert')).toContainText('回答未送达');
      await expect(panel.getByRole('radio', { name: /合同.docx/ })).toBeChecked();
      await search.fill('签收');
      await panel.getByRole('radio', { name: /签收单/ }).check();
      await accept.click();
      await expect(input).toBeVisible();
      expect(await readAnswers(page)).toEqual([
        { type: 'answer', id: 'choice', value: { allow: true, key: 'a' } },
        { type: 'answer', id: 'choice', value: { allow: true, key: 'b' } },
      ]);
      expect(await agentQueries(page)).toHaveLength(1);
    },
  );

  test('跨案复制和本案归档分别确认，批准后须有归档回执才可查看 · ' + width, async ({ page }) => {
    await page.setViewportSize({ width, height: 780 });
    const input = await openFixture(page);
    await input.fill('后续问题');
    await project(page, {
      type: 'ask',
      kind: 'filing',
      id: 'other',
      detail: {
        title: '将 2 份文件复制到「另一个样案」？',
        text: '合同.docx、收据.pdf',
        action: '确认复制',
        note: '仅复制清单中的文件，保留子目录和原件。当前对话的关联案件保持不变。',
      },
    });
    const other = page.getByRole('group', { name: /另一个样案/ });
    await expect(other).toContainText('保留子目录和原件');
    await expect(other.getByRole('button', { name: '确认复制' })).toBeEnabled();
    await other.getByRole('button', { name: '取消', exact: true }).click();
    await expect(input).toHaveValue('后续问题');
    await project(page, {
      type: 'ask',
      kind: 'archive',
      id: 'here',
      detail: {
        title: '将《样案报告.docx》归入「青榆供货案（演示）」的材料？',
        text: '会话工作区 / 样案报告.docx',
        note: '保存一份副本，保留会话原文件，不覆盖已有材料。',
      },
    });
    const here = page.getByRole('group', { name: /样案报告.docx/ });
    await expect(here).toContainText('不覆盖已有材料');
    await here.getByRole('button', { name: '归入本案材料' }).click();
    await expect(input).toHaveValue('后续问题');
    expect(await readAnswers(page)).toEqual([
      { type: 'answer', id: 'other', value: { allow: false } },
      { type: 'answer', id: 'here', value: { allow: true } },
    ]);
    await expect(page.locator('.dsh-receipt')).toHaveCount(0);
    await project(page, {
      type: 'entry',
      kind: 'receipt',
      material: 'file-a',
      time: Date.now(),
      text: '已归入本案材料',
      file: { name: '样案报告.docx', path: '样案报告.docx', size: 2400, sha256: 'b'.repeat(64) },
    });
    const receipt = page.locator('.dsh-receipt');
    await expect(receipt).toContainText('青榆供货案');
    await expect(receipt.getByRole('button', { name: '查看归档件' })).toBeVisible();
    expect(await agentQueries(page)).toHaveLength(1);
  });
}

test('刷新 IM 投递目标会清空原选择，取消不投递也不发送新消息', async ({ page }) => {
  const input = await openFixture(page);
  const delivery = {
    type: 'ask',
    kind: 'delivery',
    detail: {
      title: '通过 IM 机器人发送消息',
      text: '隔离样例',
      rows: [{ key: 'old', name: '旧目标' }],
    },
  };
  await project(page, { ...delivery, id: 'initial' });
  const confirm = page.getByRole('button', { name: '确认发送', exact: true });
  await page.getByRole('radio', { name: '旧目标' }).check();
  await expect(confirm).toBeEnabled();
  await page.getByRole('button', { name: '刷新收件人' }).click();
  await expect(input).toBeVisible();
  await project(page, {
    ...delivery,
    id: 'refreshed',
    detail: { ...delivery.detail, rows: [{ key: 'next', name: '新目标' }] },
  });
  await expect(page.getByRole('radio', { name: '旧目标' })).toHaveCount(0);
  await expect(confirm).toBeDisabled();
  await page.getByRole('radio', { name: '新目标' }).check();
  await page.getByRole('button', { name: '取消', exact: true }).click();
  await expect(input).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  expect(await readAnswers(page)).toEqual([
    { type: 'answer', id: 'initial', value: { allow: true, refresh: true } },
    { type: 'answer', id: 'refreshed', value: { allow: false } },
  ]);
  expect(await agentQueries(page)).toHaveLength(1);
});
