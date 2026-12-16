import { expect } from '@playwright/test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';

const parent = '整理清单与底本，完成后再汇报R907。';
const question = '照片预览和原件保存有什么区别Y512？';
const answer = '仅查看照片预览不会直接把原件加入资料库。单问答复末行B375。';
const second = '请说明这次主问题的范围C434。';
const held = new Map();
const wait = (name) => new Promise((done) => held.set(name, done));
export function releaseAside() {
  for (const done of held.values()) done();
}
export async function asideReply(last) {
  if (last.endsWith(parent)) {
    await wait('main');
    return '主任务结果已收齐H360。';
  }
  if (!last.includes('这次单独问的是')) return;
  if (last.endsWith(question)) return answer;
  if (last.endsWith(second)) {
    await wait('second');
    return '取消测试';
  }
}
export async function verifyAside({ chat, prompts, invoke }) {
  const page = chat.page();
  const btn = (where, name) => where.getByRole('button', { name, exact: true });
  const modal = (name) => page.getByRole('dialog', { name, exact: true });
  const input = chat.locator('textarea[aria-autocomplete="list"]');
  const replies = chat.locator('.ca-answer');
  const prompt = modal('单独提问'),
    show = modal('单独答复'),
    board = modal('任务与分支');
  const latest = () => prompts.at(-1).at(-1).content;
  try {
    if (await replies.count()) {
      const reset = btn(chat, '开始新话题');
      await ((await reset.count()) ? reset : btn(chat, '新会话')).click();
      await expect(replies).toHaveCount(0);
    }
    const before = prompts.length;
    await input.fill(parent);
    await btn(chat, '发送给自定义模型服务').click();
    await expect.poll(() => held.has('main')).toBe(true);
    await input.fill(question);
    await btn(chat, '单独问').click();
    const share = prompt.getByLabel('附上当前主问题的文字');
    await expect(share).not.toBeChecked();
    await btn(prompt, '返回输入框').click();
    await expect(input).toHaveValue(question);
    assert.equal(prompts.length, before + 1);
    await btn(chat, '单独问').click();
    await btn(prompt, '单独发送').click();
    await expect(input).toHaveValue('');
    await input.fill('下一条尚未发送的文字L715');
    await btn(chat, '查看单独答复').click({ timeout: 16000 });
    await expect(show).toContainText(answer);
    assert.equal(prompts.length, before + 2);
    assert(latest().endsWith(question));
    assert(!JSON.stringify(prompts.at(-1)).includes('R907'));
    if (process.env.ANJIAN_VERIFY_SCREENSHOTS === '1')
      await page.screenshot({ path: resolve('.local/agent-aside-win.png') });
    await btn(show, '加入草稿').click();
    await expect(input).toHaveValue(/L715[\s\S]*B375/);
    assert.equal(prompts.length, before + 2);
    await input.fill(second);
    await btn(chat, '单独问').click();
    await share.check();
    await expect(prompt).toContainText(parent);
    await btn(prompt, '单独发送').click();
    await expect.poll(() => held.has('second')).toBe(true);
    assert(latest().includes(parent) && !latest().includes('Y512') && !latest().includes('B375'));
    await chat.getByRole('button', { name: /单独提问中/ }).click();
    const step = board.locator('article').filter({ hasText: second });
    await btn(step, '停止此步').click();
    await expect(step).toContainText('已停止', { timeout: 15000 });
    await btn(board, '关闭').click();
    held.get('second')();
    await input.fill('停掉单问后主草稿仍在Z213');
    await expect(replies).toHaveCount(0);
    held.get('main')();
    await expect(replies.last()).toContainText('主任务结果已收齐H360', { timeout: 12000 });
    await expect(input).toHaveValue('停掉单问后主草稿仍在Z213');
    assert.equal(prompts.length, before + 3);
    const sessions = await invoke('model_history_list');
    const side = sessions.find((s) => s.title.includes('Y512') || s.title.includes('单独提问'));
    assert(side);
    const rows = await invoke('model_history_open', { id: side.id });
    assert(rows.some((row) => row.answer === answer));
    console.log(
      'PASS: simultaneous aside, optional exact parent question, non-destructive draft insert, separate cancel, one original request and independent history.',
    );
  } catch (e) {
    console.error(
      (
        await page
          .locator('dialog[open]')
          .last()
          .innerText({ timeout: 400 })
          .catch(() => chat.innerText())
      ).slice(-1100),
    );
    throw e;
  } finally {
    releaseAside();
  }
}
