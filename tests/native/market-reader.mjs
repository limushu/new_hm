// Exercise the bundled reader with a loopback index. Production IPC cannot
// select the market's origins or supply its own index data.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
const { communityReader } = await import(
  pathToFileURL(join(process.argv[2], 'community-market.mjs')).href
);
const seen = [];
const index = createServer((req, res) => {
  seen.push(req.url);
  if (req.url !== '/catalog.json') return res.writeHead(503).end();
  const plugins = Array.from({ length: 23 }, (_, i) => ({
    name: 'sample-' + i,
    title: { en: 'Sample ' + i, zh: i === 0 ? '翻译助手' : '日程管理' },
    metadata: { category: i === 0 ? 'tools' : 'tasks', sortKeys: { github_stars: i } },
    versions: [
      {
        version: '1.0.0',
        publishTimestamp: 1720000000 + i,
        source: { type: 'npm' },
        ...(i === 22 ? { engines: { dsh: '>=9999.0.0' } } : {}),
      },
    ],
  }));
  res.writeHead(200, { 'content-type': 'application/json' }).end(
    JSON.stringify({
      format: 1,
      title: '样案',
      plugins,
      metadata: {
        categories: { tools: { title: '工具' }, tasks: { title: '任务' } },
        sortKeys: { github_stars: { title: '星标', order: 'desc' } },
      },
    }),
  );
});
await new Promise((resolve) => index.listen(0, '127.0.0.1', resolve));
const at = 'http://127.0.0.1:' + index.address().port;
const reader = await communityReader(
  [{ name: 'sample-21', installed: true, version: '1.0.0' }],
  {},
  [at + '/unavailable', at + '/catalog.json'],
);
try {
  const query = { kind: 'community', text: '', category: '', order: 'popular', offset: 0 };
  await assert.rejects(reader.search({ ...query, kind: 'install' }));
  const page = await reader.search(query);
  assert.equal(page.total, 23);
  assert.equal(page.nextOffset, 20);
  assert.equal(page.entries[0].name, 'sample-22');
  assert.equal(page.entries[0].defaultVersion, undefined);
  assert.equal(page.entries[1].installation.status, 'installed');
  assert.equal((await reader.search({ ...query, offset: 20 })).entries.length, 3);
  const hit = await reader.search({
    ...query,
    text: '翻译',
    category: 'tools',
    order: 'relevance',
  });
  assert.equal(hit.total, 1);
  assert.equal(hit.entries[0].versions[0].install.spec, 'sample-0@1.0.0');
  await assert.rejects(reader.detail({ name: 'sample-0', version: '404.0.0' }));
  await assert.rejects(reader.detail({ name: 'unknown', version: '1.0.0' }));
  assert.deepEqual(seen, ['/unavailable', '/catalog.json']);
  await reader.search({ ...query, refresh: true });
  assert.deepEqual(seen, ['/unavailable', '/catalog.json', '/catalog.json']);
} finally {
  await reader.close();
  index.close();
}
