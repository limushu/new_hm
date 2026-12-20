import { expect, test } from 'vitest';
import { usageMeter } from '../../desktop/dsh/session-view.mjs';

// Synthetic SDK events and terminal Responses packets only. Never open a real session.
const usage = { inputTokens: 20, cacheReadTokens: 75, cacheWriteTokens: 5, outputTokens: 4 };
const shadow = { shadowedRange: { start: 0, end: 1 }, shadowedTokenCount: 10000 };
const summary = { ...shadow, llmStreamCall: true, usage };
const answer = { turn: 1, step: 1, content: [], stream: [], usage };
const question = { source: { kind: 'user' }, content: [{ type: 'text', text: 'test' }] };

function fixture() {
  const meter = usageMeter('root');
  function push(seq, type, data, session = 'root') {
    return meter.push(session, { seq, type, data, time: seq });
  }
  function observe(reasoning, session = 'root', input = 100) {
    const packet = {
      response: {
        usage: {
          input_tokens: input,
          output_tokens: 4,
          output_tokens_details: { reasoning_tokens: reasoning },
        },
      },
    };
    meter.observe(session)(Buffer.from('data: ' + JSON.stringify(packet) + '\n'));
  }
  push(1, 'user/message', question);
  return { push, observe, read: () => meter.view().usage };
}

test('compaction and answer with identical token counts consume distinct reasoning samples', () => {
  const { push, observe, read } = fixture();
  observe(2);
  expect(push(2, 'compaction/summary', summary)).toBe(true);
  expect(push(2, 'compaction/summary', summary)).toBe(false);
  expect(read().turn).toMatchObject({ calls: 1, compactionCalls: 1, reasoningTokens: 2 });
  observe(3);
  push(3, 'assistant/message', answer);
  expect(read().turn).toMatchObject({
    calls: 2,
    compactionCalls: 1,
    uncachedInputTokens: 40,
    cacheReadTokens: 150,
    cacheWriteTokens: 10,
    outputTokens: 8,
    reasoningTokens: 5,
    reasoningCalls: 2,
  });
  expect(read().session).toEqual(read().turn);
  push(4, 'user/message', question);
  expect(read().turn).toMatchObject({ calls: 0, compactionCalls: 0, reasoningTokens: 0 });
  expect(read().session).toMatchObject({ calls: 2, compactionCalls: 1, reasoningTokens: 5 });
});

test('compression does not replace a step, and a retried step counts separately', () => {
  const { push, observe, read } = fixture();
  observe(1);
  push(2, 'assistant/attempt', {
    turn: 1,
    step: 1,
    stream: [{ type: 'chunk', chunk: { type: 'usage', usage } }],
  });
  expect(read().turn).toMatchObject({ calls: 1, reasoningTokens: 1 });
  observe(2);
  push(3, 'compaction/summary', summary);
  observe(3, 'root', 101);
  push(4, 'assistant/message', { ...answer, usage: { ...usage, inputTokens: 21 } });
  expect(read().turn).toMatchObject({ calls: 2, reasoningTokens: 5, uncachedInputTokens: 41 });
  push(5, 'llm/retry-started', { turn: 1, step: 1 });
  observe(4);
  push(6, 'assistant/message', answer);
  expect(read().turn).toMatchObject({
    calls: 3,
    compactionCalls: 1,
    reasoningCalls: 3,
    reasoningTokens: 9,
    retries: 1,
  });
});

test('a child compaction belongs to both subtotals, once in the total', () => {
  const { push, observe, read } = fixture();
  observe(1);
  observe(2, 'child');
  push(2, 'compaction/summary', summary, 'child');
  expect(read().turn).toMatchObject({
    calls: 1,
    childCalls: 1,
    compactionCalls: 1,
    reasoningTokens: 2,
  });
  push(2, 'assistant/message', answer);
  expect(read().turn).toMatchObject({
    calls: 2,
    childCalls: 1,
    compactionCalls: 1,
    reasoningTokens: 3,
  });
  expect(read().session).toEqual(read().turn);
});

test('local pruning and unmarked summaries are free, missing provider usage is unknown', () => {
  const { push, read } = fixture();
  push(2, 'compaction/prune', shadow);
  push(3, 'compaction/summary', { ...shadow, usage });
  expect(read().partial).toBe(false);
  push(4, 'compaction/summary', { ...shadow, llmStreamCall: true });
  expect(read().partial).toBe(true);
  expect(read().session).toMatchObject({ calls: 0, compactionCalls: 0, uncachedInputTokens: 0 });
});
