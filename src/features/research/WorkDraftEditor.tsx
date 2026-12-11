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
  return (
    <div className="ca-draft">
      <strong>{draft.kind === 'record' ? '核对工作记录' : '核对待办'}</strong>
      <small>将保存到「{title}」</small>
      <label>
        {draft.kind === 'record' ? '记录正文' : '待办事项'}
        <textarea
          rows={draft.kind === 'record' ? 4 : 2}
          value={draft.body}
          maxLength={draft.kind === 'task' ? 200 : undefined}
          placeholder={draft.kind === 'task' ? '写下一项可以执行的具体事项' : undefined}
          onChange={(e) => setDraft({ ...draft, body: e.target.value })}
        />
      </label>
      {draft.kind === 'task' && (
        <label>
          截止日期（可选）
          <input
            type="date"
            value={draft.due}
            onChange={(e) => setDraft({ ...draft, due: e.target.value })}
          />
        </label>
      )}
      <div>
        <Button disabled={busy} variant="ghost" onClick={() => close()}>
          取消
        </Button>
        <Button disabled={busy || !draft.body.trim()} variant="primary" onClick={() => save()}>
          确认保存
        </Button>
      </div>
    </div>
  );
}
