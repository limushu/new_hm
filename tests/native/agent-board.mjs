import { expect } from '@playwright/test';
import assert from 'node:assert/strict';
import { verifyCompanion } from './agent-companion.mjs';

const checkpoint = '整理三份送货单X782';
const later = '另一个话题Z552';
const rootAnswer = '送货单合计18万元，其中3万元标记为另案。';
const release = {};
const wait = (key) =>
  new Promise((resolve) => {
    release[key] = resolve;
  });
export function releaseBoard() {
  for (const f of Object.values(release)) f();
}
export async function workReply(last) {
  if (last.endsWith('请拟分工，核查差旅报销K832'))
    return JSON.stringify({
      tool: 'extension',
      name: 'work.plan',
      input: {
        name: '差旅核对K832',
        members: [{ name: '经办', role: '核对出差记录' }],
        steps: [{ task: '核对起止地点与票面日期K832', member: 0, after: [], hold: false }],
      },
    });
  if (last.endsWith('只看刚才查出处的答复L327'))
    return JSON.stringify({ tool: 'extension', name: 'work.results', input: {} });
  if (last.includes('L327') && last.includes('C589')) return '原分支提到第二页，需要调取原件L561';
  if (last.endsWith(checkpoint)) return rootAnswer;
  if (last.endsWith(later)) return '已单独记录Z552';
  if (last.endsWith('前台提问N516')) return '仍可对话N516';
  if (!last.includes('Q817') || !last.includes('用户补充：')) return;
  if (last.includes('任务：算本案Q817')) {
    await wait('amount');
    return '归本案十五万元，不是已还三万元A417。';
  }
  if (last.includes('任务：查出处Q817')) {
    await wait('source');
    return '原单第二页C589。';
  }
  if (last.includes('任务：整理Q817')) return '合计十五万元，第二页待核D672。';
  if (last.includes('任务：不办Q817')) {
    await wait('hold');
    return '已退出E761';
  }
}
export async function verifyWorkBoard({ chat, invoke, prompts }) {
  const btn = (where, name) => where.getByRole('button', { name, exact: true });
  const input = chat.locator('textarea[aria-autocomplete="list"]');
  const dialog = chat.page().getByRole('dialog', { name: '任务与分支', exact: true });
  const reply = chat.locator('.ca-answer');
  const send = async (text, n) => {
    await input.fill(text);
    await btn(chat, '发送给自定义模型服务').click();
    await expect(reply).toHaveCount(n, { timeout: 15000 });
  };
  if (await reply.count()) {
    const reset = btn(chat, '开始新话题');
    await ((await reset.count()) ? reset : btn(chat, '新会话')).click();
    await expect(reply).toHaveCount(0);
  }
  await send(checkpoint, 1);
  await send(later, 2);
  await expect(reply.last()).toContainText('已单独记录');
  await input.fill('主会话有草稿M835');
  await reply.first().click({ button: 'right' });
  await chat.getByRole('menuitem', { name: '从这里分支' }).click();
  await btn(dialog, '并行核对示例').click();
  await expect(dialog.getByLabel('从哪一轮继续').locator('option:checked')).toContainText(
    checkpoint,
  );
  await dialog.getByLabel('工作名称').fill('核对两处资料Q817');
  const steps = ['算本案Q817', '查出处Q817', '整理Q817'];
  for (const [i, s] of steps.entries()) await dialog.getByLabel('任务要求 ' + (i + 1)).fill(s);
  await btn(dialog, '添加步骤').click();
  await dialog.getByLabel('任务要求 4').fill('不办Q817');
  await dialog.locator('.wb-stage').last().getByLabel('由我放行').check();
  await btn(dialog, '保存流程').click();
  await expect(dialog).toContainText('已保存在本机');
  await btn(dialog, '核对发送范围').click();
  await expect(dialog.locator('pre')).toContainText(rootAnswer);
  await expect(dialog.locator('pre')).not.toContainText(later);
  await btn(dialog, '确认启动 4 步').click();
  const started = () => Object.keys(release);
  await expect.poll(started, { timeout: 15000 }).toHaveLength(2);
  const step = (i) => dialog.locator('.wb-run li').nth(i - 1);
  await expect(step(3)).toContainText('等前序结果');
  await step(4).locator('summary').click();
  await step(4).getByLabel('改派给').selectOption('1');
  await expect(step(4).locator('strong')).toContainText('独立复核');
  await step(4).getByLabel('给本步的留言').fill('变更说明Y417');
  await btn(step(4), '加入本步').click();
  await expect(step(4).locator('p')).toContainText('变更说明Y417');
  await btn(dialog, '关闭').click();
  await expect(input).toHaveValue('主会话有草稿M835');
  await send('前台提问N516', 3);
  await expect(reply.last()).toContainText('仍可对话N516');
  release.source();
  await chat.locator('.wb-pulse button').last().click();
  await expect(step(2)).toContainText('C589', { timeout: 12000 });
  await expect(step(3)).toContainText('等前序结果');
  await btn(step(4), '放行').click();
  await expect.poll(started, { timeout: 12000 }).toHaveLength(3);
  await expect(step(4)).toContainText('运行中');
  await btn(step(4), '停止此步').click();
  await expect(step(4)).toContainText('已停止', { timeout: 15000 });
  release.hold();
  release.amount();
  await expect(step(3)).toContainText('D672', { timeout: 20000 });
  await expect(step(1)).toContainText('A417');
  const taken = prompts
    .map((p) => p.at(-1).content)
    .filter((s) => s.includes('Q817') && s.includes('用户补充：'));
  assert.equal(taken.length, 4);
  for (const text of taken)
    assert(
      text.includes(rootAnswer) &&
        !text.includes('Z552') &&
        !text.includes('M835') &&
        !text.includes('N516'),
    );
  const final = taken.find((v) => v.includes('任务：整理Q817'));
  assert(final.includes('A417') && final.includes('C589') && !final.includes('Y417'));
  assert(taken.find((v) => v.includes('任务：不办Q817')).includes('Y417'));
  await btn(step(3), '打开分支').click();
  await expect(reply).toHaveCount(1);
  await expect(reply.first()).toContainText('D672');
  await btn(chat, '返回主会话').click();
  await expect(reply).toHaveCount(3);
  await chat.locator('.wb-pulse button').last().click();
  await btn(dialog, '团队与流程').click();
  await btn(dialog, '使用或编辑').click();
  await expect(dialog.getByLabel('任务要求 4')).toHaveValue('不办Q817');
  await btn(dialog, '关闭').click();
  await input.fill('只看刚才查出处的答复L327');
  await btn(chat, '发送给自定义模型服务').click();
  await btn(chat, '允许并预览').click();
  const items = chat.locator('.ca-turn-choice .ca-share-row');
  await expect(items).toHaveCount(3);
  await items.filter({ hasText: 'C589' }).locator('input').check();
  await btn(chat, '发送 1 项摘录').click();
  await expect(reply.last()).toContainText('L561');
  const viewed = prompts.at(-1).at(-1).content;
  assert(viewed.includes('C589') && !viewed.includes('A417') && !viewed.includes('D672'));
  const beforePlan = prompts.length;
  await send('请拟分工，核查差旅报销K832', 5);
  await btn(chat, '核对分工 · 1 人 · 1 步').click();
  await expect(dialog.getByLabel('任务要求 1')).toHaveValue('核对起止地点与票面日期K832');
  await btn(dialog, '核对发送范围').click();
  await expect(btn(dialog, '确认启动 1 步')).toBeEnabled();
  await btn(dialog, '关闭').click();
  assert.equal(prompts.length, beforePlan + 1);
  console.log(
    'PASS: selected one of three branch excerpts, drafted unrelated editable travel flow, no worker without confirmation.',
  );
  const histories = await invoke('model_history_list');
  await verifyCompanion({ chat, dialog, prompts });
  assert(histories.filter((s) => s.title.includes('Q817')).length >= 3);
  console.log(
    'PASS: Windows parallel runs, exact fork, live parent, hold, reassign, note, cancel one, join two receipts, reopen branch and saved flow.',
  );
}
