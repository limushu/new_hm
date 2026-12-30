import type { Host, Request, RPC } from './contracts';
import { connect, type State } from './link';
import { offline, type Device, type Relay } from './transport';

type Packet =
  | { kind: 'request'; id: string; request: Request }
  | { kind: 'reply'; id: string; data?: unknown; error?: string }
  | { kind: 'changed' }
  | { kind: 'revoked' };
const missing = '未能确认电脑端的结果，请先查看原会话。系统不会自动重发。';
export function client(
  relay: Relay,
  device: Device,
  state: (s: State) => void,
  change: () => void,
  revoked: () => void,
) {
  const pending = new Map<string, (error?: string, data?: unknown) => void>();
  const reject = () => {
    for (const finish of pending.values()) finish(offline);
  };
  const link = connect(
    relay,
    device,
    'phone',
    (s) => {
      if (s !== 'online') reject();
      state(s);
    },
    (value) => {
      const msg = value as Packet;
      if (msg?.kind === 'changed') change();
      if (msg?.kind === 'revoked') {
        reject();
        link.close();
        revoked();
      }
      if (msg?.kind === 'reply') pending.get(msg.id)?.(msg.error, msg.data);
    },
  );
  const call: RPC = (op, args) =>
    new Promise((resolve, reject) => {
      if (pending.size >= 8) {
        reject(Error('有操作正在处理，请稍候'));
        return;
      }
      const id = crypto.randomUUID();
      const timer = setTimeout(() => finish(missing), 100000);
      function finish(error?: string, data?: unknown) {
        if (!pending.delete(id)) return;
        clearTimeout(timer);
        if (error) reject(Error(error));
        else resolve(data as never);
      }
      pending.set(id, finish);
      void link
        .send({ kind: 'request', id, request: { op, args } })
        .catch((e) => finish(String(e)));
    });
  return {
    call,
    close() {
      reject();
      link.close();
    },
  };
}
export function serve(relay: Relay, device: Device, host: Host, state: (s: State) => void) {
  const seen = new Set<string>();
  let active = true,
    busy = 0,
    online = false;
  const link = connect(
    relay,
    device,
    'desktop',
    (s) => {
      online = s === 'online';
      state(s);
    },
    (value) => {
      const msg = value as Packet;
      if (
        !active ||
        msg?.kind !== 'request' ||
        typeof msg.id !== 'string' ||
        msg.id.length !== 36 ||
        seen.has(msg.id)
      )
        return;
      const { id, request } = msg;
      if (seen.size >= 4096) seen.delete(seen.keys().next().value!);
      seen.add(id);
      const reply = async (data?: unknown, error?: string) => {
        if (active) await link.send({ kind: 'reply', id, data, error });
      };
      if (busy >= 8) {
        void reply(undefined, '操作过于频繁，请稍后再试').catch(() => {});
        return;
      }
      busy++;
      void host
        .run(request, id)
        .then((data) => reply(data))
        .catch((e) =>
          reply(undefined, e instanceof Error ? e.message.slice(0, 300) : '电脑未能完成操作'),
        )
        .catch(() => {})
        .finally(() => {
          busy--;
        });
    },
  );
  let timer: ReturnType<typeof setTimeout> | undefined;
  const unsubscribe = host.subscribe(() => {
    if (timer || !online) return;
    timer = setTimeout(() => {
      timer = undefined;
      if (active && online) void link.send({ kind: 'changed' }).catch(() => {});
    }, 480);
  });
  function close() {
    if (!active) return;
    active = false;
    unsubscribe();
    host.close();
    clearTimeout(timer);
  }
  return {
    async revoke() {
      close();
      if (online)
        await Promise.race([
          link.send({ kind: 'revoked' }).catch(() => {}),
          new Promise((resolve) => setTimeout(resolve, 800)),
        ]);
      link.close();
    },
    close() {
      close();
      link.close();
    },
  };
}
