import { setImmediate } from 'node:timers/promises';
import { afterEach, expect, test, vi } from 'vitest';
import { AssistantConnections } from './assistantConnections';
import type { EventData, Route } from './dsh';

const route = { provider: 'compatible', model: 'm1', connection: 'account' };
const flush = () => setImmediate();

function setup() {
  const channels: Array<(event: EventData) => void> = [];
  const driver = {
    open: vi.fn(
      async (
        _case: string,
        _route: Route,
        session: string | undefined,
        send: (event: EventData) => void,
      ) => {
        const id = String(channels.push(send));
        return { id, session: session ?? 'new', workspace: 'case' };
      },
    ),
    close: vi.fn(async (_id: string) => {}),
    dispatch: vi.fn(async (_id: string, _message: object) => {}),
  };
  const client = new AssistantConnections(driver);
  async function complete(session: string) {
    const notify = vi.fn();
    client.connect('case', route, session, notify, false);
    await flush();
    const send = channels.at(-1)!;
    send({ type: 'ready' });
    send({ type: 'permission', text: 'read-only' });
    send({ type: 'status', status: 'idle' });
    return { send, notify };
  }
  return { client, driver, channels, complete };
}

afterEach(() => vi.useRealTimers());

test('commands and receipts stay with their session, including during a switch', async () => {
  const { client, driver, complete } = setup();
  const a = await complete('A');
  const pending = expect(client.control({ operation: 'cancel' })).rejects.toThrow('会话已关闭');
  await client.leave(true, true);
  await pending;
  expect(driver.close).toHaveBeenCalledWith('1');
  const b = await complete('B');
  const control = client.control({ operation: 'edit', message: 'message', text: '修订' });
  const [host, action] = driver.dispatch.mock.calls.at(-1)!;
  expect(host).toBe('2');
  const { id } = action as { id: string };
  a.send({ type: 'controlled', id });
  b.send({ type: 'controlled', id, rejected: '消息已发出' });
  await expect(control).rejects.toThrow('消息已发出');
  driver.dispatch.mockRejectedValueOnce(Error('transport'));
  await expect(client.control({ operation: 'cancel' })).rejects.toThrow('消息未送达');
  await client.leave();
});

test('a failed park cannot mark a restored connection ready for another message', async () => {
  const { client, driver, complete } = setup();
  await complete('A');
  let fail!: (e: Error) => void;
  driver.dispatch.mockImplementationOnce(
    () =>
      new Promise<void>((_, reject) => {
        fail = reject;
      }),
  );
  await client.leave(true, true);
  const notify = vi.fn();
  client.connect('case', route, 'A', notify, true);
  expect(client.ready).toBeUndefined();
  fail(Error('closed'));
  await flush();
  expect(notify.mock.calls.map(([e]) => e.type)).toEqual(['prepared', 'fatal']);
  await expect(client.query({ id: 'q', text: '消息', attachments: [], paths: [] })).rejects.toThrow(
    '连接未就绪',
  );
  expect(driver.dispatch).toHaveBeenCalledTimes(1);
  await client.leave();
});

test('preparation and ready notifications are consumed once per host, not once per event', async () => {
  const { client, driver, channels } = setup();
  const notify = vi.fn();
  client.connect('case', route, undefined, notify, true);
  await flush();
  client.connect('case', route, undefined, notify, false);
  for (let repeat = 0; repeat < 2; ++repeat) channels[0]({ type: 'prepared', view: [] });
  for (let repeat = 0; repeat < 2; ++repeat) channels[0]({ type: 'ready' });
  channels[0]({ type: 'prepared', view: [] });
  expect(driver.dispatch).toHaveBeenCalledTimes(1);
  expect(notify.mock.calls.map(([event]) => event.type)).toEqual(['prepared', 'ready']);
  await client.leave();
});

test('local preparation does not activate a model, even if a query races the opening handshake', async () => {
  const { client, driver, channels } = setup();
  const notify = vi.fn();
  client.connect('case', route, undefined, notify, true);
  await flush();
  channels[0]({ type: 'phase', text: '连接中' });
  expect(notify).not.toHaveBeenCalled();
  expect(driver.dispatch).not.toHaveBeenCalled();
  client.connect('case', route, undefined, notify, false);
  channels[0]({ type: 'prepared', view: [] });
  client.connect('case', route, undefined, notify, false);
  expect(driver.open).toHaveBeenCalledTimes(1);
  expect(driver.dispatch).toHaveBeenCalledTimes(1);
  expect(driver.dispatch).toHaveBeenCalledWith('1', expect.objectContaining({ type: 'activate' }));
  await client.leave();
});

test('switching restores the original writer, with fresh notifications and no extra query', async () => {
  const { client, driver, complete } = setup();
  const a = await complete('A');
  await client.leave(true, true);
  const b = await complete('B');
  await client.leave(true, true);
  const target = vi.fn();
  client.connect('case', route, 'A', target, true);
  await flush();
  expect(client.current?.id).toBe('1');
  expect(target.mock.calls.map(([e]) => e)).toEqual([
    { type: 'prepared', view: [{ type: 'permission', text: 'read-only' }] },
    { type: 'ready' },
  ]);
  b.send({ type: 'fatal', text: 'late' });
  a.send({ type: 'phase', text: 'current' });
  expect(target).toHaveBeenCalledTimes(3);
  expect(target).toHaveBeenLastCalledWith({ type: 'phase', text: 'current' });
  expect(driver.open).toHaveBeenCalledTimes(2);
  expect(driver.dispatch.mock.calls.map(([, x]) => x)).toEqual([
    expect.objectContaining({ type: 'park' }),
    expect.objectContaining({ type: 'park' }),
  ]);
  await client.leave();
  expect(driver.close).toHaveBeenCalledTimes(2);
});

test('retains only the last idle connection, releases on expiry or when busy', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const { client, driver, complete } = setup();
  await complete('A');
  await client.leave(true, true);
  await complete('B');
  await client.leave(true, true);
  const c = await complete('C');
  expect(driver.close.mock.calls).toEqual([['1']]);
  await vi.advanceTimersByTimeAsync(90_001);
  expect(driver.close.mock.calls).toEqual([['1'], ['2']]);
  c.send({ type: 'status', status: 'running' });
  await client.leave(true, true);
  expect(driver.close.mock.calls).toEqual([['1'], ['2'], ['3']]);
});

test.each([{ model: 'm2' }, { connection: 'other' }, { reasoningEffort: 'high' }])(
  'different route %o releases the prior writer before restoring the same session',
  async (next) => {
    const { client, driver, complete } = setup();
    await complete('A');
    await client.leave(true, true);
    let finish!: () => void;
    driver.close.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    client.connect('case', { ...route, ...next }, 'A', vi.fn(), true);
    await flush();
    expect(driver.open).toHaveBeenCalledTimes(1);
    finish();
    await flush();
    expect(client.current).toMatchObject({ session: 'A', id: '2' });
    await client.leave();
  },
);

test('leaving during startup closes the late host without leaking a ready event', async () => {
  const { client, driver, channels } = setup();
  const notify = vi.fn();
  client.connect('case', route, undefined, notify, true);
  await Promise.resolve();
  await client.leave();
  channels[0]({ type: 'ready' });
  await flush();
  expect(notify).not.toHaveBeenCalled();
  expect(driver.close).toHaveBeenCalledTimes(1);
  expect(driver.dispatch).not.toHaveBeenCalled();
});

test.each([true, false])(
  'a case can claim its standby before sending, already prepared %s',
  async (ready) => {
    const { client, driver, channels } = setup();
    client.prime('case', route, 'owner');
    client.prime('case', route, 'owner');
    await flush();
    const notify = vi.fn();
    expect(client.current).toBeUndefined();
    if (ready) channels[0]({ type: 'prepared', view: [] });
    client.connect('case', route, undefined, notify, true, 'owner');
    client.discardStandby();
    expect(client.current?.id).toBe('1');
    expect(driver.dispatch).not.toHaveBeenCalled();
    client.connect('case', route, undefined, notify, false, 'owner');
    if (!ready) channels[0]({ type: 'prepared', view: [] });
    expect(driver.open).toHaveBeenCalledTimes(1);
    expect(driver.open).toHaveBeenCalledWith('case', route, undefined, expect.any(Function), true);
    expect(driver.dispatch).toHaveBeenCalledTimes(1);
    expect(driver.dispatch).toHaveBeenCalledWith(
      '1',
      expect.objectContaining({ type: 'activate' }),
    );
    await client.leave();
  },
);

test.each([
  { caseId: 'other' },
  { scope: 'other' },
  { session: 'old' },
  { config: { provider: 'chatgpt' } },
  { config: { model: 'next' } },
  { config: { reasoningEffort: 'high' } },
  { config: { windowTokens: 1234 } },
  { config: { connection: 'second' } },
])('never assign a prepared process to another destination %o', async (change) => {
  const { client, driver, channels } = setup();
  client.prime('case', route, 'owner');
  await flush();
  const {
    caseId = 'case',
    scope = 'owner',
    session,
    config,
  } = change as {
    caseId?: string;
    scope?: string;
    session?: string;
    config?: Partial<Route>;
  };
  const notify = vi.fn();
  client.connect(caseId, { ...route, ...config }, session, notify, false, scope);
  channels[0]({ type: 'prepared', view: [] });
  await flush();
  expect(driver.dispatch).not.toHaveBeenCalled();
  expect(driver.close).toHaveBeenCalledWith('1');
  expect(client.current?.id).toBe('2');
  expect(notify).not.toHaveBeenCalled();
  await client.leave();
});

test('an expired, failed or cancelled standby never dispatches or retries', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const { client, driver, channels } = setup();
  client.prime('case', route, 'owner');
  await flush();
  channels[0]({ type: 'fatal', text: 'offline' });
  await flush();
  client.prime('case', route, 'owner');
  await flush();
  channels[1]({ type: 'prepared', view: [] });
  await vi.advanceTimersByTimeAsync(90001);
  client.prime('case', route, 'owner');
  await Promise.resolve();
  client.discardStandby();
  await flush();
  expect(driver.close.mock.calls).toEqual([['1'], ['2'], ['3']]);
  expect(driver.open).toHaveBeenCalledTimes(3);
  expect(driver.dispatch).not.toHaveBeenCalled();
  expect(client.warming).toBe(false);
});
