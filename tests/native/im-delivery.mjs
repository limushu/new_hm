// The packaged bridge sees the same service contract as the local IM plugin.
// No external account, endpoint, or credentials are required.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
const { createDelivery } = await import(pathToFileURL(join(process.argv[2], 'im-host.mjs')));
const recent = { kind: 'user', route: { userId: 'sample' }, context: { speakerName: '联系人' } };
const saved = { ...recent, name: '已保存', targetId: 'fixture-saved' };
let recipients = [saved];
const sends = [];
let success = true;
const deliver = createDelivery(
  {
    listBots: async () => [{ botId: 'fixture-bot', channel: 'weixin' }],
    listTargets: async () => recipients,
    send: async (bot, destination, text) => {
      sends.push({ bot, destination, text });
      return { sent: success };
    },
  },
  async ({ method, payload }) => {
    assert.equal(method, 'dsh-im/dsh-im-delivery');
    assert.equal(payload.method, 'target.suggestion.list');
    return { reply: { result: { value: { suggestions: [recent] } } } };
  },
);
const { rows } = await deliver({ channel: '微信' });
assert.equal(rows.length, 1);
assert.match(rows[0].name, /已保存/);
assert.deepEqual(Object.keys(rows[0]).sort(), ['key', 'name']);
assert.deepEqual((await deliver({ channel: '飞书' })).rows, []);
assert.equal(sends.length, 0);
const message = { text: '模拟文字', channel: 'wechat' };
recipients = [{ ...saved, route: { userId: 'changed' } }];
assert.deepEqual(await deliver({ ...message, key: rows[0].key }), { error: 'changed' });
assert.equal(sends.length, 0);
recipients = [];
const [choice] = (await deliver({ channel: 'weixin' })).rows;
assert.match(choice.name, /联系人/);
assert.deepEqual(await deliver({ ...message, key: choice.key }), { sent: true });
assert.deepEqual(sends, [
  { bot: 'fixture-bot', destination: { kind: 'user', route: recent.route }, text: message.text },
]);
success = false;
assert.deepEqual(await deliver({ ...message, key: choice.key }), { error: 'unconfirmed' });
assert.equal(sends.length, 2);
