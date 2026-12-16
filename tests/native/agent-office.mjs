import assert from 'node:assert/strict';
import { join } from 'node:path';
import { writeFileSync, readFileSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { expect } from '@playwright/test';
import { zipSync, strToU8 } from 'fflate';
import { chooseFolder } from './agent-sources.mjs';

const examples = [
  {
    kind: 'xlsx',
    name: '核对台账.xlsx',
    before: '旧版台账标题',
    after: '待核台账标题',
    end: '表格末行验收729',
    label: '款项核对!A1',
  },
  {
    kind: 'pptx',
    name: '核对演示.pptx',
    before: '核对发票原件',
    after: '核对收据原件',
    end: '演示末页验收928',
    label: '幻灯片 1',
  },
];
const question = ({ name }) => '验收底本并另存为' + name;
export function officeReply(last) {
  const call = (name, input) => JSON.stringify({ tool: 'extension', name, input });
  for (const sample of examples) {
    if (last.endsWith(question(sample)))
      return call('resource.read', { query: 'assets/base.' + sample.kind });
    if (!last.includes(question(sample)) || !last.includes(sample.end)) continue;
    const reference = last.match(/(R[a-f0-9]{8}) · 《base\.(xlsx|pptx)》/)?.[1];
    assert(reference && last.includes(sample.before) && last.includes(sample.label));
    return call('resource.compose', {
      reference,
      name: sample.name,
      changes: [{ before: sample.before, after: sample.after }],
    });
  }
}
export async function verifyOffice({ chat, root, pid, exe, id, invoke, prompts }) {
  function office(...args) {
    const result = spawnSync(
      'python',
      ['-X', 'utf8', 'tests/native/office-fixtures.py', root, ...args],
      { windowsHide: true, timeout: 30000, encoding: 'utf8' },
    );
    assert.equal(result.status, 0, result.stderr);
  }
  office();
  const file = join(root, 'proof-bundle.zip');
  writeFileSync(
    file,
    zipSync({
      'SKILL.md': strToU8(
        '---\nname: office-case\ndescription: 核对演示和表格\n---\n按文件类型选择底本，结合事实提议修改。',
      ),
      'assets/base.xlsx': readFileSync(join(root, 'base.xlsx')),
      'assets/base.pptx': readFileSync(join(root, 'base.pptx')),
    }),
  );
  const page = chat.page();
  const btn = (scope, name) => scope.getByRole('button', { name, exact: true });
  const dlg = (name) => page.getByRole('dialog', { name, exact: true });
  await btn(chat, '技能库').click();
  await btn(dlg('技能库'), '技能包').click();
  await chooseFolder(file, pid, exe, false, '选择包含资料的技能包');
  const preview = dlg('核对导入技能包');
  await preview.getByLabel(/已核对来源/).check();
  await btn(preview, '确认导入').click();
  await expect(dlg('技能库')).toContainText('已导入技能');
  await btn(dlg('技能库'), '关闭').click();
  for (const sample of examples) {
    const before = prompts.length;
    if (await chat.locator('.ca-answer').count()) {
      const reset = btn(chat, '开始新话题');
      await ((await reset.count()) ? reset : btn(chat, '新会话')).click();
      await expect(chat.locator('.ca-answer')).toHaveCount(0);
    }
    await chat.locator('textarea[aria-autocomplete="list"]').fill(question(sample));
    await btn(chat, '发送给自定义模型服务').click();
    await btn(chat, '允许并预览').click();
    const share = chat.locator('.ca-turn-choice');
    await expect(share).toContainText(sample.end);
    await share.locator('.ca-share-row input').check();
    await btn(share, '发送 1 项摘录').click();
    const card = chat.getByRole('region', { name: '文书草稿 ' + sample.name });
    await card.getByRole('button', { name: /核对 1 处改写/ }).click();
    await expect(card.locator('ins')).toHaveText(sample.after);
    await card.locator('summary').click();
    await expect(card.locator('pre')).toContainText(sample.end);
    const load = async () =>
      (await invoke('load_workspace')).materials.filter(
        (f) => f.caseId === id && f.name === sample.name,
      );
    assert.equal((await load()).length, 0);
    await card.getByRole('checkbox').check();
    await btn(card, '确认另存到本案').click();
    await expect(card).toContainText('已存入案件材料');
    const files = await load();
    assert.equal(files.length, 1);
    const dir = join(root, 'data', 'materials', id, files[0].id);
    const stored = readdirSync(dir).filter((n) => n.endsWith('.' + sample.kind));
    assert.equal(stored.length, 1);
    office(join(dir, stored[0]), sample.kind);
    assert.equal(prompts.length, before + 2);
    await expect(chat.locator('.ca-answer')).toHaveCount(1);
    console.log(
      'PASS: ' +
        sample.kind +
        ' real Windows review and byte-level package diff; independently reopened formatting, chart, comment or note, and final content.',
    );
  }
}
