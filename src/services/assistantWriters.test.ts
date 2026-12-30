import { describe, it, expect } from 'vitest';
import { AssistantWriters } from './assistantWriters';
import type { EventData } from './dsh';

const route = { provider: 'chatgpt', model: 'mock', connection: 'local' };
const input = { id: 'q1', text: '询问', paths: [] };
function fixture() {
  const messages: string[] = [];
  let launches = 0;
  let emit: (e: EventData) => void = () => {};
  const writers = new AssistantWriters(
    async (_a, _b, _c, receive, prepare) => {
      launches++;
      emit = receive;
      setTimeout(() => emit(prepare ? { type: 'prepared', view: [] } : { type: 'ready' }), 10);
      return { id: 'w', session: 's', workspace: '', deviceScope: 'owner' };
    },
    async (_, message) => {
      const m = message as { type: string; id: string };
      messages.push(m.type);
      if (m.type === 'activate') emit({ type: 'ready' });
      if (m.type === 'query') {
        emit({ type: 'status', status: 'running' });
        emit({ type: 'accepted', id: m.id });
      }
      if (m.type === 'answer') emit({ type: 'settled', id: m.id });
    },
  );
  return {
    writers,
    messages,
    launches: () => launches,
    emit: (e: EventData) => emit(e),
    submit: (account = 'owner') =>
      writers.submit('case', route, 's', input, async () => {}, account),
  };
}
describe('desktop writer ownership', () => {
  it('does not activate a cold host or resubmit when the local viewer attaches', async () => {
    const f = fixture();
    expect(await f.submit()).toBe('s');
    f.emit({ type: 'ask', kind: 'archive', id: 'ask', detail: { title: '材料' } });
    const seen: EventData[] = [];
    await f.writers.open('case', route, 's', (e) => seen.push(e), true);
    expect(seen.map((e) => e.type)).toEqual(['ready', 'status', 'ask']);
    const w = f.writers.find('case', 's', route, 'owner');
    await f.writers.decide(w, 'ask', { allow: false });
    await expect(f.writers.decide(w, 'ask', { allow: true })).rejects.toThrow();
    expect(f.launches()).toBe(1);
    expect(f.messages).toEqual(['query', 'answer']);
    f.emit({ type: 'status', status: 'idle' });
    await f.writers.close('w');
  });
  it('activates a prewarmed session exactly once and keeps ownership while the phone is away', async () => {
    const f = fixture();
    await f.writers.open('case', route, 's', () => {}, true);
    await f.submit();
    await f.writers.close('w');
    expect(f.writers.live()).toHaveLength(1);
    expect(f.messages).toEqual(['activate', 'query']);
    f.emit({ type: 'status', status: 'idle' });
    await f.writers.close('w');
    expect(f.messages.at(-1)).toBe('close');
  });
  it('does not attach or answer when an owner changes', async () => {
    const f = fixture();
    await f.writers.open('case', route, 's', () => {}, false);
    expect(f.writers.find('case', 's', route, 'another')).toBeUndefined();
    await expect(f.submit('another')).rejects.toThrow('工作区');
    expect(f.messages).toEqual([]);
    await f.writers.close('w');
  });
});
