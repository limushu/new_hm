import type { Decision, EventData, Route, GoalSnapshot, Usage } from './dsh';

type Session = { id: string; session: string; workspace: string; deviceScope?: string };
type Listener = (e: EventData) => void;
type Dispatch = (id: string, message: object) => Promise<void>;
type Writer = {
  host: Session;
  caseId: string;
  route: Route;
  active: boolean;
  ready: boolean;
  remote: boolean;
  parked: boolean;
  preparing: boolean;
  prepared: boolean;
  sending: boolean;
  listener?: Listener;
  phase?: string;
  queued: string[];
  ask: Map<string, Decision>;
  goal?: GoalSnapshot;
  usage?: Usage;
  signals: Set<Listener>;
  timeout?: ReturnType<typeof setTimeout>;
};
type Open = (
  caseId: string,
  route: Route,
  session: string | undefined,
  receive: Listener,
  prepare: boolean,
) => Promise<Session>;
const failed = '会话状态已变化，请重新打开';
const compatible = (a: Route, b: Route) =>
  a.provider === b.provider && a.connection === b.connection;

// One writer per native session. Mobile attaches to the same event stream
// and the same outstanding prompts, never to an IM or plugin runtime.
export class AssistantWriters {
  private writers = new Map<string, Writer>();
  private listeners = new Set<() => void>();
  constructor(
    private launch: Open,
    private dispatch: Dispatch,
  ) {}
  subscribe(listener: () => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  private change() {
    for (const fn of this.listeners) fn();
  }
  find(caseId: string, session: string, route: Route, scope?: string) {
    return [...this.writers.values()].find(
      (w) =>
        w.caseId === caseId &&
        w.host.session === session &&
        (!scope || w.host.deviceScope === scope) &&
        compatible(w.route, route),
    );
  }
  private schedule(w: Writer) {
    clearTimeout(w.timeout);
    if (!w.listener && !w.active && !w.sending && !w.ask.size)
      w.timeout = setTimeout(() => void this.retire(w), 15000);
  }
  live() {
    return [...this.writers.values()].filter((w) => w.active || w.ask.size);
  }
  private observe(w: Writer, e: EventData) {
    if (e.type === 'prepared') {
      w.prepared = true;
      for (const v of e.view) this.observe(w, v);
    }
    if (e.type === 'inbox') w.queued = e.items.map((m) => m.text);
    if (e.type === 'ready') w.ready = true;
    if (e.type === 'status') {
      w.active = e.status === 'running';
      w.phase = undefined;
    }
    if (e.type === 'usage') w.usage = e.usage ?? undefined;
    if (e.type === 'goal') w.goal = e.goal;
    if (e.type === 'phase') w.phase = e.text;
    if (e.type === 'ask') w.ask.set(e.id, e);
    if (e.type === 'cancel' || e.type === 'settled')
      for (const [id, q] of w.ask) if (id === e.id || q.call === e.id) w.ask.delete(id);
    if (e.type === 'fatal') {
      w.active = false;
      w.ask.clear();
      this.writers.delete(w.host.id);
    }
    if (e.type === 'failure') {
      w.active = false;
      w.phase = e.text;
    }
    for (const fn of [...w.signals]) fn(e);
    this.schedule(w);
    this.change();
  }
  private async create(
    caseId: string,
    route: Route,
    session: string | undefined,
    listener?: Listener,
    prepare = false,
  ) {
    const early: EventData[] = [];
    let writer: Writer | undefined;
    const accept = (e: EventData) => {
      if (!writer) {
        early.push(e);
        return;
      }
      if (!this.writers.has(writer.host.id)) return;
      this.observe(writer, e);
      writer.listener?.(e);
    };
    const host = await this.launch(caseId, route, session, accept, prepare);
    writer = {
      host,
      caseId,
      route,
      active: false,
      remote: !listener,
      ready: false,
      parked: false,
      preparing: prepare,
      prepared: false,
      sending: false,
      listener,
      queued: [],
      ask: new Map(),
      signals: new Set(),
    };
    this.writers.set(host.id, writer);
    for (const e of early) accept(e);
    return writer;
  }
  async open(
    caseId: string,
    route: Route,
    session: string | undefined,
    listener: Listener,
    prepare: boolean,
  ) {
    const w = session ? this.find(caseId, session, route) : undefined;
    if (!w || w.listener)
      return (await this.create(caseId, route, session, listener, prepare)).host;
    if (w.route.model !== route.model && !w.active && !w.ask.size) {
      await this.retire(w);
      return (await this.create(caseId, route, session, listener, prepare)).host;
    }
    clearTimeout(w.timeout);
    w.listener = listener;
    if (w.ready) listener({ type: 'ready' });
    if (w.goal) listener({ type: 'goal', goal: w.goal });
    if (w.usage) listener({ type: 'usage', usage: w.usage });
    if (w.active) listener({ type: 'status', status: 'running' });
    for (const q of w.ask.values()) listener(q);
    return w.host;
  }
  private async retire(w: Writer) {
    if (!this.writers.delete(w.host.id)) return;
    clearTimeout(w.timeout);
    for (const fn of [...w.signals]) fn({ type: 'fatal' });
    await this.dispatch(w.host.id, { type: 'close' }).catch(() => {});
    this.change();
  }
  async close(id: string) {
    const w = this.writers.get(id);
    if (!w) return this.dispatch(id, { type: 'close' }).catch(() => {});
    w.listener = undefined;
    if ((w.remote || this.listeners.size) && (w.active || w.sending || w.ask.size)) {
      w.remote = true;
      return;
    }
    await this.retire(w);
  }
  direct(id: string, message: object) {
    const w = this.writers.get(id);
    if (w && 'type' in message) {
      if (message.type === 'park') w.parked = true;
      if (message.type === 'query' || message.type === 'activate') w.parked = false;
    }
    return this.dispatch(id, message);
  }
  private async receipt(
    w: Writer,
    accept: (e: EventData) => boolean,
    action?: () => Promise<void>,
  ) {
    await new Promise<void>((resolve, reject) => {
      const finish = (e?: unknown) => {
        clearTimeout(timer);
        w.signals.delete(onEvent);
        if (e) reject(e);
        else resolve();
      };
      const onEvent = (event: EventData) => {
        if (event.type === 'fatal' || event.type === 'failure') finish(Error(event.text || failed));
        else if (accept(event))
          finish('rejected' in event && event.rejected ? Error(event.rejected) : undefined);
      };
      const timer = setTimeout(
        () => finish(Error('电脑尚未确认，请查看原会话，避免重复提交')),
        45000,
      );
      w.signals.add(onEvent);
      void action?.().catch(finish);
    });
  }
  async submit(
    caseId: string,
    route: Route,
    session: string | undefined,
    request: { id: string; text: string; paths: string[] },
    guard: () => Promise<void>,
    scope: string,
  ) {
    let w = session ? this.find(caseId, session, route) : undefined;
    if (w && w.route.model !== route.model) {
      if (w.listener || w.active || w.ask.size)
        throw Error('当前模型正在电脑上使用，请先结束该会话的操作');
      await this.retire(w);
      w = undefined;
    }
    await guard();
    w ??= await this.create(caseId, route, session);
    if (w.host.deviceScope !== scope) {
      if (!w.listener) await this.retire(w);
      throw Error('电脑工作区已更换');
    }
    const writer = w;
    clearTimeout(w.timeout);
    if (w.sending) throw Error('消息正在提交');
    w.remote = true;
    w.sending = true;
    try {
      // Native open returns before the SDK has installed its command pipe.
      // Only a prewarmed host expects activate, and only after prepared.
      if (w.preparing && !w.ready && !w.prepared)
        await this.receipt(w, (e) => e.type === 'prepared' || e.type === 'ready');
      if (w.parked || (w.preparing && !w.ready))
        await this.direct(w.host.id, { type: 'activate', id: crypto.randomUUID() });
      if (!w.ready) await this.receipt(w, (e) => e.type === 'ready');
      await guard();
      if (w.ask.size || !this.writers.has(w.host.id)) throw Error('请先处理待确认的操作');
      await this.receipt(
        w,
        (e) => e.type === 'accepted' && e.id === request.id,
        () => this.dispatch(writer.host.id, { type: 'query', ...request, attachments: [] }),
      );
      return w.host.session;
    } finally {
      w.sending = false;
      this.schedule(w);
    }
  }
  async decide(w: Writer | undefined, id: string, value: unknown) {
    if (!w || !w.ask.has(id)) throw Error('这项请求已处理或过期');
    await this.receipt(
      w,
      (e) => (e.type === 'settled' || e.type === 'cancel') && e.id === id,
      () => this.dispatch(w.host.id, { type: 'answer', id, value }),
    );
  }
  async stop(w: Writer | undefined) {
    if (!w?.active) throw Error('会话已结束');
    const id = crypto.randomUUID();
    await this.receipt(
      w,
      (e) => e.type === 'controlled' && e.id === id,
      () => this.dispatch(w.host.id, { type: 'control', operation: 'cancel', id }),
    );
  }
}
