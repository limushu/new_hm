// Count reviewed behaviours. Optionally cross-check a local reference checkout.
// No reference source is loaded by the product, build or normal test suite.
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { join } from 'node:path';

const read = (path) => readFileSync(path, 'utf8');
const rows = read(new URL('../docs/design/agent-dsh-checks.md', import.meta.url))
  .split(/\r?\n/)
  .filter((line) => /^\| \d{2} \|/.test(line))
  .map((row) =>
    row
      .split('|')
      .slice(1, -1)
      .map((s) => s.trim()),
  );
const reference = new Set();
const totals = { 通过: 0, 部分: 0, 待测: 0, 未做: 0 };
assert.equal(rows.length, 60, '核对表须保留全量验收行为');
for (const [idx, fields] of rows.entries()) {
  assert.equal(fields.length, 5);
  const [id, criterion, state, evidence, source] = fields;
  assert.equal(Number(id), idx + 1);
  assert(criterion && evidence && Object.hasOwn(totals, state), id);
  totals[state]++;
  const keys = [...source.matchAll(/`([-\w]+)`/g)].map((m) => m[1]);
  assert(keys.length > 0, id);
  for (const key of keys) {
    assert(!reference.has(key), '重复标识 ' + key);
    reference.add(key);
  }
}
assert.equal(reference.size, 233, '请核对 DSH 配置来源');
if (process.argv[2]) {
  const observed = new Set();
  for (const profile of ['base', 'sdk-app', 'web-app']) {
    const file = join(process.argv[2], 'packages', 'bundle', profile, 'cordis.patch.yml');
    for (const [, id] of read(file).matchAll(/^[ -]+id: ([-\w]+)\s*$/gm)) observed.add(id);
  }
  assert.deepEqual(observed, reference, '来源标识与验收表不一致');
}
console.log(totals);
console.log(
  '按表中已核对行为计 ' +
    totals.通过 +
    '/' +
    rows.length +
    '，' +
    ((totals.通过 / rows.length) * 100).toFixed(1) +
    '%。离九成还差 ' +
    Math.max(0, Math.ceil(rows.length * 0.9) - totals.通过) +
    ' 组。',
);
