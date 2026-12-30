import {
  generalChatId,
  channelFor,
  listTopics,
  loadLinked,
  savedVisits,
  recordVisit,
  saveVisits,
  isQuestion,
  timeline,
  type Channel,
  type Frame,
  type TopicRow,
} from '../assistantTopics';
import { harness, writers, type Entry, type Route } from '../dsh';
import { modelChat, modelHistory, officialChat, type SessionTurn } from '../modelChat';
import { modelProfile, primaryModels } from '../research';
import { delivered, owner, preview, stage } from './files';
import type { Header, Host, Index, Request, Room, Target, Thread } from './contracts';

type Address = TopicRow & { caseId: string };
type Render = (handle: string, turns: SessionTurn[]) => Entry[];
type ActiveWeb = {
  caseId: string;
  route: Route;
  session: string;
  text: string;
  answer: string;
  time: number;
  request: string;
};
const unavailable = '会话或案件已变化，请刷新列表';
const web = channelFor({
  kind: 'site',
  provider: officialChat.id,
  connection: officialChat.profile,
  model: '智合',
});
const key = (caseId: string, session: string) => caseId + '/' + session;

// Windows is the sole history, model, credential and document owner. Nothing
// received from the relay is used as a driver, an IPC name or a filesystem path.
export function desktop(scope: string, cases: () => Room[], render: Render): Host {
  const targets = new Map<string, Address>();
  const routes = new Map<string, Channel[]>();
  const models = new Map<string, string[]>();
  const mutations = new Set<string>();
  const websites = new Map<string, ActiveWeb>();
  let disposed = false,
    notify = () => {};
  const rooms = () => [{ id: generalChatId, title: '独立对话' }, ...cases()];
  async function guard(id: string) {
    const room = rooms().find((c) => c.id === id);
    if (disposed || !room || !scope || (await owner(id)) !== scope || disposed)
      throw Error('工作区已更换或授权已撤销');
    return room;
  }
  function routeFor(a: Address) {
    const c = routes.get(a.caseId)?.find((c) => c.key === a.channel);
    if (!c) throw Error(unavailable);
    return c;
  }
  function target(a: Target) {
    const row = targets.get(key(a.caseId, a.session));
    if (!row || row.caseId !== a.caseId || row.session !== a.session) throw Error(unavailable);
    return row;
  }
  function header(a: Address): Header {
    const { route } = routeFor(a);
    const w = writers.find(a.caseId, a.session, route, scope);
    return {
      caseId: a.caseId,
      id: a.session,
      title: a.title,
      time: a.time,
      provider: route.provider,
      model: w?.route.model ?? route.model,
      running: !!w?.active || websites.has(key(a.caseId, a.session)),
      waiting: !!w?.ask.size,
    };
  }
  async function index(): Promise<Index> {
    const all = rooms();
    const drivers = new Map(await modelChat.catalog());
    let partial = false;
    const channels: Channel[] = [];
    const profileRows = await Promise.all(
      primaryModels
        .map(async (provider) => {
          if (!drivers.get(provider)?.installed) return;
          const profile = await modelProfile(provider);
          if (!profile) return;
          const route = {
            provider,
            connection: profile.connection,
            model: profile.model,
            windowTokens: profile.windowTokens,
          };
          return channelFor(route, (await harness.historyScope(generalChatId, route)).historyScope);
        })
        .map((p) =>
          p.catch(() => {
            partial = true;
            return undefined;
          }),
        ),
    );
    for (const ch of profileRows) if (ch) channels.push(ch);
    if (drivers.get(web.route.provider)?.installed) channels.push(web);
    const saved = modelHistory.list().catch(() => {
      partial = true;
      return [];
    });
    const topics: Header[] = [];
    const seen = new Set<string>();
    let position = 0;
    async function worker() {
      while (!disposed && position < all.length) {
        const { id } = all[position++];
        routes.set(id, channels);
        const result = await listTopics(id, channels, saved);
        partial ||= result.partial;
        for (const row of result.rows) {
          const k = key(id, row.session);
          seen.add(k);
          const a = { ...row, caseId: id };
          targets.set(k, a);
          topics.push(header(a));
        }
      }
    }
    await Promise.all([worker(), worker(), worker()]);
    const live = [
      ...writers
        .live()
        .filter((w) => w.host.deviceScope === scope)
        .map((w) => ({
          caseId: w.caseId,
          route: w.route,
          session: w.host.session,
          text: '进行中的会话',
          time: Date.now(),
        })),
      ...websites.values(),
    ];
    for (const s of live) {
      const ch = channels.find(
        (c) => c.route.provider === s.route.provider && c.route.connection === s.route.connection,
      );
      const k = key(s.caseId, s.session);
      if (!ch || !all.some((c) => c.id === s.caseId) || seen.has(k)) continue;
      const row = {
        caseId: s.caseId,
        channel: ch.key,
        session: s.session,
        title: s.text.slice(0, 50),
        time: s.time,
      };
      seen.add(k);
      targets.set(k, row);
      topics.push(header(row));
    }
    return {
      cases: all,
      topics: topics.sort((a, b) => b.time - a.time),
      partial,
      models: channels.map(({ route: r }) => ({
        id: r.provider,
        name:
          r.provider === officialChat.id
            ? '智合'
            : r.provider === 'chatgpt'
              ? 'ChatGPT'
              : r.provider,
        model: r.model,
      })),
    };
  }
  async function frame(caseId: string, ch: Channel, session: string): Promise<Frame> {
    const live = websites.get(key(caseId, session));
    let rows: Entry[];
    try {
      const read = await loadLinked(caseId, ch, session);
      rows = 'turns' in read ? render(session, read.turns) : read.rows;
    } catch (e) {
      if (!live && !writers.find(caseId, session, ch.route, scope)?.active) throw e;
      rows = [];
    }
    if (live) {
      rows.push({ type: 'entry', kind: 'user', time: live.time, text: live.text });
      if (live.answer)
        rows.push({ type: 'entry', kind: 'assistant', time: live.time, text: live.answer });
    }
    return { session, channel: ch.key, rows };
  }
  async function thread(a: Address) {
    const frames = new Map<string, Frame>();
    let visits = savedVisits(a.caseId, a);
    for (const v of [...visits, a]) {
      if (frames.has(v.channel)) continue;
      const f = await frame(a.caseId, routeFor({ ...a, channel: v.channel }), v.session);
      frames.set(v.channel, f);
    }
    const current = frames.get(a.channel)!;
    visits = recordVisit(visits, a, current.rows.filter(isQuestion).length);
    const parts = visits.length > 1 ? timeline({ visits, frames }) : [current];
    return { visits, frames, parts };
  }
  let last: { id: string; cursor: string; offset: number; rows: string[] } | undefined;
  async function read(
    a: Address,
    options: Target & { before?: number; cursor?: string },
  ): Promise<Thread> {
    const { parts } = await thread(a);
    const all = parts.flatMap((p) => p.rows);
    const end =
      typeof options.before === 'number'
        ? Math.max(0, Math.min(options.before, all.length))
        : all.length;
    const id = key(a.caseId, a.session);
    const previous = last?.id === id && last.cursor === options.cursor ? last : undefined;
    let offset = Math.max(0, end - 120);
    let cursor = '';
    if (!options.before) {
      const rows = all.slice(offset, end).map((e) => JSON.stringify(e));
      if (
        previous &&
        previous.offset <= offset &&
        previous.offset + previous.rows.length <= end &&
        rows
          .slice(0, previous.rows.length - (offset - previous.offset))
          .every((line, i) => line === previous.rows[i + offset - previous.offset]) &&
        offset <= previous.offset + previous.rows.length
      )
        offset = previous.offset + previous.rows.length;
      cursor = crypto.randomUUID();
      last = { id, cursor, offset: Math.max(0, end - 120), rows };
    }
    const w = writers.find(a.caseId, a.session, routeFor(a).route, scope);
    return {
      header: header(a),
      entries: all.slice(offset, end),
      offset,
      cursor,
      pending: w ? [...w.ask.values()] : [],
      goal: w?.goal,
      usage: w?.usage,
      phase: w?.phase,
      queued: w?.queued ?? [],
    };
  }
  function channel(id: string, provider: string) {
    const ch = routes.get(id)?.find((c) => c.route.provider === provider);
    if (!ch) throw Error('请先在电脑上连接模型');
    return ch;
  }
  async function send(args: Extract<Request, { op: 'send' }>['args'], id: string) {
    const { caseId, session, provider, model, text, file } = args;
    if (typeof text !== 'string' || (!text.trim() && !file) || text.length > 60000)
      throw Error('请输入消息，最多六万字');
    if (/^\s*\/(?:permission|model|export)(?:\s|$)/i.test(text))
      throw Error('请使用界面设置模型，权限和导出请在电脑上管理');
    const ch = channel(caseId, provider);
    const route = { ...ch.route };
    if (model !== route.model) {
      if (!models.get(ch.key)?.includes(model)) throw Error('请刷新模型列表');
      route.model = model;
    }
    const old = session ? target(args) : undefined;
    const change = old && old.channel !== ch.key;
    if (change && (header(old).running || header(old).waiting))
      throw Error('请在本轮结束后切换模型');
    const previous = change ? await thread(old) : undefined;
    const prior = previous?.frames.get(ch.key);
    const resume = change ? prior?.session : old?.session;
    let next: string;
    if (route.kind === 'site') {
      if (file) throw Error('当前网站连接只支持手机发送文字，可切换到支持附件的模型。');
      await guard(caseId);
      const live: ActiveWeb = {
        caseId,
        route,
        session: resume ?? id,
        text,
        answer: '',
        time: Date.now(),
        request: id,
      };
      const token = () => key(caseId, live.session);
      if (websites.has(token())) throw Error('该会话正在处理');
      websites.set(token(), live);
      notify();
      try {
        const reply = await modelChat.send(
          {
            caseId,
            provider,
            connection: route.connection,
            conversationId: resume ?? null,
            requestId: id,
            input: { question: text, files: [] },
            display: { question: text, refs: [] },
            history: [],
          },
          (event) => {
            if (event.type === 'running') {
              websites.delete(token());
              live.session = event.text;
              websites.set(token(), live);
            }
            if (event.type === 'delta') live.answer += event.text;
            notify();
          },
        );
        if (!reply.conversationId) throw Error('请到电脑核对网站登录状态和会话');
        next = reply.conversationId;
      } finally {
        websites.delete(token());
        notify();
      }
    } else {
      const paths = file ? [await stage(caseId, scope, file)] : [];
      next = await writers.submit(
        caseId,
        route,
        resume,
        { id, text, paths },
        async () => {
          await guard(caseId);
        },
        scope,
      );
    }
    await guard(caseId);
    if (previous) {
      const visits = recordVisit(
        previous.visits,
        { channel: ch.key, session: next },
        (prior?.rows.filter(isQuestion).length ?? 0) + 1,
      );
      saveVisits(caseId, visits);
    }
    const address = {
      caseId,
      session: next,
      channel: ch.key,
      title: old?.title || text.slice(0, 48) || '文件',
      time: Date.now(),
    };
    targets.set(key(caseId, next), address);
    notify();
    return { caseId, session: next };
  }
  async function execute(req: Request, id: string) {
    if (req.op === 'index') return index();
    if (req.op === 'choices') {
      const ch = channel(req.args.caseId, req.args.provider);
      const route = ch.route;
      if (route.kind) return [route.model];
      const choices = await modelChat.choices(route.provider, route.connection);
      const names = [
        ...new Set([
          route.model,
          ...choices.filter((c) => c.connection === route.connection).map((c) => c.id),
        ]),
      ];
      models.set(ch.key, names);
      return names;
    }
    if (req.op === 'send') return send(req.args, id);
    const a = target(req.args);
    const { caseId, session } = a;
    const { route } = routeFor(a);
    const w = writers.find(caseId, session, route, scope);
    switch (req.op) {
      case 'read':
        return read(a, req.args);
      case 'stop': {
        const site = websites.get(key(caseId, session));
        if (site) {
          if (!(await modelChat.stop(site.request))) throw Error('未能停止网站请求');
          return;
        }
        return writers.stop(w);
      }
      case 'decide': {
        if (!req.args.value || typeof req.args.value !== 'object') throw Error('确认内容无效');
        return writers.decide(w, req.args.id, req.args.value);
      }
      case 'preview':
      case 'archive': {
        const { item } = req.args;
        const { parts } = await thread(a);
        const source = [...parts].reverse().find((p) => delivered(p.rows, item));
        if (!source) throw Error('当前会话没有交付这个文件');
        const origin = routeFor({ ...a, channel: source.channel }).route;
        const room = await guard(caseId);
        if (req.op === 'preview') return preview(caseId, origin, item);
        if (caseId === generalChatId || req.args.caseTitle !== room.title)
          throw Error('请在目标案件中确认归档');
        const file = await harness.inspectOutput({ caseId, route: origin }, item);
        if (!file.sha256 || file.sha256 !== req.args.sha256) throw Error('文件已变化，请重新预览');
        await guard(caseId);
        const receipt = await harness.archiveOutput(
          { caseId, caseTitle: room.title, route: origin, session: source.session },
          file,
        );
        if (receipt.failed || !receipt.material) throw Error(receipt.text || '未收到归档回执');
        notify();
        return { name: receipt.archivedName || file.name, material: receipt.material };
      }
      default:
        throw Error('不支持此操作');
    }
  }
  return {
    async run(req, id) {
      const caseId = req.op === 'index' ? generalChatId : req.args.caseId;
      await guard(caseId);
      const lock =
        req.op === 'send' || req.op === 'decide' || req.op === 'archive'
          ? key(caseId, req.args.session) + '/' + req.op
          : '';
      if (lock && mutations.has(lock)) throw Error('上一项操作仍在处理中');
      if (lock) mutations.add(lock);
      try {
        const result = await execute(req, id);
        await guard(caseId);
        return result;
      } finally {
        if (lock) mutations.delete(lock);
      }
    },
    subscribe(fn) {
      notify = fn;
      return writers.subscribe(fn);
    },
    close() {
      disposed = true;
      targets.clear();
      routes.clear();
      last = undefined;
      notify = () => {};
    },
  };
}
