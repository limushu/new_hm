import { useEffect, useState } from 'react';
import { CheckCheck, FileText } from 'lucide-react';
import type { AgentStep } from '../../services/modelChat';
import { command } from '../../services/repository';
import CommentAuthorField, { defaultCommentAuthor } from '../materials/CommentAuthorField';

export default function ReviewProposal({
  step,
  written,
  rejected,
  reject,
  receipt,
  authorReceipt,
  busy,
  apply,
  open,
}: {
  step: AgentStep;
  written: boolean;
  rejected: boolean;
  reject: () => void;
  receipt?: string;
  authorReceipt?: string;
  busy: boolean;
  apply: (indices: number[], author?: string, confirmedMixed?: number[]) => void;
  open: () => void;
}) {
  const proposal = step.edit!;
  const comments = !!proposal.comments;
  const rows =
    proposal.comments?.map((x) => [x.quote, x.comment]) ??
    proposal.changes!.map((x) => [x.before, x.after]);
  const all = rows.map((_, i) => i);
  const [selected, setSelected] = useState<number[]>([]);
  const [checkedStyle, setCheckedStyle] = useState<number[]>([]);
  const [reviewing, setReviewing] = useState(true);
  const [defaultAuthor, setDefaultAuthor] = useState('');
  const [authorDraft, setAuthorDraft] = useState<string>();
  useEffect(() => {
    if (!comments || written || rejected || authorReceipt) return;
    let current = true;
    void command('get_settings', {})
      .then((settings) => {
        if (current) setDefaultAuthor(settings.word_comment_author ?? defaultCommentAuthor);
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [comments, written, rejected, authorReceipt]);
  const author = authorReceipt ?? authorDraft ?? defaultAuthor;
  const accepted: number[] = receipt ? JSON.parse(receipt) : written ? all : selected;
  const mixed = accepted.filter((i) => proposal.mixed?.includes(i));
  const pendingStyle = !receipt && mixed.some((i) => !checkedStyle.includes(i));
  const noun = comments ? '批注' : '修改';
  return (
    <section className="ca-edit-proposal" aria-label={step.label}>
      <header>
        <FileText size={17} />
        <strong>{step.detail}</strong>
        {!written && (
          <button type="button" onClick={open}>
            对照原件
          </button>
        )}
      </header>
      {rejected ? (
        <p role="status">已放弃这组{noun}，原件未改动。</p>
      ) : written ? (
        <>
          <p>
            {accepted.length} 条{noun}已写入原件
            {comments && ` · ${authorReceipt || defaultCommentAuthor}`}
          </p>
          <button type="button" onClick={open}>
            已写入 · 打开原件
          </button>
        </>
      ) : !reviewing ? (
        <button type="button" onClick={() => setReviewing(true)}>
          审核 {rows.length} 条{noun}
        </button>
      ) : (
        <>
          <div className="review-actions">
            <span>
              审核{noun} · 已选 {accepted.length}/{rows.length}
            </span>
            <button
              type="button"
              disabled={busy || !!receipt}
              onClick={() => {
                setSelected(selected.length === rows.length ? [] : all);
                setCheckedStyle([]);
              }}
            >
              {accepted.length === rows.length ? '清除选择' : '全选'}
            </button>
          </div>
          {rows.map(([before, after], i) => (
            <label className="review-option" key={i}>
              <input
                type="checkbox"
                aria-label={`采纳第 ${i + 1} 条${noun}`}
                disabled={busy || !!receipt}
                checked={accepted.includes(i)}
                onChange={(event) => {
                  setCheckedStyle((current) => current.filter((key) => key !== i));
                  setSelected((current) =>
                    event.target.checked
                      ? [...current, i].sort((a, b) => a - b)
                      : current.filter((n) => n !== i),
                  );
                }}
              />
              <span>
                <small>原文 {i + 1}</small>
                <q>{before}</q>
                <small>{noun}</small>
                <span>{after || '删除这段文字'}</span>
                {proposal.mixed?.includes(i) && (
                  <small className="review-format">跨格式改写 · 请核对样式</small>
                )}
              </span>
            </label>
          ))}
          {mixed.length > 0 && !receipt && (
            <div className="review-style-confirm">
              <label>
                <input
                  type="checkbox"
                  disabled={busy}
                  checked={!pendingStyle}
                  onChange={(event) => setCheckedStyle(event.target.checked ? mixed : [])}
                />
                <span>
                  第 {mixed.map((i) => i + 1).join('、')}{' '}
                  条跨越不同样式。同意无法逐字对应的新文字沿用改动起点的样式。
                </span>
              </label>
            </div>
          )}
          {comments && (
            <CommentAuthorField
              value={author}
              onChange={setAuthorDraft}
              disabled={busy || !!receipt}
            />
          )}
          <footer>
            {!receipt && (
              <button type="button" disabled={busy} onClick={reject}>
                放弃全部
              </button>
            )}
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setReviewing(false);
              }}
            >
              暂不写入
            </button>
            <button
              className="review-commit"
              type="button"
              disabled={busy || !accepted.length || pendingStyle || (comments && !author.trim())}
              onClick={() =>
                apply(
                  accepted,
                  comments ? author.trim() : undefined,
                  mixed.length ? mixed : undefined,
                )
              }
            >
              <CheckCheck size={15} />
              写入所选{noun}（{accepted.length}）
            </button>
          </footer>
        </>
      )}
    </section>
  );
}
