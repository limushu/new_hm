// Run against the unpacked, pinned Windows SDK. All model responses and MCP
// replies come from this parent process. No app credentials or user home.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cpSync, mkdtempSync, mkdirSync, writeFileSync, readdirSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { join, resolve } from 'node:path';
const sdk = resolve(process.argv[2]);
const node = join(sdk, 'node_modules/node-win-x64/bin/node.exe');
const root = mkdtempSync(join(sdk, 'probe-'));
const home = join(root, 'state'),
  cwd = join(root, 'work'),
  bridge = join(root, 'bridge');
for (const dir of [home, cwd, bridge]) mkdirSync(dir);
for (const name of [
  'catalog.mjs',
  'session-view.mjs',
  'inbox.mjs',
  'session-controls.mjs',
  'launcher.mjs',
  'plugins.mjs',
  'community-market.mjs',
  'im-host.mjs',
  'management.json',
  'host.mjs',
  'transport.mjs',
  'skills',
])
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
const imTest = spawnSync(node, [resolve('tests/native/im-delivery.mjs'), bridge], {
  ...config,
  encoding: 'utf8',
  timeout: 40000,
});
assert.equal(imTest.status, 0, imTest.stderr?.slice(-680));
console.log('IM delivery: saved/recent, stale recipients, single send and missing receipt passed.');
const marketTest = spawnSync(node, [resolve('tests/native/market-reader.mjs'), bridge], {
  ...config,
  encoding: 'utf8',
  timeout: 40000,
});
assert.equal(marketTest.status, 0, marketTest.stderr?.slice(-680));
console.log(
  'Market reader: unavailable origin, local SDK search, compatibility, cache and refresh passed.',
);
function catalog(id, state = home) {
  const c = spawnSync(node, [join(bridge, 'catalog.mjs'), ...(id ? [id] : [])], {
    ...config,
    env: { ...env, DSH_HOME: state },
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
function responsesStream(model, n, text, request) {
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
  if (request) {
    const tool = {
      id: 'fc_fixture' + n,
      type: 'function_call',
      call_id: 'call_' + n,
      name: request.name,
      arguments: '',
      status: 'in_progress',
    };
    const args = JSON.stringify(request.args);
    const complete = { ...tool, arguments: args, status: 'completed' };
    const idx = { item_id: tool.id, output_index: 0 };
    return (
      emit('response.created', { response: initial }) +
      emit('response.output_item.added', { output_index: 0, item: tool }) +
      emit('response.function_call_arguments.delta', { ...idx, delta: args }) +
      emit('response.function_call_arguments.done', { ...idx, arguments: args }) +
      emit('response.output_item.done', { output_index: 0, item: complete }) +
      emit('response.completed', {
        response: {
          ...initial,
          status: 'completed',
          output: [complete],
          usage: { input_tokens: 100, output_tokens: 20, total_tokens: 120 },
        },
      })
    );
  }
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
  page = false,
  session = randomUUID(),
  model = 'fixture-law',
  caseAttached = true,
  responses = false,
  imageInput = false,
  rejection,
  efforts = [],
  effort,
  resume = false,
  prepare = false,
  steps = [],
  repeatWhileRunning = false,
  mutations = false,
  cancelActive = false,
  editItem,
  state = home,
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
  const timer = setTimeout(() => p.kill(), page ? 90000 : 45000);
  const phases = [];
  let clicked = false;
  let err = '',
    lastUsage,
    closing = false;
  p.stderr.on('data', (s) => {
    err += s;
  });
  const requests = [],
    entries = [],
    receipts = [],
    asked = [],
    goals = [],
    modes = [],
    tools = [],
    issues = [];
  const acknowledgements = [],
    snapshots = [];
  let held;
  function releaseModel() {
    const { id, data } = held;
    send({ type: 'headers', id, status: 200, contentType: 'text/event-stream' });
    send({ type: 'chunk', id, data });
    send({ type: 'end', id });
  }
  const query = { type: 'query', id: randomUUID(), text, paths };
  send({
    type: 'start',
    session,
    home: state,
    cwd,
    model,
    tools: [
      'features',
      'im_send',
      'workspace',
      'create_case',
      'archive_material',
      ...(caseAttached ? ['case_context', 'case_material'] : []),
    ],
    resume,
    prepare,
    responses,
    imageInput,
    window: windowTokens,
    efforts,
    effort,
  });
  let prepared = false;
  for await (const line of createInterface({ input: p.stdout })) {
    const e = JSON.parse(line);
    if (page && e.type === 'page-status') {
      phases.push(e);
      if (['installed', 'failed', 'interrupted', 'cancelled'].includes(e.phase)) {
        closing = true;
        send({ type: 'close' });
      }
    }
    if (e.type === 'prepared') {
      assert.ok(prepare && !prepared);
      assert.deepEqual(requests, []);
      assert.deepEqual(entries, []);
      assert.deepEqual(tools, []);
      if (resume) assert.deepEqual(e.view, catalog(session, state));
      prepared = true;
      send({ type: 'activate' });
    }
    if (e.type === 'ready') {
      assert.equal(prepared, prepare);
      if (editItem)
        send({
          type: 'control',
          id: 'edit-again',
          operation: 'edit',
          message: editItem,
          text: '恢复后修改',
        });
      else send(query);
    }
    if (e.type === 'inbox') snapshots.push(e.items);
    if (e.type === 'entry') entries.push(e);
    if (e.type === 'accepted') {
      receipts.push(e);
      if (cancelActive && receipts.length === 2)
        send({ type: 'control', id: 'stop', operation: 'cancel' });
      if (mutations && receipts.length === 4) {
        for (const [i, operation] of ['edit', 'remove', 'steer', 'remove'].entries()) {
          send({
            type: 'control',
            id: String(i),
            operation,
            message: receipts[[1, 2, 3, 2][i]].message,
            text: '已更改补充',
          });
        }
      }
    }
    if (e.type === 'controlled') {
      acknowledgements.push(e);
      if (page && e.rejected) {
        issues.push(e.rejected);
        send({ type: 'close' });
      }
      if (editItem) send(query);
      if (acknowledgements.length === 4) releaseModel();
    }

    if (e.type === 'goal') goals.push(e.status);
    if (e.type === 'permission' || e.type === 'plan-mode') modes.push([e.type, e.text]);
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
      if (rejection && n === 0) {
        send({
          type: 'headers',
          id: e.id,
          status: 429,
          contentType: 'application/json',
          retryAfterMs: rejection.wait,
        });
        send({ type: 'end', id: e.id, error: rejection.message });
        continue;
      }
      if (repeatWhileRunning && n === 0) {
        send({ ...query, id: randomUUID() });
        send({ ...query, id: randomUUID() });
      }
      if (n > steps.length + 2) {
        issues.push('unexpected extra requests');
        p.kill();
        break;
      }
      let step = typeof steps[n] === 'function' ? steps[n](e.body) : steps[n];
      let response = '答复' + n;
      if (page && !n)
        response =
          '为你创建。\n\n```action-card\n' +
          JSON.stringify({
            action: 'create_personalized_page',
            title: '样案检索',
            brief: '展示本地样案检索页面。',
            details: { slot: 'sidebar-left' },
          }) +
          '\n```';
      if (page && n === 1) {
        const folder = join(cwd, '.dsh-created-plugins');
        const id = readdirSync(folder).find((s) =>
          JSON.stringify(e.body).includes('@dsh-local/view-' + s),
        );
        assert.ok(id, 'native Creator must start in its own assigned folder');
        const { buildFixture } = await import('./page-fixture.mjs');
        if (page !== 'invalid') buildFixture(join(folder, id), '@dsh-local/view-' + id);
        step = { name: 'structured_output', args: { ready: true } };
      }
      const payload = responses
        ? responsesStream(model, n, response, step)
        : stream(model, n, response, step);
      if (cancelActive && n === 0) {
        send({ ...query, id: randomUUID(), text: '保留下一条' });
        continue;
      }
      if (mutations && n === 0) {
        held = { id: e.id, data: Buffer.from(payload).toString('base64') };
        for (let i = 0; i < 3; i++) send({ ...query, id: randomUUID(), text: '相同的补充' });
        continue;
      }
      send({ type: 'headers', id: e.id, status: 200, contentType: 'text/event-stream' });
      send({ type: 'chunk', id: e.id, data: Buffer.from(payload).toString('base64') });
      send({ type: 'end', id: e.id });
    }
    if (e.type === 'fatal' || e.type === 'failure' || e.kind === 'error') issues.push(e.text);
    if (!closing && (e.type === 'failure' || (e.type === 'status' && e.status === 'idle'))) {
      if (page && e.type === 'status') {
        if (!clicked) {
          const proposal = entries.find((e) => e.kind === 'assistant');
          assert.ok(proposal?.message);
          assert.equal(requests.length, 1);
          clicked = true;
          send({
            type: 'control',
            operation: 'page',
            message: proposal.message,
            id: 'create',
            text: { verb: 'create', slot: 'sidebar-left' },
          });
        }
        continue;
      }
      if (cancelActive === true && requests.length === 1 && receipts.length === 2) {
        send({ ...query, id: randomUUID(), text: '手动继续' });
        continue;
      }
      // An interrupted process leaves the last committed events. In contrast,
      // a clean SDK dispose writes an explicit cancellation for remaining rows.
      if (cancelActive === 'pause') {
        // Wait for the SDK's asynchronous JSONL writer before copying the isolated snapshot.
        for (let i = 0; i < 6; i++) {
          await new Promise((resolve) => setTimeout(resolve, 300));
          if (catalog(session, state).find((e) => e.type === 'inbox')?.items.length === 1) break;
        }
        cpSync(join(state, 'sessions'), join(root, 'snapshot', 'sessions'), { recursive: true });
      }
      closing = true;
      send({ type: 'close' });
    }
  }
  const exit = await done;
  clearTimeout(timer);
  assert.equal(exit, 0, err.slice(-420) + ' ' + issues.join(' '));
  if (rejection) {
    assert.equal(requests.length, 1, 'unexpected retry after a terminal provider response');
    assert.ok(issues.length > 0, 'service error must be visible');
  } else assert.deepEqual(issues, []);
  return {
    phases,
    snapshots,
    acknowledgements,
    requests,
    entries,
    tools,
    session,
    lastUsage,
    asked,
    goals,
    receipts,
    modes,
  };
}
// An opt-in size check of the real SDK's serialized inputs using a fake
// Responses endpoint. Only report dimensions, never credentials or text.
if (process.argv.includes('--pages')) {
  const page = await run({ page: true });
  assert.deepEqual(
    page.phases.map((v) => v.phase),
    ['creating', 'installing', 'installed'],
  );
  assert.equal(page.requests.length, 2);
  const [saved] = catalog(page.session).filter((e) => e.type === 'page-status');
  assert.deepEqual(saved, page.phases.at(-1));
  function plugin(request) {
    const reply = spawnSync(node, [join(bridge, 'plugins.mjs')], {
      ...config,
      encoding: 'utf8',
      input: JSON.stringify(request),
      timeout: 30000,
    });
    assert.equal(reply.status, 0, reply.stderr.slice(-400));
    return JSON.parse(reply.stdout.split('ANJIAN_PLUGINS ').at(-1));
  }
  const { pages } = plugin({ kind: 'pages' });
  const entry = pages?.find((p) => p.name === saved.bundleName);
  assert.equal(
    entry?.slot,
    'sidebar-left',
    JSON.stringify(plugin({ kind: 'list' }).bundles.find((b) => b.name === saved.bundleName)),
  );
  assert.equal(entry.title, '样案检索');
  assert.match(plugin({ kind: 'client', ...entry }).client, /本地记录/);
  assert.equal(plugin({ kind: 'client', ...entry, digest: 'wrong' }).problem, 'changed');
  plugin({ kind: 'bundle', name: entry.name, enabled: false });
  assert.ok(!plugin({ kind: 'pages' }).pages.some((p) => p.name === entry.name));
  assert.equal(plugin({ kind: 'client', ...entry }).problem, 'changed');
  const rejected = await run({ page: 'invalid' });
  assert.deepEqual(
    rejected.phases.map((v) => v.phase),
    ['creating', 'failed'],
  );
  console.log(
    'Native page offer, Creator, validation, installation, recovery and invalid build passed',
  );
  process.exit(0);
}
if (process.argv.includes('--footprint')) {
  const probe = await run({
    model: 'gpt-fixture',
    responses: true,
    text: '查找样案材料并归档工作区副本',
    steps: [
      { name: 'mcp__anjian__workspace', args: { area: 'materials', query: '样案' } },
      { name: 'mcp__anjian__archive_material', args: { path: '样案副本.docx' } },
    ],
  });
  assert.equal(probe.requests.length, 3);
  assert.deepEqual(
    probe.tools.map((t) => t.name),
    ['workspace', 'archive_material'],
  );
  const bytes = (value) => Buffer.byteLength(JSON.stringify(value), 'utf8');
  const first = probe.requests[0].body;
  assert.ok(
    JSON.stringify(first).includes('personalized-pages'),
    'the native page creation skill must be available in the desktop session',
  );
  assert.ok(
    JSON.stringify(first).includes('official-plugins'),
    'ordinary plugin recommendations still available',
  );
  const rows = probe.requests.map(({ body }, index) => {
    const { tools, input, instructions } = body;
    const hostTools = tools.filter((t) => t.name?.startsWith('mcp__anjian__'));
    assert.ok(hostTools.some((t) => t.name === 'mcp__anjian__archive_material'));
    const im = hostTools.find((t) => t.name === 'mcp__anjian__im_send');
    assert.match(im.description, /微信.*IM 机器人/);
    assert.deepEqual(Object.keys(im.parameters.properties).sort(), ['channel', 'text']);
    return {
      call: index + 1,
      requestBytes: bytes(body),
      inputBytes: bytes(input),
      instructionsBytes: instructions === undefined ? 0 : bytes(instructions),
      toolCount: tools.length,
      toolsBytes: bytes(tools),
      caseToolCount: hostTools.length,
      caseToolsBytes: bytes(hostTools),
      sameTools: JSON.stringify(tools) === JSON.stringify(first.tools),
      sameInstructions: instructions === undefined ? null : instructions === first.instructions,
      firstInputPreserved:
        Array.isArray(input) && Array.isArray(first.input)
          ? JSON.stringify(input.slice(0, first.input.length)) === JSON.stringify(first.input)
          : null,
    };
  });
  console.log(JSON.stringify(rows, null, 2));
  process.exit(0);
}

for (const rejection of [
  { message: 'HTTP 429 · 模型服务额度已用完 (insufficient_quota)' },
  { message: 'HTTP 429 · 服务额度不足或请求过于频繁', wait: 30000 },
])
  await run({ responses: true, rejection });
console.log('Quota exhaustion and long rate limits stop after the first request.');
// Synthetic 4 x 4 black JPEG. Only the SDK's own read_image may attach it.
const jpeg = Buffer.from(
  '/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYUGBIUFRT/2wBDAQMEBAUEBQkFBQkUDQsNFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBT/wAARCAAEAAQDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD8qqKKKAP/2Q==',
  'base64',
);
const imagePath = join(cwd, '示例 图片.jpg');
writeFileSync(imagePath, jpeg);
for (const imageInput of [true, false]) {
  const sample = await run({
    model: 'gpt-6.3-astra',
    responses: true,
    imageInput,
    paths: [imagePath],
    steps: [{ name: 'read_image', args: { file_path: imagePath } }],
  });
  assert.equal(sample.requests.length, 2);
  assert.ok(!JSON.stringify(sample.requests[0].body.input).includes('data:image/'));
  const result = sample.requests[1].body.input.find(
    (x) => x.type === 'function_call_output' && x.call_id === 'call_0',
  );
  assert.ok(result);
  if (imageInput) {
    assert.ok(Array.isArray(result.output), JSON.stringify(result.output).slice(0, 300));
    const images = result.output.filter((part) => part.type === 'input_image');
    assert.equal(images.length, 1);
    assert.equal(images[0].image_url, 'data:image/jpeg;base64,' + jpeg.toString('base64'));
  } else {
    assert.match(JSON.stringify(result.output), /does not declare image input/);
    assert.ok(!JSON.stringify(sample.requests[1].body.input).includes('data:image/'));
  }
}
console.log('SDK read_image delivers the JPEG to Responses only on an image-enabled route.');

const pinned = join(cwd, '排队 模拟.docx');
writeFileSync(pinned, 'not inlined');
const changed = await run({ mutations: true, paths: [pinned] });
assert.deepEqual(
  changed.acknowledgements.sort((a, b) => Number(a.id) - Number(b.id)).map((r) => !r.rejected),
  [true, true, true, false],
);
const echoes = changed.entries.filter((e) => e.kind === 'user');
assert.ok(!echoes.some((e) => e.message === changed.receipts[2].message));
assert.equal(echoes.find((e) => e.message === changed.receipts[1].message)?.text, '已更改补充');
assert.ok(echoes.some((e) => e.message === changed.receipts[3].message));
assert.ok(
  changed.requests.some(
    (e) =>
      JSON.stringify(e.body).includes('已更改补充') &&
      JSON.stringify(e.body).includes('排队 模拟.docx'),
  ),
);
console.log('Real Web queue controls passed on the SDK agent.');
const cancelled = await run({ cancelActive: true, paths: [pinned] });
assert.deepEqual(
  cancelled.snapshots[0].map((e) => [e.text, ...e.files]),
  [['保留下一条', '排队 模拟.docx']],
);
assert.deepEqual(cancelled.snapshots.at(-1), []);
assert.equal(cancelled.acknowledgements[0]?.rejected, undefined);
assert.equal(cancelled.acknowledgements.length, 1);
assert.equal(cancelled.requests.length, 3);
assert.ok(cancelled.entries.some((e) => e.text === '保留下一条'));
console.log(
  'Cancelled active turn and retained follow-up',
  cancelled.entries.filter((e) => e.boundary === 'turn/end').map((e) => e.finish),
);
const paused = await run({ cancelActive: 'pause', paths: [pinned] });
assert.deepEqual(catalog(paused.session).find((e) => e.type === 'inbox').items, []);
const snapshot = join(root, 'snapshot');
const queued = catalog(paused.session, snapshot).find((e) => e.type === 'inbox');
assert.equal(queued.items.length, 1);
assert.equal(queued.items[0].message, paused.receipts[1].message);
assert.deepEqual(queued.items[0].files, ['排队 模拟.docx']);
const resumed = await run({
  prepare: true,
  resume: true,
  state: snapshot,
  session: paused.session,
  editItem: queued.items[0].message,
  text: '继续进行',
});
assert.equal(resumed.acknowledgements.length, 1);
assert.equal(resumed.acknowledgements[0].rejected, undefined);
assert.ok(
  resumed.entries.some(
    (e) => e.text === '恢复后修改' && e.attachments?.[0]?.name === '排队 模拟.docx',
  ),
);
assert.equal(resumed.requests.length, 2);
assert.deepEqual(catalog(paused.session, snapshot).find((e) => e.type === 'inbox').items, []);
console.log('Pending file mention restored and edited after cold resume.');
const goalRun = await run({
  caseAttached: false,
  text: '核对隔离样案清单，完成后更新目标。',
  steps: [
    { name: 'create_goal', args: { objective: '核对隔离样案中的模拟清单', max_goal_rounds: 2 } },
    {
      name: 'ask_user_question',
      args: {
        questions: [
          { id: 'mode', question: '请选择操作', options: [{ label: '查询' }, { label: '归档' }] },
        ],
      },
    },
    { name: 'get_goal', args: {} },
    ({ messages }) => {
      const { goal } = JSON.parse(messages.findLast((m) => m.role === 'tool').content);
      return {
        name: 'update_goal',
        args: { goal_id: goal.id, revision: goal.revision, action: 'complete' },
      };
    },
  ],
});
assert.deepEqual(goalRun.asked, ['question']);
assert.equal(goalRun.goals.at(-1), 'complete');
assert.ok(!goalRun.entries.some((e) => e.kind === 'result' && e.failed));
const independentTools = goalRun.requests[0].body.tools.map((t) => t.function.name);
assert.ok(independentTools.includes('mcp__anjian__create_case'));
assert.ok(independentTools.includes('mcp__anjian__im_send'));
assert.ok(independentTools.includes('mcp__anjian__archive_material'));
assert.ok(!independentTools.includes('mcp__anjian__case_material'));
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
assert.equal(two.requests[0].body.model, 'fixture-b');
const resumedHistory = JSON.stringify(two.requests[0].body.messages);
assert.ok(resumedHistory.includes('测试 样本.docx') && resumedHistory.includes('答复0'));
assert.ok(!resumedHistory.includes('RAW_CANARY_BODY_DO_NOT_INLINE'));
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
const switched = await run({
  responses: true,
  model: 'gpt-6-sol',
  session: strong.session,
  resume: true,
  text: '核对上一轮',
  efforts,
});
assert.equal(switched.requests.length, 1);
const switchedBody = switched.requests[0].body;
assert.equal(switchedBody.model, 'gpt-6-sol');
assert.equal(switchedBody.prompt_cache_key, strong.session);
assert.equal(switchedBody.reasoning, undefined);
assert.ok(JSON.stringify(switchedBody.input).includes('继续'));
assert.equal(switched.lastUsage.session.calls, 4);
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

const repeated = await run({
  text: '隔离会话中的同一条消息',
  repeatWhileRunning: true,
  paths: [file],
});
const admitted = repeated.entries.filter((row) => row.kind === 'user' && !row.answer);
assert.equal(repeated.receipts.length, 3);
assert.equal(admitted.length, 3);
assert.equal(new Set(admitted.map((row) => row.message)).size, 3);
for (const receipt of repeated.receipts) {
  const entry = admitted.find((e) => e.message === receipt.message);
  assert.equal(entry?.attachments?.[0]?.key, receipt.id + ':0');
  assert.equal(entry.text, '隔离会话中的同一条消息');
}
assert.ok(repeated.entries.some((row) => row.boundary === 'turn/start'));
assert.ok(repeated.entries.some((row) => row.boundary === 'turn/end'));
console.log('SDK echoed three distinct IDs for identical queued submissions.');

const readOnly = await run({ text: '/permission read-only' });
assert.equal(readOnly.requests.length, 0);
assert.deepEqual(readOnly.modes.at(-1), ['permission', 'read-only']);
const planMode = await run({ text: '/plan' });
assert.equal(planMode.requests.length, 0);
assert.deepEqual(planMode.modes.at(-1), ['plan-mode', 'on']);
const exitPlan = await run({ session: planMode.session, resume: true, text: '/plan off' });
assert.equal(exitPlan.requests.length, 0);
assert.deepEqual(exitPlan.modes.at(-1), ['plan-mode', 'off']);
const noGoal = await run({ text: '/goal edit 不存在的测试目标' });
assert.equal(noGoal.requests.length, 0);
assert.ok(noGoal.receipts[0].rejected);
console.log('SDK permission, plan entry and exit, and rejected goal edit require no model calls.');
