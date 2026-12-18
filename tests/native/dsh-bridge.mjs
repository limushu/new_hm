// Run against the unpacked, pinned Windows SDK. All model responses and MCP
// replies come from this parent process. No app credentials or user home.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cpSync, mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { join, resolve } from 'node:path';
const sdk = resolve(process.argv[2]);
const node = join(sdk, 'node_modules/node-win-x64/bin/node.exe');
const root = mkdtempSync(join(sdk, 'probe-'));
const home = join(root, 'state'),
  cwd = join(root, 'work'),
  bridge = join(root, 'bridge');
for (const dir of [home, cwd, bridge]) mkdirSync(dir);
for (const name of ['catalog.mjs', 'session-view.mjs', 'host.mjs', 'skills'])
  cpSync(resolve('desktop/dsh', name), join(bridge, name), { recursive: true });
const env = Object.fromEntries(
  [
    'Path',
    'SystemRoot',
    'COMSPEC',
    'WINDIR',
    'PATHEXT',
    'SystemDrive',
    'ProgramFiles',
    'ProgramFiles(x86)',
    'NUMBER_OF_PROCESSORS',
  ].map((k) => [k, process.env[k]]),
);
Object.assign(env, {
  TEMP: root,
  TMP: root,
  HOME: root,
  USERPROFILE: root,
  APPDATA: root,
  LOCALAPPDATA: root,
  DSH_HOME: home,
  DSH_BUNDLED_SKILL_DIR: join(bridge, 'skills'),
});
const config = { env, cwd, windowsHide: true };
function catalog(id) {
  const c = spawnSync(node, [join(bridge, 'catalog.mjs'), ...(id ? [id] : [])], {
    ...config,
    encoding: 'utf8',
    timeout: 40000,
  });
  assert.equal(c.status, 0, c.stderr.slice(-550));
  return JSON.parse(c.stdout);
}
function stream(model, n, text, request) {
  const id = 'fixture' + n;
  const emit = (delta, reason = null, usage) =>
    'data: ' +
    JSON.stringify({
      id,
      model,
      created: 1700000000,
      object: 'chat.completion.chunk',
      choices: [{ index: 0, delta, finish_reason: reason }],
      usage,
    }) +
    '\n\n';
  return (
    emit({ role: 'assistant' }) +
    emit(
      request
        ? {
            tool_calls: [
              {
                id: 'call_' + n,
                index: 0,
                type: 'function',
                function: { name: request.name, arguments: JSON.stringify(request.args) },
              },
            ],
          }
        : { content: text },
    ) +
    emit({}, request ? 'tool_calls' : 'stop', {
      prompt_tokens: 100,
      completion_tokens: 20,
      total_tokens: 120,
      prompt_tokens_details: { cached_tokens: 80 },
    }) +
    'data: [DONE]\n\n'
  );
}
function responsesStream(model, n, text) {
  const id = 'resp_fixture' + n;
  const initial = {
    id,
    created_at: 1700000000,
    object: 'response',
    status: 'in_progress',
    model,
    output: [],
  };
  const msg = {
    id: 'msg_fixture' + n,
    type: 'message',
    role: 'assistant',
    status: 'in_progress',
    content: [],
  };
  const item = { type: 'output_text', text, annotations: [] };
  const done = { ...msg, status: 'completed', content: [item] };
  let i = 0;
  const emit = (type, data) =>
    'event: ' +
    type +
    '\ndata: ' +
    JSON.stringify({ type, sequence_number: i++, ...data }) +
    '\n\n';
  const idx = { item_id: msg.id, output_index: 0, content_index: 0 };
  return (
    emit('response.created', { response: initial }) +
    emit('response.output_item.added', { output_index: 0, item: msg }) +
    emit('response.content_part.added', { ...idx, part: { ...item, text: '' } }) +
    emit('response.output_text.delta', { ...idx, delta: text }) +
    emit('response.output_text.done', { ...idx, text }) +
    emit('response.content_part.done', { ...idx, part: item }) +
    emit('response.output_item.done', { output_index: 0, item: done }) +
    emit('response.completed', {
      response: {
        ...initial,
        status: 'completed',
        output: [done],
        usage: {
          input_tokens: 100,
          input_tokens_details: { cached_tokens: 80 },
          output_tokens: 20,
          output_tokens_details: { reasoning_tokens: 7 },
          total_tokens: 120,
        },
      },
    })
  );
}
async function run({
  session = randomUUID(),
  model = 'fixture-law',
  caseAttached = true,
  responses = false,
  efforts = [],
  effort,
  resume = false,
  steps = [],
  windowTokens = 120000,
  text = '核对资料',
  paths = [],
} = {}) {
  const p = spawn(node, [join(bridge, 'host.mjs')], { ...config, stdio: ['pipe', 'pipe', 'pipe'] });
  const done = new Promise((res, rej) => {
    p.on('exit', res);
    p.on('error', rej);
  });
  const send = (v) => p.stdin.write(JSON.stringify(v) + '\n');
  const timer = setTimeout(() => p.kill(), 45000);
  let err = '',
    lastUsage,
    closing = false;
  p.stderr.on('data', (s) => {
    err += s;
  });
  const requests = [],
    entries = [],
    asked = [],
    tools = [],
    issues = [];
  const query = { type: 'query', id: randomUUID(), text, paths };
  send({
    type: 'start',
    session,
    home,
    cwd,
    model,
    caseAttached,
    resume,
    responses,
    window: windowTokens,
    efforts,
    effort,
  });
  for await (const line of createInterface({ input: p.stdout })) {
    const e = JSON.parse(line);
    if (e.type === 'ready') send(query);
    if (e.type === 'entry') entries.push(e);
    if (e.type === 'usage') lastUsage = e.usage;
    if (e.type === 'ask') {
      asked.push(e.kind);
      send({
        type: 'answer',
        id: e.id,
        value:
          e.kind === 'question'
            ? { answers: [{ id: 'mode', selected: ['归档'] }] }
            : { allow: true },
      });
    }
    if (e.type === 'tool') {
      tools.push(e);
      send({
        type: 'tool_result',
        id: e.id,
        value:
          e.name === 'archive_material'
            ? {
                archived: true,
                name: '成品.docx',
                destination: '当前案件 / 材料',
                material: randomUUID(),
              }
            : { rows: [{ name: '成品.docx' }], next_offset: null },
      });
    }
    if (e.type === 'model') {
      const n = requests.length;
      requests.push(e);
      if (n > steps.length + 2) {
        issues.push('unexpected extra requests');
        p.kill();
        break;
      }
      const response = '答复' + n;
      const payload = responses
        ? responsesStream(model, n, response)
        : stream(model, n, response, steps[n]);
      send({ type: 'headers', id: e.id, status: 200, contentType: 'text/event-stream' });
      send({ type: 'chunk', id: e.id, data: Buffer.from(payload).toString('base64') });
      send({ type: 'end', id: e.id });
    }
    if (e.type === 'fatal' || e.type === 'failure' || e.kind === 'error') issues.push(e.text);
    if (!closing && (e.type === 'failure' || (e.type === 'status' && e.status === 'idle'))) {
      closing = true;
      send({ type: 'close' });
    }
  }
  const exit = await done;
  clearTimeout(timer);
  assert.equal(exit, 0, err.slice(-420) + ' ' + issues.join(' '));
  assert.deepEqual(issues, []);
  return { requests, entries, tools, session, lastUsage, asked };
}
const session = randomUUID();
const file = join(cwd, '测试 样本.docx');
writeFileSync(file, 'RAW_CANARY_BODY_DO_NOT_INLINE');
const names = catalog().map((s) => s.name);
const one = await run({ session, paths: [file] });
const req = one.requests[0].body;
const two = await run({
  session,
  resume: true,
  model: 'fixture-b',
  text: '归档到本案材料',
  steps: [
    { name: 'mcp__anjian__workspace', args: { area: 'materials', query: '成品' } },
    { name: 'mcp__anjian__archive_material', args: { path: '成品.docx' } },
  ],
});
const three = await run({ responses: true, model: 'gpt-fixture', caseAttached: false });
for (const name of ['anjian-materials', 'anjian-workspace', 'office'])
  assert.ok(names.includes(name), name);
assert.equal(one.requests.length, 1);
assert.equal(one.entries.find((e) => e.kind === 'user')?.attachments?.length, 1);
assert.ok(!JSON.stringify(req).includes('RAW_CANARY_BODY_DO_NOT_INLINE'));
assert.ok(JSON.stringify(req).includes('测试 样本.docx'));
assert.equal(two.requests.length, 3);
assert.deepEqual(
  two.tools.map((t) => t.name),
  ['workspace', 'archive_material'],
);
assert.equal(two.entries.filter((e) => e.kind === 'result' && e.failed).length, 0);
assert.equal(two.lastUsage.session.calls, 4);
assert.equal(two.lastUsage.session.tools, 2);
assert.equal(two.lastUsage.session.cacheReadTokens, 320);
assert.deepEqual(
  catalog(session).find((e) => e.type === 'usage')?.usage.session,
  two.lastUsage.session,
);
assert.equal(three.requests.length, 1);
const [response] = three.requests;
assert.equal(response.body.prompt_cache_key, three.session);
assert.equal(response.affinity?.['session-id'], three.session);
assert.equal(response.affinity?.['x-client-request-id'], three.session);
assert.equal(three.lastUsage.turn.reasoningTokens, 7);
assert.equal(three.lastUsage.turn.outputTokens, 20);
assert.equal(three.lastUsage.turn.uncachedInputTokens, 20);
assert.equal(response.body.reasoning, undefined);
const efforts = ['low', 'medium', 'high', 'xhigh', 'max'];
const strong = await run({ responses: true, model: 'gpt-6.3-astra', efforts, effort: 'max' });
const light = await run({
  responses: true,
  model: 'gpt-6.3-astra',
  efforts,
  effort: 'low',
  session: strong.session,
  resume: true,
  text: '继续',
});
for (const [sample, value] of [
  [strong, 'max'],
  [light, 'low'],
]) {
  assert.equal(sample.requests.length, 1);
  const body = sample.requests[0].body;
  assert.equal(body.reasoning.effort, value);
  assert.equal(body.prompt_cache_key, strong.session);
  assert.equal(sample.lastUsage.turn.reasoningTokens, 7);
  assert.equal(sample.lastUsage.turn.reasoningCalls, 1);
}
assert.equal(light.lastUsage.session.calls, 2);
assert.equal(light.lastUsage.session.reasoningTokens, 14);
assert.equal(light.lastUsage.session.outputTokens, 40);
assert.deepEqual(
  catalog(strong.session).find((e) => e.type === 'usage')?.usage.session,
  light.lastUsage.session,
);
const auto = await run({
  responses: true,
  model: 'gpt-6.3-astra',
  efforts,
  session: strong.session,
  resume: true,
});
assert.equal(auto.requests[0].body.reasoning, undefined);
assert.equal(auto.lastUsage.session.calls, 3);
assert.equal(auto.requests[0].body.prompt_cache_key, strong.session);
assert.equal(
  new Set(light.requests[0].body.tools.map((t) => t.name)).size,
  light.requests[0].body.tools.length,
);
assert.deepEqual(light.requests[0].body.tools, strong.requests[0].body.tools);
console.log(
  'Responses: max -> low -> default, same session and tools, reasoning included once in output.',
);
const only = await run({ text: '', paths: [file], windowTokens: null });
assert.equal(only.requests.length, 1);
assert.ok(!JSON.stringify(only.requests[0].body).includes('RAW_CANARY_BODY_DO_NOT_INLINE'));
assert.ok(JSON.stringify(only.requests[0].body).includes('测试 样本.docx'));
console.log(
  'Offline SDK checks passed. Reference, file-only input, session resume, two tools, usage recovery, Responses affinity.',
);

for (const command of ['/usage', '/context']) {
  const result = await run({ session, resume: true, model: 'fixture-b', text: command });
  assert.equal(result.requests.length, 0);
  assert.equal(result.lastUsage.session.calls, 4);
}
console.log('Usage and context are local.');
