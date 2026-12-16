import assert from 'node:assert/strict';
import { join } from 'node:path';
import { writeFileSync, readFileSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { expect } from '@playwright/test';
import { zipSync, unzipSync, strFromU8, strToU8 } from 'fflate';
import { chooseFolder } from './agent-sources.mjs';
const direct = '查验临时目录的交付单，定位英文原句。';
const lookup = '核对库内交付单611号末页是否确认验收。';
const paper = '交付单611.pdf';
const address = 'references/' + paper;
const end = 'Buyer did not accept delivery ref-Q882.';
const question = '验收已导入的收件方法，列出第二组的签收状态。';
const doc = '第二组尚未签收。\r\n收件末句4419✓';
const path = 'references/第二组/凭证.md';
const method =
  '---\nname: package-proof\ndescription: 只核对第二组收件记录\ndisable-model-invocation: true\nmetadata:\n  anjian-title: 收件凭证复核\n  anjian-dependencies: resource.read\n---\n请按[收件底稿](' +
  path +
  ')核对指定组别，保留原话。';
export function bundleResponse(last) {
  if (last.includes(direct)) {
    const ask = (input) => JSON.stringify({ tool: 'extension', name: 'source.directory', input });
    if (last.endsWith(direct)) return ask({ query: '交付单611' });
    if (last.includes(end)) {
      assert(last.includes('PDF 第 3 页') && !last.includes('private-cover-0611'));
      return '核对到第三页反对意见。';
    }
    const reference = last.match(/(R[a-f0-9]{12}) · 交付单611.pdf/i)?.[1];
    if (reference) return ask({ reference, find: 'accept' });
  }
  if (last.endsWith(lookup))
    return JSON.stringify({
      tool: 'extension',
      name: 'resource.read',
      input: { query: paper, find: 'accept' },
    });
  if (last.includes(lookup) && last.includes(end)) {
    assert(last.includes('PDF 第 3 页') && !last.includes('private-cover-0611'));
    return '末页写明并未验收。';
  }
  if (last.endsWith(question)) {
    assert(last.includes(path) && last.includes('resource.read'));
    assert(!last.includes('收件末句4419'));
    return JSON.stringify({ tool: 'extension', name: 'resource.read', input: { query: path } });
  }
  if (last.includes(question) && last.includes('收件末句4419'))
    return '第二组尚未签收，末句已核实。';
}
export async function verifyBundle({ chat, root, exe, pid, prompts, empty, proofPdf }) {
  const file = join(root, 'proof-bundle.zip');
  const saved = join(root, 'proof-export.zip');
  const contents = {
    'SKILL.md': strToU8(method),
    [path]: strToU8(doc),
    [address]: strToU8(proofPdf(['private-cover-0611 delivery', '', end], 48)),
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
  assert.deepEqual(Buffer.from(out[address]), Buffer.from(contents[address]));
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
  const opens = async () => {
    await btn(chat, '技能库').click();
    await btn(library, '资料库').click();
    await btn(
      dlg('资料库').locator('.skill-item').filter({ hasText: '收件凭证复核' }),
      '打开资料库',
    ).click();
  };
  const store = dlg('资料库');
  const source = btn(store, '查阅留存副本 ' + paper);
  const check = prompts.length;
  await opens();
  await source.click();
  await expect(store).toContainText('private-cover-0611');
  await btn(store, '下一页').click();
  await expect(store).toContainText('第 2 页没有提取到可读文字');
  await expect(store.locator('pre')).toHaveCount(0);
  await btn(store, '下一页').click();
  await expect(store.locator('pre')).toContainText(end);
  const search = store.getByLabel('查找资料正文');
  await search.fill('delivery');
  await search.dispatchEvent('keydown', {
    key: 'Enter',
    code: 'Enter',
    keyCode: 229,
    isComposing: true,
  });
  await expect(store.locator('pre')).toContainText(end);
  await search.press('Enter');
  const cover = () =>
    expect(store.locator('pre'))
      .toContainText('private-cover-0611')
      .catch(async (err) => {
        throw new Error(
          String(err) +
            ' | ' +
            (await store.textContent({ timeout: 700 }).catch(() => 'store closed')),
        );
      });
  await cover();
  await btn(store, '查找').click();
  await cover();
  await btn(store, '下一处').click();
  await expect(store.locator('mark')).toHaveText('delivery');
  await expect(store.locator('pre')).toContainText(end);
  await expect(store).toContainText(
    createHash('sha256').update(contents[address]).digest('hex').slice(0, 12),
  );
  await btn(store, '返回上处').click();
  await expect(store.locator('pre')).toContainText('private-cover-0611');
  await btn(store, '关闭').click();
  assert.equal(prompts.length, check);
  await btn(chat, '开始新话题').click();
  await expect(chat.locator('.ca-answer')).toHaveCount(0);
  await input.fill(lookup);
  await send();
  await btn(chat, '允许并预览').click();
  await expect(prompt).toContainText('PDF 第 3 页');
  await expect(prompt).toContainText('第 2 页未提取');
  await expect(prompt).not.toContainText('private-cover-0611');
  await prompt.locator('.ca-share-row input').check();
  await btn(prompt, '发送 1 项摘录').click();
  await expect(chat.locator('.ca-answer').last()).toContainText('并未验收');
  assert.equal(prompts.length, check + 2);
  assert(!JSON.stringify(prompts.slice(check)).includes('private-cover-0611'));
  const steps = chat.locator('.ca-agent-steps').last();
  await steps.locator('summary').click();
  const link = steps.getByRole('button', { name: /核对资料库原文/ });
  await link.click();
  const passage = steps.getByRole('region', { name: '核对原文' });
  await expect(passage).toContainText('已核对资料库留存副本');
  await expect(passage).toContainText('PDF 第 3 页');
  await expect(passage.locator('mark')).toContainText('did not accept');
  await expect(passage.getByRole('button', { name: /打开第/ })).toHaveCount(0);
  await page.evaluate(
    () =>
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: async (value) => Reflect.set(window, 'paperCitation', value),
        },
      }) && true,
  );
  try {
    await btn(passage, '复制引文').click();
    await expect(btn(passage, '已复制引文')).toBeVisible();
    assert.equal(
      await page.evaluate(() => Reflect.get(window, 'paperCitation')),
      end +
        '\n《' +
        paper +
        '》 · PDF 第 3 页 · 文字层第 1 行 · 资料库留存副本 SHA-256 前 12 位 ' +
        createHash('sha256').update(contents[address]).digest('hex').slice(0, 12),
    );
  } finally {
    await page.evaluate(() => Reflect.deleteProperty(navigator, 'clipboard'));
  }
  await link.click();
  await opens();
  await btn(store.locator('.ca-result-row').filter({ hasText: paper }), '停用').click();
  await expect(source).toBeDisabled();
  await expect(
    btn(store.locator('.ca-result-row').filter({ hasText: paper }), '启用'),
  ).toBeVisible();
  await btn(store, '关闭').click();
  await link.click();
  await expect(steps.getByRole('alert')).toContainText('无法定位原文');
  await expect(passage).toHaveCount(0);
  assert.equal(prompts.length, check + 2);
  console.log(
    'PASS: verified PDF library bytes, blank page, local repeated search, negative wording and exact page receipt, then disabled the source and blocked stale lookup.',
  );
  const folder = join(root, 'proof-files');
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, paper), contents[address]);
  await btn(chat, '开始新话题').click();
  await expect(chat.locator('.ca-answer')).toHaveCount(0);
  await input.fill(direct);
  await send();
  await btn(chat, '允许并预览').click();
  await chooseFolder(folder, pid, exe, false);
  await prompt.locator('.ca-share-row').filter({ hasText: paper }).click();
  await prompt.getByLabel(/本轮允许模型/).check();
  await btn(prompt, '允许阅读所选文件').click();
  await expect(chat.locator('.ca-answer').last()).toContainText('核对到第三页反对意见');
  await steps.locator('summary').first().click();
  await expect(steps).toContainText('PDF 第 3 页');
  await expect(steps).toContainText('did not accept');
  await expect(steps).toContainText(
    createHash('sha256').update(contents[address]).digest('hex').slice(0, 12),
  );
  const shared = JSON.stringify(prompts.slice(check + 2));
  assert(!shared.includes('proof-files') && !shared.includes('private-cover-0611'));
  console.log(
    'PASS: separate Windows directory approval opened the same PDF at page 3 and matched its original digest.',
  );
}
