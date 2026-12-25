// The packaged bridge sees the same service contract as the local IM plugin.
// No external account, endpoint, or credentials are required.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
const { createDelivery, wechatOwner, registerCaseTools } = await import(
  pathToFileURL(join(process.argv[2], 'im-host.mjs'))
);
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

// One synthetic QR owner and a real SDK-style tool context. Neither arguments
// from the model nor a saved target are evidence of an inbound identity.
const home = mkdtempSync(join(tmpdir(), 'im-owner-'));
process.env.DSH_HOME = home;
const location = join(home, 'integrations', 'dsh-weixin');
mkdirSync(location, { recursive: true });
const bot = { channel: 'weixin', botId: 'wx_fixture' };
const account = {
  botId: bot.botId,
  accountId: 'robot',
  ownerUserId: 'owner',
  createdAt: 'first',
  connectedAt: 'now',
};
const policy = { mode: 'allowlist', allowlist: { users: [] } };
const group = { mode: 'allowlist', allowlist: { users: [] } };
function persist() {
  writeFileSync(join(location, 'config.json'), JSON.stringify({ version: 1, accounts: [account] }));
  writeFileSync(
    join(location, 'workspaces.json'),
    JSON.stringify({
      version: 2,
      accessPolicies: { [bot.botId]: { direct: policy, group } },
    }),
  );
}
persist();
const dm = { ...bot, chatType: 'dm', senderId: 'owner', conversationKey: 'p2p:owner' };
let current = dm;
const api = {
  listBots: async () => [bot],
  describeConversationSync: (id) => (id === 'verified' ? current : null),
};
const { fingerprint } = await wechatOwner(api, home);
assert.ok(fingerprint);
assert.equal((await wechatOwner(api, home, 'verified')).fingerprint, fingerprint);
assert.equal((await wechatOwner(api, home, 'different')).fingerprint, undefined);
for (const change of [
  { senderId: 'other' },
  { channel: 'other' },
  { botId: 'other' },
  { conversationKey: 'group:owner' },
  { senderIsBot: true },
  { chatType: 'group' },
]) {
  current = { ...dm, ...change };
  assert.equal((await wechatOwner(api, home, 'verified')).fingerprint, undefined);
}
current = dm;
policy.allowlist.users = [{ id: account.ownerUserId }];
persist();
assert.equal((await wechatOwner(api, home, 'verified')).fingerprint, fingerprint);
policy.allowlist.users.push({ id: 'someone-else' });
persist();
assert.equal((await wechatOwner(api, home, 'verified')).fingerprint, undefined);
policy.allowlist.users = [];
group.allowlist.users.push({ id: 'other' });
persist();
assert.equal((await wechatOwner(api, home, 'verified')).fingerprint, undefined);
group.allowlist.users = [];
policy.mode = 'open';
persist();
assert.equal((await wechatOwner(api, home)).fingerprint, undefined);
policy.mode = 'allowlist';
persist();
let tool,
  last,
  decision = 'rejected',
  asked = 0;
const services = {
  dshIm: api,
  tools: {
    register: (def) => {
      tool = def;
    },
  },
  approval: {
    request: async (request) => {
      assert.equal(request.callId, 'real-call');
      asked++;
      if (decision === 'rebind') {
        account.connectedAt = 'new';
        persist();
        return 'allowed-once';
      }
      return decision;
    },
  },
};
const access = registerCaseTools(
  { get: (key) => services[key] },
  [{ name: 'archive_material' }],
  async (call) => {
    last = call;
    return access({ call, expected: fingerprint, reason: '归档到隔离样案' });
  },
);
const exec = { name: tool.name, callId: 'real-call', agent: { session: { id: 'verified' } } };
const request = async (ctx) =>
  JSON.parse(await tool.execute({ sessionId: 'verified', senderId: 'owner' }, ctx));
assert.deepEqual(await request({ ...exec, agent: { session: { id: 'other' } } }), {});
assert.equal(asked, 0);
assert.deepEqual(await request(exec), { outcome: 'rejected' });
assert.deepEqual(await access({ call: last }), {});
decision = 'allowed-once';
assert.equal((await request(exec)).fingerprint, fingerprint);
decision = 'rebind';
assert.notEqual((await request(exec)).fingerprint, fingerprint);
assert.deepEqual(await request(exec), {});
assert.equal(asked, 3);
