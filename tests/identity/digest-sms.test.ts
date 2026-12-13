import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { handleSms, type Dependencies } from '../../supabase/functions/digest-sms/handler';
import type { SmsChannel } from '../../supabase/functions/digest-sms/tencent';
import { identityMigrationSql } from '../../scripts/identity-migration.mjs';

const db = new PGlite(),
  alice = '00000000-0000-4000-8000-000000000001',
  bob = '00000000-0000-4000-8000-000000000002';
beforeAll(async () => {
  await db.exec(
    'create role anon; create role authenticated; create role service_role bypassrls; create schema auth; create table auth.users(id uuid primary key);',
  );
  const sql = identityMigrationSql(
    readFileSync(
      new URL('../../supabase/migrations/202612130001_digest_sms.sql', import.meta.url),
      'utf8',
    ),
    '202612130001',
  );
  await db.exec(sql);
  await db.exec(sql);
  await db.query('insert into auth.users values ($1),($2)', [alice, bob]);
}, 60000);
afterAll(() => db.close());
const sms: { phone: string; purpose: string; values: string[]; ticket: string }[] = [];
let receipt: 'accepted' | 'delivered' = 'accepted',
  behavior: 'accepted' | 'lost' | 'retry' = 'accepted';
const channel: SmsChannel = {
  async send(phone, purpose, values, ticket) {
    sms.push({ phone, purpose, values, ticket });
    if (behavior === 'lost') throw Error('network');
    return { state: behavior, serial: behavior === 'accepted' ? 'fixture-serial' : undefined };
  },
  async receipt() {
    return receipt;
  },
};
const deps: Dependencies = {
  secret: 'synthetic-only',
  channel,
  user: async (token) => (token === 'Bearer alice' ? alice : token === 'Bearer bob' ? bob : null),
  async step(actor, op, args) {
    const { rows } = await db.query<{ v: Record<string, unknown> }>(
      'select public.digest_sms_step($1,$2,$3) v',
      [actor, op, JSON.stringify(args)],
    );
    return rows[0].v;
  },
};
async function api(data: object, as = 'alice', options = deps) {
  const r = await handleSms(
    new Request('https://fixture.invalid', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + as },
      body: JSON.stringify(data),
    }),
    options,
  );
  return { status: r.status, body: await r.json() };
}
const dates = (delta = 0) => new Date(Date.now() + delta * 86400000).toISOString().slice(0, 10);
test('认证、验证码重发限制、计数通知、重复调用、运营商回执和解绑贯通真实数据库', async () => {
  const phone = '+8613900000001';
  expect((await api({ action: 'challenge', phone }, 'guest')).status).toBe(401);
  expect(
    (await api({ action: 'challenge', phone }, 'alice', { ...deps, channel: undefined })).body.code,
  ).toBe('sms_not_configured');
  expect(sms).toHaveLength(0);
  const bind = await api({ action: 'challenge', phone });
  const challenge = bind.body.challenge,
    code = sms[0].values[0];
  expect(bind.status).toBe(200);
  expect(JSON.stringify(bind.body)).not.toContain(code);
  expect((await api({ action: 'challenge', phone }, 'bob')).status).toBe(429);
  expect((await api({ action: 'verify', challenge, code }, 'bob')).status).toBe(400);
  expect(
    (await api({ action: 'verify', challenge, code: code === '000000' ? '111111' : '000000' })).body
      .code,
  ).toBe('sms_invalid_code');
  const verified = await api({ action: 'verify', challenge, code });
  expect(verified.body).toEqual({ masked: '139****0001', binding: challenge });
  expect((await api({ action: 'verify', challenge, code })).body).toEqual(verified.body);
  const request = {
    action: 'submit',
    day: dates(),
    binding: challenge,
    counts: { overdue: 2, today: 3, upcoming: 4, undated: 5 },
  };
  expect((await api(request, 'bob')).body.state).toBe('canceled');
  const [first, repeat] = await Promise.all([api(request), api(request)]);
  expect(['accepted', 'checking']).toContain(first.body.state);
  expect(['accepted', 'checking']).toContain(repeat.body.state);
  expect(sms.filter((i) => i.purpose === 'digest')).toHaveLength(1);
  expect(sms.at(-1)?.values).toEqual(['2', '3', '4', '5']);
  receipt = 'delivered';
  expect((await api({ ...request, action: 'receipt' })).body).toEqual({ state: 'delivered' });
  expect((await api(request)).body).toEqual({ state: 'delivered' });
  expect((await api({ action: 'unlink', binding: challenge })).body.removed).toBe(true);
  expect((await api(request)).body.state).toBe('canceled');
  expect((await api({ action: 'verify', challenge, code })).status).toBe(400);
  expect(sms).toHaveLength(2);
});
test('回复丢失只核对同一笔，明确限流后有界重试，过期不会补发', async () => {
  const phone = '+8613800000002';
  receipt = 'accepted';
  behavior = 'accepted';
  const challenge = (await api({ action: 'challenge', phone }, 'bob')).body.challenge;
  const binding = (await api({ action: 'verify', challenge, code: sms.at(-1)!.values[0] }, 'bob'))
    .body.binding;
  const request = {
    action: 'submit',
    day: dates(),
    binding,
    counts: { overdue: 0, today: 0, upcoming: 0, undated: 0 },
  };
  const before = sms.length;
  behavior = 'lost';
  expect((await api(request, 'bob')).body.state).toBe('checking');
  expect((await api(request, 'bob')).body.state).toBe('accepted');
  expect(sms).toHaveLength(before + 1);
  expect((await api({ ...request, day: dates(-3), action: 'receipt' }, 'bob')).body.state).toBe(
    'expired',
  );
  behavior = 'retry';
  const next = { ...request, day: dates(1) };
  expect((await api(next, 'bob')).body.state).toBe('queued');
  expect((await api(next, 'bob')).body.state).toBe('queued');
  expect(sms).toHaveLength(before + 2);
  await db.query(
    "update digest_sms_delivery set retry_at=now()-interval '1 minute' where owner_id=$1 and day=$2",
    [bob, next.day],
  );
  behavior = 'accepted';
  expect((await api(next, 'bob')).body.state).toBe('accepted');
  expect(sms).toHaveLength(before + 3);
});
test('直接客户端无权读取手机号或调用内部操作', async () => {
  await db.exec('set role authenticated');
  try {
    await expect(db.query('select * from public.digest_sms_binding')).rejects.toThrow();
    await expect(
      db.query("select public.digest_sms_step($1,'challenge','{}')", [alice]),
    ).rejects.toThrow();
  } finally {
    await db.exec('reset role');
  }
});
