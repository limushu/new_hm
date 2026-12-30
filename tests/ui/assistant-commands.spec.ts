import { expect, test } from '@playwright/test';
import { composer, agentQueries, project } from './fixtures/assistant';

test.describe('触控核对用量', () => {
  test.use({ hasTouch: true, viewport: { width: 320, height: 730 } });
  test('用量区分本轮和累计、失败和重试，只读统计不另发问题', async ({ page }) => {
    await page.goto('/tests/ui/fixtures/research.html?agent&embedded&newUser');
    const input = composer(page);
    await input.fill('核对第一份文书');
    await page.getByRole('button', { name: '发送', exact: true }).tap();
    await expect(page.locator('.dsh-answer')).toBeVisible();
    const turn = {
      calls: 2,
      childCalls: 1,
      tools: 3,
      failures: 1,
      retries: 2,
      uncachedInputTokens: 25,
      cacheReadTokens: 75,
      cacheWriteTokens: 0,
      outputTokens: 32,
      reasoningTokens: 3,
      reasoningCalls: 1,
    };
    const session = {
      ...turn,
      calls: 4,
      failures: 2,
      retries: 3,
      tools: 5,
      uncachedInputTokens: 75,
      outputTokens: 50,
    };
    await project(page, {
      type: 'usage',
      usage: {
        turn,
        session,
        context: { pressureTokens: 145, projectedTokens: 155 },
        partial: true,
      },
    });
    await input.fill('下一份草稿');
    await page.getByTitle('本次提问含子任务，点击查看明细').tap();
    const details = page.getByRole('dialog', { name: '模型用量' });
    for (const [label, current, all] of [
      ['工具调用 / 失败', '3 / 1', '5 / 2'],
      ['重试事件', '2', '3'],
      ['缓存命中率', '75.00%', '50.00%'],
      ['合计 Token', '132', '200'],
    ]) {
      const row = details.getByRole('row').filter({ hasText: label });
      await expect(row.getByRole('cell')).toHaveText([current, all]);
    }
    await expect(details).toContainText('部分用量记录无法读取');
    await expect(details).toContainText('套餐扣额以服务商记录为准');
    await page.keyboard.press('Escape');
    await page.getByTitle('查看当前主会话的上下文').tap();
    const context = page.getByRole('dialog', { name: '主会话上下文' });
    await expect(context).toContainText('当前预计占用 155');
    await expect(context).toContainText('上次请求占用 145');
    await page.keyboard.press('Escape');
    await expect(input).toHaveValue('下一份草稿');
    expect(await agentQueries(page)).toHaveLength(1);
  });
});

for (const width of [320, 1366]) {
  test('本机用量指令保留后续文字，输入法确认、查看和取消均不发送 · ' + width, async ({ page }) => {
    await page.setViewportSize({ width, height: 760 });
    await page.goto('/tests/ui/fixtures/research.html?agent&embedded&newUser');
    const input = composer(page);
    for (const [command, title] of [
      ['usage', '模型用量'],
      ['context', '主会话上下文'],
    ]) {
      await input.fill('/' + command + ' 未提交的核对意见');
      const dialog = page.getByRole('dialog', { name: title });
      await input.dispatchEvent('keydown', { key: 'Enter', isComposing: true, keyCode: 229 });
      await expect(dialog).toHaveCount(0);
      await expect(input).toHaveValue('/' + command + ' 未提交的核对意见');
      await input.press('Enter');
      await expect(dialog).toBeVisible();
      await expect(dialog).toBeInViewport();
      await page.keyboard.press('Escape');
      await expect(input).toHaveValue('未提交的核对意见');
    }
    await input.fill('/sam');
    await expect(page.getByRole('option').filter({ hasText: 'sample-only' })).toBeVisible();
    await input.press('Escape');
    await expect(input).toHaveValue('/sam');
    expect(await agentQueries(page)).toEqual([]);
  });

  test('技能只加入名称，输入草稿和本案引用不向技能目录发送 · ' + width, async ({ page }) => {
    await page.setViewportSize({ width, height: 780 });
    await page.goto('/tests/ui/fixtures/research.html?agent&embedded&newUser');
    const input = composer(page);
    await input.fill('@验收');
    await page.getByRole('option').filter({ hasText: '验收条件.docx' }).click();
    await input.fill('核对 /sam');
    const skill = page.getByRole('option').filter({ hasText: 'sample-only' });
    await expect(skill).toContainText('虚构报告核查');
    await expect(skill).not.toContainText('技能正文不应出现在菜单');
    await skill.click();
    await expect(input).toHaveValue('核对 /sample-only ');
    await expect(page.getByTitle('预览 验收条件.docx')).toBeVisible();
    expect(await agentQueries(page)).toEqual([]);
    await input.press('Enter');
    await expect(page.locator('.dsh-answer')).toContainText('测试答复');
    const queries = await agentQueries(page);
    expect(queries).toMatchObject([{ text: '核对 /sample-only', attachments: [{ id: 'file-a' }] }]);
    expect(JSON.stringify(queries)).not.toContain('技能正文不应出现在菜单');
  });
}

for (const [command, label] of [
  ['compact', '压缩'],
  ['plan', '计划'],
]) {
  test('菜单指令交给当前会话且不发送未提交的草稿和文件 · ' + command, async ({ page }) => {
    await page.goto('/tests/ui/fixtures/research.html?agent&embedded&newUser');
    const input = composer(page);
    await input.fill('@验收');
    await page.getByRole('option').filter({ hasText: '验收条件.docx' }).click();
    await input.fill('未发送的问题');
    await page.getByRole('button', { name: '会话工具' }).click();
    await page.getByRole('option').filter({ hasText: label }).first().click();
    await expect
      .poll(() => agentQueries(page))
      .toMatchObject([{ text: '/' + command, attachments: [], paths: [] }]);
    await expect(input).toBeEditable();
    await expect(input).toHaveValue('未发送的问题');
    await expect(page.getByTitle('预览 验收条件.docx')).toBeVisible();
    await input.press('Enter');
    await expect
      .poll(() => agentQueries(page))
      .toMatchObject([
        { text: '/' + command, attachments: [] },
        { text: '未发送的问题', attachments: [{ id: 'file-a' }] },
      ]);
  });
}
