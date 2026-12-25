// 案笺 Windows adapter. HarnessClient owns execution, tools, scheduling and session persistence.
import { formatFileMention } from '@deepseek-ai/dsh-file-reference/grammar';
import { HarnessClient } from '@deepseek-ai/dsh-sdk-client';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';
import { join } from 'node:path';
import { writeFileSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

let imHost,
  imMode = false;
const send = (type, value) =>
  process.stdout.write((imMode ? '\nANJIAN_IM ' : '') + JSON.stringify({ type, ...value }) + '\n');
const key = randomUUID() + randomUUID();
const pending = new Map();
const activity = new Set();
// session.event can reach this process before session/query returns the
// corresponding messageId. Pair by that ID only, even for identical prompts.
const admissions = new Set();
const referencedInputs = new Map();
let inbox, sessionView;
const earlyUserEntries = new Map();
function publishUser(entry) {
  const ref = referencedInputs.get(entry.message);
  if (ref) {
    referencedInputs.delete(entry.message);
    const suffix = ref.mentions.join('\n');
    const text = entry.text.endsWith(suffix)
      ? entry.text.slice(0, -suffix.length).replace(/\n$/, '')
      : entry.text;
    send('entry', { ...entry, text, attachments: ref.attachments });
  } else if (admissions.size) earlyUserEntries.set(entry.message, entry);
  else send('entry', entry);
}
function settleAdmission(id, message, ref) {
  admissions.delete(id);
  if (message && ref) referencedInputs.set(message, ref);
  for (const [key, row] of earlyUserEntries) {
    if (key !== message && admissions.size) continue;
    earlyUserEntries.delete(key);
    publishUser(row);
  }
}
const text = { type: 'string' };
const tool = (name, description, properties = {}, required = Object.keys(properties)) => ({
  name,
  description,
  inputSchema: { type: 'object', properties, required, additionalProperties: false },
});
const areas = new Map([
  ['cases', '案件索引'],
  ['overview', '概览'],
  ['timeline', '脉络'],
  ['parties', '人员'],
  ['tasks', '待办'],
  ['schedule', '日程'],
  ['fees', '费用'],
  ['records', '记录'],
  ['materials', '材料'],
]);
const tools = [
  tool('features', '查看案笺的页面与功能入口。功能地图仅用于导航。'),
  tool(
    'im_send',
    '用户要求“给我的微信发条消息”、通过 IM 机器人发消息或测试投递时，直接用此工具发送文字。案笺让用户选收件人、核对并确认。无需查配置、试端口或索要编号。定时微信提醒另设。未确认成功勿重发。',
    { text, channel: { type: 'string', description: '可选，如微信、飞书' } },
    ['text'],
  ),
  tool(
    'workspace',
    '案笺工作区是应用内案件和材料。查案名及 case_id 用 area=cases，按文件名查本案材料用 area=materials，关键词放 query。area=overview 查看当前案件。用 next_offset 翻页。',
    {
      area: { type: 'string', enum: [...areas.keys()] },
      query: { type: 'string', description: '仅 cases 和 materials 支持按名称搜索。' },
      offset: { type: 'integer', minimum: 0 },
    },
    ['area'],
  ),
  tool(
    'create_case',
    '在案笺新建案件。建案并复制材料时一并传入 path（文件或整个目录），保留原件和子目录，确认一次。任何会话都可用，返回 case_id，当前会话仍关联原案。',
    {
      title: text,
      case_type: { type: 'string', enum: ['civil', 'other'] },
      path: text,
    },
    ['title'],
  ),
  tool('case_context', '请求用户同意提供当前案件摘要、时间线和材料目录。'),
  tool(
    'case_material',
    '请求用户选择其他案卷文件，返回工作区副本的路径。用户 @ 的文件已有可用路径。',
    { purpose: text },
  ),
  tool(
    'archive_material',
    '归档到案件是将文件或文件夹复制到该案「材料」。path 用本地绝对路径或工作区相对路径。仅本案可省略 case_id，其他案件用 workspace 或 create_case 返回的 case_id。保留原件和子目录。',
    { path: text, case_id: text },
    ['path'],
  ),
];

let client,
  meter,
  config,
  patch,
  closing = false;
const server = createServer((req, res) =>
  handle(req, res).catch(() => {
    if (!res.headersSent) res.writeHead(400);
    res.end();
  }),
);
// Reuse the private loopback transport for UI-only commands. Model/MCP
// credentials cannot authorize this channel. Never replay a lost edit.
const controlKey = randomUUID() + randomUUID();
const controls = new Map();
let controlLink;
server.on('upgrade', (req, socket) => {
  if (
    req.url !== '/controls' ||
    req.headers.origin ||
    controlLink ||
    req.headers.authorization !== 'Bearer ' + controlKey
  )
    return socket.destroy();
  controlLink = socket;
  socket.on('error', () => socket.destroy());
  socket.on('close', () => {
    controlLink = undefined;
    for (const finish of controls.values()) finish(false);
  });
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: anjian\r\n\r\n',
  );
  const lines = createInterface({ input: socket });
  lines.on('error', () => socket.destroy());
  lines.on('line', (line) => {
    try {
      const { id, accepted, reason } = JSON.parse(line);
      controls.get(id)?.(accepted === true, reason);
    } catch {
      socket.destroy();
    }
  });
});
function control({ id, message, operation, text }) {
  const ref = referencedInputs.get(message);
  const action = { kind: operation };
  if (operation === 'page') {
    const { verb, slot } = text;
    Object.assign(action, { verb, slot });
  }
  if (operation === 'edit') {
    action.content = [{ type: 'text', text: [text, ...(ref?.mentions ?? [])].join('\n') }];
  }
  if (!controlLink || controls.has(id))
    return send('controlled', { id, rejected: '会话连接不可用' });
  const timer = setTimeout(() => controls.get(id)?.(false), operation === 'page' ? 90000 : 8000);
  controls.set(id, (accepted, reason) => {
    controls.delete(id);
    clearTimeout(timer);
    if (accepted && operation === 'remove') referencedInputs.delete(message);
    send('controlled', {
      id,
      rejected: accepted
        ? undefined
        : operation === 'page'
          ? reason === 'access-denied'
            ? '当前权限不允许安装页面，请检查会话权限。'
            : reason === 'source-missing'
              ? '安装副本已丢失，请重新生成方案。'
              : reason === 'unknown'
                ? '原会话未记录这张卡片，请在原会话重新提出需求。'
                : '页面操作未确认，请重新打开原会话核对状态。'
          : '这条消息的状态已变化',
    });
  });
  controlLink.write(JSON.stringify({ id, message, action }) + '\n');
}
function cancel(id) {
  const p = pending.get(id);
  if (!p) return;
  pending.delete(id);
  p.resolve?.({ cancelled: true });
  send('cancel', { id });
}
function ask(kind, detail, signal) {
  return new Promise((resolve) => {
    const id = detail.requestId ?? randomUUID();
    pending.set(id, { resolve, kind, detail });
    if (signal?.aborted) return cancel(id);
    signal?.addEventListener('abort', () => cancel(id), { once: true });
    send('ask', { id, kind, detail });
  });
}
function availableTools() {
  return tools.filter((t) =>
    imMode
      ? t.name === 'features' ||
        (config.caseAttached &&
          ['workspace', 'case_context', 'case_material', 'archive_material'].includes(t.name))
      : config.caseAttached || !['case_material', 'case_context'].includes(t.name),
  );
}
function dispatchTool(request, name, args, signal) {
  return new Promise((resolve) => {
    const abort = () => cancel(request);
    pending.set(request, {
      kind: 'tool',
      resolve: (result) => {
        signal?.removeEventListener('abort', abort);
        resolve(result);
      },
    });
    if (signal?.aborted) return abort();
    signal?.addEventListener('abort', abort, { once: true });
    send('tool', { id: request, name, args });
  });
}
async function mcp({ method, params, id }, res) {
  if (imMode) return res.writeHead(404).end();
  if (id == null) return res.writeHead(202).end();
  const available = availableTools();
  const reply = { jsonrpc: '2.0', id };
  if (method === 'initialize')
    reply.result = {
      protocolVersion: params.protocolVersion,
      capabilities: { tools: {} },
      serverInfo: { name: 'anjian', version: '2.0.2' },
    };
  else if (method === 'tools/list') reply.result = { tools: available };
  else if (method === 'ping') reply.result = {};
  else if (method === 'tools/call' && available.some((t) => t.name === params.name)) {
    const request = randomUUID();
    res.once('close', () => cancel(request));
    const response = await dispatchTool(request, params.name, params.arguments ?? {});
    reply.result = {
      isError: !!(response.error || response.cancelled),
      content: [{ type: 'text', text: JSON.stringify(response) }],
    };
  } else reply.error = { code: -32601, message: 'Method not found' };
  res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(reply));
}
async function handle(req, res) {
  if (req.headers.origin || req.headers.authorization !== 'Bearer ' + key)
    return res.writeHead(403).end();
  if (req.method !== 'POST') return res.writeHead(405).end();
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    if ((size += chunk.length) > 24 * 1024 * 1024) return res.writeHead(413).end();
    chunks.push(chunk);
  }
  const body = JSON.parse(Buffer.concat(chunks));
  if (req.url === '/mcp') return mcp(body, res);
  if (
    req.url !== (config.responses ? '/v1/responses' : '/v1/chat/completions') ||
    body.model !== config.model
  )
    return res.writeHead(400).end();
  const id = randomUUID();
  const session = config.responses
    ? (body.prompt_cache_key ?? req.headers['session-id'])
    : undefined;
  pending.set(id, { kind: 'model', res, observe: imMode ? () => {} : meter.observe(session) });
  res.once('close', () => cancel(id));
  send('phase', { text: '正在等待模型响应…' });
  send('model', {
    id,
    body,
    affinity: config.responses
      ? {
          'session-id': req.headers['session-id'],
          'x-client-request-id': req.headers['x-client-request-id'],
        }
      : undefined,
  });
}
const calls = new Map();
const callKey = (session, id) => JSON.stringify([session, id]);

// Ordinary tool rows keep only display metadata. Final file declarations arrive
// separately from the SDK and carry only the paths needed for file actions.
function toolLabel(name, args) {
  if (name === 'mcp__anjian__workspace') return areas.get(args.area);
  if (name === 'skill' && typeof args.name === 'string' && /^[\p{L}\d_.-]{1,80}$/u.test(args.name))
    return args.name === 'dsh-doc' ? '助手使用说明' : args.name;
  if (name === 'pwsh' || name === 'bash') {
    const description = typeof args.description === 'string' ? args.description.trim() : '';
    return description && !/[\r\n]/.test(description)
      ? description.replace(/DeepSeek Harness|\bDSH\b/gi, '助手').slice(0, 140)
      : args.run_in_background
        ? '后台任务'
        : undefined;
  }
  const path = args.file_path ?? args.path;
  if (typeof path === 'string') {
    const ext = /\.(docx?|xlsx?|pptx?|pdf|txt|md|csv|json|png|jpe?g)$/i.exec(path)?.[1];
    if (ext) return path.split(/[\\/]/).at(-1)?.slice(-115) || ext.toUpperCase();
  }
}
function toolOutcome(name, message) {
  const body = message.content?.find((b) => b.type === 'text')?.text ?? '';
  if (name === 'pwsh' || name === 'bash') {
    const code = /\n\[exit code: (-?\d+)\]$/.exec(body)?.[1];
    if (code)
      return {
        failed: code !== '0' || !!message.isError,
        code: Number(code),
        text: '退出码 ' + code,
      };
    if (/\[timed out after \d+ms\]$/.test(body)) return { failed: true, text: '执行超时' };
  }
  if (message.isError) return { failed: true, text: safe(body).slice(0, 600) };
  if (name === 'mcp__anjian__workspace') {
    try {
      const result = JSON.parse(body);
      const rows = result?.rows;
      if (Array.isArray(rows)) return { text: rows.length + ' 项' };
    } catch {
      // A pruned result may not be JSON. Never copy raw fallback data into the UI.
    }
  }
  if (name === 'skill') return { text: '已加载' };
  return {};
}
function present({ method, params }) {
  if (method === 'session.status' && params.sessionId === config.session) {
    // Only session/wait accounts for the full tree and queued work.
    if (!activity.size && ['running', 'idle'].includes(params.status))
      send('status', { status: params.status });
    return;
  }
  if (method === 'session.query.completed' && params.sessionId === config.session)
    return send('command', { text: params.finalResponse, reason: params.finishReason });
  if (method !== 'session.event') return;
  if (meter.push(params.sessionId, params.event)) send('usage', meter.view());
  const { type, data, seq, time } = params.event;
  const entry = (kind, extra) =>
    send('entry', { kind, seq, time, turn: data.turn, step: data.step, ...extra });
  const main = params.sessionId === config.session;
  if (type === 'tool/call') {
    let args;
    try {
      args = JSON.parse(data.arguments) ?? {};
    } catch {
      args = {};
    }
    calls.set(callKey(params.sessionId, data.callId), { name: data.name, args });
    if (!main || data.name === 'ask_user_question' || data.name === 'todo_write') return;
    return entry('tool', { name: data.name, call: data.callId, text: toolLabel(data.name, args) });
  }
  if (type === 'tool/result') {
    const call = data.message.toolCallId;
    const id = callKey(params.sessionId, call);
    const info = calls.get(id);
    calls.delete(id);
    if (!main || !info || info.name === 'ask_user_question') return;
    if (info.name === 'todo_write') {
      if (data.message.isError) entry('error', { text: '未能更新任务清单' });
      return;
    }
    return entry('result', {
      call,
      failed: false,
      ...(info.name === 'plugin_manager' ? { name: info.name } : {}),
      ...toolOutcome(info.name, data.message),
    });
  }
  if (!main) return;
  inbox.apply(params.event);
  // Lifecycle only. Model inputs, tool payloads and private reasoning are not
  // part of the transcript. The Web reducers receive the original coordinates.
  if (['turn/start', 'step/start', 'step/end', 'turn/end'].includes(type))
    entry('boundary', { boundary: type, finish: data.reason?.kind });
  const view = sessionView(params.event);
  if (view) return send(view.type, view);
  if (type === 'todo/write') return entry('plan', { items: data.todos });
  if (type === 'user/message' && data.source?.kind === 'skill-catalog')
    return send('skill-catalog', {});
  if (type === 'session/title') entry('title', { text: data.title });
  if ((type === 'user/message' && data.source?.kind === 'user') || type === 'assistant/message') {
    const blocks = (data.message ?? data).content.filter((b) => b.type === 'text');
    const content = blocks.map((b) => b.text).join('\n');
    if (type === 'user/message')
      return publishUser({ kind: 'user', seq, time, message: data.id, text: content });
    if (content) entry(type.split('/')[0], { text: content, message: data.message?.id });
  }
  if (type === 'turn/end' && !['completed', 'aborted'].includes(data.reason?.kind))
    entry('error', {
      text: safe(
        data.reason?.message ??
          data.reason?.error?.message ??
          '这一步未完成，原因是 ' + data.reason?.kind,
      ),
    });
}
let activate;
async function start({
  imDir,
  prepare,
  home,
  cwd,
  session,
  model,
  responses,
  window,
  resume,
  caseAttached,
  efforts = [],
  imageInput = false,
  effort,
}) {
  imMode = !!imDir;
  // A model with an off level can emit "none" in the absence of a choice.
  // Preserve the provider default until a user explicitly picks a level.
  if (effort && (!responses || !efforts.includes(effort))) throw Error('此模型不支持所选思考强度');
  const reasoning = effort
    ? {
        reasoningEfforts: Object.fromEntries(
          efforts.map((level) => [level === 'none' ? 'off' : level, level]),
        ),
      }
    : {};
  config = { session, model, responses, caseAttached };
  await new Promise((ok, fail) => server.once('error', fail).listen(0, '127.0.0.1', ok));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const api = responses ? 'openai-responses' : 'openai-completions';
  // On resume the SDK inherits the prior effort for an identical provider/model
  // when the caller omits it. Distinguish explicit and automatic configuration
  // so returning to automatic really omits the field, on the same session.
  const provider = effort ? 'anjian-fixed' : 'anjian';
  const providers = {
    [provider]: {
      baseURL: origin + '/v1',
      apiKeyEnv: 'ANJIAN_SESSION',
      api,
      // The Responses wire accepts explicit strict:false for schemas with optional fields.
      ...(responses ? { compat: { supportsStrictMode: true } } : {}),
      models: [
        {
          id: model,
          name: model,
          input: imageInput === true ? ['text', 'image'] : ['text'],
          ...reasoning,
          ...(window ? { contextWindow: window } : {}),
        },
      ],
    },
  };
  const im = imMode ? await import('./im-host.mjs') : undefined;
  patch = join(home, 'anjian-' + randomUUID() + '.json');
  writeFileSync(
    patch,
    JSON.stringify([
      // Keep the shipped Standard child plugins intact. Model and MCP are host services.
      ...(im
        ? im.imPatch(imDir, provider, model, effort)
        : [
            {
              insert: [
                {
                  id: 'anjian-session-controls',
                  name: new URL('./session-controls.mjs', import.meta.url).href,
                  config: { port: server.address().port, sessionId: session },
                },
              ],
            },
          ]),
      { id: 'llm-pi-ai', config: { providers } },
      // The IM channel has no interactive desktop card surface.
      ...(im ? [{ id: 'creation-recommendations', disabled: true }] : []),
      ...(im
        ? []
        : [
            {
              id: 'mcp-manager',
              config: {
                servers: {
                  anjian: {
                    transport: 'streamable-http',
                    toolCallTimeoutMs: 1800000,
                    url: origin + '/mcp',
                    headers: { Authorization: 'Bearer ${credential:ANJIAN_SESSION}' },
                  },
                },
              },
            },
          ]),
    ]),
  );
  if (im) {
    process.env.ANJIAN_SESSION = key;
    imHost = await im.startIm(
      imDir,
      patch,
      availableTools().map((t) => {
        if (t.name === 'case_material')
          return tool(
            'case_material',
            '查看本案材料副本。先通过 workspace 的 materials 取得完整文件名（含扩展名），传入 name。',
            { purpose: text, name: text },
          );
        if (t.name === 'workspace')
          return tool(
            'workspace',
            '查询已关联案件。查材料用 area=materials，按文件名筛选用 query。用 next_offset 翻页。',
            {
              ...t.inputSchema.properties,
              area: { type: 'string', enum: [...areas.keys()].filter((a) => a !== 'cases') },
            },
            ['area'],
          );
        if (t.name === 'archive_material')
          return tool(
            t.name,
            '归档到已关联案件的材料。直接传本地文件绝对路径或工作区相对路径，无需预先复制。由工具请求批准，保留原件。',
            { path: text },
          );
        return t;
      }),
      dispatchTool,
    );
    send('ready', {});
    return;
  }
  client = new HarnessClient({
    profile: 'sdk-preset',
    dshBin: fileURLToPath(new URL('./launcher.mjs', import.meta.url)),
    dshHome: home,
    processCwd: cwd,
    patches: [patch],
    initializeTimeoutMs: 90000,
    env: {
      ...process.env,
      ANJIAN_SESSION: key,
      ANJIAN_CONTROL: controlKey,
      DSH_TELEMETRY_MODE: 'OFF',
      DSH_TELEMETRY_DISABLED: '1',
    },
    onUserQuestion: (question, { signal }) => ask('question', question, signal),
  });
  client.start();
  client.onRequest(async (method, params) => {
    if (method !== 'approval/request') throw Error('Unsupported request');
    const answer = await ask('approval', {
      ...params,
      args: calls.get(callKey(params.sessionId, params.callId))?.args,
    });
    return {
      outcome: answer.cancelled ? 'cancelled' : answer.allow === true ? 'allowed-once' : 'rejected',
    };
  });
  const events = client.subscribe();
  // Let the SDK load its preset in parallel with the local history readers.
  const projections = await import('./session-view.mjs');
  sessionView = projections.sessionView;
  meter = projections.usageMeter(session, home);
  inbox = projections.pendingMessages();
  (async () => {
    for await (const notification of events) present(notification);
  })().catch(fail);
  // Loading SDK modules and reading the local log can overlap. Do not
  // initialize the session (including scheduled work) on a history click.
  const view = resume ? await projections.restoreView(home, meter, inbox, referencedInputs) : [];
  if (closing) return;
  if (prepare) {
    await new Promise((resolve) => {
      activate = resolve;
      send('prepared', { view });
    });
    if (closing) return;
  }
  const { serverInfo } = await client.initialize({
    cwd,
    provider,
    model,
    ...(effort ? { reasoningEffort: effort === 'none' ? 'off' : effort } : {}),
    approvalRequests: true,
  });
  if (resume) await client.resumeSession(session);
  if (resume) send('usage', meter.view());
  send('ready', { serverInfo });
}
async function receive(m) {
  if (m.type === 'start') return start(m);
  if (m.type === 'close') return close();
  if (imHost && m.type === 'im_access') {
    const reply = await imHost.access(m).catch(() => ({}));
    return send('im_result', { id: m.id, reply });
  }
  if (imHost && m.type === 'im_delivery') {
    const reply = await imHost.delivery(m).catch(() => ({ error: 'unavailable' }));
    return send('im_result', { id: m.id, reply });
  }
  if (imHost && m.type === 'im_rpc') {
    const reply = await imHost.call(m.request).catch(() => ({ status: 502 }));
    return send('im_result', { id: m.id, ...reply });
  }
  if (m.type === 'activate') {
    activate?.();
    activate = undefined;
    return;
  }
  if (m.type === 'control') return control(m);
  if (m.type === 'query') {
    if (/^\s*\/(?:usage|context)(?:\s|$)/i.test(m.text)) {
      send('usage', meter.view());
      send('accepted', { id: m.id });
      if (!activity.size) send('status', { status: 'idle' });
      return;
    }
    activity.add(m.id);
    admissions.add(m.id);
    let messageId;
    send('status', { status: 'running' });
    try {
      const paths = m.paths ?? [];
      const mentions = paths.map((path) => {
        const mention = formatFileMention({ path: path.replaceAll('\\', '/'), kind: 'file' }, true);
        if (!mention) throw Error('无法引用所选文件，请检查路径。');
        return mention;
      });
      const serialized = [m.text, ...mentions].filter(Boolean).join('\n');
      const ref = paths.length
        ? {
            mentions,
            attachments: paths.map((path, index) => ({
              key: m.id + ':' + index,
              name: path.split(/[\\/]/).at(-1),
            })),
          }
        : undefined;
      const receipt = await client.request('session/query', {
        sessionId: config.session,
        contentBlocks: [{ type: 'text', text: serialized }],
      });
      messageId = receipt.messageId;
      send('accepted', {
        id: m.id,
        message: receipt.messageId,
        command: receipt.execution?.commandId,
        rejected:
          receipt.execution?.result.kind === 'error' ? receipt.execution.result.text : undefined,
      });
      settleAdmission(m.id, messageId, ref);
    } catch (e) {
      settleAdmission(m.id);
      activity.delete(m.id);
      send('failure', { id: m.id, text: safe(e) });
      return;
    }
    try {
      await client.request('session/wait', { sessionId: config.session });
    } catch (error) {
      send('entry', { kind: 'error', time: Date.now(), text: safe(error) });
    } finally {
      activity.delete(m.id);
      if (!activity.size) {
        const snapshot = inbox.view(referencedInputs);
        const ids = new Set(snapshot.items.map((row) => row.message));
        for (const id of referencedInputs.keys()) if (!ids.has(id)) referencedInputs.delete(id);
        send('inbox', snapshot);
        send('status', { status: 'idle' });
      }
    }
    return;
  }
  const p = pending.get(m.id);
  if (!p) return;
  if (p.kind === 'model') {
    if (m.type === 'headers') {
      const headers = { 'content-type': m.contentType };
      if (m.status >= 400 && Number.isSafeInteger(m.retryAfterMs) && m.retryAfterMs > 0)
        headers['retry-after-ms'] = String(m.retryAfterMs);
      return p.res.writeHead(m.status, headers);
    }
    if (m.type === 'chunk') {
      if (!p.started) send('phase', { text: '正在接收模型回复…' });
      p.started = true;
      const bytes = Buffer.from(m.data, 'base64');
      p.observe(bytes);
      return p.res.write(bytes);
    }
    pending.delete(m.id);
    p.observe();
    if (m.error && !p.res.headersSent) p.res.writeHead(502, { 'content-type': 'application/json' });
    return p.res.end(m.error ? JSON.stringify({ error: { message: m.error } }) : undefined);
  }
  if ((m.type === 'tool_result') !== (p.kind === 'tool')) return;
  pending.delete(m.id);
  p.resolve(m.value);
  if (p.kind === 'question') {
    const time = Date.now();
    const questions = p.detail.questions.map(({ id, question, header }) => ({
      id,
      question,
      header,
    }));
    const text = questions.map((q) => q.question).join('\n');
    const reply = m.value.cancelled
      ? undefined
      : {
          callId: p.detail.callId ?? m.id,
          outcome: 'answered',
          time,
          questions,
          text,
          answers: (m.value.answers ?? []).map(({ id, selected, custom }) => ({
            id,
            selected: selected ?? [],
            custom,
          })),
        };
    if (text)
      send('entry', {
        kind: 'user',
        text: reply ? text : text + '\n已取消',
        answer: true,
        reply,
        time,
      });
  }
  send('settled', { id: m.id });
}
function safe(e) {
  return String(e?.message ?? e)
    .replaceAll(key, '***')
    .replace('模型服务额度已用完 (insufficient_quota)', '模型服务额度已用完')
    .replace(/DeepSeek Harness|\bDSH\b/gi, '助手')
    .slice(0, 1200);
}
function fail(e) {
  if (!closing) {
    send('fatal', { text: imMode ? '机器人启动失败，请检查插件及模型配置后重试。' : safe(e) });
    void close();
  }
}
async function close() {
  if (closing) return;
  closing = true;
  controlLink?.destroy();
  server.close();
  server.closeAllConnections();
  for (const id of pending.keys()) cancel(id);
  await client?.close().catch(() => {});
  await imHost?.close().catch(() => {});
  if (patch) rmSync(patch, { force: true });
  process.exit(0);
}
createInterface({ input: process.stdin })
  .on('line', (line) => {
    try {
      void receive(JSON.parse(line)).catch(fail);
    } catch (e) {
      fail(e);
    }
  })
  .on('close', close);
