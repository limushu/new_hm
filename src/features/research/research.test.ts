import { expect, test } from 'vitest';
import {
  argsFor,
  primaryTool,
  promptKey,
  researchQuestion,
  type Tool,
} from '../../services/research';
const ask: Tool = {
  name: 'dispatch_task',
  description: '',
  inputSchema: { properties: { instruction: { type: 'string' } }, required: ['instruction'] },
};
const lookup: Tool = {
  name: 'get_task',
  description: '',
  inputSchema: { properties: { task_id: { type: 'string' } }, required: ['task_id'] },
};
test('selects the dispatch operation independently of tool list order', () => {
  expect(primaryTool([lookup, ask])).toBe(ask);
  expect(promptKey(lookup)).toBeUndefined();
});
test('dispatch contains only the reviewed question, extracts and history', () => {
  const q = researchQuestion('问题', '已脱敏');
  const a = argsFor(ask, '{}', q, [{ question: '前问', answer: '前答' }]);
  expect(a.instruction).toContain('已脱敏');
  expect(a.instruction).toContain('前答');
  expect(Object.keys(a)).toEqual(['instruction']);
  expect(argsFor(lookup, '{"task_id":"123"}', q, [])).toEqual({ task_id: '123' });
  expect(() => argsFor(lookup, '{}', '', [])).toThrow();
});
