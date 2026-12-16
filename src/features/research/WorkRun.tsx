import { useState } from 'react';
import Button from '../../components/Button';
import TaskClients from './TaskClients';
import { errorMessage } from '../../services/errors';
import {
  active,
  executing,
  pending,
  waiting,
  type Change,
  type BoardRoute,
  type Phase,
  type Run,
} from '../../services/workBoard';

const labels: Record<Phase, string> = {
  queued: '排队中',
  held: '待放行',
  running: '运行中',
  stopping: '正在停止',
  waiting: '等你确认',
  receiving: '待接收',
  complete: '已完成',
  truncated: '答复截断',
  failed: '未完成',
  stopped: '已停止',
  interrupted: '结果待核实',
};
const timestamp = (t: number) =>
  new Date(t).toLocaleString('zh-CN', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

type Props = {
  run: Run;
  route: BoardRoute;
  summaries: Record<string, string>;
  open?: (id: string) => void;
  change: (c: Change) => Promise<boolean>;
  copy: () => void;
  readAside?: () => void;
  current: boolean;
};
export default function WorkRun({
  run,
  route,
  summaries,
  open,
  change,
  copy,
  current,
  readAside,
}: Props) {
  const [notes, setNotes] = useState<Record<number, string>>({});
  const [confirm, ask] = useState(false);
  const { items, plan } = run;
  const done = items.filter((i) => i.phase === 'complete').length;
  const live = items.filter(executing).length;
  const blocked = (i: number) => plan.steps[i].after.filter((n) => items[n].phase !== 'complete');
  const ready = items.some((v, i) => v.phase === 'queued' && !blocked(i).length);
  const paused = run.paused || (!live && ready);
  return (
    <article className="wb-run" aria-label={'任务 ' + plan.name}>
      <div className="wb-row">
        <h3>{plan.name}</h3>
        <small>
          {timestamp(run.started)} · {run.model}
        </small>
        {current && <TaskClients route={route} run={run} />}
        {run.aside ? (
          <small>{run.aside.include ? '已附主问题文字' : '未附主问题'} · 无工具</small>
        ) : (
          <Button onClick={copy}>复用安排</Button>
        )}
      </div>
      <div className="wb-row">
        <span>
          完成 {done} / {items.length}
        </span>
        <progress value={done} max={items.length} aria-label="已完成的步骤" />
        {live > 0 && <span>{live} 项在办</span>}
        {items.some(active) && current && (
          <>
            {items.some(pending) && (
              <Button onClick={() => void change({ type: paused ? 'resume' : 'pause' })}>
                {paused ? '继续调度' : '暂停后续'}
              </Button>
            )}
            {!confirm && <Button onClick={() => ask(true)}>停止全部</Button>}
          </>
        )}
      </div>
      {!current && <p>原模型连接已变更。当前只能核对记录。</p>}
      {confirm && (
        <div className="wb-row">
          <p>停止本次任务及后续步骤。已发出的请求可能仍在服务端运行，原会话和回执会保留。</p>
          <Button onClick={() => ask(false)}>返回</Button>
          <Button
            variant="danger"
            onClick={() =>
              void change({ type: 'stopAll' }).then((ok) => {
                if (ok) ask(false);
              })
            }
          >
            确认停止全部
          </Button>
        </div>
      )}
      <details>
        <summary>成员与职责 · {plan.members.length}</summary>
        {plan.members.map((m, i) => {
          const assigned = items.filter((_, k) => plan.steps[k].member === i);
          return (
            <p key={i}>
              <b>{m.name}</b> ·{' '}
              {assigned.some(executing)
                ? '在办'
                : assigned.some(waiting)
                  ? '等你处理'
                  : assigned.some(pending)
                    ? '待办'
                    : assigned.length
                      ? '已结束'
                      : '空闲'}
              <br />
              {m.role}
            </p>
          );
        })}
      </details>
      <ol>
        {items.map((v, i) => {
          const s = plan.steps[i];
          const waits = blocked(i);
          const stopped = waits.some((k) => !active(items[k]));
          const state =
            v.phase !== 'queued'
              ? labels[v.phase]
              : stopped
                ? '前序未完成'
                : waits.length
                  ? '等前序结果'
                  : run.paused
                    ? '已暂停'
                    : labels[v.phase];
          const note = notes[i] ?? '';
          return (
            <li key={v.request} aria-label={'步骤 ' + (i + 1)} data-phase={v.phase}>
              <div className="wb-row">
                <strong>
                  第 {i + 1} 步 · {plan.members[s.member].name}
                </strong>
                <span className="wb-phase">{state}</span>
              </div>
              <div className="wb-body">{s.task}</div>
              {!!s.after.length && (
                <small>接收第 {s.after.map((a) => a + 1).join('、')} 步的答复</small>
              )}
              {v.notes.map((body, n) => (
                <p className="wb-body" key={n}>
                  留言 {n + 1}　{body}
                </p>
              ))}
              {v.error && <p className="error-message">{errorMessage(v.error)}</p>}
              {v.phase === 'interrupted' && (
                <p>没有可核对的回执。为避免重复提交，此步不会自动重发。</p>
              )}
              {waiting(v) && <p>请打开分支处理原请求，完成后回到主会话继续调度。</p>}
              {summaries[v.request] && (
                <p className="wb-body wb-result">
                  {summaries[v.request]}
                  {Array.from(summaries[v.request]).length === 420 ? '…' : ''}
                </p>
              )}
              {!run.aside && current && pending(v) && (
                <details>
                  <summary>改派或留言</summary>
                  <label>
                    改派给
                    <select
                      value={s.member}
                      onChange={(e) =>
                        void change({ type: 'assign', index: i, member: Number(e.target.value) })
                      }
                    >
                      {plan.members.map((m, k) => (
                        <option key={k} value={k}>
                          {m.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    给本步的留言
                    <textarea
                      rows={2}
                      maxLength={800}
                      value={note}
                      onChange={(e) => setNotes({ ...notes, [i]: e.target.value })}
                    />
                  </label>
                  <Button
                    disabled={!note.trim()}
                    onClick={() =>
                      void change({ type: 'message', index: i, body: note }).then((ok) => {
                        if (ok) setNotes((n) => ({ ...n, [i]: '' }));
                      })
                    }
                  >
                    加入本步
                  </Button>
                </details>
              )}
              <div className="wb-row">
                {readAside && <Button onClick={readAside}>查看单独答复</Button>}
                {v.session && !executing(v) && (
                  <Button disabled={!open} onClick={() => open?.(v.session!)}>
                    {waiting(v) ? '处理原请求' : '打开分支'}
                  </Button>
                )}
                {!run.aside && current && pending(v) && (
                  <Button
                    onClick={() =>
                      void change({ type: v.phase === 'held' ? 'release' : 'hold', index: i })
                    }
                  >
                    {v.phase === 'held' ? '放行' : '暂缓'}
                  </Button>
                )}
                {current && active(v) && v.phase !== 'stopping' && (
                  <Button variant="ghost" onClick={() => void change({ type: 'stop', index: i })}>
                    {waiting(v) ? '退出本次调度' : '停止此步'}
                  </Button>
                )}
              </div>
            </li>
          );
        })}
      </ol>
    </article>
  );
}
