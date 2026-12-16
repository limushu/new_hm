import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect } from '@playwright/test';
import { chooseFolder } from './agent-sources.mjs';

const query = '请用已获准的本机组件列出金额原句L306。';
const text = '流水待核对。暂列18万元。3万属于另案。附件尾注。';
const only = '暂列18万元。\n3万属于另案。';
const answer = '金额线索仍待核对。暂列18万元。3万属于另案。';
export function panelReply(last) {
  if (last.endsWith(query)) {
    return JSON.stringify({
      tool: 'extension',
      name: 'panel.transform',
      input: { id: 'sample.amounts', text },
    });
  }
  if (last.includes(query) && last.includes('处理结果待核对')) {
    const returned = JSON.parse(last.split('\n').at(-1));
    assert(returned.endsWith(only) && !last.includes('附件尾注'));
    return answer;
  }
}
export async function verifyPanels({ chat, id, root, exe, pid, prompts, invoke }) {
  const btn = (where, name) => where.getByRole('button', { name, exact: true });
  const dlg = (name) => chat.page().getByRole('dialog', { name, exact: true });
  const dialog = dlg('本机组件');
  const input = chat.locator('textarea[aria-autocomplete="list"]');
  const api = (action) => invoke('model_panels', { caseId: id, action });
  const mount = async () => {
    await input.fill('/组件');
    await chat.getByRole('option', { name: /本机组件/ }).click();
    await expect(btn(dialog, '导入组件')).toBeVisible();
  };
  const fixture = JSON.parse(readFileSync(resolve('docs/examples/panels/amounts.json'), 'utf8'));
  const checkSource = dialog.getByLabel('我已核对来源和用途');
  const before = prompts.length;
  try {
    const replies = chat.locator('.ca-answer');
    if (await replies.count()) {
      const reset = btn(chat, '开始新话题');
      await ((await reset.count()) ? reset : btn(chat, '新会话')).click();
      await expect(replies).toHaveCount(0);
    }
    await mount();
    await btn(dialog, '提取金额线索').click();
    await expect(btn(dialog, '确认安装')).toBeDisabled();
    await checkSource.check();
    await btn(dialog, '确认安装').click();
    await expect(dialog).toContainText('已停用');
    await btn(dialog, '仅手动启用').click();
    await expect(btn(dialog, '停用')).toBeEnabled();
    await btn(dialog, '关闭').click();
    await input.fill('/提取金额');
    await expect(chat.getByRole('option', { name: /提取金额线索/ })).toBeEnabled();
    await input.press('Tab');
    const run = dlg('提取金额线索');
    await run.getByLabel('处理文字').fill(text);
    await btn(run, '仅在本机运行').click();
    await expect(run.getByRole('listitem')).toHaveText(only.split('\n'));
    await btn(run, '加入草稿').click();
    await expect(input).toHaveValue(only);
    assert.equal(prompts.length, before);
    await btn(chat, '技能库').click();
    await btn(dlg('技能库'), '本机组件').click();
    await btn(dialog, '允许助手申请').click();
    await expect(dialog).toContainText('只有勾选的结果才会发给模型');
    await btn(dialog, '允许此版本').click();
    await expect(btn(dialog, '改为仅手动')).toBeEnabled();
    await btn(dialog, '关闭').click();
    await expect(input).toHaveValue(only);
    await input.fill(query);
    await btn(chat, '发送给自定义模型服务').click();
    const form = chat.locator('.ca-turn-choice');
    await expect(form).toContainText('附件尾注', { timeout: 12000 });
    await btn(form, '允许并预览').click();
    await expect(form).toContainText('3万属于另案');
    await expect(form).not.toContainText('附件尾注');
    assert.equal(prompts.length, before + 1);
    await form.locator('.ca-share-row input').check();
    await btn(form, '发送 1 项摘录').click();
    await expect(replies.last()).toContainText(answer, { timeout: 12000 });
    const { key } = (await api({ type: 'list' })).rows[0];
    const call = { type: 'run', key, place: 'answer', input: text };
    const { receipt } = (await api(call)).output;
    const turns = prompts.slice(before).flat();
    assert(turns.some((m) => m.role === 'assistant' && m.content.includes('输入已省略')));
    const sent = JSON.stringify(turns);
    assert(sent.includes('sample.amounts') && sent.includes('panel.transform'));
    for (const hidden of [key.revision, receipt, root, fixture.module, '附件尾注', '流水待核对'])
      assert(!sent.includes(hidden));
    const button = btn(chat, '用提取金额线索处理回答');
    await button.click();
    await expect(run.getByLabel('处理文字')).toHaveValue(answer);
    await btn(run, '取消').click();
    if (process.env.ANJIAN_VERIFY_SCREENSHOTS === '1')
      await chat.page().screenshot({ path: resolve('.local/agent-panels.png') });
    const file = join(root, 'sample-panel.json');
    const update = { ...fixture, version: 2, places: ['composer'], name: '筛出金额线索' };
    const raw = JSON.stringify(update);
    writeFileSync(file, raw);
    await mount();
    await Promise.all([
      chooseFolder(file, pid, exe, false, '选择案笺本机组件 JSON'),
      btn(dialog, '导入组件').click(),
    ]);
    await expect(dialog).toContainText('将替换 提取金额线索 v1');
    await checkSource.check();
    await btn(dialog, '确认更新').click();
    await expect(dialog).toContainText('已停用');
    await assert.rejects(api({ ...call, receipt }));
    await btn(dialog, '仅手动启用').click();
    await expect(btn(dialog, '停用')).toBeEnabled();
    await btn(dialog, '关闭').click();
    await expect(button).toHaveCount(0);
    await input.fill('/筛出金额');
    await chat.getByRole('option', { name: /筛出金额线索/ }).click();
    await btn(dlg(update.name), '取消').click();
    await mount();
    await btn(dialog, '移除').click();
    await btn(dialog, '确认移除').click();
    await expect(dialog).toContainText('还没有安装组件');
    await btn(dialog, '关闭').click();
    assert.equal(readFileSync(file, 'utf8'), raw);
    assert.equal(prompts.length, before + 2);
    console.log(
      'PASS: Windows local Wasm panel, slash menu and answer slot, consented excerpt, native upgrade, stale result rejection, changed slots and removal.',
    );
  } catch (e) {
    console.error(
      (
        await chat
          .page()
          .locator('dialog[open]')
          .last()
          .innerText({ timeout: 600 })
          .catch(() => chat.innerText())
      ).slice(-1050),
    );
    throw e;
  }
}
