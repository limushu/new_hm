import { useEffect, useRef, useState } from 'react';
import { GitFork, Plus, RefreshCw, ListChecks } from 'lucide-react';
import Dialog from '../../components/Dialog';
import Button from '../../components/Button';
import { errorMessage } from '../../services/errors';
import {
  active,
  executing,
  waiting,
  workBoard,
  type Action,
  type Board,
  type BoardRoute,
  type Plan,
  type Run,
  type Version,
} from '../../services/workBoard';
import { storedTurn, type AssistantTurn } from './caseAssistant';
import { blank, example, validatePlan, WorkPlanner } from './WorkPlanner';
import WorkRun from './WorkRun';
import { AsideQuestion, AsideAnswer, type AsideDraft, canReadAside } from './AsideQuestion';
import './work-board.css';

export type BoardTarget = true | string | { request: string; plan: Plan };
type Props = {
  route: BoardRoute;
  turns: AssistantTurn[];
  show: BoardTarget | undefined;
  toggle: (value?: BoardTarget) => void;
  open?: (id: string) => void;
  visible: boolean;
  provider: string;
  aside?: AsideDraft;
  closeAside?: (sent?: string) => void;
  quoteAside?: (value: string) => void;
};
const tabs = { runs: '任务记录', edit: '安排工作', saved: '团队与流程' };
type Tab = keyof typeof tabs;
type Editor = { plan: Plan; base?: Version };
export default function WorkBoard({
  route,
  turns,
  show,
  toggle,
  open,
  visible,
  provider,
  aside,
  closeAside,
  quoteAside,
}: Props) {
  const [reading, read] = useState<Run>();
  const [panel, display] = useState<Board>();
  const [tab, setTab] = useState<Tab>('runs');
  const [draft, edit] = useState<Editor>(() => ({ plan: blank() }));
  const [unsaved, dirty] = useState(false);
  const [replace, confirmReplace] = useState<Editor>();
  const [remove, confirmRemove] = useState<Version>();
  const [checkpoint, choose] = useState('');
  const [review, inspect] = useState<{ detail: NonNullable<Board['preview']>; model: string }>();
  const [busy, lock] = useState(false);
  const [err, fail] = useState('');
  const [message, tell] = useState('');
  const [older, page] = useState<number>();
  const sequence = useRef(0);
  const activeCall = useRef(false);
  const first = useRef(true);
  const anchor = useRef<HTMLDivElement>(null);
  const choices = turns
    .flatMap((t, i) =>
      storedTurn(t) && t.state === 'complete' && t.requestId
        ? [{ id: t.requestId, label: '第 ' + (i + 1) + ' 轮 · ' + t.question.slice(0, 60) }]
        : [],
    )
    .reverse();
  const point = checkpoint || choices[0]?.id || '';
  const plan = draft.plan;
  const rows = panel?.runs ?? [];
  const recent =
    !older &&
    rows[0]?.aside &&
    rows[0].provider === route.provider &&
    rows[0].connection === route.connection
      ? rows[0]
      : undefined;
  const jobs = rows.flatMap((r) => r.items);
  const inFlight = jobs.some(executing);
  const count = jobs.filter(active).length;
  const pending = jobs.filter(waiting).length;
  const hasReady = rows.some((r) =>
    r.items.some(
      (v, i) =>
        v.phase === 'queued' &&
        !r.paused &&
        r.plan.steps[i].after.every((p) => r.items[p].phase === 'complete'),
    ),
  );

  function top() {
    requestAnimationFrame(() => anchor.current?.closest('.dialog-body')?.scrollTo(0, 0));
  }
  function change(t: Tab) {
    setTab(t);
    inspect(undefined);
    confirmReplace(undefined);
    confirmRemove(undefined);
    tell('');
    fail('');
    top();
  }
  function load(value: Editor, force = false) {
    if (unsaved && !force) {
      confirmReplace(value);
      return;
    }
    edit(value);
    dirty(false);
    change('edit');
  }
  async function request(action: Action, silent = false) {
    if (activeCall.current) return;
    const id = ++sequence.current;
    if (!silent) {
      activeCall.current = true;
      lock(true);
      fail('');
      tell('');
    }
    try {
      const data = await workBoard(route, action);
      if (sequence.current !== id) return;
      if (!data || !Array.isArray(data.runs)) throw Error('本机任务服务不可用。');
      display(data);
      if (first.current && !data.runs.length && !data.origin) setTab('edit');
      first.current = false;
      return data;
    } catch (e) {
      if (sequence.current === id && !silent) fail(errorMessage(e));
    } finally {
      if (!silent) {
        activeCall.current = false;
        lock(false);
      }
    }
  }
  useEffect(() => {
    void request({ type: 'status' }, true);
    return () => {
      sequence.current++;
    };
  }, []);
  useEffect(() => {
    if (!show) {
      inspect(undefined);
      confirmReplace(undefined);
      return;
    }
    if (typeof show === 'object') {
      choose(show.request);
      load({ plan: show.plan });
    } else if (typeof show === 'string') {
      choose(show);
      change('edit');
    }
    page(undefined);
    void request({ type: 'status' });
  }, [show]);
  useEffect(() => {
    if (
      !visible ||
      busy ||
      (older && !show) ||
      (!inFlight && !hasReady && !pending && !(count && show))
    )
      return;
    const timer = window.setTimeout(
      () => void request({ type: 'status', before: older }, true),
      inFlight || hasReady || show ? 1300 : 4700,
    );
    return () => window.clearTimeout(timer);
  }, [busy, visible, panel, older, inFlight, hasReady, pending, show, count]);
  async function save(copy: boolean) {
    const why = validatePlan(plan, false);
    if (why) {
      fail(why);
      return;
    }
    const data = await request({ type: 'save', plan, base: copy ? undefined : draft.base });
    if (data) {
      const saved = data.saved.find((v) =>
        copy || !draft.base
          ? !panel?.saved.some((old) => old.base.id === v.base.id)
          : draft.base.id === v.base.id,
      );
      edit({ plan, base: saved?.base });
      dirty(false);
      tell('已保存在本机，可在本案其他会话中复用。');
    }
  }
  async function preview() {
    const why = validatePlan(plan, true);
    if (why) {
      fail(why);
      return;
    }
    const data = await request({ type: 'preview', request: point });
    if (data?.preview && data.model) {
      inspect({ detail: data.preview, model: data.model });
      top();
    }
  }
  async function launch() {
    if (!review) return;
    const data = await request({
      type: 'start',
      plan,
      selection: review.detail.selection,
      model: review.model,
    });
    if (data) {
      change('runs');
      dirty(false);
      page(undefined);
    }
  }
  function flip(before?: number) {
    void request({ type: 'status', before }).then((data) => {
      if (data) {
        page(before);
        top();
      }
    });
  }
  const choicesBar = (
    <div className="wb-row">
      <Button icon={Plus} onClick={() => load({ plan: blank() })}>
        新建
      </Button>
      <Button icon={GitFork} onClick={() => load({ plan: example() })}>
        并行核对示例
      </Button>
    </div>
  );
  return (
    <>
      {!!panel && (!!panel.origin || !!rows.length) && (
        <div className="wb-pulse">
          {panel.origin && (
            <button type="button" disabled={!open} onClick={() => open?.(panel.origin!)}>
              返回主会话
            </button>
          )}
          {recent && canReadAside(recent) && (
            <button type="button" onClick={() => read(recent)}>
              查看单独答复
            </button>
          )}
          {!!rows.length && (
            <button
              type="button"
              onClick={() => {
                change('runs');
                toggle(true);
              }}
            >
              <ListChecks size={15} />
              {recent && active(recent.items[0]) && !recent.paused
                ? '单独提问中 · 任务记录'
                : pending
                  ? pending + ' 项等你处理'
                  : count
                    ? count + ' 项待办'
                    : '任务记录 · ' +
                      rows[0].items.filter((v) => v.phase === 'complete').length +
                      '/' +
                      rows[0].items.length}
            </button>
          )}
        </div>
      )}
      {show && (
        <Dialog
          title="任务与分支"
          className="wb-dialog"
          headerActions={
            <button
              type="button"
              className="icon-button"
              aria-label="刷新任务"
              disabled={busy}
              onClick={() => flip(older)}
            >
              <RefreshCw size={16} />
            </button>
          }
          showFooter={false}
          onClose={() => {
            if (!busy) toggle();
          }}
        >
          <div className="wb" ref={anchor}>
            <div className="wb-tabs">
              {(Object.keys(tabs) as Tab[]).map((key) => (
                <button
                  type="button"
                  key={key}
                  disabled={busy}
                  aria-pressed={key === tab}
                  onClick={() => change(key)}
                >
                  {tabs[key]}
                </button>
              ))}
            </div>
            {!panel && !err && <p>正在读取本机记录…</p>}
            {panel && (
              <fieldset disabled={busy}>
                {panel.origin && (
                  <div>
                    <Button disabled={!open} onClick={() => open?.(panel.origin!)}>
                      返回主会话
                    </Button>
                  </div>
                )}
                {!open && <p>请先完成主会话的发送或编辑，再打开其他分支。</p>}
                {tab === 'runs' && (
                  <>
                    {choicesBar}
                    {!rows.length && (
                      <p>还没有任务。可以选一轮已完成的问答，交给一个或多个成员继续办理。</p>
                    )}
                    {rows.map((run) => (
                      <WorkRun
                        key={run.base.id}
                        run={run}
                        route={route}
                        summaries={panel.summaries}
                        readAside={
                          run.connection === route.connection &&
                          run.provider === route.provider &&
                          canReadAside(run)
                            ? () => read(run)
                            : undefined
                        }
                        open={open}
                        copy={() => load({ plan: run.plan })}
                        current={
                          run.provider === route.provider && run.connection === route.connection
                        }
                        change={async (change) => {
                          const ok = !!(await request({ type: 'update', base: run.base, change }));
                          if (ok) page(undefined);
                          return ok;
                        }}
                      />
                    ))}
                    <div className="wb-row">
                      {older && <Button onClick={() => flip()}>最近记录</Button>}
                      {panel.more && (
                        <Button onClick={() => flip(rows[rows.length - 1].started)}>
                          更早记录
                        </Button>
                      )}
                    </div>
                  </>
                )}
                {tab === 'saved' && (
                  <>
                    {choicesBar}
                    <p>
                      团队与流程只在本机当前案件内复用。独立对话的安排单独保存。移除安排后，已启动的任务仍按原安排运行。
                    </p>
                    {!panel.saved.length && <p>还没有保存的团队或流程。</p>}
                    {panel.saved.map((v) => (
                      <section className="wb-stage" key={v.base.id}>
                        <strong>{v.plan.name}</strong>
                        <p>
                          {v.plan.members.map((m) => m.name).join('、')} ·{' '}
                          {v.plan.steps.length ? v.plan.steps.length + ' 步' : '仅团队'}
                        </p>
                        <div className="wb-row">
                          <Button onClick={() => load(v)}>使用或编辑</Button>
                          <Button
                            onClick={() => load({ plan: { ...blank(), members: v.plan.members } })}
                          >
                            仅用成员
                          </Button>
                          <Button variant="ghost" onClick={() => confirmRemove(v.base)}>
                            移除
                          </Button>
                        </div>
                        {remove?.id === v.base.id && (
                          <div className="wb-row">
                            <Button onClick={() => confirmRemove(undefined)}>保留</Button>
                            <Button
                              variant="danger"
                              onClick={() =>
                                void request({ type: 'remove', base: remove }).then((data) => {
                                  if (data) {
                                    confirmRemove(undefined);
                                    if (draft.base?.id === remove.id) edit({ plan });
                                  }
                                })
                              }
                            >
                              确认移除
                            </Button>
                          </div>
                        )}
                      </section>
                    ))}
                  </>
                )}
                {tab === 'edit' && !review && (
                  <>
                    {choicesBar}
                    {choices.length > 0 && (
                      <label>
                        从哪一轮继续
                        <select value={point} onChange={(e) => choose(e.target.value)}>
                          {choices.map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.label}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}
                    <WorkPlanner
                      plan={plan}
                      set={(p) => {
                        edit({ ...draft, plan: p });
                        dirty(true);
                        fail('');
                        tell('');
                      }}
                    />
                    {!panel.supported ? (
                      <p>当前连接不支持独立后台任务。可先保存安排，改用支持后台处理的消息连接。</p>
                    ) : (
                      !point && <p>本会话还没有完整答复。可以先保存安排。</p>
                    )}
                    <div className="wb-row">
                      <Button onClick={() => void save(false)}>
                        {draft.base ? '更新安排' : plan.steps.length ? '保存流程' : '保存团队'}
                      </Button>
                      {draft.base && <Button onClick={() => void save(true)}>另存</Button>}
                      <Button
                        variant="primary"
                        disabled={!panel.supported || !point || !plan.steps.length}
                        onClick={() => void preview()}
                      >
                        核对发送范围
                      </Button>
                    </div>
                  </>
                )}
                {tab === 'edit' && review && (
                  <>
                    <h3>{plan.name}</h3>
                    <div className="wb-body">
                      将交给 {provider} · {review.model}，共 {plan.steps.length} 步。
                    </div>
                    {plan.steps.map((s, i) => (
                      <section className="wb-stage" key={i}>
                        <strong>
                          {i + 1} · {plan.members[s.member].name}
                          {s.hold ? ' · 待放行' : ''}
                        </strong>
                        <p>{plan.members[s.member].role}</p>
                        <div className="wb-body">{s.task}</div>
                        {!!s.after.length && (
                          <p>另取第 {s.after.map((p) => p + 1).join('、')} 步的完整答复。</p>
                        )}
                      </section>
                    ))}
                    <strong>每步提供以下 {review.detail.count} 轮问答</strong>
                    <p>
                      不包含更早的 {review.detail.earlier}{' '}
                      轮和选定轮次以后的内容。不会继承附件、目录和临时授权。现有工作设置仍然生效。
                    </p>
                    <pre className="wb-body">{review.detail.body}</pre>
                    <p>
                      关闭面板后仍会在应用内办理。工具申请在分支中单独确认。重启后请先核对原请求，再继续调度。
                    </p>
                    <div className="wb-row">
                      <Button onClick={() => inspect(undefined)}>返回修改</Button>
                      <Button variant="primary" onClick={() => void launch()}>
                        确认启动 {plan.steps.length} 步
                      </Button>
                    </div>
                  </>
                )}
                {replace && (
                  <div className="wb-row wb-confirm">
                    <p>当前安排有未保存的修改。</p>
                    <Button onClick={() => confirmReplace(undefined)}>保留修改</Button>
                    <Button onClick={() => load(replace, true)}>放弃修改并切换</Button>
                  </div>
                )}
              </fieldset>
            )}
            {err && (
              <p role="alert" className="error-message">
                {err}
              </p>
            )}
            {message && <p role="status">{message}</p>}
          </div>
        </Dialog>
      )}
      {visible && aside && closeAside && (
        <AsideQuestion
          key={aside.request}
          route={route}
          provider={provider}
          draft={aside}
          close={() => closeAside()}
          accepted={(data) => {
            sequence.current++;
            first.current = false;
            display(data);
            page(undefined);
            change('runs');
            closeAside(aside.question);
          }}
        />
      )}
      {visible && reading && (
        <AsideAnswer
          key={reading.base.id}
          route={route}
          provider={provider}
          run={reading}
          close={() => read(undefined)}
          insert={quoteAside}
        />
      )}
    </>
  );
}
