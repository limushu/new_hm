// Compare the embedded component bodies with the SDK release already locked by npm.
// Host-only slot declarations and import paths live outside the compared blocks.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(path, 'utf8').replaceAll('\r\n', '\n');
const pinned = JSON.parse(read('desktop/dsh/package.json')).dependencies[
  '@deepseek-ai/dsh-sdk-client'
];
const ui = (module) => 'node_modules/@deepseek-ai/dsh-client-ui-' + module;
const local = (name) => read('desktop/dsh/ui/' + name);
const prefix = '@deepseek-ai/dsh-client-ui-';
const dependencies = JSON.parse(read('package.json')).dependencies;
for (const name of Object.keys(dependencies).filter((key) => key.startsWith(prefix))) {
  const module = name.slice(prefix.length);
  assert.equal(dependencies[name], pinned, name);
  assert.equal(JSON.parse(read(ui(module) + '/package.json')).version, pinned, module);
}
function section(text, start, end) {
  const from = text.indexOf(start);
  const to = end === undefined ? text.length : text.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from, start);
  return text.slice(from, to).trimEnd();
}
const upstream = (name) => read(ui('user-questions') + '/src/client/' + name);
for (const name of ['QuestionComposer', 'PlanReviewPanel']) {
  const file = name + '.tsx';
  assert.equal(
    section(local(file), 'import css from'),
    section(upstream(file), 'import css from'),
    file,
  );
}
for (const name of ['QuestionComposer', 'PlanReviewPanel', 'QuestionReplyView']) {
  const file = name + '.module.css';
  assert.equal(local(file), upstream(file), file);
}
const slots = upstream('contract/slots.ts');
for (const [from, to] of [
  ['export function planReviewOf', 'function questionError'],
  [
    "const delegated = Symbol('pending question delegated')",
    'export interface QuestionCardSnapshot',
  ],
  ['export class PendingQuestion', 'export type QuestionWait'],
]) {
  assert.equal(section(local('slots.ts'), from, to), section(slots, from, to), from);
}
const todos = (file) => read(ui('conversation') + '/src/client/skeleton/' + file);
const panel = section(local('TodoPanel.tsx'), 'export interface TodoPanelProps');
assert.ok(section(todos('TodoPanel.tsx'), 'export interface TodoPanelProps').startsWith(panel));
assert.equal(local('TodoPanel.module.css'), todos('TodoPanel.module.css'));

const source = (module, name) => read(ui(module) + '/src/client/' + name);
const components = [
  ['goal', 'GoalBar', 'export interface GoalBarProps', '/** Full props of the dock'],
  ['plan', 'PlanModeControl', 'export function PlanChip'],
  ['model-selection', 'ModelSelect', '  const state = useSyncExternalStore'],
  ['permission-presets', 'PermissionSelect', 'export function PermissionSelect'],
  ['primitives', 'DisclosureRow', 'export interface DisclosureRowProps'],
  ['primitives', 'TextShimmer'],
  ['primitives', 'Tag'],
  ['primitives', 'InlineEditor'],
  ['tool', 'tool/components/ExitCodeBadge', 'import css from'],
  ['input-trigger', 'MenuView', '/** Full menu props'],
  [
    'conversation',
    'queue/QueueDock',
    '  const queue = useMemo',
    '  const running = useSession',
    '  const [editing,',
  ],
  [
    'tool',
    'tool/components/ToolRow',
    'export function stateStatus',
    '/**\n * Render one localized',
    'export const ToolRow',
  ],
];
for (const [module, path, start, end, localEnd] of components) {
  const file = path.split('/').at(-1);
  let original = source(module, path + '.tsx');
  // Only these three display spans expose the existing level as a CSS hook.
  // Still compare the complete selector, including labels, choice order and events.
  if (file === 'ModelSelect') {
    for (const [name, label, effort] of [
      ['triggerEffort', 'effortLabel', 'effectiveEffort'],
      ['cellValue', 'effortLabel', 'effectiveEffort'],
      ['modelName', 'level.label', 'level.effort'],
    ]) {
      const span = `<span className={css.${name}}>{${label}}</span>`;
      assert.ok(original.includes(span), name);
      original = original.replace(
        span,
        span.replace('>{', ` data-anjian-effort={${effort} ?? 'default'}>{`),
      );
    }
  }
  const actual = local(file + '.tsx');
  assert.equal(local(file + '.module.css'), source(module, path + '.module.css'), file + ' styles');
  assert.equal(
    start ? section(actual, start, localEnd) : actual,
    start ? section(original, start, end) : original,
    file + ' body',
  );
}
for (const [module, path, start, end] of [
  ['conversation', 'queue/QueueDock', '  const [editing,', '{listVisible && queue.map'],
  [
    'conversation',
    'queue/QueueDock',
    '{queueMutable && <div className={css.actions}>',
    '{listVisible && pendingQueue.map',
  ],
  [
    'tool',
    'tool/components/ToolRow',
    '  return (\n    <div className={css.root} data-inspect-scope',
  ],
]) {
  const filename = path.split('/').at(-1) + '.tsx';
  assert.equal(
    section(local(filename), start, end),
    section(source(module, path + '.tsx'), start, end),
    path,
  );
}
// The application can mount inside showModal(). Only the destination of a
// portal and the location of sibling imports differ from the published code.
for (const name of ['Menu', 'MenuSurface', 'SubmenuPanel', 'Toast', 'Modal', 'RiskConfirmation']) {
  const file = name + '.tsx';
  const actual = local(file)
    .replace("import { portalHost } from './portal'\n", '')
    .replaceAll('@deepseek-ai/dsh-client-ui-primitives/src/client/', './')
    .replaceAll('portalHost()', 'document.body')
    .replace('backingRef.current!.parentNode!.appendChild(', 'document.body.appendChild(');
  assert.equal(actual, source('primitives', file), file + ' portal');
}
for (const [module, path] of [
  ['conversation', 'skeleton/InputBar'],
  ['primitives', 'MenuSurface'],
]) {
  assert.equal(
    local(path.split('/').at(-1) + '.module.css'),
    source(module, path + '.module.css'),
    path,
  );
}
const inputBar = source('conversation', 'skeleton/InputBar.tsx');
const controls = local('InputControls.tsx');
for (const [from, until] of [
  ['  const rowRef =', '  const cardRef ='],
  ['  const primaryStops =', '  const primaryRetries ='],
  ['  const primaryDisabled =', '  const onPrimary ='],
  [
    '              <button\n                type="button"\n                className={css.add}',
    '\n            </Tooltip>',
  ],
  ['                  aria-label={primaryLabel}', '                  ) : primaryRetries ?'],
]) {
  assert.ok(controls.includes(section(inputBar, from, until)), 'InputBar ' + from);
}
console.log(
  'DSH ' + pinned + ' question, task, goal, queue, trigger, selector and tool sources match.',
);
