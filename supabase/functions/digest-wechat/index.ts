import { callbackConfig, wechatCallback } from './callback.ts';
import { officialChannel } from './channel.ts';
import { runScheduled, serveSubscription, showQr, type Dependencies } from './handler.ts';
const env = (name: string) => Deno.env.get(name);
const origin = env('SUPABASE_URL')!,
  service = env('SUPABASE_SERVICE_ROLE_KEY')!;
const config = callbackConfig(env);
const pilots = new Set(
  (env('DIGEST_WECHAT_PILOT_USERS') ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
);
const general = env('DIGEST_WECHAT_ENABLED') === 'true';
async function rpc(name: string, body: object) {
  const r = await fetch(new URL('/rest/v1/rpc/' + name, origin), {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(7500),
    headers: {
      authorization: 'Bearer ' + service,
      apikey: service,
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw Error('storage_unavailable');
  return await r.json();
}
const deps: Dependencies = {
  channel: config && (general || pilots.size > 0) ? officialChannel(env) : undefined,
  availableFor: (owner) => general || pilots.has(owner),
  qr: showQr,
  async user(authorization) {
    const r = await fetch(new URL('/auth/v1/user', origin), {
      headers: { authorization, apikey: env('SUPABASE_ANON_KEY')! },
      redirect: 'error',
      signal: AbortSignal.timeout(7500),
    });
    if (r.status === 401 || r.status === 403) return null;
    if (!r.ok) throw Error('auth_unavailable');
    return (await r.json()).id;
  },
  step: (actor, op, args) => rpc('digest_wechat_step', { actor, op, args }),
  authorizeWorker: (proof) => rpc('digest_wechat_worker_authorized', { proof }),
  claim: () => rpc('digest_wechat_claim', {}),
};
Deno.serve((req: Request) => {
  const route = new URL(req.url).pathname.replace(/\/$/, '').split('/').pop();
  if (route === 'callback') return wechatCallback(req, config, deps.step);
  if (route === 'dispatch') return runScheduled(req, deps);
  if (route === 'digest-wechat') return serveSubscription(req, deps);
  return new Response(null, { status: 404 });
});
