import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowUpRight,
  CalendarClock,
  ChevronDown,
  ChevronRight,
  Clock3,
  ListChecks,
  MessageCircle,
  Pencil,
  Plus,
  Search,
  X,
} from 'lucide-react';
import PageHeader from '../../components/PageHeader';
import Button from '../../components/Button';
import { useAction } from '../../components/useAction';
import type { CaseFile } from '../../domain/types';
import {
  agentTasks,
  type AgentTask,
  type AgentRun,
  type TaskState,
} from '../../platform/agentTasks';
import { errorMessage } from '../../services/errors';
import { useDailyDigest } from './DigestReport';
import DailyDigestPanel from './DailyDigestPanel';
import { useSubsystems } from '../../platform/SubsystemProvider';
import { supports } from '../../platform/subsystems';
import PersonalWechat, { wechatReceipts } from './PersonalWechat';
import { taskModelName, taskProviderName } from './taskModels';
import TaskEditor, { repeatNames } from './TaskEditor';
import { generalChatId } from '../research/caseAssistant';
import './automations.css';
import './task-workspace.css';

const filters = { active: '已开启', paused: '已暂停', ended: '已结束', all: '全部' };
type Pane = { kind: 'daily' | 'new' | 'wechat' } | { kind: 'detail' | 'edit'; id: string };
const runLabels: Record<AgentRun['state'], string> = {
  running: '执行中',
  complete: '已完成',
  length: '已到输出上限',
  waiting: '等待你回复',
  receiving: '待接收答复',
  delivering: '答复已保存，正在投递',
  partial: '答复已保存，投递未完成',
  interrupted: '已中断',
  failed: '执行失败',
};
const when = (seconds: number) =>
  new Date(seconds * 1000).toLocaleString('zh-CN', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
const weekday = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
function timing(t: AgentTask) {
  const c = t.spec.calendar;
  const prefix =
    c.repeat === 'once'
      ? c.date
      : c.repeat === 'weekly'
        ? '每' + weekday[new Date(c.date + 'T12:00:00').getDay()]
        : repeatNames[c.repeat];
  return prefix + ' ' + c.time.slice(0, 5) + (c.zone === 'system' ? '' : ' UTC' + c.zone);
}
export default function ScheduledTasksPage({
  cases,
  openCase,
  openSession,
}: {
  cases: CaseFile[];
  openCase: (id: string) => void;
  openSession: (run: AgentRun) => void;
}) {
  const digest = useDailyDigest();
  const { manifest } = useSubsystems();
  const [items, setItems] = useState<AgentTask[]>([]),
    [runs, setRuns] = useState<AgentRun[]>([]);
  const [filter, setFilter] = useState<keyof typeof filters>('active'),
    [query, setQuery] = useState(''),
    [pane, setPane] = useState<Pane>();
  const [issue, setIssue] = useState(''),
    [loading, setLoading] = useState(true),
    [menu, setMenu] = useState(false);
  const action = useAction(),
    rev = useRef(0),
    menuRoot = useRef<HTMLDivElement>(null),
    newButton = useRef<HTMLDivElement>(null);
  const focused = pane && 'id' in pane ? pane.id : undefined;
  const refresh = useCallback(async () => {
    const seq = ++rev.current;
    try {
      const [tasks, history] = await Promise.all([
        agentTasks.list(),
        focused ? agentTasks.runs(focused) : Promise.resolve([]),
      ]);
      if (seq === rev.current) {
        setItems(tasks);
        setRuns(history);
        setIssue('');
      }
    } catch (e) {
      if (seq === rev.current) {
        setIssue(errorMessage(e));
        setItems([]);
        setRuns([]);
      }
    } finally {
      if (seq === rev.current) setLoading(false);
    }
  }, [focused]);
  useEffect(() => {
    setRuns([]);
    void refresh();
    // A pending task can finish in the assistant without another scheduler tick.
    window.addEventListener('anjian:chat-history-changed', refresh);
    const stop = agentTasks.watch(() =>
      window.dispatchEvent(new Event('anjian:chat-history-changed')),
    );
    window.addEventListener('focus', refresh);
    return () => {
      ++rev.current;
      window.removeEventListener('anjian:chat-history-changed', refresh);
      window.removeEventListener('focus', refresh);
      void stop.then(
        (off) => off(),
        () => {},
      );
    };
  }, [refresh]);
  useEffect(() => {
    if (!menu) return;
    const outside = (e: PointerEvent) => {
      if (!menuRoot.current?.contains(e.target as Node)) setMenu(false);
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenu(false);
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [menu]);
  const close = () => {
    setPane(undefined);
    newButton.current?.querySelector('button')?.focus();
  };
  const open = (p: Pane) => {
    setMenu(false);
    setPane(p);
  };
  const task = items.find((t) => t.id === focused);
  const label = (id: string) =>
    cases.find((c) => c.id === id)?.title ||
    (id === generalChatId ? '独立工作区' : '案件已移出工作区');
  const matches = (state: TaskState, text: string) =>
    (filter === 'all' || state === filter) &&
    text.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase());
  const visible = items.filter((t) =>
    matches(t.state, t.spec.name + ' ' + t.spec.prompt + ' ' + label(t.spec.caseId)),
  );
  const daily = digest.data?.schedule;
  const showDaily =
    !!daily && matches(daily.enabled ? 'active' : 'paused', '每日待办摘要 微信 短信');
  return (
    <section aria-label="自动化任务" className={'task-workspace' + (pane ? ' with-pane' : '')}>
      <div className="task-main">
        <div className="task-list-wrap">
          <PageHeader
            title="自动化任务"
            actions={
              <div className="task-new" ref={menuRoot}>
                {supports(manifest, 'personal-wechat') && (
                  <Button
                    variant="ghost"
                    icon={MessageCircle}
                    onClick={() => open({ kind: 'wechat' })}
                  >
                    微信提醒
                  </Button>
                )}
                <div className="task-split" ref={newButton}>
                  <Button icon={Plus} onClick={() => open({ kind: 'new' })}>
                    新建
                  </Button>
                  <Button
                    aria-label="任务模板"
                    aria-expanded={menu}
                    icon={ChevronDown}
                    onClick={() => setMenu((v) => !v)}
                  />
                </div>
                {menu && (
                  <div className="task-menu">
                    <button onClick={() => open({ kind: 'daily' })}>
                      <ListChecks />
                      每日待办摘要
                    </button>
                  </div>
                )}
              </div>
            }
          />
          <div className="task-filters" role="group" aria-label="任务状态">
            {(Object.keys(filters) as (keyof typeof filters)[]).map((k) => (
              <button key={k} aria-pressed={filter === k} onClick={() => setFilter(k)}>
                {filters[k]}
              </button>
            ))}
          </div>
          <label className="task-search">
            <Search aria-hidden="true" />
            <input
              aria-label="搜索自动化任务"
              type="search"
              placeholder="搜索自动化任务"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
          {(issue || digest.issue) && (
            <p className="error-message" role="alert">
              {issue || digest.issue}{' '}
              <button
                onClick={() => {
                  void refresh();
                  digest.retry();
                }}
              >
                重试
              </button>
            </p>
          )}
          {loading && (
            <p className="field-hint" role="status">
              正在读取任务…
            </p>
          )}
          {showDaily && daily && (
            <button
              className={'task-list-row' + (pane?.kind === 'daily' ? ' selected' : '')}
              onClick={() => open({ kind: 'daily' })}
            >
              <span className="task-icon">
                <ListChecks />
              </span>
              <span>
                <strong>每日待办摘要</strong>
                <small>每天 {daily.time} · 全部案件</small>
              </span>
              <span className="task-row-status">{daily.enabled ? '已开启' : '已暂停'}</span>
              <ChevronRight />
            </button>
          )}
          {visible.map((t) => (
            <button
              key={t.id}
              className={'task-list-row' + (focused === t.id ? ' selected' : '')}
              onClick={() => open({ kind: 'detail', id: t.id })}
            >
              <span className="task-icon">
                <Clock3 />
              </span>
              <span>
                <strong>{t.spec.name}</strong>
                <small>
                  {timing(t)} · {label(t.spec.caseId)}
                </small>
              </span>
              <span className="task-row-status">{filters[t.state]}</span>
              <ChevronRight />
            </button>
          ))}
          {!loading && !issue && !digest.issue && !visible.length && !showDaily && (
            <div className="task-empty">
              <span className="task-empty-icon">
                <CalendarClock />
              </span>
              <p>
                {query.trim()
                  ? '没有找到匹配的任务'
                  : filter === 'all'
                    ? '还没有自动化任务'
                    : '没有' + filters[filter] + '的自动化任务'}
              </p>
              {query.trim() ? (
                <Button onClick={() => setQuery('')}>清除搜索</Button>
              ) : (
                <Button onClick={() => open({ kind: 'new' })}>新建自动化任务</Button>
              )}
            </div>
          )}
        </div>
      </div>
      {pane && (
        <aside
          className="task-pane"
          aria-label={
            pane.kind === 'new'
              ? '新建自动化任务'
              : pane.kind === 'edit'
                ? '编辑自动化任务'
                : pane.kind === 'wechat'
                  ? '微信提醒'
                  : '任务详情'
          }
        >
          <header className="task-pane-head">
            <h2>
              {pane.kind === 'new'
                ? '新建自动化任务'
                : pane.kind === 'edit'
                  ? '编辑自动化任务'
                  : pane.kind === 'daily'
                    ? '每日待办摘要'
                    : pane.kind === 'wechat'
                      ? '微信提醒'
                      : '任务详情'}
            </h2>
            <Button variant="ghost" icon={X} aria-label="关闭任务面板" onClick={close} />
          </header>
          {(pane.kind === 'new' || (pane.kind === 'edit' && task)) && (
            <TaskEditor
              key={pane.kind + (focused ?? '')}
              task={pane.kind === 'edit' ? task : undefined}
              cases={cases}
              close={close}
              saved={async (id) => {
                setQuery('');
                setFilter('all');
                open({ kind: 'detail', id });
                await refresh();
              }}
            />
          )}
          {pane.kind === 'wechat' && (
            <div className="task-fields">
              {daily ? (
                <>
                  <PersonalWechat schedule={daily} />
                  <Button
                    variant="ghost"
                    icon={CalendarClock}
                    onClick={() => open({ kind: 'daily' })}
                  >
                    每日待办时间与启停
                  </Button>
                </>
              ) : (
                <p role="status">{digest.issue || '正在读取提醒设置…'}</p>
              )}
            </div>
          )}
          {pane.kind === 'daily' && (
            <div className="task-fields">
              <DailyDigestPanel
                liveCases={new Set(cases.map((c) => c.id))}
                openCase={openCase}
                digest={digest}
              />
            </div>
          )}
          {pane.kind === 'detail' && task && (
            <div className="task-fields task-info">
              <div className="task-title">
                <h3>{task.spec.name}</h3>
                <Button
                  icon={Pencil}
                  variant="ghost"
                  aria-label="编辑任务"
                  onClick={() => open({ kind: 'edit', id: task.id })}
                />
              </div>
              <p className="task-prompt">{task.spec.prompt}</p>
              <dl>
                <div>
                  <dt>工作区</dt>
                  <dd>{task.spec.workspaceRead ? '在办案件台账' : label(task.spec.caseId)}</dd>
                </div>
                <div>
                  <dt>执行位置</dt>
                  <dd>{task.spec.reuse ? '新建会话并复用' : '每次新建会话'}</dd>
                </div>
                <div>
                  <dt>执行模型</dt>
                  <dd>
                    {taskProviderName(task.spec.provider)} ·{' '}
                    {taskModelName(task.spec.provider, task.spec.model)}
                  </dd>
                </div>
                <div>
                  <dt>执行计划</dt>
                  <dd>{timing(task)}</dd>
                </div>
                <div>
                  <dt>下次执行 · 本机时间</dt>
                  <dd>
                    {task.state === 'active' && task.nextAt
                      ? when(task.nextAt)
                      : filters[task.state]}
                  </dd>
                </div>
              </dl>
              <div className="automation-actions">
                <Button
                  disabled={action.busy || runs.some((r) => r.state === 'running')}
                  onClick={() =>
                    void action.run(async () => {
                      await agentTasks.run(task.id);
                      await refresh();
                    })
                  }
                >
                  立即运行
                </Button>
                {task.state !== 'ended' && (
                  <Button
                    variant="ghost"
                    disabled={action.busy}
                    onClick={() =>
                      void action.run(async () => {
                        await agentTasks.enable(task.id, task.state === 'paused');
                        await refresh();
                      })
                    }
                  >
                    {task.state === 'active' ? '暂停任务' : '恢复任务'}
                  </Button>
                )}
              </div>
              {action.error && (
                <p role="alert" className="error-message">
                  {action.error}
                </p>
              )}
              <h4>运行记录</h4>
              {!runs.length && <p className="field-hint">首次执行后，结果会出现在这里。</p>}
              {runs.map((r) => (
                <div className="task-run" key={r.id}>
                  <div>
                    <strong>{runLabels[r.state]}</strong>
                    <small>{when(r.started)}</small>
                    {r.issue && <p>{errorMessage(r.issue)}</p>}
                    {r.delivery && <p>本人微信 · {wechatReceipts[r.delivery] || r.delivery}</p>}
                  </div>
                  {r.session && (
                    <Button variant="ghost" icon={ArrowUpRight} onClick={() => openSession(r)}>
                      {r.state === 'waiting'
                        ? '继续回答'
                        : r.state === 'receiving'
                          ? '继续接收'
                          : '打开会话'}
                    </Button>
                  )}
                </div>
              ))}
            </div>
          )}
        </aside>
      )}
    </section>
  );
}
