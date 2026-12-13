export const countKeys = ['overdue', 'today', 'upcoming', 'undated'] as const;
export type Counts = Record<(typeof countKeys)[number], number>;
export interface WechatChannel {
  createTicket(challenge: string): Promise<string>;
  send(
    openid: string,
    counts: Counts,
    ticket: string,
  ): Promise<{ state: 'accepted' | 'failed' | 'unconfirmed'; message?: string }>;
}
const origin = 'https://api.weixin.qq.com';
type Env = (key: string) => string | undefined;
export function officialChannel(env: Env, http: typeof fetch = fetch): WechatChannel | undefined {
  const appid = env('DIGEST_WECHAT_APP_ID'),
    secret = env('DIGEST_WECHAT_APP_SECRET'),
    template = env('DIGEST_WECHAT_TEMPLATE_ID'),
    fields = env('DIGEST_WECHAT_COUNT_FIELDS')
      ?.split(',')
      .map((v) => v.trim());
  if (
    !appid ||
    !secret ||
    !template ||
    fields?.length !== 4 ||
    new Set(fields).size !== 4 ||
    !fields.every((v) => /^(number|character_string|thing)\d+$/.test(v))
  )
    return;
  let cached: { value: string; until: number } | undefined;
  let refreshing: Promise<string> | undefined;
  async function post(path: string, body: unknown) {
    const r = await http(new URL(path, origin), {
      method: 'POST',
      redirect: 'error',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(7000),
    });
    if (!r.ok) throw Error('wechat_unavailable');
    const text = await r.text();
    if (text.length > 65536) throw Error('wechat_unavailable');
    // WeChat message IDs can exceed JavaScript's exact integer range.
    return JSON.parse(text.replace(/("msgid"\s*:\s*)(\d+)(?=\s*[,}])/g, '$1"$2"')) as Record<
      string,
      unknown
    >;
  }
  async function token(): Promise<string> {
    if (cached && cached.until > Date.now()) return cached.value;
    if (!refreshing)
      refreshing = post('/cgi-bin/stable_token', {
        grant_type: 'client_credential',
        appid,
        secret,
        force_refresh: false,
      })
        .then((r) => {
          if (
            typeof r.access_token !== 'string' ||
            !r.access_token ||
            typeof r.expires_in !== 'number'
          )
            throw Error('wechat_unavailable');
          cached = {
            value: r.access_token,
            until: Date.now() + 1000 * (Math.min(7200, r.expires_in) - 120),
          };
          return cached.value;
        })
        .finally(() => {
          refreshing = undefined;
        });
    return refreshing;
  }
  async function call(path: string, body: unknown) {
    const value = await token();
    const r = await post(path + '?access_token=' + encodeURIComponent(value), body);
    if ([40001, 40014, 42001].includes(Number(r.errcode))) {
      if (cached?.value === value) cached = undefined;
      return post(path + '?access_token=' + encodeURIComponent(await token()), body);
    }
    return r;
  }
  return {
    async createTicket(id) {
      const r = await call('/cgi-bin/qrcode/create', {
        expire_seconds: 300,
        action_name: 'QR_STR_SCENE',
        action_info: { scene: { scene_str: id } },
      });
      if (typeof r.ticket !== 'string' || !r.ticket || r.ticket.length > 2048)
        throw Error('wechat_qr_unavailable');
      return r.ticket;
    },
    async send(openid, counts, ticket) {
      const data = Object.fromEntries(
        countKeys.map((k, i) => [fields[i], { value: String(counts[k]) }]),
      );
      const r = await call('/cgi-bin/message/template/send', {
        touser: openid,
        template_id: template,
        data,
        client_msg_id: ticket,
      });
      if (r.errcode !== 0)
        return { state: typeof r.errcode === 'number' ? 'failed' : 'unconfirmed' };
      const message =
        typeof r.msgid === 'string'
          ? r.msgid
          : Number.isSafeInteger(r.msgid)
            ? String(r.msgid)
            : '';
      return /^\d{1,24}$/.test(message) ? { state: 'accepted', message } : { state: 'unconfirmed' };
    },
  };
}
