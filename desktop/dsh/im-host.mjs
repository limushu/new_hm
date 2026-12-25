// One explicitly started SDK profile per active IM workspace. The plugin owns
// pairing, transports, inbound identity, approvals and session routing.
import { runProfile } from '@deepseek-ai/dsh/lib/profile-boot.js';
import { loadLayeredEnv } from '@deepseek-ai/dsh-app-boot';
import { readFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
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
    const receiver = {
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
    const delivery = createDelivery(ctx.get('dshIm'), receiver.call);
    return { ...receiver, delivery };
  } catch (e) {
    void ctx.fiber.dispose();
    throw e;
  }
}

const channelNames = {
  weixin: '微信',
  feishu: '飞书',
  dingtalk: '钉钉',
  wecom: '企业微信',
  qq: 'QQ',
  telegram: 'Telegram',
  slack: 'Slack',
  discord: 'Discord',
  whatsapp: 'WhatsApp',
};
const clean = (s) =>
  String(s ?? '')
    .replace(/[\p{Cc}\p{Cf}]/gu, '')
    .trim()
    .slice(0, 80);
const mask = (s) => {
  const value = clean(s).split('@')[0];
  return value.length > 9 ? value.slice(0, 3) + '…' + value.slice(-5) : value;
};

// Only the desktop sees the choices. A tool never accepts bot IDs or arbitrary routes.
// Resolve the chosen route again after consent. Draft targets are one-off deliveries,
// including when the user picked a recent chat rather than a saved alias.
export function createDelivery(api, rpc) {
  return async ({ channel, key, text }) => {
    const filter = clean(channel).toLowerCase();
    const choices = new Map();
    const bots = (await api.listBots()).filter(
      (b) =>
        !filter ||
        [
          b.channel,
          channelNames[b.channel],
          ...(b.channel === 'weixin' ? ['wechat', '个人微信'] : []),
        ].some((name) => name?.toLowerCase() === filter),
    );
    for (const bot of bots) {
      const botId = bot.botId;
      const saved = await api.listTargets(botId);
      const result = await rpc({
        type: 'client-request',
        method: 'dsh-im/dsh-im-delivery',
        rpcId: randomUUID(),
        payload: { method: 'target.suggestion.list', payload: { botId } },
      }).catch(() => null);
      const suggestions = result?.reply?.result?.value?.suggestions ?? [];
      for (const target of [...saved, ...suggestions]) {
        const { kind, route } = target;
        if (!kind || !route || typeof route !== 'object') continue;
        const address = Object.entries(route).sort(([a], [b]) => a.localeCompare(b));
        const alias = clean(target.name || target.context?.speakerName || target.targetId);
        const id = createHash('sha256')
          .update(JSON.stringify([bot.channel, botId, kind, address]))
          .digest('hex');
        if (choices.has(id)) continue;
        const destination = address
          .map(([, v]) => mask(v))
          .filter(Boolean)
          .join(' · ');
        const label = [
          channelNames[bot.channel] ?? bot.channel,
          kind === 'user' ? '私聊' : kind === 'group' ? '群聊' : kind,
          alias,
          destination,
          bots.length > 1 ? '机器人 ' + mask(botId) : '',
        ]
          .filter(Boolean)
          .join(' · ');
        const key = createHash('sha256')
          .update(JSON.stringify([id, label, target.targetId]))
          .digest('hex');
        choices.set(id, { botId, kind, route, key, name: label });
      }
    }
    if (!key)
      return {
        bots: bots.length,
        rows: [...choices.values()].map(({ key, name }) => ({ key, name })),
      };
    const match = [...choices.values()].find((row) => row.key === key);
    if (!match || !text?.trim()) return { error: 'changed' };
    const { botId, kind, route } = match;
    try {
      const receipt = await api.send(botId, { kind, route }, text, {
        signal: AbortSignal.timeout(60000),
      });
      return receipt?.sent === true ? { sent: true } : { error: 'unconfirmed' };
    } catch (e) {
      return { error: e?.code === 'bot-not-connected' ? 'offline' : 'unconfirmed' };
    }
  };
}
