import { useEffect, useRef, useState } from 'react';
import { CalendarClock } from 'lucide-react';
import {
  scheduledTasks,
  type DailyDigest,
  type ScheduledTaskStatus,
} from '../../platform/scheduledTasks';
import { errorMessage } from '../../services/errors';
import { useAction } from '../../components/useAction';

function useDailyDigest() {
  const [data, setData] = useState<ScheduledTaskStatus>();
  const [issue, setIssue] = useState('');
  const serial = useRef(0);
  const update = (next: ScheduledTaskStatus) => {
    serial.current++;
    setData(next);
    setIssue('');
  };
  useEffect(() => {
    let live = true;
    let stop: (() => void) | undefined;
    const read = async () => {
      const id = ++serial.current;
      try {
        const next = await scheduledTasks.status();
        if (live && serial.current === id) {
          setData(next);
          setIssue('');
        }
      } catch (e) {
        if (live && serial.current === id) setIssue(errorMessage(e));
      }
    };
    void scheduledTasks
      .watch(() => void read())
      .then(
        (off) => {
          if (live) stop = off;
          else off();
        },
        () => {},
      );
    void read();
    return () => {
      live = false;
      stop?.();
    };
  }, []);
  return { data, update, issue };
}
function Report({
  report,
  openCase,
  liveCases,
}: {
  report: DailyDigest;
  openCase?: (id: string) => void;
  liveCases?: Set<string>;
}) {
  const total = report.overdue + report.today + report.upcoming + report.undated;
  return (
    <details className="daily-report">
      <summary>
        {report.day} · {total ? total + ' 项未完成' : '待办已清空'}
      </summary>
      <p>
        逾期 {report.overdue} · 今日到期 {report.today} · 以后到期 {report.upcoming} · 待定日期{' '}
        {report.undated}
      </p>
      {total > 0 && (
        <ul>
          {report.items.map((item, i) => (
            <li key={i}>
              <span>{item.title}</span>
              <small>
                {openCase && liveCases?.has(item.caseId) ? (
                  <button
                    type="button"
                    className="inline-link"
                    onClick={() => openCase(item.caseId)}
                  >
                    {item.caseTitle}
                  </button>
                ) : (
                  item.caseTitle
                )}{' '}
                · {item.dueDate || '未定日期'}
              </small>
            </li>
          ))}
        </ul>
      )}
      <small>
        {report.generatedAt} 生成{total > report.items.length ? ' · 此处列出最早的 30 项' : ''}
      </small>
    </details>
  );
}
export function DigestInbox({
  openCase,
  liveCases,
}: {
  openCase: (id: string) => void;
  liveCases: Set<string>;
}) {
  const { data, issue } = useDailyDigest();
  return data?.runs.length ? (
    <section aria-label="每日待办摘要">
      <h3 className="minor-heading">每日待办摘要</h3>
      <Report report={data.runs[0]} openCase={openCase} liveCases={liveCases} />
    </section>
  ) : issue ? (
    <p role="alert">{issue}</p>
  ) : null;
}
export default function DailyDigestSettings({ backgroundError }: { backgroundError?: string }) {
  const { data, update, issue } = useDailyDigest();
  const [draft, setDraft] = useState<ScheduledTaskStatus['schedule']>();
  const action = useAction();
  const [confirmation, setConfirmation] = useState('');
  const form = draft ?? data?.schedule;
  return (
    <section className="settings-section daily-automation" aria-label="定时任务">
      <h2>定时任务</h2>
      <div className="daily-heading">
        <CalendarClock size={19} />
        <h3>每日待办摘要</h3>
      </div>
      <p className="field-hint">
        按本机时间汇总未完成的案件待办，结果可在首页铃铛查看。案笺打开或留在托盘时执行，错过时间后会在当天再次打开时补做。
      </p>
      {form && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void action.run(async () => {
              update(await scheduledTasks.configure(form.enabled, form.time));
              setDraft(undefined);
              setConfirmation(
                form.enabled
                  ? '已保存，每天 ' + form.time + ' 生成摘要。'
                  : '已保存，每日任务已暂停。',
              );
            });
          }}
        >
          <label className="daily-toggle">
            <input
              type="checkbox"
              checked={form.enabled}
              onChange={(e) => setDraft({ ...form, enabled: e.target.checked })}
            />
            每天运行
          </label>
          <label className="daily-time">
            本机时间
            <input
              type="time"
              required
              value={form.time}
              onChange={(e) => setDraft({ ...form, time: e.target.value })}
            />
          </label>
          <button type="submit" disabled={action.busy || !draft}>
            保存定时任务
          </button>
          <button
            type="button"
            disabled={action.busy}
            onClick={() => void action.run(async () => update(await scheduledTasks.run()))}
          >
            立即生成
          </button>
        </form>
      )}
      {confirmation && !draft && <p role="status">{confirmation}</p>}
      {!data && !issue && <p role="status">正在读取任务…</p>}
      {(issue || action.error || backgroundError) && (
        <p className="error-message" role="alert">
          {action.error || issue || backgroundError}
        </p>
      )}
      {!!data?.runs.length && (
        <div className="daily-results">
          <h3>执行记录</h3>
          {data.runs.map((r) => (
            <Report key={r.day} report={r} />
          ))}
        </div>
      )}
    </section>
  );
}
