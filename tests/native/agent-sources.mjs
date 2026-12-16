import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { expect } from '@playwright/test';

const cancelQuestion = '请让我选择核对资料的范围，取消后继续说明下一步。';
const question = '请在我选择的文件夹里核对送货凭证的签收情况。';
const answer = '原文明确记载本批尚未签收。';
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
  for (let i = 0; i < 60; i++) writeFileSync(join(folder, '现场影像' + i + '.jpg'), '');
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
        '选择本次只读检索的文件夹',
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
  await choose(true);
  await expect(chat.locator('.ca-answer').last()).toContainText('仍可另选资料');
  await choose(false);
  const form = chat.locator('.ca-turn-choice');
  await expect(form).toContainText(folder, { timeout: 12000 });
  await expect(form).toContainText('列出 62 项');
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
  for (const secret of ['proof-files', '无关会谈', '现场影像', '不得提供此会谈'])
    assert(!sent.includes(secret), secret);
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
