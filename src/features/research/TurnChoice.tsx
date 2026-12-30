import { useEffect, useId, useRef, useState } from 'react';
import { ArrowRight, Check, ChevronLeft, ShieldCheck } from 'lucide-react';
import Button from '../../components/Button';
import DisclosureList from './DisclosureList';
import './tool-permissions.css';
import type { Decision, Interaction, PictureList } from '../../services/modelChat';

export default function TurnChoice({
  choice,
  pictures,
  receiver,
  busy,
  submitting,
  respond,
  manage,
}: {
  choice: Interaction;
  pictures?: PictureList;
  receiver?: string;
  busy: boolean;
  submitting: boolean;
  manage?: () => void;
  respond: (decision: Decision) => void;
}) {
  const [selected, setSelected] = useState<number[]>([]);
  const [note, setNote] = useState('');
  const clarify = choice.clarification && !choice.permission;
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

  if (submitting) return null;
  if (choice.permission) {
    const { operation, target, provider, model, rememberMinutes, purpose, preview, summary } =
      choice.permission;
    const staged = !!preview?.length;
    const readable = choice.permission.nameSelection?.readable;
    const canRead = (ids: number[]) => !readable || ids.some((i) => readable.includes(i));
    const names = choice.permission.disclosure === 'names';
    const selectedReads = !!choice.permission.selectedReads;
    const label = (s: string) => {
      const [first, ...body] = s.split('\n');
      const header = first
        .replace(/^R[0-9a-f]{12} · /i, '')
        .replace(/ · 正文摘要值 [a-f0-9]+ · 第 [^\n]+$/i, '')
        .replace(/ · 从第 \d+ 字起，最多 \d+ 字$/, '')
        .replace(/ · \d+ 字节$/, '')
        .replace(/(?: · )?从(?:页内)?第 \d+ (?:字|个字符)起，最多 \d+ 字.*$/, ' · 部分正文')
        .replace(/ · 从第 \d+ 字起，提供匹配处及前后文，最多 \d+ 字$/, ' · 核对原文');
      return [header, ...body].join('\n');
    };
    const catalog = choice.permission.disclosure === 'catalog';
    const subject = catalog
      ? '目录项'
      : names
        ? '名称'
        : choice.permission.disclosure === 'excerpts'
          ? '摘录'
          : '资料';
    return (
      <section className="ca-turn-choice" aria-labelledby={groupId} aria-busy={submitting}>
        <header className="ca-choice-heading ca-choice-content ca-permission">
          <div className="ca-choice-title">
            <ShieldCheck size={17} />
            <h3 ref={title} id={groupId} tabIndex={-1}>
              {selectedReads
                ? '哪些文件可以交给助手？'
                : staged
                  ? '选择要发送的' + subject
                  : operation}
            </h3>
          </div>
          <span>{label(target)}</span>
          {choice.permission.nameSelection?.scope &&
            !target.includes(choice.permission.nameSelection.scope) && (
              <span>{choice.permission.nameSelection.scope}</span>
            )}
          {staged ? (
            <>
              <small>
                {summary?.replace(/第 \d+–\d+ 字 · .+/, '请核对以下内容')}。
                {names && !selectedReads && '读取正文时会再次询问。'}
              </small>
              <small>
                {selectedReads ? (
                  remember ? (
                    '可按需读取所选文件的正文并发送给 '
                  ) : (
                    '只将所选文件名发送给 '
                  )
                ) : (
                  <>
                    仅将勾选的{catalog ? '目录项及其参数说明' : names ? '名称和引用编号' : subject}
                    发送给{' '}
                  </>
                )}{' '}
                {provider}
                {model ? ' · ' + model : ''}。
              </small>
              <DisclosureList
                permission={choice.permission}
                pictures={pictures}
                disabled={disabled}
                selected={selected}
                label={label}
                onChange={(next) => {
                  setSelected(next);
                  if (!canRead(next)) setRemember(false);
                }}
              />
              {selectedReads && (
                <label className="ca-remember">
                  <input
                    type="checkbox"
                    checked={remember}
                    disabled={disabled || !canRead(selected)}
                    onChange={(e) => setRemember(e.target.checked)}
                  />
                  本轮允许模型按需阅读所选文件的正文，无需逐段确认
                  {readable && readable.length < preview.length && '（仅名称的文件除外）'}
                </label>
              )}
            </>
          ) : purpose ? (
            <small className="ca-permission-purpose">{purpose}</small>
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
              <button type="button" title="管理授权" aria-label="管理授权" onClick={manage}>
                <ShieldCheck size={16} />
                <span>管理授权</span>
              </button>
            ) : (
              '案笺权限申请'
            )}
          </span>
          {!submitting && (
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
                      ? [
                          ...selected,
                          ...(remember && selectedReads ? [preview.length + 1] : []),
                        ].sort((a, b) => a - b)
                      : [remember && rememberMinutes ? 2 : 0],
                  })
                }
              >
                {staged
                  ? selectedReads && remember
                    ? '允许阅读所选文件'
                    : `发送${selected.length ? ' ' + selected.length + ' 项' : '所选'}${subject}`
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
          {clarify && (
            <div className="ca-choice-meta">
              <span>补充给{receiver || '当前模型'} · 仅作答，不授予操作权限</span>
            </div>
          )}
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
            {!!group.count && <span>{group.multiple ? '可多选' : '单选'}</span>}
          </div>
        </header>
        {group.count > 0 && (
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
        )}
        {clarify && (
          <textarea
            className="ca-choice-note"
            aria-label="补充回答"
            value={note}
            disabled={disabled}
            maxLength={1000}
            rows={2}
            placeholder={group.count ? '也可以直接填写，或补充选项…' : '在这里补充回答…'}
            onChange={(e) => setNote(e.target.value)}
          />
        )}
      </div>
      <div className="ca-choice-footer">
        <span role="status">
          {submitting
            ? '正在提交…'
            : count
              ? `已选 ${count} 项`
              : clarify
                ? note.trim()
                  ? '已填写'
                  : ''
                : group.multiple
                  ? '至少选一项'
                  : '请选择一项'}
        </span>
        {clarify && !submitting && (
          <Button
            variant="ghost"
            disabled={disabled}
            onClick={() => respond({ id: choice.id, selected: [], answer: { skip: true } })}
          >
            跳过
          </Button>
        )}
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
        {!submitting && (
          <Button
            variant="primary"
            icon={last ? Check : ArrowRight}
            disabled={disabled || (!count && !(clarify && note.trim()))}
            onClick={() => {
              if (last)
                respond({
                  id: choice.id,
                  selected: [...selected].sort((a, b) => a - b),
                  ...(clarify && note.trim() ? { answer: { note: note.trim() } } : {}),
                });
              else setPage(page + 1);
            }}
          >
            {clarify ? '继续办理' : last ? '提交选择' : '下一题'}
          </Button>
        )}
      </div>
    </section>
  );
}
