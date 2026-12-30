import {
  CompactEncrypt,
  base64url,
  compactDecrypt,
  exportJWK,
  generateKeyPair,
  importJWK,
} from 'jose';
import type { Device, Relay } from './transport';

const encode = new TextEncoder();
const lifetime = 3 * 60_000;
export interface Invitation {
  code: string;
  expires: number;
  close: () => void;
}
export interface Candidate {
  device: Device;
  digits: string;
}
const fmt = 'aj1';
const validId = (id: unknown) => typeof id === 'string' && /^[a-zA-Z0-9_-]{43}$/.test(id);
const random = () => base64url.encode(crypto.getRandomValues(new Uint8Array(32)));

async function candidate(secret: string, room: string, name: string): Promise<Candidate> {
  if (!validId(secret) || !validId(room)) throw Error('配对信息无效');
  const raw = new Uint8Array(base64url.decode(secret));
  const key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
  const digest = await crypto.subtle.digest('SHA-256', raw);
  return {
    device: { room, key, name, since: Date.now() },
    digits: String(new DataView(digest).getUint32(0) % 1000000).padStart(6, '0'),
  };
}

// The QR contains an ephemeral public key only. Having access to this
// broadcast URL grants no capability. The user compares both devices.
export async function invite(
  relay: Relay,
  present: (c: Candidate) => void,
  status: (online: boolean) => void,
): Promise<Invitation> {
  const keys = await generateKeyPair('ECDH-ES', { crv: 'P-256' });
  const { x, y } = await exportJWK(keys.publicKey);
  const room = random();
  const expires = Date.now() + lifetime;
  const code = [fmt, room, expires, x, y].join('.');
  let closed = false,
    claimed = false,
    checking = false;
  const link = relay(room, {
    connection: status,
    async packet(body) {
      if (closed || claimed || checking || body.length > 1500 || expires <= Date.now()) return;
      checking = true;
      try {
        const { plaintext } = await compactDecrypt(body, keys.privateKey, {
          keyManagementAlgorithms: ['ECDH-ES'],
          contentEncryptionAlgorithms: ['A256GCM'],
        });
        const input = JSON.parse(new TextDecoder().decode(plaintext));
        if (input.code !== code || typeof input.name !== 'string') return;
        const c = await candidate(
          input.secret,
          input.room,
          input.name.slice(0, 30).trim() || '手机',
        );
        if (closed || expires <= Date.now()) return;
        claimed = true;
        present(c);
      } catch {
        /* Reject noise on the public topic. */
      } finally {
        checking = false;
      }
    },
  });
  const close = () => {
    closed = true;
    link.close();
    clearTimeout(timer);
  };
  const timer = setTimeout(close, lifetime);
  return { code, expires, close };
}

export async function join(
  relay: Relay,
  input: string,
  name: string,
  status: (online: boolean) => void,
) {
  const code = input.trim();
  const [id, room, deadline, x, y, ...extra] = code.split('.');
  const expires = Number(deadline);
  if (
    id !== fmt ||
    extra.length ||
    ![room, x, y].every(validId) ||
    !Number.isSafeInteger(expires) ||
    expires < Date.now() ||
    expires > Date.now() + lifetime + 30000
  )
    throw Error('配对码无效或已过期，请在电脑上重新生成。');
  const pub = await importJWK({ kty: 'EC', crv: 'P-256', x, y }, 'ECDH-ES');
  const secret = random(),
    next = random();
  const body = await new CompactEncrypt(
    encode.encode(JSON.stringify({ code, secret, room: next, name: name.slice(0, 30) })),
  )
    .setProtectedHeader({ alg: 'ECDH-ES', enc: 'A256GCM' })
    .encrypt(pub);
  const c = await candidate(secret, next, '我的电脑');
  let closed = false;
  const send = () => {
    if (!closed && Date.now() < expires) void link.publish(body).catch(() => status(false));
  };
  const link = relay(room, {
    packet: () => {},
    connection(ready) {
      status(ready);
      if (ready) queueMicrotask(send);
    },
  });
  const repeat = setInterval(send, 3000);
  const close = () => {
    closed = true;
    clearInterval(repeat);
    clearTimeout(timer);
    link.close();
  };
  const timer = setTimeout(close, Math.max(0, expires - Date.now()));
  return { ...c, close, expires };
}
