import { AlertCircle, CirclePause, ListChecks, LoaderCircle } from 'lucide-react';
import { useState, useEffect } from 'react';
import type { Entry } from '../../../services/dsh';
import { stepActivity, translateChat, type ChatView } from './conversation';
import {
  formatRunDuration,
  LIVE_RUN_CLOCK_INTERVAL_MS,
} from '@deepseek-ai/dsh-client-ui-chat/src/client/chat/message-chrome.ts';
import { toolName } from './Transcript';
import './activity.css';

type Props = {
  view: ChatView;
  state: 'idle' | 'running' | 'stopped' | 'failed' | 'finished';
  phase: string;
  rows: Entry[];
  since: number;
};

function currentTurn(rows: Entry[], since: number) {
  let start = rows.length;
  let plan: Entry['items'];
  let last = since;
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i];
    if (row.time < since) break;
    if (row.kind !== 'title') last = Math.max(last, row.time);
    if (row.kind === 'user' && !row.answer) break;
    if (row.kind === 'plan') plan ??= row.items;
    start = i;
  }
  const remaining = plan?.filter((item) => item.status !== 'completed').length ?? 0;
  return { start, remaining, last };
}

function duration(ms: number) {
  return formatRunDuration(ms, translateChat)
    .map((p) => p.text)
    .join('');
}

function Elapsed({ since, last }: { since: number; last: number }) {
  const [now, tick] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => tick(Date.now()), LIVE_RUN_CLOCK_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, []);
  return (
    <span className="dsh-activity-time">
      已用时 {duration(now - since)}
      {now - last >= 30000 && (
        <span>
          {' '}
          · {last === since ? '尚未收到进展' : '上次进展在 ' + duration(now - last) + '前'}
        </span>
      )}
    </span>
  );
}

export function Activity({ view, state, phase, rows, since }: Props) {
  if (state === 'idle') return null;
  const { start, remaining, last } = currentTurn(rows, since);
  const running = state === 'running';
  if (!running && !remaining) return null;
  const current = rows.slice(start);
  const active = current
    .slice()
    .reverse()
    .find((item) => {
      const tool = view.tools.get(item);
      return tool && !('kind' in tool);
    });
  const operation = active?.name?.startsWith('mcp__anjian__')
    ? '正在' + toolName(active.name.slice('mcp__anjian__'.length))
    : stepActivity(view, current);
  const end = state === 'stopped' ? '本轮已停止' : state === 'failed' ? '本轮出错' : '本轮已结束';
  const status = !running
    ? end + ' · 还有 ' + remaining + ' 项任务未完成'
    : active
      ? operation
      : phase || operation;
  const Indicator = running
    ? LoaderCircle
    : state === 'failed'
      ? AlertCircle
      : state === 'stopped'
        ? CirclePause
        : ListChecks;
  return (
    <div className="dsh-activity" data-running={running}>
      <Indicator size={15} aria-hidden className={running ? 'dsh-loading' : undefined} />
      <span role="status" className="dsh-activity-label" title={status}>
        {status}
      </span>
      {running && since > 0 && <Elapsed key={since} since={since} last={last} />}
    </div>
  );
}
