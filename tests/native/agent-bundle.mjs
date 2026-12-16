import assert from 'node:assert/strict';
import { join } from 'node:path';
import { writeFileSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { expect } from '@playwright/test';
import { zipSync, unzipSync, strFromU8, strToU8 } from 'fflate';
import { chooseFolder } from './agent-sources.mjs';
const question = '验收已导入的收件方法，列出第二组的签收状态。';
const doc = '第二组尚未签收。\r\n收件末句4419✓';
const path = 'references/第二组/凭证.md';
const method =
  '---\nname: package-proof\ndescription: 只核对第二组收件记录\ndisable-model-invocation: true\nmetadata:\n  anjian-title: 收件凭证复核\n  anjian-dependencies: resource.read\n---\n请按[收件底稿](' +
  path +
  ')核对指定组别，保留原话。';
export function bundleResponse(last) {
  if (last.endsWith(question)) {
    assert(last.includes(path) && last.includes('resource.read'));
    assert(!last.includes('收件末句4419'));
    return JSON.stringify({ tool: 'extension', name: 'resource.read', input: { query: path } });
  }
  if (last.includes(question) && last.includes('收件末句4419'))
    return '第二组尚未签收，末句已核实。';
}
export async function verifyBundle({ chat, root, exe, pid, prompts, empty }) {
  const file = join(root, 'proof-bundle.zip');
  const saved = join(root, 'proof-export.zip');
  const contents = {
    'SKILL.md': strToU8(method),
    [path]: strToU8(doc),
    'references/第一组/凭证.md': strToU8('不应混入的旁证-22'),
  };
  writeFileSync(file, zipSync(contents));
  const before = prompts.length;
  const page = chat.page();
  const input = chat.locator('textarea[aria-autocomplete="list"]');
  const send = () => chat.getByRole('button', { name: '发送给自定义模型服务' }).click();
  if (empty) {
    await input.fill('请记住青竹');
    await send();
    await expect(chat.locator('.ca-answer').last()).toContainText('收到青竹', { timeout: 12000 });
  }
  const btn = (scope, name) => scope.getByRole('button', { name, exact: true });
  const dlg = (name) => page.getByRole('dialog', { name, exact: true });
  const library = dlg('技能库');
  await btn(chat, '技能库').click();
  await btn(library, '技能包').click();
  await chooseFolder(file, pid, exe, false, '选择包含资料的技能包');
  const preview = dlg('核对导入技能包');
  await expect(preview).toContainText(path);
  await expect(preview).toContainText('resource.read');
  await expect(btn(preview, '确认导入')).toBeDisabled();
  await preview.getByLabel(/已核对来源/).check();
  await btn(preview, '确认导入').click();
  const row = library.locator('.skill-item').filter({ hasText: '收件凭证复核' });
  await expect(row).toContainText('已停用');
  await expect(btn(row, '使用')).toBeDisabled();
  await btn(row, '编辑技能 收件凭证复核').click();
  await btn(dlg('编辑技能'), '导出技能包').click();
  const review = dlg('核对导出技能包');
  await expect(review).toContainText(path);
  await review.getByLabel(/已核对来源/).check();
  await btn(review, '另存为 ZIP').click();
  await chooseFolder(saved, pid, exe, false, '导出已核对的技能包');
  await expect(dlg('编辑技能')).toContainText('已导出技能包');
  const out = unzipSync(readFileSync(saved));
  assert.equal(strFromU8(out[path]), doc);
  const manifest = JSON.parse(strFromU8(out['anjian.json']));
  assert.equal(
    manifest.files.find((f) => f.path === path).sha256,
    createHash('sha256').update(doc).digest('hex'),
  );
  assert.deepEqual(manifest.dependencies, ['resource.read']);
  assert(!JSON.stringify(manifest).includes(root));
  await btn(dlg('编辑技能'), '技能库').click();
  await btn(row, '启用').click();
  await expect(btn(row, '使用')).toBeEnabled();
  await btn(library, '关闭').click();
  writeFileSync(file, '来源已移走，仅允许读取入库的资料');
  await btn(chat, '开始新话题').click();
  await btn(chat, '技能库').click();
  await btn(row, '使用').click();
  await input.fill(question);
  await send();
  await btn(chat, '允许并预览').click();
  const prompt = chat.locator('.ca-turn-choice');
  await expect(prompt).toContainText('收件末句4419');
  await expect(prompt).not.toContainText('不应混入');
  await prompt.locator('.ca-share-row input').check();
  await btn(prompt, '发送 1 项摘录').click();
  await expect(chat.locator('.ca-answer').last()).toContainText('第二组尚未签收');
  const sent = JSON.stringify(prompts.slice(before));
  assert(!sent.includes('不应混入') && !sent.includes('proof-bundle.zip') && !sent.includes(root));
  assert.equal(prompts.length, before + (empty ? 3 : 2));
  console.log(
    'PASS: Windows skill ZIP import/export, verified SHA and last line, installed disabled, second chat used the approved relative resource with a duplicate filename.',
  );
}
