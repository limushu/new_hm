import { useEffect, useId, useRef, useState } from 'react';
import { ArrowRight, Check, ChevronLeft, ShieldCheck, Square } from 'lucide-react';
import Button from '../../components/Button';
import type { Decision, Interaction } from '../../services/modelChat';

export default function TurnChoice({
  choice,
  busy,
  submitting,
  stopping,
  stop,
  respond,
  manage,
}: {
  choice: Interaction;
  busy: boolean;
  submitting: boolean;
  stopping: boolean;
  manage?: () => void;
  stop: () => void;
  respond: (decision: Decision) => void;
}) {
  const [selected, setSelected] = useState<number[]>([]);
  const [remember, setRemember] = useState(false);
  const [page, setPage] = useState(0);
  const groupId = useId();
  const title = useRef<HTMLHeadingElement>(null);
  const groups = choice.groups?.length
    ? choice.groups
    : [
        {
          prompt: choice.prompt,
          start: 0,
          count: choice.options.length,
          multiple: choice.multiple,
        },
      ];
  const group = groups[page];
  const inGroup = (index: number) => index >= group.start && index < group.start + group.count;
  const count = selected.filter(inGroup).length;
  const prompt = group.prompt || choice.prompt || '请选择下一步';
  const context = choice.prompt !== prompt ? choice.prompt : '';
  const last = page === groups.length - 1;
  const disabled = busy || submitting;

  useEffect(() => {
    title.current?.focus({ preventScroll: true });
  }, [page]);

  function toggle(index: number) {
    setSelected((previous) => {
      if (!group.multiple) return [...previous.filter((n) => !inGroup(n)), index];
      return previous.includes(index) ? previous.filter((n) => n !== index) : [...previous, index];
    });
  }

  if (choice.permission) {
    const { operation, target, provider, model, rememberMinutes, purpose, preview, summary } =
      choice.permission;
    const staged = !!preview?.length;
    const names = choice.permission.disclosure === 'names';
    const subject = names ? '名称' : choice.permission.disclosure === 'excerpts' ? '摘录' : '资料';
    return (
      <section className="ca-turn-choice" aria-labelledby={groupId} aria-busy={submitting}>
        <header className="ca-choice-heading ca-choice-content ca-permission">
          <div className="ca-choice-title">
            <ShieldCheck size={17} />
            <h3 ref={title} id={groupId} tabIndex={-1}>
              {staged ? '选择要发送的' + subject : operation}
            </h3>
          </div>
          <span>{staged ? operation + ' · ' + target : target}</span>
          {staged ? (
            <>
              <small>
                {summary}。{names && '读取正文时会再次询问。'}
              </small>
              <small>
                仅将勾选的{names ? '名称和引用编号' : subject}发送给 {provider}
                {model ? ' · ' + model : ''}。
              </small>
              <div className="ca-read-preview">
                {preview.map((text, i) => (
                  <label key={i} className="ca-share-row">
                    <input
                      type="checkbox"
                      aria-label={'提供第 ' + (i + 1) + ' 项'}
                      checked={selected.includes(i + 1)}
                      disabled={disabled}
                      onChange={() => toggle(i + 1)}
                    />
                    <span>{text}</span>
                  </label>
                ))}
              </div>
            </>
          ) : purpose ? (
            <small>{purpose}</small>
          ) : (
            <small>
              允许后将读取结果交给当前模型（{provider}）{model ? ' · ' + model : ''}
              ，仅用于回答本次提问。不会修改文件。
            </small>
          )}
          {!!rememberMinutes && (
            <label className="ca-remember">
              <input
                type="checkbox"
                checked={remember}
                disabled={disabled}
                onChange={(e) => setRemember(e.target.checked)}
              />
              本会话内对相同范围的读取记住 {rememberMinutes} 分钟
            </label>
          )}
        </header>
        <div className="ca-choice-footer">
          <span role="status">
            {submitting ? (
              '正在处理…'
            ) : manage ? (
              <button type="button" onClick={manage}>
                管理授权
              </button>
            ) : (
              '案笺权限申请'
            )}
          </span>
          {submitting ? (
            <Button variant="ghost" icon={Square} disabled={stopping} onClick={stop}>
              停止接收
            </Button>
          ) : (
            <>
              <Button
                variant="ghost"
                disabled={disabled}
                onClick={() => respond({ id: choice.id, selected: [staged ? 0 : 1] })}
              >
                {staged ? '不提供' : '拒绝'}
              </Button>
              <Button
                variant="primary"
                disabled={disabled || (staged && !selected.length)}
                onClick={() =>
                  respond({
                    id: choice.id,
                    selected: staged
                      ? [...selected].sort((a, b) => a - b)
                      : [remember && rememberMinutes ? 2 : 0],
                  })
                }
              >
                {staged
                  ? `发送${selected.length ? ' ' + selected.length + ' 项' : '所选'}${subject}`
                  : purpose
                    ? '允许并预览'
                    : remember && rememberMinutes
                      ? `允许 ${rememberMinutes} 分钟`
                      : '仅允许这一次'}
              </Button>
            </>
          )}
        </div>
      </section>
    );
  }
  return (
    <section className="ca-turn-choice" aria-labelledby={groupId} aria-busy={submitting}>
      <div className="ca-choice-content">
        <header className="ca-choice-heading">
          {(context || groups.length > 1) && (
            <div className="ca-choice-meta">
              {context && <span>{context}</span>}
              {groups.length > 1 && (
                <span className="ca-choice-progress">
                  第 {page + 1} / {groups.length} 题
                </span>
              )}
            </div>
          )}
          <div className="ca-choice-title">
            <h3 key={page} ref={title} id={groupId} tabIndex={-1}>
              {prompt}
            </h3>
            <span>{group.multiple ? '可多选' : '单选'}</span>
          </div>
        </header>
        <div
          className="ca-choice-list"
          role={group.multiple ? 'group' : 'radiogroup'}
          aria-labelledby={groupId}
        >
          {choice.options.slice(group.start, group.start + group.count).map((label, offset) => {
            const index = group.start + offset;
            const checked = selected.includes(index);
            return (
              <label className="ca-choice-row" key={index} data-selected={checked || undefined}>
                <input
                  type={group.multiple ? 'checkbox' : 'radio'}
                  name={groupId}
                  checked={checked}
                  disabled={disabled}
                  onChange={() => toggle(index)}
                />
                <span>{label}</span>
              </label>
            );
          })}
        </div>
      </div>
      <div className="ca-choice-footer">
        <span role="status">
          {submitting
            ? '正在提交…'
            : count
              ? `已选 ${count} 项`
              : group.multiple
                ? '至少选一项'
                : '请选择一项'}
        </span>
        {page > 0 && !submitting && (
          <Button
            variant="ghost"
            icon={ChevronLeft}
            disabled={disabled}
            onClick={() => setPage(page - 1)}
          >
            上一题
          </Button>
        )}
        {submitting ? (
          <Button variant="ghost" icon={Square} disabled={stopping} onClick={stop}>
            停止接收
          </Button>
        ) : (
          <Button
            variant="primary"
            icon={last ? Check : ArrowRight}
            disabled={disabled || !count}
            onClick={() => {
              if (last) respond({ id: choice.id, selected: [...selected].sort((a, b) => a - b) });
              else setPage(page + 1);
            }}
          >
            {last ? '提交选择' : '下一题'}
          </Button>
        )}
      </div>
    </section>
  );
}
