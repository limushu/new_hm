import { CompactEncrypt, compactDecrypt, base64url } from 'jose';
import type { Relay, Device } from './transport';
import { offline } from './transport';

const limit = 16 * 1024 * 1024,
  slice = 80 * 1024;
const encode = new TextEncoder(),
  decode = new TextDecoder('utf-8', { fatal: true });
export type State = 'connecting' | 'waiting' | 'online';
type Envelope = {
  from: string;
  to: string;
  role: string;
  at: number;
  seq: number;
  kind: 'hello' | 'ack' | 'pulse' | 'data';
  part?: string;
  index?: number;
  count?: number;
  id?: string;
};
export type Link = { send: (message: unknown) => Promise<void>; close: () => void };

// Enrollment is not liveness. Each subscription starts a new challenge.
// All application packets target the current connection at both ends.
export function connect(
  relay: Relay,
  device: Device,
  role: 'phone' | 'desktop',
  state: (s: State) => void,
  receive: (payload: unknown) => void,
): Link {
  let self = '',
    peer = '',
    serial = 0,
    last = 0,
    lastSeen = 0,
    closed = false;
  let output = Promise.resolve(),
    input = Promise.resolve(),
    wire = Promise.resolve();
  let assembly:
    | { id: string; count: number; chunks: Uint8Array[]; size: number; start: number }
    | undefined;
  let waiting = 0,
    queued = 0;
  const retired = new Set<string>();
  function clear() {
    self = peer = '';
    last = serial = 0;
    assembly = undefined;
    if (!closed) state('connecting');
  }
  function deliver(packet: Pick<Envelope, 'kind'> & Partial<Envelope>, target = peer) {
    const from = self;
    const task = wire.then(async () => {
      if (!from || from !== self || closed) throw Error(offline);
      const body = await new CompactEncrypt(
        encode.encode(
          JSON.stringify({ ...packet, role, from, to: target, at: Date.now(), seq: ++serial }),
        ),
      )
        .setProtectedHeader({ alg: 'dir', enc: 'A256GCM' })
        .encrypt(device.key);
      if (from !== self || closed) throw Error(offline);
      await driver.publish(body);
    });
    wire = task.catch(() => {});
    return task;
  }
  const hello = () => void deliver({ kind: 'hello' }, '').catch(() => {});
  async function incoming(body: string, epoch: string) {
    const { plaintext } = await compactDecrypt(body, device.key, {
      keyManagementAlgorithms: ['dir'],
      contentEncryptionAlgorithms: ['A256GCM'],
    });
    if (epoch !== self || closed) return;
    const p: Envelope = JSON.parse(decode.decode(plaintext));
    const { kind, from, to, at, seq } = p;
    if (
      p.role === role ||
      !from ||
      retired.has(from) ||
      !Number.isSafeInteger(at) ||
      Math.abs(Date.now() - at) > 90000 ||
      !Number.isSafeInteger(seq)
    )
      return;
    if (kind === 'hello') {
      await deliver({ kind: 'ack' }, from);
      if (role === 'desktop' && from !== peer) hello();
      return;
    }
    if (to !== self || (from === peer && seq <= last)) return;
    if (from !== peer) {
      if (kind !== 'ack') return;
      // A fresh response to our challenge is required before accepting data.
      if (peer) retired.add(peer);
      peer = from;
      last = seq;
      assembly = undefined;
      lastSeen = Date.now();
      await deliver({ kind: 'ack' });
      if (epoch === self && !closed) state('online');
      return;
    }
    last = seq;
    lastSeen = Date.now();
    if (kind === 'pulse') {
      await deliver({ kind: 'ack' });
      return;
    }
    if (kind !== 'data') return;
    const { part, id, index, count } = p;
    if (!part || !id || !count || count > Math.ceil(limit / slice)) return;
    if (index === 0) assembly = { id, count, size: 0, chunks: [], start: Date.now() };
    const a = assembly;
    if (
      !a ||
      a.id !== id ||
      a.count !== count ||
      a.chunks.length !== index ||
      Date.now() - a.start > 110000
    )
      return;
    const bytes = base64url.decode(part);
    a.size += bytes.length;
    if (a.size > limit) {
      assembly = undefined;
      return;
    }
    a.chunks.push(bytes);
    if (a.chunks.length !== count) return;
    assembly = undefined;
    const all = new Uint8Array(a.size);
    let pos = 0;
    for (const chunk of a.chunks) {
      all.set(chunk, pos);
      pos += chunk.length;
    }
    receive(JSON.parse(decode.decode(all)));
  }
  function restart() {
    peer = '';
    last = serial = 0;
    assembly = undefined;
    retired.clear();
    self = crypto.randomUUID();
    state('waiting');
    queueMicrotask(hello);
  }
  const driver = relay(device.room, {
    connection(ready) {
      if (!closed) ready ? restart() : clear();
    },
    packet(body) {
      if (!self || closed || body.length > 205000 || waiting >= 48) return;
      const epoch = self;
      waiting++;
      input = input
        .then(() => incoming(body, epoch))
        .catch(() => {})
        .finally(() => {
          waiting--;
        });
    },
  });
  const timer = setInterval(() => {
    if (!self) return;
    if (assembly && Date.now() - assembly.start > 110000) assembly = undefined;
    if (!peer) {
      if (role === 'phone') hello();
    } else if (Date.now() - lastSeen > 32000) restart();
    else if (Date.now() - lastSeen >= 10000) void deliver({ kind: 'pulse' }).catch(() => {});
  }, 6000);
  return {
    send(data) {
      const current = peer,
        epoch = self;
      if (!current || closed) return Promise.reject(Error(offline));
      const bytes = encode.encode(JSON.stringify(data));
      if (bytes.length > limit || queued + bytes.length > limit * 2)
        return Promise.reject(Error('传输内容过大，请分次操作'));
      queued += bytes.length;
      const task = output
        .then(async () => {
          const id = crypto.randomUUID(),
            count = Math.ceil(bytes.length / slice);
          for (let index = 0; index < count; index++) {
            if (current !== peer || epoch !== self || closed) throw Error(offline);
            const part = base64url.encode(bytes.subarray(index * slice, (index + 1) * slice));
            await deliver({ kind: 'data', id, count, index, part }, current);
            if (count > 1) await new Promise((resolve) => setTimeout(resolve, 38));
          }
        })
        .finally(() => {
          queued -= bytes.length;
        });
      output = task.catch(() => {});
      return task;
    },
    close() {
      closed = true;
      clearInterval(timer);
      clear();
      driver.close();
    },
  };
}
