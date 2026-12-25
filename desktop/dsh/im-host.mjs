// One explicitly started SDK profile per active IM workspace. The plugin owns
// pairing, transports, inbound identity, approvals and session routing.
import { runProfile } from '@deepseek-ai/dsh/lib/profile-boot.js';
import { loadLayeredEnv } from '@deepseek-ai/dsh-app-boot';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { packageManager } from './launcher.mjs';

export function imPatch(dir, provider, model, effort) {
  return [
    { id: 'sdk-jsonrpc-server', disabled: true },
    { id: 'schedule', disabled: true },
    {
      id: 'agent-default-model',
      config: {
        provider,
        model,
        ...(effort ? { reasoningEffort: effort === 'none' ? 'off' : effort } : {}),
      },
    },
    {
      insert: [
        ...['session', 'workspace', 'settings'].map((name) => ({
          id: name + '-controller',
          name: '@deepseek-ai/dsh-api-' + name + '-controller',
        })),
        { id: 'xmanrui-dsh-im', name: pathToFileURL(join(dir, 'lib/index.js')).href },
      ],
    },
  ];
}

export async function startIm(dir, patch) {
  const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  const script = readFileSync(join(dir, 'lib/client.js'));
  if (pkg.name !== '@xmanrui/dsh-im' || !script.length) throw Error('IM 机器人组件不完整');
  process.env.DSH_TELEMETRY_DISABLED = '1';
  process.env.DSH_TELEMETRY_MODE = 'OFF';
  const { ctx } = await runProfile({
    profile: 'sdk-preset',
    environment: loadLayeredEnv('dsh'),
    args: [],
    packageManager,
    patchFiles: [patch],
  });
  try {
    for (const key of ['sessionController', 'workspaceController', 'modelController', 'dshIm'])
      if (!ctx.get(key)) throw Error('IM 机器人服务未就绪');
    const connection = ctx.get('connection');
    const handler = connection.createSharedFetchHandler('/api');
    const peer = connection.createPeer({ principal: { kind: 'owner' }, interactions: 'none' });
    return {
      async call(message) {
        if (!/^dsh-im\/[a-zA-Z0-9_-]+$/.test(message?.method)) return { status: 403 };
        const result = await handler.fetch(
          new Request('http://127.0.0.1/api/' + message.method, {
            method: 'POST',
            headers: { host: '127.0.0.1', 'content-type': 'application/json' },
            body: JSON.stringify(message),
          }),
          peer,
        );
        return result.ok ? { status: 200, reply: await result.json() } : { status: result.status };
      },
      async close() {
        peer.dispose();
        await Promise.race([
          ctx.fiber.dispose(),
          new Promise((resolve) => setTimeout(resolve, 1500)),
        ]);
      },
    };
  } catch (e) {
    void ctx.fiber.dispose();
    throw e;
  }
}
