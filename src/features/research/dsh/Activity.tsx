import { AlertCircle, CirclePause, ListChecks, LoaderCircle, MessageCircle } from 'lucide-react';
import { useState, useEffect } from 'react';
import type { Entry } from '../../../services/dsh';
import { labels } from './Transcript';
import './activity.css';

type Props = {
  state: 'idle' | 'running' | 'stopped' | 'failed' | 'finished';
  phase: string;
  rows: Entry[];
  since: number;
  waiting: boolean;
};

function currentTurn(rows: Entry[], since: number) {
  const returned = new Set<Entry['call']>();
  let active: Entry | undefined;
  let plan: Entry['items'];
  let last = since;
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i];
    if (row.time < since) break;
    if (row.kind !== 'title') last = Math.max(last, row.time);
    if (row.kind === 'user' && !row.answer) break;
    if (row.kind === 'plan') plan ??= row.items;
    if (row.kind === 'result') returned.add(row.call);
    if (row.kind === 'tool' && !returned.has(row.call)) active ??= row;
  }
  const remaining = plan?.filter((item) => item.status !== 'completed').length ?? 0;
  return { active, remaining, last };
}

function duration(ms: number) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return seconds + ' 秒';
  return Math.floor(seconds / 60) + ' 分 ' + (seconds % 60) + ' 秒';
}

function Elapsed({ since, last, waiting }: { since: number; last: number; waiting: boolean }) {
  const [now, tick] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => tick(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  return (
    <span className="dsh-activity-time">
      已用时 {duration(now - since)}
      {!waiting && now - last >= 30000 && (
        <span>
          {' '}
          · {last === since ? '尚未收到进展' : '上次进展在 ' + duration(now - last) + '前'}
        </span>
      )}
    </span>
  );
}

export function Activity({ state, phase, rows, since, waiting }: Props) {
  if (state === 'idle') return null;
  const { active, remaining, last } = currentTurn(rows, since);
  const running = state === 'running';
  if (!running && !remaining) return null;
  const name = active?.name?.replace(/^mcp__anjian__/, '') ?? '';
  const operation = labels[name] ?? (name === 'bash' ? '执行命令' : '调用工具');
  const end = state === 'stopped' ? '本轮已停止' : state === 'failed' ? '本轮出错' : '本轮已结束';
  const status = !running
    ? end + ' · 还有 ' + remaining + ' 项任务未完成'
    : waiting
      ? '等你确认'
      : active
        ? '正在' + operation
        : phase || '正在处理…';
  const Indicator = running
    ? waiting
      ? MessageCircle
      : LoaderCircle
    : state === 'failed'
      ? AlertCircle
      : state === 'stopped'
        ? CirclePause
        : ListChecks;
  return (
    <div className="dsh-activity" data-running={running}>
      <Indicator
        size={15}
        aria-hidden
        className={running && !waiting ? 'dsh-loading' : undefined}
      />
      <span role="status" className="dsh-activity-label" title={status}>
        {status}
      </span>
      {running && since > 0 && <Elapsed key={since} since={since} last={last} waiting={waiting} />}
    </div>
  );
}
