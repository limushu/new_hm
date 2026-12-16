import { useState } from 'react';
import { Check, ChevronDown, ListOrdered, Pause, Pencil, Play, Target, X } from 'lucide-react';
import type { InboxMessage, GoalPhase } from '../../services/modelChat';
import type { ControlState } from './useSessionControls';
import './session-dock.css';

type Props = {
  control: ControlState;
  restore?: (text: string) => void;
  resume?: () => void;
};
export default function SessionDock({ control, restore, resume }: Props) {
  const { panel, change, updating, running, eligible, toggleQueue } = control;
  const [expanded, setExpanded] = useState(false);
  const [edit, setEdit] = useState<{ row?: InboxMessage; revision: string; text: string }>();
  const goal = panel?.goal;
  const messages = panel?.messages ?? [];
  const queued = messages.filter((m) => m.mode === 'queue');
  const steering = messages.filter((m) => m.mode === 'steer');
  if (!goal && !messages.length) return null;
  const setPhase = async (phase: GoalPhase) => {
    if (!goal) return;
    const updated = await change({ action: 'change', revision: goal.revision, phase });
    if (updated && phase === 'active') resume?.();
  };
  async function apply() {
    if (!edit || !edit.text.trim()) return;
    const { row, revision, text } = edit;
    if (
      await change(
        row
          ? { action: 'edit', revision, id: row.id, text }
          : { action: 'set_goal', text, revision },
      )
    ) {
      setEdit(undefined);
      if (!row && goal?.phase === 'paused') resume?.();
    }
  }
  const form = edit && (
    <div className="ca-control-form">
      <textarea
        autoFocus
        value={edit.text}
        rows={2}
        maxLength={edit.row ? 8000 : 4000}
        aria-label={edit.row ? '编辑排队内容' : '修改会话目标'}
        onChange={(e) => setEdit({ ...edit, text: e.target.value })}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.stopPropagation();
            setEdit(undefined);
          }
        }}
      />
      <button disabled={updating} onClick={() => setEdit(undefined)}>
        取消
      </button>
      <button disabled={updating || !edit.text.trim()} onClick={() => void apply()}>
        {edit.row ? '保存' : '保存目标'}
      </button>
    </div>
  );
  return (
    <div className="ca-session-dock">
      {goal && (
        <section aria-label="会话目标">
          {edit && !edit.row ? (
            form
          ) : (
            <div className="ca-control-line">
              <Target size={15} />
              <button
                className="ca-control-text"
                disabled={updating}
                title={goal.text}
                aria-label={'编辑会话目标 ' + goal.text}
                onClick={() => setEdit({ text: goal.text, revision: goal.revision })}
              >
                <strong>
                  {goal.phase === 'active' ? '目标' : goal.phase === 'paused' ? '已暂停' : '已结束'}
                </strong>
                <span>{goal.text}</span>
              </button>
              {goal.phase !== 'complete' && (
                <button
                  disabled={updating}
                  aria-label={goal.phase === 'active' ? '暂停目标' : '继续目标'}
                  title={goal.phase === 'active' ? '当前请求返回后暂停' : '继续目标'}
                  onClick={() => void setPhase(goal.phase === 'active' ? 'paused' : 'active')}
                >
                  {goal.phase === 'active' ? <Pause size={15} /> : <Play size={15} />}
                </button>
              )}
              <button
                aria-label={goal.phase === 'complete' ? '重新启用目标' : '结束目标'}
                title={goal.phase === 'complete' ? '重新启用目标' : '结束目标'}
                disabled={updating}
                onClick={() => void setPhase(goal.phase === 'complete' ? 'active' : 'complete')}
              >
                {goal.phase === 'complete' ? <Play size={15} /> : <Check size={16} />}
              </button>
            </div>
          )}
        </section>
      )}
      {!!messages.length && (
        <section aria-label="待发送消息">
          <div className="ca-control-line">
            <ListOrdered size={15} />
            <button
              className="ca-control-text"
              aria-expanded={expanded}
              onClick={() => setExpanded(!expanded)}
            >
              <strong>
                {steering.length ? '当前补充 ' + steering.length : ''}
                {steering.length && queued.length ? ' · ' : ''}
                {queued.length ? '排队 ' + queued.length : ''}
              </strong>
              <span>{(steering[0] ?? queued[0])?.text}</span>
              <ChevronDown size={14} />
            </button>
            {queued.length > 0 && (
              <button disabled={!running && !eligible} onClick={toggleQueue}>
                {running ? '暂停队列' : '继续队列'}
              </button>
            )}
          </div>
          {(expanded || messages.some((m) => m.held)) && (
            <div className="ca-queue-list">
              {[...steering, ...queued].map((row) =>
                edit?.row?.id === row.id ? (
                  <div key={row.id}>{form}</div>
                ) : (
                  <div className="ca-control-line" key={row.id}>
                    <small>
                      {row.held ? '待核对' : row.mode === 'steer' ? '下一步' : '下一轮'}
                    </small>
                    <span title={row.text}>{row.text}</span>
                    {row.held ? (
                      <button disabled={updating || !restore} onClick={() => restore?.(row.text)}>
                        复制到草稿
                      </button>
                    ) : (
                      <button
                        disabled={updating}
                        aria-label="编辑消息"
                        onClick={() => setEdit({ row, text: row.text, revision: row.revision })}
                      >
                        <Pencil size={14} />
                      </button>
                    )}
                    <button
                      disabled={updating}
                      aria-label="移除消息"
                      onClick={() =>
                        void change({ action: 'remove', id: row.id, revision: row.revision })
                      }
                    >
                      <X size={15} />
                    </button>
                  </div>
                ),
              )}
              {messages.some((m) => m.held) && (
                <small>原任务已结束、连接已切换或发送状态待核对。这些消息不会自动发送。</small>
              )}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
