import { workLabels } from './WorkProposalCard';
import type { WorkSchedule } from '../../domain/types';
import Button from '../../components/Button';
import type { WorkDraft } from './caseAssistant';
type Edit = WorkDraft & { index: number };
export default function WorkDraftEditor({
  draft,
  setDraft,
  title,
  busy,
  save,
  close,
}: {
  draft: Edit;
  setDraft: (d: Edit) => void;
  title: string;
  busy: boolean;
  save: () => void;
  close: () => void;
}) {
  const change = draft.change;
  const unchanged =
    !!change &&
    !change.complete &&
    draft.body.trim() === change.before.title &&
    draft.due === (change.before.due ?? '');
  const schedule = draft.kind === 'event' ? draft.schedule : undefined;
  const update = (patch: Partial<WorkSchedule>) => {
    if (schedule) setDraft({ ...draft, schedule: { ...schedule, ...patch } });
  };
  const error = schedule && scheduleError(schedule);
  return (
    <div className="ca-draft">
      <strong>
        {change ? (change.complete ? '标记为完成' : '修改原待办') : '核对' + workLabels[draft.kind]}
      </strong>
      <small>将保存到「{title}」</small>
      {change && (
        <div className="ca-work-before">
          <small>原待办 · {change.before.due || '未安排日期'}</small>
          <p>{change.before.title}</p>
          {change.complete && <small>仅更改完成状态，保留日期、关联和备注。</small>}
        </div>
      )}
      {!change?.complete && (
        <label>
          {{ record: '记录正文', task: '待办事项', event: '日程名称' }[draft.kind]}
          <textarea
            rows={draft.kind === 'record' ? 4 : 2}
            value={draft.body}
            maxLength={draft.kind === 'record' ? 20000 : change ? 500 : 200}
            placeholder={draft.kind === 'task' ? '写下一项可以执行的具体事项' : undefined}
            onChange={(e) => setDraft({ ...draft, body: e.target.value })}
          />
        </label>
      )}
      {draft.kind === 'task' && !change?.complete && (
        <label>
          内部计划日期（可选）
          <input
            type="date"
            value={draft.due}
            onChange={(e) => setDraft({ ...draft, due: e.target.value })}
          />
        </label>
      )}
      {schedule && (
        <>
          <div className="ca-schedule-fields">
            <label>
              开始日期
              <input
                type="date"
                value={schedule.startDate}
                onChange={(e) =>
                  update({
                    startDate: e.target.value,
                    ...(schedule.startDate === schedule.endDate ? { endDate: e.target.value } : {}),
                  })
                }
              />
            </label>
            <label>
              结束日期
              <input
                type="date"
                value={schedule.endDate}
                min={schedule.startDate}
                onChange={(e) => update({ endDate: e.target.value })}
              />
            </label>
            <label>
              开始时间
              <input
                type="time"
                value={schedule.startTime ?? ''}
                onChange={(e) => update({ startTime: e.target.value || null })}
              />
            </label>
            <label>
              结束时间
              <input
                type="time"
                value={schedule.endTime ?? ''}
                onChange={(e) => update({ endTime: e.target.value || null })}
              />
            </label>
          </div>
          <label>
            地点（可选）
            <input
              value={schedule.location}
              maxLength={500}
              onChange={(e) => update({ location: e.target.value })}
            />
          </label>
          {error ? (
            <small role="alert">{error}</small>
          ) : (
            <small>时间留空为全天。保存后可在日程详情设置提醒。</small>
          )}
        </>
      )}
      <div>
        <Button disabled={busy} variant="ghost" onClick={() => close()}>
          取消
        </Button>
        <Button
          disabled={
            busy ||
            unchanged ||
            !draft.body.trim() ||
            !!error ||
            (draft.kind === 'event' && !schedule)
          }
          variant="primary"
          onClick={() => save()}
        >
          {change ? (change.complete ? '确认完成' : '确认修改') : '确认保存'}
        </Button>
      </div>
    </div>
  );
}

function scheduleError(s: WorkSchedule) {
  if (!s.startDate || !s.endDate || s.endDate < s.startDate) return '请核对起止日期。';
  if (!!s.startTime !== !!s.endTime) return '请填齐起止时间，或都留空。';
  if (s.startDate === s.endDate && s.startTime && s.endTime && s.endTime <= s.startTime)
    return '结束时间应晚于开始时间。';
}
