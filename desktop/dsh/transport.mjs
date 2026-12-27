// Private SDK loopback transport. Only the host owns session state, queue
// operations and model accounting. UI commands use an independent capability.
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';

export function createSessionTransport({
  isRemote,
  route,
  availableTools,
  dispatchTool,
  cancel,
  onModel,
}) {
  const key = randomUUID() + randomUUID();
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
  function requestControl({ id, message, action }, reply) {
    if (!controlLink || controls.has(id)) return false;
    const timer = setTimeout(
      () => controls.get(id)?.(false),
      action.kind === 'page' ? 90000 : 8000,
    );
    controls.set(id, (accepted, reason) => {
      controls.delete(id);
      clearTimeout(timer);
      reply(accepted, reason);
    });
    controlLink.write(JSON.stringify({ id, message, action }) + '\n');
    return true;
  }
  async function mcp({ method, params, id }, res) {
    if (isRemote()) return res.writeHead(404).end();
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
    const config = route();
    if (
      req.url !== (config.responses ? '/v1/responses' : '/v1/chat/completions') ||
      body.model !== config.model
    )
      return res.writeHead(400).end();
    const id = randomUUID();
    const session = config.responses
      ? (body.prompt_cache_key ?? req.headers['session-id'])
      : undefined;
    res.once('close', () => cancel(id));
    onModel(res, session, {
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
  return {
    key,
    controlKey,
    requestControl,
    async listen() {
      await new Promise((ok, fail) => server.once('error', fail).listen(0, '127.0.0.1', ok));
      return server.address().port;
    },
    close() {
      controlLink?.destroy();
      server.close();
      server.closeAllConnections();
    },
  };
}
