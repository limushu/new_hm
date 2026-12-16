import {
  ArrowUpRight,
  CalendarDays,
  ClipboardList,
  NotebookPen,
  CheckCheck,
  Ban,
} from 'lucide-react';
import type { WorkProposal, WorkReceipt } from '../../domain/types';
import type { SessionTurn } from '../../services/modelChat';
import Button from '../../components/Button';

export const workLabels = { task: '待办', record: '工作记录', event: '日程' } as const;
const workIcons = { task: ClipboardList, record: NotebookPen, event: CalendarDays };
export function readWorkReceipt(
  turn: SessionTurn,
  kind: WorkProposal['kind'],
): WorkReceipt | undefined {
  const raw = turn.receipts?.[`${kind}_receipt`];
  if (!raw) return;
  try {
    const value = JSON.parse(raw);
    if (
      value &&
      typeof value.label === 'string' &&
      (value.id === null || typeof value.id === 'string') &&
      (value.body === null || typeof value.body === 'string') &&
      (value.due === null || typeof value.due === 'string')
    )
      return value;
  } catch {
    /* Older turns have only the status label. */
  }
}

export function WorkLink({
  kind,
  objectId,
  inspect,
}: {
  kind: WorkProposal['kind'];
  objectId?: string | null;
  inspect: (target: { kind: WorkProposal['kind']; id: string }) => void;
}) {
  if (!objectId) return null;
  return (
    <Button variant="ghost" onClick={() => inspect({ kind, id: objectId })}>
      查看{workLabels[kind]} <ArrowUpRight size={14} />
    </Button>
  );
}

type Props = {
  inspect: (target: { kind: WorkProposal['kind']; id: string }) => void;
  proposal: WorkProposal;
  title: string;
  turn: SessionTurn;
  busy: boolean;
  open: () => void;
  reject: () => void;
};
export default function WorkProposalCard({
  proposal,
  title,
  turn,
  busy,
  open,
  reject,
  inspect,
}: Props) {
  const label = workLabels[proposal.kind];
  const receipt = readWorkReceipt(turn, proposal.kind);
  const done = turn.receipts?.[proposal.kind];
  const rejected = receipt?.id === null;
  const Icon = done ? (rejected ? Ban : CheckCheck) : workIcons[proposal.kind];
  const due = receipt ? receipt.due : proposal.due;
  const schedule = receipt ? receipt.schedule : proposal.schedule;
  const change = proposal.change;
  const heading = done || (change ? (change.complete ? '待确认完成' : '待办变更') : label + '草稿');
  return (
    <section aria-label={heading} className="ca-work-proposal">
      <header>
        <Icon size={16} />
        <strong>{heading}</strong>
        <span title={title}>{title}</span>
      </header>
      {change && !rejected && !change.complete && (
        <div className="ca-work-before">
          <small>原待办 · {change.before.due || '未安排日期'}</small>
          <p>{change.before.title}</p>
        </div>
      )}
      {change && !rejected && !change.complete && (
        <small>
          {done ? '保存后' : '拟改为'} · {due || '未安排日期'}
        </small>
      )}
      {!rejected && <p>{receipt?.body ?? proposal.body}</p>}
      {schedule && !rejected && (
        <small>
          {schedule.startDate} {schedule.startTime ?? '全天'}
          {(schedule.endTime || schedule.endDate !== schedule.startDate) && ' – '}
          {schedule.endDate !== schedule.startDate && schedule.endDate} {schedule.endTime}
          {schedule.location && ' · ' + schedule.location}
        </small>
      )}
      {due && (!change || change.complete) && <small>内部计划日期 · {due}</small>}
      {done && receipt?.id && (
        <footer>
          <WorkLink kind={proposal.kind} objectId={receipt.id} inspect={inspect} />
        </footer>
      )}
      {!done && (
        <footer>
          {change && <WorkLink kind="task" inspect={inspect} objectId={change.before.id} />}
          <Button disabled={busy} variant="ghost" onClick={reject}>
            拒绝
          </Button>
          <Button disabled={busy} variant="primary" onClick={open}>
            {change ? '核对变更' : '核对' + label}
          </Button>
        </footer>
      )}
    </section>
  );
}
