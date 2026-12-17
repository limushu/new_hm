import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { expect } from '@playwright/test';
import { chooseFolder } from './agent-sources.mjs';

const question = '验收会话工作区，请核对差旅单上的城市并提议更正。';
export function workspaceReply(last) {
  if (!last.includes(question)) return;
  const call = (name, input) => JSON.stringify({ tool: 'extension', name, input });
  if (last.endsWith(question)) {
    assert(last.includes('workspace.read') && last.includes('workspace.propose'));
    return call('workspace.read', { path: '报销/行程.md' });
  }
  const file = last.match(/文件凭据 (F[a-f0-9]{32})/)?.[1];
  if (file && last.includes('末行留存'))
    return call('workspace.propose', {
      file,
      edit: { kind: 'patch', find: '滨州站', replace: '杭州站' },
    });
  return '未取得文件依据';
}
export async function verifyWorkspace({ chat, root, pid, exe, prompts, empty }) {
  const work = join(root, 'editable-fixtures');
  mkdirSync(join(work, '报销'), { recursive: true });
  const path = join(work, '报销', '行程.md');
  const old = '出差核对\r\n出发地点：滨州站\r\n末行留存✓\r\n';
  const read = () => readFileSync(path, 'utf8');
  writeFileSync(path, old);
  writeFileSync(join(work, '不应分享的旁证.txt'), '旁证未授权');
  const page = chat.page();
  const send = async (question) => {
    await chat.locator('textarea[aria-autocomplete="list"]').fill(question);
    await chat.getByRole('button', { name: '发送给自定义模型服务' }).click();
  };
  if (empty) {
    await send('请记住青竹');
    await expect(chat.locator('.ca-answer').last()).toContainText('收到青竹', { timeout: 12000 });
  }
  const before = prompts.length;
  const dialog = page.getByRole('dialog', { name: '会话工作区', exact: true });
  const button = (name) => dialog.getByRole('button', { name, exact: true });
  const open = async () => {
    await chat.locator('textarea[aria-autocomplete="list"]').focus();
    await page.keyboard.press('Control+f');
    await chat.getByRole('button', { name: '会话工作区', exact: true }).click();
  };
  const pick = async () => {
    await button('选择工作区文件夹').click();
    try {
      await chooseFolder(work, pid, exe, false, '选择本次会话的工作区');
    } catch (error) {
      console.error(
        'Workspace picker state:',
        await dialog.innerText({ timeout: 3000 }).catch(() => 'dialog unavailable'),
      );
      throw error;
    }
    await expect(dialog).toContainText('不应分享的旁证.txt', { timeout: 10000 });
  };
  await open();
  await pick();
  await expect(button('新建文件')).toHaveCount(0);
  await button('解除目录').click();
  await dialog.getByRole('checkbox').check();
  await pick();
  await button('关闭').click();
  await send(question);
  const consent = chat.locator('.ca-turn-choice');
  await consent.getByRole('button', { name: '允许并预览' }).click();
  await expect(consent).toContainText('末行留存');
  await consent.locator('.ca-share-row input').check();
  await consent.getByRole('button', { name: /发送 1 项/ }).click();
  await chat.getByRole('button', { name: '核对工作区变更' }).last().click();
  await expect(dialog.locator('pre').first()).toContainText('滨州站');
  await expect(dialog.locator('pre').last()).toContainText('杭州站');
  assert.equal(read(), old);
  assert.equal(prompts.length, before + 2);
  const wire = JSON.stringify(prompts.slice(before));
  assert(!wire.includes('editable-fixtures') && !wire.includes('旁证'));
  await button('确认写入').click();
  await expect(dialog).toContainText('第 ' + (empty ? '2' : ''));
  await expect(dialog).toContainText('已核验');
  assert.equal(read(), old.replace('滨州站', '杭州站'));
  await button('预览撤销').click();
  await button('确认撤销').click();
  await expect(dialog).toContainText('撤销 · 修改');
  assert.equal(read(), old);
  await button('文件').click();
  await dialog.getByRole('button', { name: /报销.*目录/ }).click();
  await dialog.getByRole('button', { name: /行程.md/ }).click();
  await dialog.locator('summary').click();
  await dialog.getByLabel('目标相对路径').fill('归档.txt');
  await button('预览移动').click();
  await button('确认写入').click();
  await expect(dialog).toContainText('移动 · 报销/行程.md');
  assert(!existsSync(path));
  const moved = join(work, '归档.txt');
  assert.equal(readFileSync(moved, 'utf8'), old);
  await button('文件').click();
  await button('上一级').click();
  await dialog.getByRole('button', { name: /归档.txt/ }).click();
  await dialog.locator('summary').click();
  await button('预览删除').click();
  await button('确认删除').click();
  await expect(dialog).toContainText('删除 · 归档.txt');
  assert(!existsSync(moved));
  await button('预览撤销').first().click();
  await button('确认撤销').click();
  await expect(dialog).toContainText('撤销 · 新建');
  assert.equal(readFileSync(moved, 'utf8'), old);
  await button('文件').click();
  await button('新建文件').click();
  await dialog.getByLabel('相对路径').fill('汇总.txt');
  await dialog.getByLabel('文件正文').fill('用户新建文件');
  await button('预览差异').click();
  await expect(button('确认写入')).toBeVisible();
  const collision = join(work, '汇总.txt');
  writeFileSync(collision, '其他人的修改');
  await button('确认写入').click();
  await expect(dialog.getByRole('alert')).toContainText('已变化');
  assert.equal(readFileSync(collision, 'utf8'), '其他人的修改');
  await expect(dialog.getByLabel('文件正文')).toHaveValue('用户新建文件');
  await dialog.getByLabel('相对路径').fill('新汇总.txt');
  await button('预览差异').click();
  await button('确认写入').click();
  await expect(dialog).toContainText('新建 · 新汇总.txt');
  assert.equal(readFileSync(join(work, '新汇总.txt'), 'utf8'), '用户新建文件');
  await button('解除目录').click();
  await expect(button('选择工作区文件夹')).toBeVisible();
  await button('关闭').click();
  console.log(
    'PASS: session-only folder picker and file disclosure, reviewed model patch and byte-exact undo, move, delete, restore and collision refusal.',
  );
}
