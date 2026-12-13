import { createHmac, randomInt, randomUUID } from 'node:crypto';
import type { SmsChannel } from './tencent.ts';
type Data = Record<string, unknown>;
export interface Dependencies {
  user(token: string): Promise<string | null>;
  step(actor: string, op: string, args: Data): Promise<Data>;
  secret: string;
  channel?: SmsChannel;
}
const uuid = (x: unknown): x is string =>
  typeof x === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(x);
const reply = (status: number, value: Data) =>
  Response.json(value, { status, headers: { 'cache-control': 'no-store' } });
const fail = (status: number, code: string) => reply(status, { code });
const countFields = ['overdue', 'today', 'upcoming', 'undated'] as const;
const knownStates = new Set([
  'accepted',
  'checking',
  'delivered',
  'failed',
  'expired',
  'canceled',
  'queued',
]);
async function readBody(req: Request) {
  const reader = req.body?.getReader();
  if (!reader) throw Error();
  const bytes = new Uint8Array(2048);
  let n = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (n + value.length > 2048) {
        await reader.cancel();
        throw Error();
      }
      bytes.set(value, n);
      n += value.length;
    }
  } finally {
    reader.releaseLock();
  }
  const x = JSON.parse(new TextDecoder().decode(bytes.subarray(0, n)));
  if (!x || Array.isArray(x) || typeof x !== 'object') throw Error();
  return x as Data;
}
export async function handleSms(req: Request, deps: Dependencies): Promise<Response> {
  if (req.method !== 'POST') return fail(405, 'method_not_allowed');
  const token = req.headers.get('authorization') || '';
  if (!/^Bearer [A-Za-z0-9._~-]+$/.test(token)) return fail(401, 'sms_sign_in');
  let x: Data;
  try {
    x = await readBody(req);
  } catch {
    return fail(400, 'sms_invalid_request');
  }
  try {
    const owner = await deps.user(token);
    if (!uuid(owner)) return fail(401, 'sms_sign_in');
    const step = (op: string, args: Data) => deps.step(owner, op, args);
    const proof = (text: string) => createHmac('sha256', deps.secret).update(text).digest('hex');
    if (x.action === 'unlink' && uuid(x.binding)) {
      await step('unlink', { binding: x.binding });
      return reply(200, { removed: true });
    }
    if (!deps.channel || !deps.secret) return fail(503, 'sms_not_configured');
    if (
      x.action === 'challenge' &&
      typeof x.phone === 'string' &&
      /^\+861[3-9]\d{9}$/.test(x.phone)
    ) {
      const challenge = randomUUID(),
        code = String(randomInt(1000000)).padStart(6, '0');
      const result = await step('challenge', {
        phone: x.phone,
        phoneKey: proof('phone|' + x.phone),
        challenge,
        proof: proof([owner, challenge, code].join('|')),
      });
      if (result.error) return fail(429, 'sms_rate_limit');
      // The carrier may have accepted a code even if our response was lost.
      // Keep the challenge usable when the user receives that code.
      const sent = await deps.channel
        .send(x.phone, 'verify', [code], challenge)
        .catch(() => ({ state: 'checking' }));
      if (sent.state === 'failed' || sent.state === 'retry') return fail(502, 'sms_code_failed');
      return reply(200, { challenge });
    }
    if (
      x.action === 'verify' &&
      uuid(x.challenge) &&
      typeof x.code === 'string' &&
      /^\d{6}$/.test(x.code)
    ) {
      const r = await step('verify', {
        challenge: x.challenge,
        proof: proof([owner, x.challenge, x.code].join('|')),
      });
      if (r.error) return fail(400, 'sms_invalid_code');
      return reply(200, { binding: r.binding, masked: r.masked });
    }
    if (
      (x.action !== 'submit' && x.action !== 'receipt') ||
      !uuid(x.binding) ||
      typeof x.day !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}$/.test(x.day) ||
      Number.isNaN(Date.parse(x.day)) ||
      new Date(x.day).toISOString().slice(0, 10) !== x.day
    )
      return fail(400, 'sms_invalid_request');
    const counts = x.counts as Data | undefined;
    if (
      x.action === 'submit' &&
      !countFields.every(
        (f) =>
          typeof counts?.[f] === 'number' &&
          Number.isSafeInteger(counts[f]) &&
          Number(counts[f]) >= 0 &&
          Number(counts[f]) <= 9999999,
      )
    )
      return fail(400, 'sms_invalid_request');
    const args = { binding: x.binding, day: x.day },
      ticket = randomUUID();
    let row = await step(x.action, { ...args, ticket });
    if (row.send === true) {
      // Claim is committed before sending. On lost responses this ticket is only reconciled.
      let sent;
      try {
        sent = await deps.channel.send(
          String(row.phone),
          'digest',
          countFields.map((f) => String(counts![f])),
          String(row.ticket),
        );
      } catch {
        return reply(200, { state: 'checking' });
      }
      row = await step('record', {
        ...args,
        ticket: row.ticket,
        state: sent.state === 'retry' ? 'queued' : sent.state,
        serial: sent.serial,
      });
    } else if ((row.state === 'checking' || row.state === 'accepted') && row.created) {
      const state = await deps.channel.receipt(
        String(row.phone),
        String(row.ticket),
        typeof row.serial === 'string' ? row.serial : undefined,
        String(row.created),
      );
      row = await step('record', { ...args, ticket: row.ticket, state });
    }
    if (!knownStates.has(String(row.state))) return fail(503, 'sms_unavailable');
    return reply(200, { state: row.state });
  } catch {
    return fail(503, 'sms_unavailable');
  }
}
