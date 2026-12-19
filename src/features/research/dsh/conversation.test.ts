import { expect, test } from 'vitest';
import type { Entry } from '../../../services/dsh';
import { createConversationView, messageText } from './conversation';

test('会话按调用编号配对，逐条追加与历史回放一致', () => {
  const event = (value: Partial<Entry>): Entry => ({
    type: 'entry',
    kind: 'boundary',
    time: 101,
    turn: 1,
    step: 1,
    ...value,
  });
  const prompt = event({ kind: 'user', message: 'prompt', text: '隔离样案' });
  const first = event({ kind: 'tool', name: 'read_file', call: 'one', text: '核对第一页' });
  const second = event({ kind: 'tool', name: 'read_file', call: 'two', text: '核对末页' });
  const answer = event({ kind: 'assistant', message: 'response', text: '完成核对' });
  const rows = [
    prompt,
    event({ boundary: 'turn/start' }),
    event({ boundary: 'step/start' }),
    first,
    second,
  ];
  const project = createConversationView();
  const initial = project(rows);
  expect(initial.tools.get(first)).toMatchObject({ callId: 'one' });
  const reply = event({ kind: 'result', call: 'two', text: '缺少末页', failed: true });
  const partial = project([...rows, reply]);
  expect(partial.tools.get(second)).toMatchObject({ kind: 'tool-result', callId: 'two' });
  expect(partial.tools.get(first)).not.toHaveProperty('kind', 'tool-result');
  const complete = [
    ...rows,
    reply,
    event({ kind: 'result', call: 'one', text: '第一页已读取' }),
    answer,
    event({ boundary: 'step/end' }),
    event({ boundary: 'turn/end', finish: 'completed' }),
  ];
  const live = project(complete);
  project([]);
  const replay = project(complete);
  for (const view of [live, replay]) {
    expect(view.mapped.get(prompt)?.kind).toBe('user');
    expect(view.mapped.get(answer)?.kind).toBe('assistant-step');
    expect(messageText(view, prompt)).toBe('隔离样案');
    expect(messageText(view, answer)).toBe('完成核对');
    expect(view.tools.get(first)).toMatchObject({ kind: 'tool-result', callId: 'one' });
    expect(view.tools.get(second)).toMatchObject({ kind: 'tool-result', callId: 'two' });
  }
  expect(initial.tools.get(second)).not.toHaveProperty('kind', 'tool-result');
  const old = event({ kind: 'assistant', turn: undefined, step: undefined, text: '旧会话' });
  const restored = project([old]);
  expect(restored.tools.size).toBe(0);
  expect(messageText(restored, old)).toBe('旧会话');
});
