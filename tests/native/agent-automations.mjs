import assert from 'node:assert/strict';
import { expect } from '@playwright/test';
import { PNG } from 'pngjs';
import jsQR from 'jsqr';

// Optional live acceptance obtains an unbound challenge from the actual native driver.
export async function verifyLivePairing(page, section) {
  const button = section.getByRole('button', { name: '扫码连接微信' });
  await button.click();
  const modal = page.getByRole('dialog', { name: '连接本人的微信' });
  await expect(modal.getByRole('img')).toBeVisible({ timeout: 45000 });
  const qrImage = modal.getByRole('img');
  const bounds = async () => {
    const box = await qrImage.boundingBox();
    return box && { width: box.width, height: box.height };
  };
  await expect.poll(async () => (await bounds())?.width ?? 0).toBeGreaterThanOrEqual(240);
  const size = await bounds();
  assert.ok(Math.abs(size.width - size.height) < 1, JSON.stringify(size));
  const shot = PNG.sync.read(await modal.screenshot());
  const qr = jsQR(new Uint8ClampedArray(shot.data), shot.width, shot.height, {
    inversionAttempts: 'dontInvert',
  });
  assert.ok(qr && new URL(qr.data).hostname.endsWith('.weixin.qq.com'));
  console.log(
    'PASS: native WeChat pairing dialog optically decoded; QR width',
    size.width,
    'CSS px.',
  );
  await modal.getByRole('button', { name: '关闭', exact: true }).last().click();
}
export async function verifyAgentAutomations(page, invoke, caseId) {
  const nav = page.locator('.sidebar nav');
  await nav.getByRole('button', { name: '自动化任务' }).click();
  const view = page.getByRole('region', { name: '自动化任务', exact: true });
  await view.getByRole('button', { name: '新建', exact: true }).click();
  const editor = view.getByRole('complementary', { name: '新建自动化任务' });
  const taskName = '自动核对交付证据';
  await editor.getByLabel('任务名称').fill(taskName);
  await editor.getByLabel('任务内容').fill('自动化验收：核对凭证。');
  async function select(field, value) {
    await editor.getByRole('combobox', { name: field, exact: true }).click();
    await editor
      .getByRole('listbox', { name: field + '选项' })
      .locator('[role="option"][data-value="' + value + '"]')
      .click();
  }
  await select('关联工作区', caseId);
  await select('模型供应商', 'compatible');
  await editor.getByRole('combobox', { name: '具体模型' }).click();
  await editor.getByRole('option', { name: 'fixture-task', exact: true }).click();
  // Use the Windows clock so this exercises the worker without invoking run manually.
  const time = new Date(Date.now() + 20000);
  await select('时区', '+00:00');
  await editor.getByLabel('日期', { exact: true }).fill(time.toISOString().slice(0, 10));
  await editor.getByLabel('时间', { exact: true }).fill(time.toISOString().slice(11, 19));
  await editor.getByRole('button', { name: '创建', exact: true }).click();
  const details = view.getByRole('complementary', { name: '任务详情' });
  await expect(details.getByRole('heading', { name: taskName })).toBeVisible();
  await expect(details.getByRole('button', { name: '打开会话' })).toBeVisible({ timeout: 55000 });
  const rows = await invoke('automation_tasks', { request: { action: 'list' } });
  const saved = rows.find((t) => t.spec.name === taskName);
  assert.equal(saved.spec.model, 'fixture-task');
  assert.equal((await invoke('model_status', { provider: 'compatible' })).model, 'fixture-law');
  assert.equal(saved.state, 'ended');
  const history = () => invoke('automation_tasks', { request: { action: 'runs', id: saved.id } });
  const [first] = await history();
  const snapshots = await Promise.all(
    Array.from({ length: 24 }, (_, i) =>
      i % 2 ? history() : invoke('automation_tasks', { request: { action: 'list' } }),
    ),
  );
  assert.ok(snapshots.every((snapshot) => Array.isArray(snapshot) && snapshot.length > 0));
  assert.equal(first.state, 'complete');
  assert.equal(first.caseId, caseId);
  await details.getByRole('button', { name: '立即运行' }).click();
  await expect
    .poll(async () => (await history()).filter((r) => r.state === 'complete').length)
    .toBe(2);
  assert.equal((await history())[0].session, first.session);
  const turns = await invoke('model_history_open', { id: first.session });
  assert.equal(turns.length, 2);
  for (const turn of turns)
    assert.deepEqual(
      turn.steps.map((s) => s.label),
      ['查阅本案待办'],
    );
  await view.getByRole('button', { name: '已结束', exact: true }).click();
  await view.getByLabel('搜索自动化任务').fill(taskName);
  await expect(view.getByRole('button', { name: new RegExp(taskName) })).toBeVisible();
  await details.getByRole('button', { name: '打开会话' }).first().click();
  const chat = page.getByRole('tabpanel', { name: '案件助手', exact: true });
  await expect(chat.locator('.dsh-answer')).toHaveCount(2);
  await expect(chat.locator('.dsh-answer').last()).toContainText('核对完成');
  await expect(chat.locator('[data-model-seat] button').first()).toContainText('fixture-task');
  console.log(
    'PASS: created through the task drawer, fired on the Windows clock, read pending tasks with the shared tool, resumed the same case conversation and opened both turns.',
  );
  return { task: saved.id, run: (await history())[0].id, session: first.session };
}
