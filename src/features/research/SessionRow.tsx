import { useId, useRef, useState, type ReactNode } from 'react';
import { Archive, ArchiveRestore, Ellipsis, Pin, PinOff, SquarePen } from 'lucide-react';
import { modelHistory, type SessionAction, type SessionSummary } from '../../services/modelChat';
import { errorMessage } from '../../services/errors';
import { forgetRecentSession } from './caseAssistant';
import './session-row.css';

export default function SessionRow({
  row,
  busy,
  children,
}: {
  row: SessionSummary;
  busy: boolean;
  children: ReactNode;
}) {
  const [mode, setMode] = useState<'menu' | 'input'>();
  const [draft, setDraft] = useState('');
  const [savedRevision, setSavedRevision] = useState<string | null>();
  const [saving, setSaving] = useState(false);
  const [issue, setIssue] = useState('');
  const toggle = useRef<HTMLButtonElement>(null);
  const id = useId();
  const locked = busy || saving;
  function show(value?: 'menu' | 'input') {
    if (saving) return;
    setMode(value);
    setIssue('');
    if (value && !mode) setSavedRevision(row.revision);
    if (value === 'input') setDraft(row.title);
    if (!value) toggle.current?.focus();
  }
  async function change(command: SessionAction) {
    if (locked) return;
    setSaving(true);
    try {
      await modelHistory.organize(row.caseId, row.id, command);
      if (command.action === 'archive' && command.enabled) forgetRecentSession(row.id);
      setMode(undefined);
      window.dispatchEvent(new Event('anjian:chat-history-changed'));
      toggle.current?.focus();
    } catch (e) {
      setIssue(errorMessage(e));
      window.dispatchEvent(new Event('anjian:chat-history-changed'));
    } finally {
      setSaving(false);
    }
  }
  return (
    <div
      className="ca-session-row"
      onContextMenu={(e) => {
        if (!locked && !(e.target instanceof HTMLInputElement)) {
          e.preventDefault();
          show('menu');
        }
      }}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || locked) return;
        if (e.key === 'Escape' && mode) {
          e.stopPropagation();
          e.preventDefault();
          show();
        }
        if (e.key === 'F2') {
          e.preventDefault();
          show('input');
        }
      }}
    >
      {children}
      <button
        ref={toggle}
        aria-label="会话操作"
        aria-expanded={!!mode}
        aria-controls={mode ? id : undefined}
        type="button"
        className="ca-session-more"
        title="会话操作 · F2 重命名"
        disabled={locked}
        onClick={() => show(mode ? undefined : 'menu')}
      >
        <Ellipsis size={16} />
      </button>
      {mode && (
        <div className="ca-session-tools" role="group" aria-label="管理会话" id={id}>
          {mode === 'menu' ? (
            <>
              <button disabled={locked} type="button" onClick={() => show('input')}>
                <SquarePen size={13} />
                重命名
              </button>
              <button
                disabled={locked}
                type="button"
                onClick={() =>
                  void change({ action: 'pin', revision: savedRevision, enabled: !row.pinned })
                }
              >
                {row.pinned ? <PinOff size={13} /> : <Pin size={13} />}
                {row.pinned ? '取消置顶' : '置顶'}
              </button>
              <button
                disabled={locked}
                type="button"
                onClick={() =>
                  void change({
                    action: 'archive',
                    revision: savedRevision,
                    enabled: !row.archived,
                  })
                }
              >
                {row.archived ? <ArchiveRestore size={13} /> : <Archive size={13} />}
                {row.archived ? '恢复会话' : '归档会话'}
              </button>
              <small>
                {row.archived ? '恢复后回到常用列表。' : '归档保留原话，助手日常检索会跳过。'}
              </small>
            </>
          ) : (
            <div className="ca-rename-session">
              <input
                autoFocus
                autoComplete="off"
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    e.stopPropagation();
                    if (draft.trim())
                      void change({
                        action: 'rename',
                        title: draft.trim(),
                        revision: savedRevision,
                      });
                  }
                }}
                aria-label="会话标题"
                value={draft}
                maxLength={100}
                onFocus={(e) => e.target.select()}
                onChange={(e) => setDraft(e.target.value)}
              />
              {row.customTitle && (
                <button
                  type="button"
                  disabled={locked}
                  onClick={() =>
                    void change({ action: 'rename', title: null, revision: savedRevision })
                  }
                >
                  使用自动标题
                </button>
              )}
              <button type="button" disabled={locked} onClick={() => show()}>
                取消
              </button>
              <button
                type="button"
                className="ca-save-session"
                disabled={locked || !draft.trim()}
                onClick={() =>
                  void change({ action: 'rename', title: draft.trim(), revision: savedRevision })
                }
              >
                保存标题
              </button>
            </div>
          )}
          {issue && <small role="alert">{issue}</small>}
        </div>
      )}
    </div>
  );
}
