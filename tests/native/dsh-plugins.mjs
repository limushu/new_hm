// Run only against a never-used, isolated portable installation. No provider.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export async function verifyPlugins(call, root) {
  const fixture = join(root, '本地插件样案');
  mkdirSync(fixture);
  // Reproduce the installed market's package identity without downloading or
  // executing any third-party plugin code in the release workflow.
  const name = 'dshmarket';
  const version = '1.88.8';
  writeFileSync(
    join(fixture, 'package.json'),
    JSON.stringify({
      name,
      version,
      type: 'module',
      main: 'index.mjs',
      dsh: { bundle: { patch: './cordis.patch.yml' }, client: { platform: 'web' } },
    }),
  );
  writeFileSync(
    join(fixture, 'cordis.patch.yml'),
    '- insert:\n    - id: anjian-plugin-test-row\n      name: ' + name + '\n',
  );
  writeFileSync(
    join(fixture, 'index.mjs'),
    "export const name='anjian-plugin-test-row'; export function apply() {}\n",
  );
  writeFileSync(join(fixture, 'README.md'), '# 样案插件\n\n使用说明末段');
  const target = 'file:' + fixture.replaceAll('\\', '/');
  const find = (r, n) => r.bundles?.find((b) => b.name === n);
  const start = await call({ kind: 'list' });
  assert.equal(start.market, false);
  const browse = { kind: 'community', text: '', offset: 0, order: 'popular', category: '' };
  assert.equal((await call(browse)).problem, 'market-disabled');
  const market = start.bundles.find((b) => b.market);
  assert.ok(market);
  const index = createServer((_req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(
      JSON.stringify({
        format: 1,
        title: { en: 'Examples', zh: '样案' },
        plugins: [
          { name, versions: [{ version, publishTimestamp: 1720000000, source: { type: 'npm' } }] },
        ],
      }),
    );
  });
  await new Promise((resolve) => index.listen(0, '127.0.0.1', resolve));
  const url = 'http://127.0.0.1:' + index.address().port + '/index.json';
  try {
    const toggled = await call({ kind: 'bundle', name: market.name, enabled: true });
    assert.equal(toggled.change?.application, 'applied');
    const saved = await call({ kind: 'indexes', previous: [], urls: [url] });
    assert.equal(saved.indexes[0].url, url);
    const search = await call({ kind: 'search', text: '', url, offset: 0 });
    assert.equal(
      search.page?.entries[0]?.spec,
      name + '@' + version,
      JSON.stringify(search.page ?? search.problem),
    );
    const stale = await call({ kind: 'indexes', previous: [], urls: [] });
    assert.equal(stale.problem, 'changed');
    await call({ kind: 'indexes', previous: [url], urls: [] });
    const stopped = await call({ kind: 'bundle', name: market.name, enabled: false });
    assert.equal(stopped.market, false);
  } finally {
    index.close();
  }
  const installed = await call({ kind: 'install', spec: target });
  assert.equal(
    installed.change?.application,
    'applied',
    JSON.stringify(installed.change ?? installed.problem),
  );
  assert.equal(find(installed, name)?.enabled, true);
  assert.equal(find(installed, name)?.community, true);
  assert.equal(find(installed, name)?.client, 'web');
  const detail = await call({ kind: 'detail', name, version });
  assert.match(detail.document, /使用说明末段/);
  assert.equal((await call({ kind: 'detail', name, version: '0.0.0' })).problem, 'changed');
  const row = find(installed, name).rows[0];
  assert.equal(row.phase, 'active');
  const disabled = await call({ kind: 'row', name, id: row.id, enabled: false });
  assert.equal(find(disabled, name)?.rows[0]?.enabled, false);
  const reloaded = await call({ kind: 'list' });
  assert.equal(find(reloaded, name)?.rows[0]?.enabled, false);
  assert.equal(find(reloaded, name)?.community, false);
  assert.equal((await call(browse)).problem, 'market-disabled');
  const back = await call({ kind: 'row', name, id: row.id, enabled: true });
  assert.equal(find(back, name)?.rows[0]?.phase, 'active');
  assert.equal(find(back, name)?.community, true);
  assert.equal(back.market, false);
  assert.deepEqual(back.indexes, []);
  const off = await call({ kind: 'bundle', name, enabled: false });
  assert.equal(find(off, name)?.enabled, false);
  const removed = await call({ kind: 'remove', name, version });
  assert.equal(
    removed.change?.application,
    'applied',
    JSON.stringify(removed.change ?? removed.problem),
  );
  assert.equal(find(removed, name), undefined);
  const protectedEntry = await call({
    kind: 'bundle',
    name: '@deepseek-ai/dsh-sdk-preset',
    enabled: false,
  });
  assert.equal(protectedEntry.problem, 'read-only');
  console.log(
    'Native plugins: local index, profile, stale source, offline install, disable, remove and protected preset passed.',
  );
}
