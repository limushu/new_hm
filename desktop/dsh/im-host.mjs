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

export async function startIm(dir, patch, definitions = [], dispatch) {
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
    const access = registerCaseTools(ctx, definitions, dispatch);
    return { ...receiver, delivery, access };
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

// The plugin owns pairing and conversation routing. Never infer an identity
// from tool arguments, the model, a chat title or a delivery target.
export async function wechatOwner(api, home, sessionId) {
  const bots = await api.listBots();
  if (!bots.some((b) => b.channel === 'weixin'))
    return { problem: '请先在下方绑定本人微信，再刷新。' };
  if (bots.length !== 1) return { problem: '此功能仅适用于只绑定一个本人微信的案件。' };
  const { botId } = bots[0];
  const load = (file) =>
    JSON.parse(readFileSync(join(home, 'integrations', 'dsh-weixin', file), 'utf8'));
  const config = load('config.json');
  const workspaces = load('workspaces.json');
  if (config.version !== 1 || workspaces.version !== 2 || config.accounts?.length !== 1) return {};
  const account = config.accounts[0];
  const { ownerUserId, accountId, createdAt, connectedAt } = account;
  if (
    account.botId !== botId ||
    ![botId, ownerUserId, accountId, createdAt, connectedAt].every(
      (x) => typeof x === 'string' && x.trim(),
    )
  )
    return {};
  const policy = workspaces.accessPolicies?.[botId];
  if (
    policy?.direct?.mode !== 'allowlist' ||
    !Array.isArray(policy.direct.allowlist?.users) ||
    policy.direct.allowlist.users.some((user) => user?.id !== ownerUserId) ||
    policy.group?.mode !== 'allowlist' ||
    !Array.isArray(policy.group.allowlist?.users) ||
    policy.group.allowlist.users.length !== 0
  )
    return { problem: '请将微信访问范围限于扫码本人，关闭其他私聊和群聊授权。' };
  if (sessionId !== undefined) {
    if (!sessionId) return {};
    const conversation = api.describeConversationSync(sessionId);
    if (
      conversation?.channel !== 'weixin' ||
      conversation.botId !== botId ||
      conversation.chatType !== 'dm' ||
      conversation.conversationKey !== 'p2p:' + ownerUserId ||
      conversation.senderId !== ownerUserId ||
      conversation.senderIsBot ||
      conversation.threadId
    )
      return {};
  }
  const fingerprint = createHash('sha256')
    .update(JSON.stringify([botId, ownerUserId, accountId, createdAt, connectedAt]))
    .digest('hex');
  return { fingerprint, label: mask(ownerUserId) };
}

// MCP over HTTP lacks the SDK call's session identity. In a robot profile
// register the same application tools directly on the SDK execution context.
export function registerCaseTools(ctx, definitions, dispatch) {
  const active = new Map();
  const api = ctx.get('dshIm');
  const home = process.env.DSH_HOME;
  for (const { name, description, inputSchema } of definitions) {
    ctx.get('tools').register({
      name: 'mcp__anjian__' + name,
      description,
      parameters: inputSchema,
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      async execute(args, exec) {
        const call = randomUUID();
        active.set(call, exec);
        try {
          const response = await dispatch(call, name, args, exec.signal);
          if (response.error || response.cancelled) throw Error(response.error || '操作已取消');
          return JSON.stringify(response);
        } finally {
          active.delete(call);
        }
      },
    });
  }
  return async ({ call, reason, expected }) => {
    if (call === undefined) return wechatOwner(api, home);
    const exec = active.get(call);
    const owner = async () => {
      if (!exec || exec.signal?.aborted || active.get(call) !== exec || !exec.agent?.session?.id)
        return {};
      return wechatOwner(api, home, exec.agent.session.id);
    };
    const current = await owner();
    if (!reason) return current;
    if (
      !expected ||
      current.fingerprint !== expected ||
      exec.name !== 'mcp__anjian__archive_material'
    )
      return {};
    const outcome = await ctx.get('approval').request({
      agent: exec.agent,
      toolName: exec.name,
      callId: exec.callId,
      signal: exec.signal,
      reason,
    });
    if (outcome !== 'allowed-once') return { outcome };
    return { ...(await owner()), outcome };
  };
}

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
