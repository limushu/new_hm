import { handleSms } from './handler.ts';
import { tencentChannel } from './tencent.ts';

const env = (key: string) => Deno.env.get(key);
const origin = env('SUPABASE_URL'),
  service = env('SUPABASE_SERVICE_ROLE_KEY') || '';
const channel = tencentChannel(env, fetch);
Deno.serve((request: Request) =>
  handleSms(request, {
    secret: env('DIGEST_SMS_OTP_SECRET') || '',
    channel,
    async user(authorization) {
      const r = await fetch(new URL('/auth/v1/user', origin), {
        headers: { authorization, apikey: env('SUPABASE_ANON_KEY') || '' },
        redirect: 'error',
        signal: AbortSignal.timeout(8000),
      });
      if (r.status === 401 || r.status === 403) return null;
      if (!r.ok) throw Error('auth_unavailable');
      return (await r.json()).id;
    },
    async step(actor, op, args) {
      const r = await fetch(new URL('/rest/v1/rpc/digest_sms_step', origin), {
        method: 'POST',
        headers: {
          authorization: 'Bearer ' + service,
          apikey: service,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ actor, op, args }),
        redirect: 'error',
        signal: AbortSignal.timeout(8000),
      });
      if (!r.ok) throw Error('storage_unavailable');
      return await r.json();
    },
  }),
);
