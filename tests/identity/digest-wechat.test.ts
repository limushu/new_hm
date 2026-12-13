import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { createHash, createCipheriv, createDecipheriv, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { identityMigrationSql } from '../../scripts/identity-migration.mjs';
import {
  runScheduled,
  serveSubscription,
  type Dependencies,
  type Data,
} from '../../supabase/functions/digest-wechat/handler';
import { callbackConfig, wechatCallback } from '../../supabase/functions/digest-wechat/callback';
import { officialChannel, type Counts } from '../../supabase/functions/digest-wechat/channel';
const db = new PGlite(),
  alice = randomUUID(),
  bob = randomUUID(),
  ada = randomUUID(),
  devA = randomUUID(),
  devB = randomUUID(),
  worker = 'b'.repeat(64);
const wx = {
  DIGEST_WECHAT_APP_ID: 'wx-fixture',
  DIGEST_WECHAT_CALLBACK_TOKEN: 'callback-fixture',
  DIGEST_WECHAT_ENCODING_KEY: Buffer.alloc(32, 99).toString('base64').slice(0, -1),
};
const cfg = callbackConfig((k) => wx[k as keyof typeof wx])!;
const sent: { openid: string; counts: Counts; message: string }[] = [];
let loseReply = false,
  earlyReceipt = false;
async function result(sql: string, params: unknown[] = []) {
  return (await db.query<{ v: Data }>(sql, params)).rows[0].v;
}
const deps: Dependencies = {
  user: async (bearer) =>
    new Map([
      ['Bearer alice', alice],
      ['Bearer bob', bob],
      ['Bearer ada', ada],
    ]).get(bearer) ?? null,
  async step(actor, op, args) {
    return result('select public.digest_wechat_step($1,$2,$3) v', [
      actor,
      op,
      JSON.stringify(args),
    ]);
  },
  claim: () => result('select public.digest_wechat_claim() v'),
  qr: async (t) => 'data:image/png;base64,' + Buffer.from(t).toString('base64'),
  authorizeWorker: async (key) =>
    (await db.query<{ ok: boolean }>('select public.digest_wechat_worker_authorized($1) ok', [key]))
      .rows[0].ok,
  channel: {
    async createTicket(id) {
      return 'ticket-' + id;
    },
    async send(openid, counts) {
      const message = String(100 + sent.length);
      sent.push({ openid, counts, message });
      if (loseReply) throw Error('lost response');
      if (earlyReceipt)
        expect(
          (
            await event(openid, {
              MsgType: 'event',
              Event: 'TEMPLATESENDJOBFINISH',
              MsgID: message,
              Status: 'success',
            })
          ).status,
        ).toBe(200);
      return { state: 'accepted', message };
    },
  },
};
beforeAll(async () => {
  await db.exec(
    'create role anon;create role authenticated;create role service_role bypassrls;create schema auth;create table auth.users(id uuid primary key)',
  );
  const sql = identityMigrationSql(
    readFileSync(
      new URL('../../supabase/migrations/202612130002_digest_wechat.sql', import.meta.url),
      'utf8',
    ),
    '202612130002',
  );
  await db.exec(sql);
  await db.exec(sql);
  await db.query('insert into auth.users values($1),($2),($3)', [alice, bob, ada]);
  await db.query('update anjian_internal.wechat_scheduler_key set secret=$1', [worker]);
}, 60000);
afterAll(() => db.close());
async function api(action: Data, user = 'alice', depsForRequest = deps) {
  const req = new Request('https://example.invalid/digest-wechat', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + user },
    body: JSON.stringify({ device: user === 'bob' ? devB : devA, ...action }),
  });
  const response = await serveSubscription(req, depsForRequest);
  return { status: response.status, data: await response.json() };
}
const sign = (parts: string[]) => createHash('sha1').update(parts.sort().join('')).digest('hex');
function encrypted(plain: string, app = cfg.appid) {
  const data = Buffer.from(plain),
    length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const bytes = Buffer.concat([Buffer.alloc(16, 7), length, data, Buffer.from(app)]),
    n = 32 - (bytes.length % 32);
  const cipher = createCipheriv('aes-256-cbc', cfg.key, cfg.key.subarray(0, 16));
  cipher.setAutoPadding(false);
  return Buffer.concat([
    cipher.update(Buffer.concat([bytes, Buffer.alloc(n, n)])),
    cipher.final(),
  ]).toString('base64');
}
async function event(openid: string, extra: Record<string, string>, mode = 'ok') {
  const t = String(Math.floor(Date.now() / 1000)),
    nonce = 'test-nonce';
  const plain =
    '<xml>' +
    Object.entries({ ToUserName: 'gh_fixture', FromUserName: openid, CreateTime: t, ...extra })
      .map(([k, v]) => `<${k}><![CDATA[${v}]]></${k}>`)
      .join('') +
    '</xml>';
  const cipher = encrypted(plain, mode === 'wrong-app' ? 'other-app' : cfg.appid);
  const q = new URLSearchParams({
    timestamp: t,
    nonce,
    msg_signature: sign([mode === 'bad-signature' ? 'bogus' : cfg.token, t, nonce, cipher]),
  });
  return wechatCallback(
    new Request('https://example.invalid/callback?' + q, {
      method: 'POST',
      body:
        mode === 'plaintext' ? plain : '<xml><Encrypt><![CDATA[' + cipher + ']]></Encrypt></xml>',
    }),
    cfg,
    deps.step,
  );
}
async function bind(user: string, openid: string) {
  const c = (await api({ action: 'begin' }, user)).data.challenge;
  expect(c.qrImage).toContain('data:image/png');
  await event(openid, { MsgType: 'event', Event: 'subscribe', EventKey: 'qrscene_' + c.id });
  expect((await api({ action: 'status' }, user)).data.binding).toBeNull();
  expect((await api({ action: 'status' }, user)).data.challenge.scanned).toBe(true);
  const response = await event(openid, { MsgType: 'text', Content: c.code });
  const xml = await response.text();
  const field = (name: string) =>
    new RegExp('<' + name + '>(?:<!\\[CDATA\\[)?(.*?)(?:\\]\\]>)?</' + name + '>').exec(xml)?.[1] ??
    '';
  expect(field('MsgSignature')).toBe(
    sign([cfg.token, field('TimeStamp'), field('Nonce'), field('Encrypt')]),
  );
  const decipher = createDecipheriv('aes-256-cbc', cfg.key, cfg.key.subarray(0, 16));
  decipher.setAutoPadding(false);
  const bytes = Buffer.concat([
    decipher.update(Buffer.from(field('Encrypt'), 'base64')),
    decipher.final(),
  ]);
  expect(bytes.subarray(20, 20 + bytes.readUInt32BE(16)).toString()).toContain(
    '已订阅案笺待办提醒',
  );
  return (await api({ action: 'status' }, user)).data.binding;
}
const day = (offset = 0) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
function snapshot(binding: string, n: number) {
  return {
    action: 'snapshot',
    binding,
    plan: { enabled: true, time: '00:00', zone: 'UTC' },
    snapshot: {
      day: day(),
      observedAt: new Date().toISOString(),
      overdue: n,
      undated: 1,
      byDate: { [day()]: n + 2, [day(3)]: n + 4 },
    },
  };
}
const drain = async (key = worker) =>
  runScheduled(
    new Request('https://example.invalid/dispatch', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + key },
    }),
    deps,
  );
test('微信 URL 校验、签名、密文里的账号以及开放条件', async () => {
  const t = String(Math.floor(Date.now() / 1000)),
    signature = sign([cfg.token, t, 'nonce']);
  const req = new Request(
    'https://example.invalid/callback?' +
      new URLSearchParams({ timestamp: t, nonce: 'nonce', signature, echostr: 'echo123' }),
  );
  expect(await (await wechatCallback(req, cfg, deps.step)).text()).toBe('echo123');
  for (const bad of ['bad-signature', 'wrong-app', 'plaintext'])
    expect(
      (await event('fake', { MsgType: 'event', Event: 'subscribe' }, bad)).status,
    ).toBeGreaterThanOrEqual(400);
  expect((await api({ action: 'status' }, 'anonymous')).status).toBe(401);
  expect(
    (await api({ action: 'status' }, 'alice', { ...deps, channel: undefined })).data.available,
  ).toBe(false);
  expect((await api({ action: 'begin' }, 'alice', { ...deps, channel: undefined })).status).toBe(
    503,
  );
  expect((await drain('a'.repeat(64))).status).toBe(403);
  expect(
    (await api({ action: 'begin' }, 'bob', { ...deps, availableFor: (id) => id === alice })).status,
  ).toBe(503);
  for (const as of ['anon', 'authenticated']) {
    await db.exec('set role ' + as);
    try {
      await expect(db.query('select public.digest_wechat_claim()')).rejects.toThrow();
      await expect(
        db.query('select * from anjian_internal.wechat_scheduler_key'),
      ).rejects.toThrow();
    } finally {
      await db.exec('reset role');
    }
  }
});
test('两人独立绑定、拒绝错误绑定及文件内容、离线定时、乱序回执、重复执行、退订', async () => {
  const a = await bind('alice', 'wx_alice'),
    b = await bind('bob', 'wx_bob');
  expect(a).toBeTruthy();
  expect(b).toBeTruthy();
  expect(a).not.toEqual(b);
  expect((await api({ action: 'status', device: devB })).data).toMatchObject({
    binding: a,
    source: false,
  });
  expect((await api({ action: 'unsubscribe', binding: a }, 'bob')).data.binding).toBe(b);
  expect((await api({ ...snapshot(a, 55), device: devB })).data.active).toBe(false);
  expect((await api(snapshot(a, 55), 'bob')).data.active).toBe(false);
  expect((await api({ ...snapshot(a, 42), caseTitle: 'sensitive' })).status).toBe(400);
  expect((await api(snapshot(a, 2))).data.active).toBe(true);
  expect((await api(snapshot(b, 8), 'bob')).data.active).toBe(true);
  const paused = snapshot(a, 2);
  paused.plan.enabled = false;
  await api(paused);
  await drain();
  expect(sent.some((x) => x.openid === 'wx_alice')).toBe(false);
  await api(snapshot(a, 2));
  earlyReceipt = true;
  expect((await drain()).ok).toBe(true);
  expect((await drain()).ok).toBe(true);
  expect(sent.map((x) => [x.openid, x.counts.overdue]).sort()).toEqual([
    ['wx_alice', 2],
    ['wx_bob', 8],
  ]);
  expect(sent[0].counts).toHaveProperty('today', sent[0].counts.overdue + 2);
  const status = (await api({ action: 'status' })).data;
  expect(status.deliveries).toEqual([{ day: day(), state: 'delivered' }]);
  expect(JSON.stringify(status)).not.toContain('wx_alice');
  await event('wx_bob', { MsgType: 'event', Event: 'unsubscribe' });
  expect((await api({ action: 'status' }, 'bob')).data.binding).toBeNull();
  expect((await api({ action: 'unsubscribe', binding: a })).data.binding).toBeNull();
  expect((await api(snapshot(a, 2))).data.active).toBe(false);
  const stored = await db.query<{ snapshot: unknown }>(
    'select snapshot from anjian_internal.wechat_subscription where owner_id=$1',
    [alice],
  );
  expect(stored.rows[0].snapshot).toBeNull();
});
test('放弃与过期订阅不能复活，关机跨日按上次同步的到期日重算，响应遗失不重发', async () => {
  let c = (await api({ action: 'begin' }, 'ada')).data.challenge;
  await api({ action: 'cancel', challenge: c.id }, 'ada');
  await event('wx_ada', { MsgType: 'event', Event: 'SCAN', EventKey: c.id });
  await event('wx_ada', { MsgType: 'text', Content: c.code });
  expect((await api({ action: 'status' }, 'ada')).data.binding).toBeNull();
  await db.query(
    "update anjian_internal.wechat_subscription set started=now()-interval '10 minutes' where owner_id=$1",
    [ada],
  );
  c = (await api({ action: 'begin' }, 'ada')).data.challenge;
  await db.query(
    "update anjian_internal.wechat_subscription set expires=now()-interval '1 second',started=now()-interval '10 minutes' where owner_id=$1",
    [ada],
  );
  await event('wx_ada', { MsgType: 'event', Event: 'SCAN', EventKey: c.id });
  await event('wx_ada', { MsgType: 'text', Content: c.code });
  expect((await api({ action: 'status' }, 'ada')).data.binding).toBeNull();
  const a = await bind('ada', 'wx_ada');
  expect((await api(snapshot(a, 3), 'ada')).data.active).toBe(true);
  await db.query('update anjian_internal.wechat_subscription set snapshot=$2 where owner_id=$1', [
    ada,
    JSON.stringify({
      day: day(-45),
      overdue: 3,
      undated: 2,
      byDate: { [day(-40)]: 8, [day()]: 1, [day(300)]: 4 },
    }),
  ]);
  loseReply = true;
  earlyReceipt = false;
  await drain();
  await drain();
  const jobs = sent.filter((x) => x.openid === 'wx_ada');
  expect(jobs).toHaveLength(1);
  expect(jobs[0].counts).toEqual({ overdue: 11, today: 1, upcoming: 4, undated: 2 });
  expect((await api({ action: 'status' }, 'ada')).data.deliveries[0].state).toBe('unconfirmed');
});
test('官方 API 使用临时场景码和逐个 OpenID 的已选模板字段，受理和送达分别记录', async () => {
  const env: Record<string, string> = {
    DIGEST_WECHAT_APP_ID: 'wx-fixture',
    DIGEST_WECHAT_APP_SECRET: 'fixture',
    DIGEST_WECHAT_TEMPLATE_ID: 'fixture-template',
    DIGEST_WECHAT_COUNT_FIELDS: 'number5,number2,number4,number6',
  };
  const bodies: Data[] = [];
  const adapter = officialChannel(
    (k) => env[k],
    async (url, init) => {
      const u = new URL(String(url));
      expect(u.origin).toBe('https://api.weixin.qq.com');
      bodies.push(JSON.parse(String(init?.body)));
      return Response.json(
        u.pathname.endsWith('/stable_token')
          ? { access_token: 'fixture-token', expires_in: 7200 }
          : u.pathname.endsWith('/create')
            ? { ticket: 'fixture-qr' }
            : { errcode: 0, msgid: 123456 },
      );
    },
  )!;
  expect(await adapter.createTicket('scene')).toBe('fixture-qr');
  expect(
    await adapter.send('wx_A', { overdue: 1, today: 2, upcoming: 3, undated: 4 }, 'ticket'),
  ).toEqual({ state: 'accepted', message: '123456' });
  expect(bodies[1]).toMatchObject({
    action_name: 'QR_STR_SCENE',
    action_info: { scene: { scene_str: 'scene' } },
  });
  expect(bodies[2]).toEqual({
    touser: 'wx_A',
    template_id: 'fixture-template',
    client_msg_id: 'ticket',
    data: {
      number5: { value: '1' },
      number2: { value: '2' },
      number4: { value: '3' },
      number6: { value: '4' },
    },
  });
});
