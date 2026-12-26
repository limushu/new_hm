// Run only against a never-used, isolated portable installation. No provider.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildFixture } from './page-fixture.mjs';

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

export async function prepareSessionAction(call, root) {
  const dir = join(root, '会话操作样案');
  mkdirSync(dir);
  const name = '@local/session-action-test';
  buildFixture(dir, name);
  writeFileSync(
    join(dir, 'client.js'),
    `window.__ModuleLoader__.load({id:'@local/session-action-test',factory(require){
      const React=require('react'), h=React.createElement;
      function Filter({wide,children}) {
        const ref=React.useRef(null),[result,show]=React.useState('');
        if(!wide || !children)throw Error('missing sidebar props');
        return h(React.Fragment,null,children,
          h('button',{onClick:()=>ref.current.showModal()},'筛选'),
          h('dialog',{ref},h('form',{onSubmit:e=>{
            e.preventDefault();show(new FormData(e.currentTarget).get('years').split(',').filter(y=>y==='2025').join());
          }},h('input',{name:'years','aria-label':'测试年份',required:true}),
          h('button',null,'本地筛选')),h('output',null,result),
          h('button',{onClick:()=>ref.current.close()},'结束筛选')));
      }
      return {apply(ctx){ctx.slots.inject('sidebar.session.action',()=>ctx.slots.register(
        {name:'sidebar.session.action',id:'local-filter'}, Filter))}};
    }});`,
  );
  const result = await call({ kind: 'install', spec: 'file:' + dir.replaceAll('\\', '/') });
  const entry = result.bundles?.find((b) => b.name === name)?.page;
  assert.equal(entry?.entry, 'sidebar.session.action', JSON.stringify(result.problem));
  assert.equal(entry.slot, 'sidebar-left');
  assert.equal((await call({ kind: 'client', ...entry, digest: 'old' })).problem, 'changed');
  return async (page, expect) => {
    const link = page.locator('.aw-plugins').getByRole('button', { name: entry.title });
    await link.click({ timeout: 30000 });
    const surface = page.getByRole('region', { name: '插件页面' });
    const frame = surface.frameLocator('iframe');
    const field = frame.getByLabel('测试年份');
    await field.fill('2024,2025');
    // CDP viewport emulation displaces WebView2 cross-origin pointer coordinates.
    // Use the keyboard for the native form inside the isolated frame.
    await field.press('Enter');
    await expect(frame.locator('output')).toHaveText('2025');
    await frame.getByRole('button', { name: '结束筛选' }).press('Enter');
    await expect(surface).toHaveCount(0);
    await call({ kind: 'bundle', name, enabled: false });
    assert.equal((await call({ kind: 'client', ...entry })).problem, 'changed');
    await link.click();
    await expect(surface.getByRole('alert')).toContainText('停用', { timeout: 20000 });
    await surface.getByRole('button', { name: '返回对话' }).click();
    await call({ kind: 'remove', name, version: entry.version });
    console.log('Native session action: filter, return and stale entry passed.');
  };
}
