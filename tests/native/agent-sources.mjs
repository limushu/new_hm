import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { expect } from '@playwright/test';

const cancelQuestion = '请让我选择核对资料的范围，取消后继续说明下一步。';
const question = '请在我选择的文件夹里核对送货凭证的签收情况。';
const answer = '原文明确记载本批尚未签收。';
const issue = '跨来源核查案款。更正，其中3万元属于另案，不能当成还款。';
const recall = '新话题里按日期检索案款争点，我会选要给的摘录。';
export function evidenceReply(last) {
  if (last.endsWith(recall))
    return JSON.stringify({
      tool: 'extension',
      name: 'case.evidence.search',
      input: { query: '案款', timeline: true, offset: 0 },
    });
  if (last.includes(recall))
    return last.includes('原文「银行回单汇总金额18万元') && last.includes('另查票号790')
      ? '从已选的案款摘录看到票号仍待核实。'
      : '没有得到选中原文。';
  if (last.endsWith(issue)) return JSON.stringify({ tool: 'materials', query: '范围清单' });
  if (!last.includes(issue)) return;
  const call = (name, input) => JSON.stringify({ tool: 'extension', name, input });
  if (last.includes('本案范围暂计 150000.00 元'))
    return '现有材料存在归属冲突。按当事人更正暂列本案 15 万元，另案 3 万元，收付记录仍需要核实。';
  if (last.includes('证据编号 E4') && last.includes('对方称全部款项归入本案'))
    return call('case.evidence.compare', {
      issue: '18 万元能否全部计入本案',
      lines: [
        { reference: 'E2', relation: 'supports', reason: '银行清单可以核对合计，未按案号拆分。' },
        { reference: 'E4', relation: 'conflicts', reason: '对方归属说法与最新陈述有出入。' },
      ],
      gap: '补充另案案号、票据和逐笔回单',
      allocation: {
        total: { reference: 'E2', literal: '18万元' },
        outside: { reference: 'U', literal: '3万元' },
      },
    });
  const file = last.match(/(R[a-f0-9]{12}) · 说明函.txt/i)?.[1];
  if (file) return call('source.directory', { reference: file, offset: 0 });
  if (last.includes('证据编号 E2') && last.includes('汇总金额18万元'))
    return call('source.directory', { query: '' });
  if (last.includes('M1  范围清单.md'))
    return JSON.stringify({ tool: 'read', material: 'M1', offset: 0 });
  return '不能核实来源。';
}
export async function verifyEvidence({ chat, id, root, exe, pid, prompts, invoke }) {
  const file = await invoke('create_text_document', {
    target: { caseId: id },
    name: '范围清单.md',
    body: '银行回单汇总金额18万元，未注明案号。',
  });
  const folder = join(root, 'proof-files');
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, '说明函.txt'), '对方称全部款项归入本案。尚未提供逐笔清单。');
  writeFileSync(join(folder, '私密旁证.txt'), '未允许引用的旁证');
  const before = prompts.length;
  await chat.getByRole('button', { name: '允许智能体查阅本案材料' }).click();
  await chat.page().getByRole('button', { name: '仅允许下一次提问' }).click();
  const input = chat.locator('textarea[aria-autocomplete="list"]');
  await input.fill(issue);
  await chat.getByRole('button', { name: '发送给自定义模型服务' }).click();
  const pick = chat.getByRole('button', { name: '允许并预览' });
  await expect(pick)
    .toBeVisible({ timeout: 12000 })
    .catch(async (error) => {
      throw new Error(
        String(error) +
          ' ' +
          (await chat
            .locator('.ca-answer')
            .last()
            .textContent({ timeout: 750 })
            .catch(() => '')) +
          ' ' +
          prompts
            .slice(before)
            .map((row) => row.at(-1).content.slice(-180))
            .join(' / '),
      );
    });
  await pick.click();
  await chooseFolder(folder, pid, exe, false);
  const form = chat.locator('.ca-turn-choice');
  await expect(form).toContainText('说明函.txt', { timeout: 12000 });
  if (await form.getByRole('searchbox').count()) await form.getByRole('searchbox').fill('说明函');
  await form.locator('.ca-share-row').filter({ hasText: '说明函' }).click();
  await form.getByLabel(/本轮允许模型/).check();
  await form.getByRole('button', { name: '允许阅读所选文件' }).click();
  const card = chat.getByRole('region', { name: '证据对照' });
  await expect(card).toContainText('150000.00 元', { timeout: 13000 });
  await expect(card).toContainText('尚未提供逐笔清单');
  await expect(card).toContainText('未注明案号');
  await expect(card).toContainText('按用户陈述');
  await card.getByRole('button', { name: '核对本案原件' }).click();
  await expect(card.getByRole('region', { name: '核对原文' })).toContainText('汇总金额18万元');
  assert.equal(
    await invoke('read_text_document', { id: file }),
    '银行回单汇总金额18万元，未注明案号。',
  );
  assert(!JSON.stringify(prompts.slice(before)).includes('私密旁证'));
  assert(!JSON.stringify(prompts.slice(before)).includes('proof-files'));
  const stored = (await invoke('model_history_list'))[0];
  const rows = await invoke('model_history_open', { id: stored.id });
  const steps = rows.at(-1).steps;
  assert.equal(steps[1].source.id, file);
  assert.equal(steps[3].source.origin, 'source.directory');
  assert.equal(steps[4].comparison.scope.result, '150000.00 元');
  await input.fill('本轮核对后保留的草稿');
  await card.getByRole('button', { name: '整理为本案要点' }).click();
  const notes = chat.page().getByRole('dialog', { name: '本案要点' });
  await expect(notes.getByRole('textbox')).toHaveValue(/未据此认定还款/);
  await notes.getByRole('button', { name: '取消' }).click();
  await expect(input).toHaveValue('本轮核对后保留的草稿');
  const beforeBook = prompts.length;
  const btn = (where, name) => where.getByRole('button', { name, exact: true });
  const ledger = chat.page().getByRole('dialog', { name: '证据摘录' });
  await btn(card, '存入证据摘录').click();
  const local = ledger.getByRole('article', { name: '范围清单.md' });
  const temp = ledger.getByRole('article', { name: '说明函.txt' });
  await expect(local).toContainText('已匹配案卷原件');
  await expect(temp).toContainText('需要重新提供原件');
  await expect(temp.getByLabel('核查意见').locator('option[value="checked"]')).toHaveJSProperty(
    'disabled',
    true,
  );
  await local.getByLabel('争点', { exact: true }).fill('案款归属');
  await local.getByLabel('事实日期').fill('2026-10-09');
  await local.getByLabel('核查意见').selectOption('checked');
  await local.getByLabel('待补事项').fill('另查票号790');
  await temp.getByLabel('争点', { exact: true }).fill('案款归属');
  await temp.getByLabel('待补事项').fill('内部待办852');
  await btn(ledger, '保存摘录').click();
  await expect(ledger).toContainText('已在本机保存 2 条');
  await expect(local).toContainText('当时已对照原文');
  await expect(local).toContainText('未重新核对版本');
  await local.getByRole('checkbox').check();
  await temp.getByRole('checkbox').check();
  await btn(ledger, '核对版本').click();
  await expect(ledger).toContainText('匹配原文 1 / 2 条');
  await expect(btn(ledger, '加入草稿')).toBeDisabled();
  await temp.getByRole('checkbox').uncheck();
  await btn(ledger, '加入草稿').click();
  await expect(input).toHaveValue(/^本轮核对后保留的草稿[\s\S]*2026-10-09[\s\S]*另查票号790/);
  await expect(input).not.toHaveValue(/内部待办852/);
  assert.equal(prompts.length, beforeBook);
  await input.fill('');
  await btn(chat, '开始新话题').click();
  await btn(chat, '本案要点').click();
  await btn(notes, '证据摘录').click();
  await ledger.getByLabel('摘录排序').selectOption('time');
  await expect(ledger.getByRole('article').first()).toContainText('2026-10-09');
  await ledger.getByLabel('搜索本案摘录').fill('票号790');
  await btn(ledger, '搜索摘录').click();
  await expect(ledger.getByRole('article')).toHaveCount(1);
  await btn(local, '核对上下文').click();
  await expect(local.getByRole('region', { name: '核对原文' })).toContainText('汇总金额18万元');
  await expect(local).toContainText('已匹配案卷原件');
  await expect(local).not.toContainText('未重新核对版本');
  if (process.env.ANJIAN_VERIFY_SCREENSHOTS === '1')
    await chat.page().screenshot({ path: resolve('.local/agent-evidence.png') });
  await btn(ledger, '关闭').click();
  assert.equal(prompts.length, beforeBook);
  await input.fill(recall);
  await btn(chat, '发送给自定义模型服务').click();
  await btn(chat, '允许并预览').click();
  await expect(form).toContainText('另查票号790');
  await expect(form).not.toContainText('内部待办852');
  await form.locator('.ca-share-row input').check();
  await btn(form, '发送 1 项摘录').click();
  await expect(chat.locator('.ca-answer').last()).toContainText('从已选的案款摘录', {
    timeout: 12000,
  });
  const shared = JSON.stringify(prompts.slice(beforeBook));
  assert(
    !shared.includes('内部待办852') && !shared.includes('proof-files') && !shared.includes(file),
  );
  await btn(chat, '本案要点').click();
  await btn(notes, '证据摘录').click();
  await btn(temp, '移除').click();
  await btn(temp, '确认移除').click();
  await expect(ledger).toContainText('已移除标注');
  await expect(temp).toHaveCount(0);
  await btn(local, '移除').click();
  await btn(local, '确认移除').click();
  await expect(ledger).toContainText('本案还没有摘录');
  await btn(ledger, '关闭').click();
  assert.equal(
    await invoke('read_text_document', { id: file }),
    '银行回单汇总金额18万元，未注明案号。',
  );
  console.log(
    'PASS: annotation review, original recheck, draft preservation, second topic search, explicit selected disclosure and annotation-only removal.',
  );
  console.log(
    'PASS: case material and one approved Windows directory excerpt, versioned evidence, 18 minus 3 allocation without implying repayment, source check and note preview.',
  );
}
export function directoryReply(last) {
  const call = (input) => JSON.stringify({ tool: 'extension', name: 'source.directory', input });
  if (last.endsWith(cancelQuestion) || last.endsWith(question)) return call({ query: '' });
  if (last.includes(cancelQuestion) && last.includes('已取消选取'))
    return '已取消选取，仍可另选资料。';
  if (!last.includes(question)) return;
  if (last.includes('本批尚未签收。') && last.includes('末段已核对')) return answer;
  const id = last.match(/(R[a-f0-9]{12}) · 送货凭证.txt/i)?.[1];
  if (id) return call({ reference: id, find: '签收', offset: 0 });
}

export async function verifyDirectory(chat, freshPrompt, root, exe, pid, prompts) {
  const folder = join(root, 'proof-files');
  mkdirSync(folder);
  for (let i = 0; i < 57; i++) writeFileSync(join(folder, '现场影像' + i + '.jpg'), '');
  const pictures = join(folder, '验收资料', '现场', '记录', '原片');
  mkdirSync(pictures, { recursive: true });
  const image = readFileSync(resolve('src-tauri/icons/128x128.png'));
  const named = (i) => join(pictures, '核对照片' + i + '.png');
  for (let i = 1; i <= 3; i++) writeFileSync(named(i), image);
  writeFileSync(
    join(folder, '送货凭证.txt'),
    '核实各批次。'.repeat(800) + '本批尚未签收。末段已核对',
  );
  writeFileSync(join(folder, '无关会谈.txt'), '不得提供此会谈');
  const initial = prompts.length;
  async function choose(cancel) {
    await (cancel ? freshPrompt : chat.getByLabel('继续追问')).fill(
      cancel ? cancelQuestion : question,
    );
    await chat.getByRole('button', { name: '发送给自定义模型服务' }).click();
    await chat.getByRole('button', { name: '允许并预览' }).click();
    await chooseFolder(folder, pid, exe, cancel);
  }
  await choose(true);
  await expect(chat.locator('.ca-answer').last()).toContainText('仍可另选资料');
  await choose(false);
  const form = chat.locator('.ca-turn-choice');
  await expect(form).toContainText(folder, { timeout: 12000 });
  await expect(form).toContainText('列出 62 项');
  const beforeImage = prompts.length;
  await form.getByLabel('筛选范围').selectOption('photo');
  await form.getByRole('searchbox').fill('核对照片');
  await expect(form.getByRole('button', { name: /本机看图/ })).toHaveCount(3);
  await form
    .getByRole('button', { name: /本机看图/ })
    .first()
    .click();
  const dialogImage = chat.page().getByRole('dialog', { name: '本机看图' });
  await expect(dialogImage).toContainText('128 × 128');
  await dialogImage.locator('summary').click();
  await expect(dialogImage).toContainText(named(1));
  await dialogImage.getByRole('button', { name: '原始大小' }).click();
  await dialogImage.getByRole('button', { name: '下一张' }).click();
  await expect(dialogImage).toContainText('字节相同');
  await dialogImage.getByRole('button', { name: '勾选名称' }).click();
  if (process.env.ANJIAN_VERIFY_SCREENSHOTS === '1')
    await chat.page().screenshot({ path: resolve('.local/agent-photo.png') });
  await dialogImage.getByRole('button', { name: '取消勾选名称' }).click();
  writeFileSync(named(3), 'fixture changed');
  await dialogImage.getByRole('button', { name: '下一张' }).click();
  await expect(dialogImage.getByRole('alert')).toContainText('文件已变化');
  await dialogImage.getByRole('button', { name: '关闭' }).click();
  await expect(form.getByRole('searchbox')).toHaveValue('核对照片');
  assert.deepEqual(readFileSync(named(1)), image);
  assert.equal(prompts.length, beforeImage);
  await form.getByLabel('筛选范围').selectOption('all');
  await form.getByRole('searchbox').fill('送货凭证');
  await form.locator('.ca-share-row').filter({ hasText: '送货凭证' }).click();
  await form.getByLabel(/本轮允许模型/).check();
  await form.getByRole('button', { name: '允许阅读所选文件' }).click();
  await expect(chat.locator('.ca-answer').last()).toContainText(answer);
  const details = chat.locator('.ca-agent-steps').last();
  await details.locator(':scope > summary').click();
  await expect(details).toContainText('本批尚未签收。');
  const record = details.locator('.ca-selection-record');
  await record.locator('summary').click();
  await expect(record).toContainText(folder);
  await expect(record).toContainText('送货凭证.txt');
  assert.equal(prompts.length, initial + 5);
  const sent = JSON.stringify(prompts.slice(initial));
  for (const secret of [
    'proof-files',
    '无关会谈',
    '现场影像',
    '不得提供此会谈',
    '核对照片',
    'iVBORw0K',
  ])
    assert(!sent.includes(secret), secret);
  console.log(
    'PASS: local deep photo preview decodes actual PNG, preserves the filter, matches duplicate bytes, rejects replacement and discloses no image or unselected name.',
  );
  const follow = chat.getByLabel('继续追问');
  for (const task of ['整理已核对内容', '只列待确认事项']) {
    await follow.fill(task);
    await chat.getByRole('button', { name: '发送给自定义模型服务' }).click();
    await expect(follow).toBeEnabled();
    await expect(chat.locator('.ca-answer')).toHaveCount(task === '整理已核对内容' ? 3 : 4);
  }
  const previous = prompts.length;
  await follow.fill('/compact 暂留的问题');
  await follow.press('Enter');
  const dialog = chat.page().getByRole('dialog', { name: '压缩会话', exact: true });
  await expect(dialog).toContainText('引用位置');
  await expect(dialog).not.toContainText('proof-files');
  await dialog.getByRole('button', { name: '使用这份摘录' }).click();
  await expect(follow).toHaveValue('暂留的问题');
  assert.equal(prompts.length, previous);
  await chat.getByRole('button', { name: '发送给自定义模型服务' }).click();
  await expect(chat.locator('.ca-answer')).toHaveCount(5);
  const projected = prompts.at(-1).at(-1).content;
  assert(
    projected.includes('早期会话摘录') &&
      projected.includes('引用位置') &&
      projected.endsWith('暂留的问题'),
  );
  assert(!JSON.stringify(prompts.slice(initial)).includes('proof-files'));
  console.log(
    'PASS: compact preview kept source positions in the real request without local paths, extra calls or lost composer text.',
  );
  console.log(
    'PASS: Windows canceled and reopened the folder picker, searched 62 entries, shared one file, verified negative wording and retained the local scope only on this device.',
  );
}

export async function chooseFolder(folder, pid, exe, cancel, title = '选择本次只读检索的文件夹') {
  const picker = spawn(
    'pwsh',
    [
      '-NoProfile',
      '-NonInteractive',
      '-STA',
      '-File',
      resolve('tests/native/pick-skill.ps1'),
      '-TaskPid',
      String(pid),
      '-ExpectedExecutable',
      exe,
      '-Title',
      title,
      '-File',
      folder,
      ...(cancel ? ['-Cancel'] : []),
    ],
    { windowsHide: true, timeout: 23000 },
  );
  let errors = '';
  picker.stderr.on('data', (c) => (errors = (errors + c).slice(-500)));
  const code = await new Promise((done, fail) => {
    picker.on('error', fail);
    picker.on('close', done);
  });
  assert.equal(code, 0, errors);
}
