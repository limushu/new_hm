import { it, expect, vi } from 'vitest';
import { AssistantRobot } from './assistantRobot';
import type { EventData } from './dsh';

const binding = {
  caseId: 'sample',
  title: '隔离样案',
  route: { provider: 'compatible', model: 'offline', connection: 'test' },
  scope: 'one',
  version: '5.14.1',
};
const opened = { id: 'test-host', session: 'sid', workspace: 'work' };
const panel = 'https://anjian-im.localhost/00000000-0000-4000-8000-000000000000/';
const driver = () => ({
  open: vi.fn(
    async (_id: string, _route: unknown, _session: unknown, _onEvent: (e: EventData) => void) =>
      opened,
  ),
  close: vi.fn(async () => {}),
  dispatch: vi.fn(async () => {}),
});

it('显式启动、隐藏和重新打开使用同一个工作区，停止后旧事件失效', async () => {
  const d = driver(),
    service = new AssistantRobot(d);
  expect(d.open).not.toHaveBeenCalled();
  await service.start(binding);
  expect(d.open).toHaveBeenCalledWith(
    'sample',
    binding.route,
    undefined,
    expect.any(Function),
    false,
    { scope: 'one', version: '5.14.1' },
  );
  const event = d.open.mock.calls[0][3];
  event({ type: 'ready', panel });
  service.show(false);
  await service.start({ ...binding, caseId: 'another' });
  service.show(true);
  expect(d.open).toHaveBeenCalledTimes(1);
  expect(service.snapshot()).toMatchObject({ binding, phase: 'running', panel, visible: true });
  event({ type: 'ask', kind: 'provide', id: 'one', call: 'call', detail: {} });
  event({ type: 'cancel', id: 'call' });
  await expect(service.answer('one', { allow: true })).rejects.toThrow();
  expect(d.dispatch).not.toHaveBeenCalled();
  await service.stop();
  expect(d.close).toHaveBeenCalledWith('test-host');
  event({ type: 'ready', panel });
  expect(service.snapshot().phase).toBe('idle');
});
it('仅接收桌面内部面板地址，失败后可以重试', async () => {
  const d = driver(),
    service = new AssistantRobot(d);
  await service.start(binding);
  d.open.mock.calls[0][3]({ type: 'ready', panel: 'https://example.com/' });
  await vi.waitFor(() => expect(service.snapshot().phase).toBe('error'));
  expect(service.snapshot().panel).toBeUndefined();
  await service.start(binding);
  d.open.mock.calls[1][3]({ type: 'ready', panel });
  expect(service.snapshot().phase).toBe('running');
  await service.stop();
});
it('账号切换发生在服务启动途中会关闭迟到的服务', async () => {
  const d = driver(),
    service = new AssistantRobot(d);
  let finish!: () => void;
  d.open.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve(opened);
      }),
  );
  const launch = service.start(binding);
  await service.stop();
  finish();
  await launch;
  expect(d.close).toHaveBeenCalledWith('test-host');
  expect(service.snapshot().phase).toBe('idle');
});
