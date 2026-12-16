import { ArrowUpRight, ClipboardList, NotebookPen, CheckCheck, Ban } from 'lucide-react';
import type { WorkProposal, WorkReceipt } from '../../domain/types';
import type { SessionTurn } from '../../services/modelChat';
import Button from '../../components/Button';

export function readWorkReceipt(
  turn: SessionTurn,
  kind: WorkProposal['kind'],
): WorkReceipt | undefined {
  const raw = turn.receipts?.[kind === 'task' ? 'task_receipt' : 'record_receipt'];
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
      {kind === 'task' ? '查看待办' : '查看工作记录'} <ArrowUpRight size={14} />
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
  const task = proposal.kind === 'task';
  const receipt = readWorkReceipt(turn, proposal.kind);
  const done = turn.receipts?.[proposal.kind];
  const rejected = receipt?.id === null;
  const Icon = done ? (rejected ? Ban : CheckCheck) : task ? ClipboardList : NotebookPen;
  const due = receipt ? receipt.due : proposal.due;
  const heading = done || (task ? '待办草稿' : '工作记录草稿');
  return (
    <section aria-label={heading} className="ca-work-proposal">
      <header>
        <Icon size={16} />
        <strong>{heading}</strong>
        <span title={title}>{title}</span>
      </header>
      {!rejected && <p>{receipt?.body ?? proposal.body}</p>}
      {due && <small>内部计划日期 · {due}</small>}
      {done && receipt?.id && (
        <footer>
          <WorkLink kind={proposal.kind} objectId={receipt.id} inspect={inspect} />
        </footer>
      )}
      {!done && (
        <footer>
          <Button disabled={busy} variant="ghost" onClick={reject}>
            拒绝
          </Button>
          <Button disabled={busy} variant="primary" onClick={open}>
            {task ? '核对待办' : '核对工作记录'}
          </Button>
        </footer>
      )}
    </section>
  );
}
