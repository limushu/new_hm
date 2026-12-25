import type { EventData, Route, harness } from './dsh';

type Driver = Pick<typeof harness, 'open' | 'close' | 'dispatch'>;
type Host = Awaited<ReturnType<Driver['open']>>;
type Connection = {
  key: string;
  session?: string;
  parking?: Promise<void>;
  host?: Host;
  opening?: Promise<void>;
  notify?: (event: EventData) => void;
  // Only a fresh, unbound topic can be prepared before the chat is mounted.
  standby?: boolean;
  prepared?: boolean;
  requested: boolean;
  ready: boolean;
  idle: boolean;
  view: Map<string, EventData>;
  expires?: ReturnType<typeof setTimeout>;
};

// One instance per mounted account and case. The SDK process, writer, channel
// and grants stay bound to exactly one session throughout their lifetime.
export class AssistantConnections {
  private active?: Connection;
  private parked = new Map<string, Connection>();
  private closing = new Map<string, Promise<void>>();

  constructor(private driver: Driver) {}

  prime(caseId: string, route: Route, scope: string) {
    if (
      !scope ||
      !caseId ||
      !route.connection ||
      !route.model ||
      route.kind ||
      this.active ||
      this.parked.size
    )
      return;
    const link = this.connect(
      caseId,
      route,
      undefined,
      (event) => {
        // The idle host can only announce preparation. Never surface an
        // unsolicited event as a user's answer or retry background failures.
        if (event.type !== 'prepared' || event.view.length) this.discardStandby();
      },
      true,
      scope,
    );
    link.standby = true;
    link.expires = setTimeout(() => {
      if (this.active === link) this.discardStandby();
    }, 90_000);
  }

  discardStandby() {
    if (this.active?.standby) void this.leave();
  }

  private retire(link: Connection) {
    link.notify = undefined;
    clearTimeout(link.expires);
    if (link.session) this.parked.delete(link.session);
    const release = async () => {
      await link.opening;
      if (link.host) await this.driver.close(link.host.id);
    };
    const closed = release();
    const session = link.session;
    if (session) {
      this.closing.set(session, closed);
      void closed.then(() => {
        if (this.closing.get(session) === closed) this.closing.delete(session);
      });
    }
    return closed;
  }

  leave(keep = false, switching = false) {
    const link = this.active;
    this.active = undefined;
    if (link) {
      link.notify = undefined;
      if (keep && link.host && link.ready && link.idle && link.session) {
        link.parking = this.driver
          .dispatch(link.host.id, { type: 'park', id: crypto.randomUUID() })
          .catch(() => {
            if (link.notify) link.notify({ type: 'fatal', text: 'dsh_session_closed' });
            else if (link.session && this.parked.get(link.session) === link) void this.retire(link);
          });
        this.parked.set(link.session, link);
        link.expires = setTimeout(() => void this.retire(link), 90_000);
      } else void this.retire(link);
    }
    if (!switching) {
      for (const other of this.parked.values()) void this.retire(other);
    }
    return Promise.all(this.closing.values());
  }

  private activate(link: Connection) {
    if (!link.requested || !link.host || !link.prepared) return;
    link.prepared = false;
    void this.driver
      .dispatch(link.host.id, { type: 'activate', id: crypto.randomUUID() })
      .catch((e) => link.notify?.({ type: 'fatal', text: String(e) }));
  }

  private receive(link: Connection, event: EventData) {
    if (!link.notify) {
      // Never replay a late question, action, or error into the visible thread.
      if (
        link.session &&
        this.parked.get(link.session) === link &&
        !(event.type === 'status' && event.status === 'idle') &&
        event.type !== 'skill-catalog' &&
        event.type !== 'usage'
      )
        void this.retire(link);
      if (event.type === 'usage') link.view.set(event.type, event);
      return;
    }
    if (event.type === 'prepared') {
      link.prepared = true;
      for (const row of event.view) {
        if (row.type !== 'inbox')
          link.view.set(
            row.type === 'entry'
              ? 'file:' + row.seq
              : row.type === 'page-status'
                ? 'page:' + row.cardId
                : row.type,
            row,
          );
      }
      this.activate(link);
    }
    if (event.type === 'phase' && !link.requested) return;
    if (event.type === 'ready') link.ready = true;
    if (event.type === 'status') link.idle = event.status === 'idle';
    if (event.type === 'page-status') link.view.set('page:' + event.cardId, event);
    if (['usage', 'permission', 'plan-mode', 'goal'].includes(event.type))
      link.view.set(event.type, event);
    link.notify(event);
  }

  connect(
    caseId: string,
    route: Route,
    session: string | undefined,
    notify: (event: EventData) => void,
    prepare: boolean,
    scope?: string,
  ) {
    const key = JSON.stringify([
      scope,
      caseId,
      route.provider,
      route.connection,
      route.model,
      route.reasoningEffort,
      route.windowTokens,
    ]);
    if (
      this.active &&
      (this.active.key !== key ||
        (session && (this.active.standby || this.active.session !== session)))
    )
      void this.leave();
    if (this.active) {
      if (this.active.standby) {
        clearTimeout(this.active.expires);
        this.active.standby = false;
        this.active.notify = notify;
      }
      if (!prepare) {
        this.active.requested = true;
        this.activate(this.active);
      }
      return this.active;
    }
    const existing = session && this.parked.get(session);
    if (existing && existing.key !== key) void this.retire(existing);
    if (existing && existing.key === key) {
      this.parked.delete(session);
      clearTimeout(existing.expires);
      this.active = existing;
      existing.notify = notify;
      notify({ type: 'prepared', view: [...existing.view.values()] });
      void existing.parking?.then(() => {
        if (existing.notify === notify) notify({ type: 'ready' });
      });
      return existing;
    }
    // At most the current and one previous idle SDK process. Moving back
    // swaps those two without releasing either writer or resuming a goal.
    for (const old of [...this.parked.values()].slice(0, -1)) void this.retire(old);
    const link: Connection = {
      key,
      session,
      notify,
      ready: false,
      idle: false,
      requested: !prepare,
      view: new Map(),
    };
    this.active = link;
    link.opening = Promise.resolve(session ? this.closing.get(session) : undefined)
      .then(async () => {
        if (!link.notify) return;
        const early: EventData[] = [];
        link.host = await this.driver.open(
          caseId,
          route,
          session,
          (event) => {
            if (link.host) this.receive(link, event);
            else early.push(event);
          },
          prepare,
        );
        link.session = link.host.session;
        for (const event of early) this.receive(link, event);
      })
      .catch((e) => link.notify?.({ type: 'fatal', text: String(e) }));
    return link;
  }

  get current() {
    return this.active?.standby ? undefined : this.active?.host;
  }

  get warming() {
    return !!this.active && !this.active.requested;
  }
}
