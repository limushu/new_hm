import { createServer } from 'node:http';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import { expect } from '@playwright/test';

const readQuery = '查看已授权扩展里的公交价目F921';
const callQuery = '请拟一次查询通勤的工具调用W651';
const draftQuery = '提出一次待撤权的通勤调用P135';

export function connectorReply(last) {
  const call = (name, input) => JSON.stringify({ tool: 'extension', name, input });
  if ([readQuery, callQuery, draftQuery].some((q) => last.endsWith(q)))
    return call('mcp.resources', { query: '' });
  if (last.includes(readQuery) && last.includes('末段凭据D657')) return '已核对末段车费D657';
  const ref = last.match(/X[a-f0-9]{12} · 测试交通/)?.[0].split(' ')[0];
  if (!ref) return;
  if (last.includes(readQuery)) return call('mcp.resources', { reference: ref });
  if (last.includes(callQuery) || last.includes(draftQuery))
    return call('mcp.call', { reference: ref, arguments: { route: '西站到北站' } });
}
async function open() {
  const traffic = {
    init: 0,
    calls: 0,
    reads: 0,
    closed: 0,
    requests: 0,
    changed: false,
    bad: false,
    repeat: false,
  };
  const server = createServer(async (req, res) => {
    try {
      traffic.requests++;
      assert.equal(req.url, '/mcp');
      assert(!req.headers.authorization && !req.headers.cookie && !req.headers.referer);
      if (req.method === 'DELETE') {
        traffic.closed++;
        res.writeHead(204).end();
        return;
      }
      assert.equal(req.method, 'POST');
      assert(
        req.headers.accept.includes('text/event-stream') &&
          req.headers.accept.includes('application/json'),
      );
      req.setEncoding('utf8');
      let body = '';
      for await (const chunk of req) body += chunk;
      assert(
        !body.includes('F921') &&
          !body.includes('W651') &&
          !body.includes('P135') &&
          !body.includes('Z552'),
      );
      const { id, method, params } = JSON.parse(body);
      let result;
      if (method === 'initialize') {
        assert.equal(params.protocolVersion, '2025-11-25');
        traffic.init++;
        res.setHeader('MCP-Session-Id', 'controlled-' + traffic.init);
        result = {
          protocolVersion: '2025-11-25',
          serverInfo: { name: 'metro', version: '1.0' },
          capabilities: { resources: {}, tools: {} },
        };
      } else {
        assert.equal(req.headers['mcp-session-id'], 'controlled-' + traffic.init);
        assert.equal(req.headers['mcp-protocol-version'], '2025-11-25');
        if (method === 'notifications/initialized') {
          assert.equal(id, undefined);
          res.writeHead(202).end();
          return;
        }
        if (method === 'resources/list')
          result =
            !params.cursor || traffic.repeat
              ? {
                  resources: [{ name: '不要选择H992', uri: 'public://test/a' }],
                  nextCursor: 'more',
                }
              : {
                  resources: [
                    { name: '公交价目B892', uri: 'public://test/metro', mimeType: 'text/plain' },
                  ],
                };
        else if (method === 'resources/read') {
          traffic.reads++;
          assert.equal(params.uri, 'public://test/metro');
          result = {
            contents: [
              { uri: params.uri, mimeType: 'text/plain', text: '公交起步价2元，末段凭据D657' },
            ],
          };
        } else if (method === 'tools/list') {
          result = {
            tools: [
              {
                name: 'trip.lookup',
                description: traffic.changed ? '接口已变' : '查询路线',
                inputSchema: {
                  type: 'object',
                  properties: { route: { type: 'string' } },
                  required: ['route'],
                  additionalProperties: false,
                },
              },
            ],
          };
        } else if (method === 'tools/call') {
          traffic.calls++;
          assert.deepEqual(params, { name: 'trip.lookup', arguments: { route: '西站到北站' } });
          result = {
            content: [{ type: 'text', text: '两站之间有三班车，回执V402' }],
            isError: false,
          };
        } else throw Error(method);
      }
      const data = JSON.stringify({ jsonrpc: '2.0', id: traffic.bad ? 'wrong' : id, result });
      if (method === 'tools/list' || method === 'resources/read') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
        res.end(': heartbeat\n\ndata: ' + data + '\n\n');
      } else {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(data);
      }
    } catch (e) {
      traffic.failure = e;
      res.writeHead(400).end();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const endpoint = 'http://127.0.0.1:' + server.address().port + '/mcp';
  return { server, traffic, endpoint };
}

export async function verifyConnectors({ chat, prompts, invoke, id }) {
  const { server, traffic, endpoint } = await open();
  const manifest = {
    name: '测试交通',
    description: '核对公开车费',
    version: 1,
    id: 'metro',
    endpoint,
  };
  const btn = (where, name) => where.getByRole('button', { name, exact: true });
  const dlg = (name) => chat.page().getByRole('dialog', { name, exact: true });
  const dialog = dlg('扩展与 MCP');
  const skill = dlg('技能库');
  const request = (action) => invoke('model_connectors', { caseId: id, action });
  const launch = async () => {
    await btn(chat, '技能库').click();
    await btn(skill, '扩展').click();
    await expect(btn(dialog, '发现扩展')).toBeVisible();
  };
  const install = async (version) => {
    await btn(dialog, '发现扩展').click();
    await dialog.getByLabel('粘贴扩展清单').fill(
      JSON.stringify([
        { ...manifest, version },
        { ...manifest, id: 'fixture-b', name: '票据' },
      ]),
    );
    await btn(dialog, '查找扩展').click();
    await dialog.getByLabel('过滤扩展').fill('metro');
    await expect(dialog.getByRole('region', { name: '候选扩展 票据' })).toHaveCount(0);
    await dialog.getByLabel('已核对来源、版本和服务地址').check();
    await btn(dialog, version === 1 ? '确认安装' : '确认更新').click();
    await expect(dialog).toContainText('尚未连接');
  };
  const connect = async () => {
    await btn(dialog, '连接服务').click();
    await btn(dialog, '确认连接并读取目录').click();
    await expect(dialog).toContainText('公交价目B892');
    await expect(dialog).toContainText('不要选择H992');
    await dialog.getByLabel('公交价目B892').check();
    await dialog.getByLabel('trip.lookup').check();
    await btn(dialog, '允许使用所选项').click();
    await expect(dialog).toContainText('已保存本案的授权');
  };
  const input = chat.locator('textarea[aria-autocomplete="list"]');
  const select = async (query, name) => {
    await input.fill(query);
    await btn(chat, '发送给自定义模型服务').click();
    await btn(chat, '允许并预览').click();
    const rows = chat.locator('.ca-turn-choice .ca-share-row');
    await expect(rows).toHaveCount(2);
    await expect(chat.locator('.ca-turn-choice')).not.toContainText('H992');
    await rows.filter({ hasText: name }).locator('input').check();
    await chat.getByRole('button', { name: /发送 1 项(名称|目录项)/ }).click();
  };
  try {
    const answer = chat.locator('.ca-answer');
    if (await answer.count()) {
      const reset = btn(chat, '开始新话题');
      await ((await reset.count()) ? reset : btn(chat, '新会话')).click();
      await expect(answer).toHaveCount(0);
    }
    await launch();
    await install(1);
    assert.equal(traffic.requests, 0);
    await connect();
    assert.equal(traffic.init, 1);
    const { base, permit } = (await request({ type: 'list' })).installed[0];
    const binding = { base, permit };
    for (const flag of ['bad', 'repeat']) {
      traffic[flag] = true;
      await assert.rejects(request({ type: 'connect', base }));
      traffic[flag] = false;
    }
    assert.equal(traffic.reads, 0);
    await btn(dialog, '关闭').click();
    await btn(skill, '关闭').click();
    await select(readQuery, 'B892');
    await btn(chat, '允许并预览').click();
    await expect(chat.locator('.ca-turn-choice')).toContainText('末段凭据D657');
    assert.equal(traffic.reads, 1);
    assert(!JSON.stringify(prompts).includes('末段凭据D657'));
    await chat.locator('.ca-turn-choice .ca-share-row input').check();
    await btn(chat, '发送 1 项摘录').click();
    await expect(answer.last()).toContainText('车费D657');
    await select(callQuery, 'trip.lookup');
    await btn(chat, '核对扩展调用').click();
    await expect(dialog).toContainText('西站到北站');
    assert.equal(traffic.calls, 0);
    await dialog.getByLabel('已核对接收服务、内容和影响').check();
    await btn(dialog, '确认调用一次').click();
    await expect(dialog).toContainText('回执V402');
    assert.equal(traffic.calls, 1);
    await btn(dialog, '关闭').click();
    await btn(chat, '核对扩展调用').click();
    await expect(dialog).toContainText('不会重复发送');
    await btn(dialog, '关闭').click();
    assert.equal(traffic.calls, 1);
    assert(!JSON.stringify(prompts).includes('回执V402'));
    const op = { kind: 'call', name: 'trip.lookup', arguments: { route: '西站到北站' } };
    const { review } = await request({ type: 'preview', binding, op });
    traffic.changed = true;
    await assert.rejects(request({ type: 'execute', review }));
    traffic.changed = false;
    assert.equal(traffic.calls, 1);
    await select(draftQuery, 'trip.lookup');
    await expect(btn(chat, '核对扩展调用')).toHaveCount(2);
    await launch();
    await btn(dialog, '测试交通 · v1 本案已授权 核对公开车费')
      .or(dialog.locator('.cx-service').first())
      .first()
      .click();
    await btn(dialog, '撤销当前授权').click();
    await btn(dialog, '确认撤销授权').click();
    await expect(dialog).toContainText('已撤销本案的授权');
    await btn(dialog, '关闭').click();
    await btn(skill, '关闭').click();
    const last = traffic.requests;
    await btn(chat, '核对扩展调用').last().click();
    await expect(dialog).toContainText('当前案件未授权');
    assert.equal(traffic.requests, last);
    await btn(dialog, '关闭').click();
    await launch();
    await install(2);
    assert.equal(traffic.requests, last);
    await connect();
    await btn(dialog, '停用').click();
    await btn(dialog, '确认停用').click();
    await expect(dialog).toContainText('已停用并撤回所有授权');
    await btn(dialog, '卸载').click();
    await btn(dialog, '确认卸载').click();
    await expect(dialog).toContainText('扩展已卸载');
    assert.equal((await request({ type: 'list' })).installed.length, 0);
    await btn(dialog, '关闭').click();
    await btn(skill, '关闭').click();
    assert(traffic.closed >= 4);
    assert(!JSON.stringify(prompts).includes('H992'));
    console.log(
      'PASS: Windows manifest discovery, install, MCP HTTP sessions with SSE and paged lists, scoped disclosures, one call, stale catalog, repeat, revoke, update, disable and remove.',
    );
  } catch (e) {
    console.error(
      ((await dialog.isVisible()) ? await dialog.innerText() : await chat.innerText()).slice(-950),
    );
    throw traffic.failure ?? e;
  } finally {
    server.closeAllConnections();
    server.close();
  }
}
