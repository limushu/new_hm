import {
  createHash,
  createCipheriv,
  createDecipheriv,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';
import { Buffer } from 'node:buffer';
import type { Step } from './handler.ts';

type Env = (key: string) => string | undefined;
export function callbackConfig(env: Env) {
  const appid = env('DIGEST_WECHAT_APP_ID'),
    token = env('DIGEST_WECHAT_CALLBACK_TOKEN'),
    key = env('DIGEST_WECHAT_ENCODING_KEY');
  if (!appid || !token || !key || !/^[A-Za-z0-9+/]{43}$/.test(key)) return;
  return { appid, token, key: Buffer.from(key + '=', 'base64') };
}
type Config = NonNullable<ReturnType<typeof callbackConfig>>;
// We only consume the flat leaf fields of account events. Never expand XML entities.
function envelope(text: string) {
  const root = /^\s*<xml>([\s\S]*)<\/xml>\s*$/.exec(text);
  if (!root) throw Error('invalid event');
  const fields = new Map<string, string>();
  const leaf = /\s*<([A-Za-z][A-Za-z0-9]*)>(?:<!\[CDATA\[([\s\S]*?)\]\]>|([^<]*))<\/\1>\s*/gy;
  while (leaf.lastIndex < root[1].length) {
    const field = leaf.exec(root[1]);
    if (!field || fields.has(field[1])) throw Error('invalid field');
    fields.set(field[1], field[2] ?? field[3]);
  }
  return (key: string) => fields.get(key) ?? '';
}
function signed(value: string | null, parts: string[]) {
  if (!value || !/^[a-f0-9]{40}$/.test(value)) return false;
  return timingSafeEqual(
    Buffer.from(value, 'hex'),
    createHash('sha1')
      .update([...parts].sort().join(''))
      .digest(),
  );
}
function decrypt(encoded: string, cfg: Config) {
  if (!/^[a-zA-Z0-9+/]+={0,2}$/.test(encoded)) throw Error('bad ciphertext');
  const aes = createDecipheriv('aes-256-cbc', cfg.key, cfg.key.subarray(0, 16));
  aes.setAutoPadding(false);
  const b = Buffer.concat([aes.update(Buffer.from(encoded, 'base64')), aes.final()]);
  const pad = b[b.length - 1];
  if (b.length < 32 || pad < 1 || pad > 32 || !b.subarray(-pad).every((v) => v === pad))
    throw Error('bad padding');
  const n = b.readUInt32BE(16),
    end = 20 + n;
  if (end >= b.length - pad || b.subarray(end, b.length - pad).toString() !== cfg.appid)
    throw Error('bad recipient');
  return b.subarray(20, end).toString('utf8');
}
function passiveText(cfg: Config, to: string, from: string, body: string, now: number) {
  const time = String(Math.floor(now / 1000)),
    nonce = randomBytes(12).toString('hex');
  const xml = Buffer.from(
    '<xml><ToUserName><![CDATA[' +
      to +
      ']]></ToUserName><FromUserName><![CDATA[' +
      from +
      ']]></FromUserName><CreateTime>' +
      time +
      '</CreateTime><MsgType><![CDATA[text]]></MsgType><Content><![CDATA[' +
      body +
      ']]></Content></xml>',
  );
  const length = Buffer.alloc(4);
  length.writeUInt32BE(xml.length);
  const bytes = Buffer.concat([randomBytes(16), length, xml, Buffer.from(cfg.appid)]),
    n = 32 - (bytes.length % 32);
  const cipher = createCipheriv('aes-256-cbc', cfg.key, cfg.key.subarray(0, 16));
  cipher.setAutoPadding(false);
  const payload = Buffer.concat([
    cipher.update(Buffer.concat([bytes, Buffer.alloc(n, n)])),
    cipher.final(),
  ]).toString('base64');
  const signature = createHash('sha1')
    .update([cfg.token, time, nonce, payload].sort().join(''))
    .digest('hex');
  return new Response(
    '<xml><Encrypt><![CDATA[' +
      payload +
      ']]></Encrypt><MsgSignature><![CDATA[' +
      signature +
      ']]></MsgSignature><TimeStamp>' +
      time +
      '</TimeStamp><Nonce><![CDATA[' +
      nonce +
      ']]></Nonce></xml>',
    { headers: { 'content-type': 'application/xml', 'cache-control': 'no-store' } },
  );
}
export async function readLimited(req: Request, max: number) {
  const reader = req.body?.getReader();
  if (!reader) throw Error('empty request');
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (size + value.length > max) {
        await reader.cancel();
        throw Error('oversize');
      }
      chunks.push(value);
      size += value.length;
    }
    return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, size));
  } finally {
    reader.releaseLock();
  }
}
export async function wechatCallback(
  req: Request,
  cfg: Config | undefined,
  step: Step,
  now = Date.now(),
) {
  const reply = (text: string, status = 200) =>
    new Response(text, {
      status,
      headers: { 'cache-control': 'no-store', 'content-type': 'text/plain; charset=utf-8' },
    });
  if (!cfg) return reply('unavailable', 503);
  if (req.method !== 'GET' && req.method !== 'POST') return reply('method', 405);
  const q = new URL(req.url).searchParams,
    t = q.get('timestamp') ?? '',
    nonce = q.get('nonce') ?? '';
  if (!/^\d{10}$/.test(t) || Math.abs(now / 1000 - Number(t)) > 300 || !nonce || nonce.length > 128)
    return reply('invalid', 403);
  let op: string | undefined,
    args: Record<string, unknown> = {},
    recipient = '',
    sender = '',
    stopByText = false;
  try {
    const parts = [cfg.token, t, nonce];
    if (req.method === 'GET') {
      const echo = q.get('echostr') ?? '';
      if (!echo || echo.length > 2048) return reply('invalid', 403);
      if (q.has('msg_signature') && signed(q.get('msg_signature'), [...parts, echo]))
        return reply(decrypt(echo, cfg));
      return signed(q.get('signature'), parts) ? reply(echo) : reply('invalid', 403);
    }
    const encrypted = envelope(await readLimited(req, 32768))('Encrypt');
    if (!encrypted || !signed(q.get('msg_signature'), [...parts, encrypted]))
      return reply('invalid', 403);
    const get = envelope(decrypt(encrypted, cfg));
    const openid = get('FromUserName'),
      time = Number(get('CreateTime'));
    sender = get('ToUserName');
    recipient = openid;
    if (!/^[\w-]{1,128}$/.test(openid) || !Number.isSafeInteger(time) || time <= 0)
      return reply('invalid', 400);
    args = { openid, time };
    if (get('MsgType') === 'event') {
      const event = get('Event').toLowerCase();
      if (event === 'subscribe' || event === 'scan') {
        const challenge = get('EventKey').replace(/^qrscene_/, '');
        if (/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(challenge)) {
          op = 'scan';
          args.challenge = challenge;
        }
      } else if (event === 'unsubscribe') op = 'unfollow';
      else if (event === 'templatesendjobfinish' && /^\d{1,24}$/.test(get('MsgID'))) {
        op = 'receipt';
        args.message = get('MsgID');
        args.state = get('Status') === 'success' ? 'delivered' : 'failed';
      }
    } else if (get('MsgType') === 'text') {
      const code = /^(?:订阅\s*)?([0-9]{6})$/.exec(get('Content').trim());
      if (code) {
        op = 'confirm';
        args.code = code[1];
      } else if (get('Content').trim() === '退订') {
        op = 'unfollow';
        stopByText = true;
      }
    }
  } catch {
    return reply('invalid', 400);
  }
  if (op) {
    try {
      const result = await step(null, op, args);
      if (/^[\w-]{1,128}$/.test(sender) && (op === 'confirm' || stopByText)) {
        const body = stopByText
          ? '已停止当前微信的案笺待办提醒。'
          : result.confirmed
            ? '已订阅案笺待办提醒。可在这里回复「退订」随时停止。'
            : '订阅码无效或已过期，请回到案笺重新扫码。';
        return passiveText(cfg, recipient, sender, body, now);
      }
    } catch {
      return reply('retry', 503);
    }
  }
  return reply('success');
}
