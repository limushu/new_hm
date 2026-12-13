import { useEffect, useRef, useState } from 'react';
import {
  scheduledTasks,
  type DailyDigest,
  type ScheduledTaskStatus,
} from '../../platform/scheduledTasks';
import { errorMessage } from '../../services/errors';
import { watchMaintenance } from '../../platform/maintenance';

export function useDailyDigest() {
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
    const stops: (() => void)[] = [];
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
    for (const subscription of [
      scheduledTasks.watch(() => void read()),
      watchMaintenance((health) => {
        if (live)
          setData((prev) =>
            prev
              ? {
                  ...prev,
                  backgroundError:
                    health.dailyDigestError ||
                    health.digestSmsError ||
                    health.digestWechatError ||
                    undefined,
                }
              : prev,
          );
      }),
    ])
      void subscription.then(
        (off) => {
          if (live) stops.push(off);
          else off();
        },
        () => {},
      );
    void read();
    return () => {
      live = false;
      stops.forEach((stop) => stop());
    };
  }, []);
  return { data, update, issue };
}
export function Report({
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
