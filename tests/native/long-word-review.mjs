import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect } from '@playwright/test';
import { strToU8, unzipSync, zipSync } from 'fflate';

const anchors = ['首段核对合同签署日期。', '末段复核送达回执。'];
const instruction = '全卷分段验收';
const filename = '长合同审阅验收.docx';

export function buildContract() {
  const template = unzipSync(readFileSync('tests/native/fixtures/sample-report.docx'));
  const rows = Array.from({ length: 4096 }, (_, i) => {
    const ref = createHash('sha256').update(String(i)).digest('hex').slice(0, 32);
    return '第' + (i + 1) + '笔交付记录，双方已核验本次履行凭证，凭证编号 AJ-' + ref + '。';
  });
  let low = 1;
  let high = rows.length;
  while (low <= high) {
    const count = Math.floor((low + high) / 2);
    const paragraphs = [anchors[0], ...rows.slice(0, count), anchors[1]];
    const body = paragraphs.map((p) => '<w:p><w:r><w:t>' + p + '</w:t></w:r></w:p>').join('');
    const xml =
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
      body +
      '</w:body></w:document>';
    const bytes = zipSync({ ...template, 'word/document.xml': strToU8(xml) });
    if (bytes.length < 65 * 1024) low = count + 1;
    else if (bytes.length > 66 * 1024) high = count - 1;
    else
      return {
        bytes,
        rows: rows.slice(0, count),
        textBytes: Buffer.byteLength(paragraphs.join('\n')),
      };
  }
  throw Error('Expected a compressed Word between 65 and 66 KiB');
}

export function longWordReview() {
  const seen = [];
  const reply = (prompt) => {
    if (!prompt.includes(instruction)) return;
    seen.push(prompt);
    return JSON.stringify({
      comments: anchors
        .filter((a) => prompt.includes(a))
        .map((quote) => ({ quote, comment: '请核验原件。' })),
    });
  };
  async function verify(page, invoke, caseId, root) {
    const { bytes, rows, textBytes } = buildContract();
    assert.ok(textBytes > 128 * 1024);
    const file = join(root, filename);
    writeFileSync(file, bytes);
    const chat = page.getByRole('tabpanel', { name: '案件助手', exact: true });
    const point = await chat.locator('.ca-composer').evaluate((el) => {
      const box = el.getBoundingClientRect();
      return {
        x: Math.round((box.left + 30) * devicePixelRatio),
        y: Math.round((box.top + 12) * devicePixelRatio),
      };
    });
    await invoke('plugin:event|emit', {
      event: 'tauri://drag-drop',
      payload: { position: point, paths: [file] },
    });
    await chat.getByRole('button', { name: '批注原件：' + filename }).click();
    const material = (await invoke('load_workspace')).materials.find(
      (m) => m.caseId === caseId && m.name === filename,
    );
    const source = { kind: 'caseMaterial', caseId, id: material.id };
    await chat.getByRole('textbox', { name: '继续追问' }).fill(instruction);
    await chat.getByRole('button', { name: '发送给自定义模型服务' }).click();
    const proposal = chat.getByRole('region', { name: '原件批注建议' }).last();
    await expect(proposal.getByRole('checkbox')).toHaveCount(2, { timeout: 60000 });
    await expect(proposal.getByRole('button', { name: '写入所选批注（0）' })).toBeDisabled();
    assert.ok(seen.length > 1 && seen.every((part) => Buffer.byteLength(part) <= 128 * 1024));
    const receivedRows = seen.flatMap((s) => s.match(/第\d+笔交付记录[^。]+。/g) ?? []);
    assert.equal(receivedRows.length, rows.length);
    rows.forEach((row, i) => assert.equal(receivedRows[i], row, `交付记录第 ${i + 1} 行`));
    const original = await invoke('open_word_document', { source });
    assert.deepEqual(Buffer.from(original.content, 'base64'), Buffer.from(bytes));
    await proposal.getByRole('button', { name: '全选', exact: true }).click();
    await proposal.getByRole('button', { name: '写入所选批注（2）' }).click();
    await expect(proposal.getByRole('button', { name: '已写入 · 打开原件' })).toBeVisible();
    const saved = await invoke('open_word_document', { source });
    assert.deepEqual(
      saved.comments.map((c) => c.quote),
      anchors,
    );
    console.log(
      'PASS: ' +
        bytes.length +
        '-byte Word, ' +
        textBytes +
        ' UTF-8 text bytes, all ' +
        rows.length +
        ' records reviewed across ' +
        seen.length +
        ' requests; first and last comments committed to the source after approval.',
    );
  }
  return { reply, verify };
}
