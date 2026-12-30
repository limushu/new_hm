import { expect, it } from 'vitest';
import { connect } from './link';
import { invite, join, type Candidate } from './pairing';
import type { Relay } from './transport';
import { delivered } from './files';

it('rejects unrelated files, including user-authored paths', () => {
  expect(delivered([{ type: 'entry', kind: 'user', text: '[x](x.txt)', time: 0 }], 'x.txt')).toBe(
    false,
  );
  expect(
    delivered([{ type: 'entry', kind: 'artifacts', paths: ['../x.txt'], time: 0 }], '../x.txt'),
  ).toBe(false);
  expect(
    delivered(
      [{ type: 'entry', kind: 'assistant', text: '[x](成果%20A.pdf)', time: 0 }],
      '成果 A.pdf',
    ),
  ).toBe(true);
});
it('pairs, encrypts and reassembles large messages, rejects duplicates and late packets after reconnect', async () => {
  const sub = new Map<string, Set<Parameters<Relay>[1]>>();
  const seen: string[] = [];
  const relay: Relay = (room, handler) => {
    const clients = sub.get(room) ?? new Set<Parameters<Relay>[1]>();
    clients.add(handler);
    sub.set(room, clients);
    queueMicrotask(() => handler.connection(true));
    return {
      async publish(body) {
        seen.push(body);
        for (const other of clients) if (other !== handler) other.packet(body);
      },
      close() {
        clients.delete(handler);
      },
    };
  };
  const waiting: Candidate[] = [];
  const qr = await invite(
    relay,
    (c) => waiting.push(c),
    () => {},
  );
  const phone = await join(relay, qr.code, 'phone', () => {});
  await expect.poll(() => waiting.length).toBe(1);
  expect(waiting[0].device.key.extractable).toBe(false);
  expect(waiting[0].digits).toBe(phone.digits);
  phone.close();
  qr.close();
  const payload = '测试内容'.repeat(33000);
  const received: unknown[] = [];
  let isOnline = false;
  const desktop = connect(
    relay,
    waiting[0].device,
    'desktop',
    () => {},
    (item) => received.push(item),
  );
  const remote = connect(
    relay,
    phone.device,
    'phone',
    (s) => {
      isOnline = s === 'online';
    },
    () => {},
  );
  try {
    await expect.poll(() => isOnline).toBe(true);
    await remote.send({ payload });
    await expect.poll(() => received.length).toBe(1);
    expect(received[0]).toEqual({ payload });
    expect(seen.some((x) => x.includes('测试') || x.includes('payload'))).toBe(false);
    const peers = [...sub.get(phone.device.room)!];
    const saved = seen.slice(-5);
    for (const msg of saved) {
      peers[0].packet(msg);
      peers[0].packet(msg.slice(0, -5) + 'abcde');
    }
    peers[0].connection(false);
    peers[0].connection(true);
    for (const msg of saved) peers[0].packet(msg);
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(received).toHaveLength(1);
    await remote.send({ second: true });
    await expect.poll(() => received.length).toBe(2);
  } finally {
    remote.close();
    desktop.close();
  }
});
