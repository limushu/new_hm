import { randomInt, randomUUID } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { countKeys, type Counts, type WechatChannel } from './channel.ts';
import { readLimited } from './callback.ts';
export type Data = Record<string, unknown>;
export type Step = (actor: string | null, op: string, args: Data) => Promise<Data>;
export type Dependencies = {
  user(auth: string): Promise<string | null>;
  step: Step;
  channel?: WechatChannel;
  availableFor?(owner: string): boolean;
  authorizeWorker(key: string): Promise<boolean>;
  claim(): Promise<Data>;
  qr(ticket: string): Promise<string>;
};
const uuid = (v: unknown): v is string =>
  typeof v === 'string' && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(v);
const number = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= 9999999;
const object = (v: unknown): v is Data => !!v && typeof v === 'object' && !Array.isArray(v);
const isoDate = (v: unknown): v is string =>
  typeof v === 'string' &&
  /^\d{4}-\d\d-\d\d$/.test(v) &&
  !isNaN(Date.parse(v)) &&
  new Date(v).toISOString().slice(0, 10) === v;
const only = (x: Data, keys: string[]) => Object.keys(x).every((k) => keys.includes(k));
const reply = (status: number, data: Data) =>
  Response.json(data, { status, headers: { 'cache-control': 'no-store' } });
const fail = (status: number, code: string) => reply(status, { code });
function snapshotArgs(x: Data, now: number) {
  const p = x.plan,
    s = x.snapshot;
  if (
    !uuid(x.binding) ||
    !uuid(x.device) ||
    !object(p) ||
    !object(s) ||
    !only(x, ['action', 'binding', 'plan', 'snapshot', 'device']) ||
    !only(p, ['enabled', 'time', 'zone']) ||
    typeof p.enabled !== 'boolean' ||
    typeof p.time !== 'string' ||
    !/^([01]\d|2[0-3]):[0-5]\d$/.test(p.time) ||
    typeof p.zone !== 'string' ||
    p.zone.length > 80 ||
    !only(s, ['day', 'observedAt', 'overdue', 'undated', 'byDate']) ||
    !isoDate(s.day) ||
    !number(s.overdue) ||
    !number(s.undated) ||
    !object(s.byDate) ||
    typeof s.observedAt !== 'string' ||
    !Number.isFinite(Date.parse(s.observedAt)) ||
    Math.abs(Date.parse(s.observedAt) - now) > 300000
  )
    return;
  let localDay;
  try {
    localDay = new Intl.DateTimeFormat('sv-SE', {
      timeZone: p.zone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(now);
  } catch {
    return;
  }
  if (
    s.day !== localDay ||
    Object.entries(s.byDate).some(([day, n]) => !isoDate(day) || !number(n) || day < String(s.day))
  )
    return;
  if (
    Number(s.overdue) +
      Number(s.undated) +
      Object.values(s.byDate).reduce<number>((n, v) => n + Number(v), 0) >
    9999999
  )
    return;
  return {
    binding: x.binding,
    device: x.device,
    enabled: p.enabled,
    time: p.time,
    zone: p.zone,
    snapshot: s,
  };
}
export async function showQr(ticket: string) {
  const url = new URL('https://mp.weixin.qq.com/cgi-bin/showqrcode');
  url.searchParams.set('ticket', ticket);
  const resp = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(7000) });
  if (!resp.ok) throw Error('wechat_qr_unavailable');
  const b = Buffer.from(await resp.arrayBuffer());
  if (b.length > 120000) throw Error('wechat_qr_unavailable');
  const png = b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
    jpeg = b[0] === 255 && b[1] === 216;
  if (!png && !jpeg) throw Error('wechat_qr_unavailable');
  return 'data:image/' + (png ? 'png' : 'jpeg') + ';base64,' + b.toString('base64');
}
export async function serveSubscription(req: Request, deps: Dependencies) {
  if (req.method !== 'POST') return fail(405, 'method_not_allowed');
  const auth = req.headers.get('authorization') ?? '';
  if (!/^Bearer [\w.~-]+$/.test(auth)) return fail(401, 'wechat_sign_in');
  let x: unknown;
  try {
    x = JSON.parse(await readLimited(req, 2097152));
  } catch {
    return fail(400, 'wechat_invalid');
  }
  if (!object(x)) return fail(400, 'wechat_invalid');
  try {
    const actor = await deps.user(auth);
    if (!uuid(actor)) return fail(401, 'wechat_sign_in');
    const available = !!deps.channel && (deps.availableFor?.(actor) ?? true);
    if (!uuid(x.device)) return fail(400, 'wechat_invalid');
    const device = x.device;
    const step = (op: string, args: Data = {}) => deps.step(actor, op, { ...args, device });
    let state: Data;
    switch (x.action) {
      case 'status':
        state = await step('status');
        break;
      case 'cancel':
        if (!uuid(x.challenge)) return fail(400, 'wechat_invalid');
        state = await step('cancel', { challenge: x.challenge });
        break;
      case 'unsubscribe':
        if (!uuid(x.binding)) return fail(400, 'wechat_invalid');
        state = await step('unsubscribe', { binding: x.binding });
        break;
      case 'snapshot': {
        const args = snapshotArgs(x, Date.now());
        if (!args) return fail(400, 'wechat_invalid');
        if (!available) return fail(503, 'wechat_not_configured');
        return reply(200, await step('snapshot', args));
      }
      case 'begin': {
        if (!available || !deps.channel) return fail(503, 'wechat_not_configured');
        state = await step('begin', {
          challenge: randomUUID(),
          code: String(randomInt(1000000)).padStart(6, '0'),
        });
        if (state.error) return fail(429, 'wechat_rate_limit');
        const c = state.challenge;
        if (object(c) && uuid(c.id) && !c.ticket) {
          const ticket = await deps.channel.createTicket(c.id);
          state = await step('ticket', { challenge: c.id, ticket });
        }
        break;
      }
      default:
        return fail(400, 'wechat_invalid');
    }
    const c = state.challenge;
    let challenge: Data | null = null;
    if (available && object(c)) {
      challenge = {
        id: c.id,
        scanned: c.scanned,
        code: c.code,
        expiresAt: c.expiresAt,
        qrImage:
          x.action === 'begin' && typeof c.ticket === 'string' ? await deps.qr(c.ticket) : null,
      };
    }
    return reply(200, {
      available,
      binding: state.binding ?? null,
      source: state.source === true,
      syncedAt: state.syncedAt ?? null,
      challenge,
      deliveries: state.deliveries ?? [],
    });
  } catch (error) {
    return fail(
      503,
      error instanceof Error && error.message === 'wechat_qr_unavailable'
        ? 'wechat_qr_unavailable'
        : 'wechat_unavailable',
    );
  }
}
export async function runScheduled(req: Request, deps: Dependencies) {
  if (req.method !== 'POST') return fail(405, 'method_not_allowed');
  const key = req.headers.get('authorization')?.match(/^Bearer ([a-f0-9]{64})$/)?.[1];
  try {
    if (!key || !(await deps.authorizeWorker(key))) return fail(403, 'forbidden');
    if (!deps.channel) return fail(503, 'wechat_not_configured');
    const deadline = Date.now() + 24000;
    let processed = 0;
    while (processed < 100 && Date.now() < deadline) {
      const job = await deps.claim();
      if (job.skip) {
        processed++;
        continue;
      }
      if (!uuid(job.owner)) break;
      const { owner, binding, ticket, openid, counts } = job;
      if (
        !uuid(binding) ||
        !uuid(ticket) ||
        typeof openid !== 'string' ||
        !object(counts) ||
        !countKeys.every((k) => number(counts[k]))
      )
        throw Error('invalid job');
      let result: { state: string; message?: string } = { state: 'failed' };
      if (
        (deps.availableFor?.(owner) ?? true) &&
        (await deps.step(owner, 'eligible', { binding })).active === true
      ) {
        try {
          result = await deps.channel.send(openid, counts as Counts, ticket);
        } catch {
          result = { state: 'unconfirmed' };
        }
      }
      await deps.step(owner, 'record', { ticket, ...result });
      processed++;
    }
    return reply(200, { processed });
  } catch {
    return fail(503, 'wechat_unavailable');
  }
}
