import { useEffect, useId, useRef, useState } from 'react';
import { ArrowUp, AtSign, Check, FileText, LoaderCircle, Paperclip, Square, X } from 'lucide-react';
import type { Material } from '../../domain/types';
import { readCaseMaterialExcerpt, supportsExcerpt } from '../../services/caseMaterialExcerpt';
import { errorMessage } from '../../services/errors';
import { modelChat } from '../../services/modelChat';
import type { ContextPart } from './caseAssistant';

type Props = {
  caseId: string;
  materials: Material[];
  options: ContextPart[];
  website: boolean;
  service: string;
  refs: ContextPart[];
  setRefs: React.Dispatch<React.SetStateAction<ContextPart[]>>;
  question: string;
  setQuestion: (text: string) => void;
  followup: boolean;
  pending: boolean;
  stopping: boolean;
  canSend: boolean;
  send: () => void;
  stop: () => void;
  caseTitle?: string;
};
type Menu =
  | { kind: 'mention'; start: number; end: number; filter: string }
  | { kind: 'all'; filter: string };
const originalFormat = /\.(md|markdown|txt|docx|pdf|xlsx|csv|png|jpe?g)$/i;
function matchMention(text: string, caret: number): Menu | null {
  const match = /(?:^|[^\p{L}\p{N}_@]|[\p{Script=Han}])[@＠]([^@＠\s]{0,100})$/u.exec(
    text.slice(0, caret),
  );
  return match
    ? { kind: 'mention', start: caret - match[1].length - 1, end: caret, filter: match[1] }
    : null;
}
export default function ChatComposer(p: Props) {
  const [menu, setMenu] = useState<Menu | null>(null),
    [active, setActive] = useState(0),
    [reading, setReading] = useState(false);
  const [preview, setPreview] = useState(''),
    [issue, setIssue] = useState('');
  const area = useRef<HTMLTextAreaElement>(null),
    scope = useRef<HTMLDivElement>(null),
    seq = useRef(0),
    list = useId();
  const part = p.refs.find((r) => r.key === preview);
  const choices = [
    ...p.materials
      .filter((m) => m.caseId === p.caseId && !m.deletedAt && m.kind === 'file')
      .map((m) => ({
        key: 'file:' + m.id,
        label: m.name,
        material: m,
        info: undefined as ContextPart | undefined,
      })),
    ...(menu?.kind === 'all' ? p.options : []).map((info) => ({
      key: info.key,
      label: info.label,
      material: undefined as Material | undefined,
      info,
    })),
  ].filter((c) => c.label.toLocaleLowerCase().includes((menu?.filter ?? '').toLocaleLowerCase()));
  const usable = (c: (typeof choices)[number]) =>
    !c.material || (p.website ? originalFormat.test(c.label) : supportsExcerpt(c.label));
  function close() {
    seq.current++;
    setReading(false);
    setMenu(null);
    setPreview('');
  }
  useEffect(
    () => () => {
      seq.current++;
    },
    [p.caseId],
  );
  useEffect(() => {
    if (p.pending) {
      setMenu(null);
      setPreview('');
      setIssue('');
    }
  }, [p.pending]);
  useEffect(() => {
    if (!menu && !preview) return;
    const click = (e: PointerEvent) => {
      if (scope.current && !scope.current.contains(e.target as Node)) close();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        close();
        area.current?.focus();
      }
    };
    document.addEventListener('pointerdown', click);
    document.addEventListener('keydown', key, true);
    return () => {
      document.removeEventListener('pointerdown', click);
      document.removeEventListener('keydown', key, true);
    };
  }, [!!menu, !!preview]);
  function update(text: string, caret: number) {
    p.setQuestion(text);
    setIssue('');
    setPreview('');
    setActive(0);
    setMenu(p.caseTitle ? matchMention(text, caret) : null);
  }
  function remove(key: string) {
    p.setRefs((rs) => rs.filter((r) => r.key !== key));
    setPreview('');
  }
  async function choose(c: (typeof choices)[number]) {
    if (reading || !usable(c)) return;
    const ticket = ++seq.current;
    setReading(true);
    setIssue('');
    try {
      const existing = p.refs.find((r) => r.key === c.key);
      if (!existing && p.refs.length >= 8) throw Error('每轮最多选择 8 项。');
      let next = existing ?? c.info;
      if (!next && c.material) {
        if (p.website) {
          const file = await modelChat.original(p.caseId, c.material.id);
          next = { key: c.key, label: file.name, text: '', file };
        } else {
          const excerpt = await readCaseMaterialExcerpt(p.caseId, c.material.id);
          next = { key: c.key, label: c.label, ...excerpt };
        }
      }
      if (ticket !== seq.current || !next) return;
      const value = next;
      p.setRefs((rs) => (rs.some((r) => r.key === value.key) ? rs : [...rs, value]));
      if (menu?.kind === 'mention') {
        const text = p.question.slice(0, menu.start) + p.question.slice(menu.end);
        p.setQuestion(text);
        const caret = menu.start;
        requestAnimationFrame(() => {
          area.current?.focus();
          area.current?.setSelectionRange(caret, caret);
        });
      } else requestAnimationFrame(() => area.current?.focus());
      setMenu(null);
      setPreview(c.info || (!p.website && c.material) ? c.key : '');
    } catch (e) {
      if (ticket === seq.current) setIssue(errorMessage(e));
    } finally {
      if (ticket === seq.current) setReading(false);
    }
  }
  return (
    <div className="ca-composer" ref={scope}>
      {menu && (
        <div className="ca-picker">
          {menu.kind === 'all' ? (
            <input
              type="search"
              autoFocus
              aria-label="搜索本案资料"
              placeholder="搜索文件或案件信息…"
              value={menu.filter}
              onChange={(e) => {
                setMenu({ kind: 'all', filter: e.target.value });
                setActive(0);
              }}
            />
          ) : (
            <div className="ca-picker-title">
              <AtSign size={14} /> 本案文件
            </div>
          )}
          <div role="listbox" aria-label="本案资料" id={list}>
            {choices.map((c, i) => (
              <button
                type="button"
                key={c.key}
                id={list + '-' + i}
                role="option"
                aria-selected={i === active}
                disabled={reading || !usable(c)}
                onMouseEnter={() => setActive(i)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => void choose(c)}
              >
                <FileText size={16} />
                <span>{c.label}</span>
                <small>
                  {!usable(c)
                    ? '不支持此格式'
                    : c.material
                      ? p.website
                        ? '原文件'
                        : '文字摘录'
                      : '案件信息'}
                </small>
                {p.refs.some((r) => r.key === c.key) && <Check size={13} />}
              </button>
            ))}
            {!choices.length && <p>没有匹配的本案资料</p>}
          </div>
          {reading && <small role="status">正在读取材料…</small>}
        </div>
      )}
      {part && (
        <div className="ca-picker ca-preview">
          <div>
            <strong>{part.label}</strong>
            <button type="button" aria-label="收起引用预览" onClick={() => setPreview('')}>
              <X size={15} />
            </button>
          </div>
          {part.file ? (
            <p>
              原文件 · {Math.ceil(part.file.size / 1024)} KB · 随本条消息上传至{p.service}
            </p>
          ) : (
            <>
              <small>
                {part.truncated ? '开头 3000 字，可编辑后发送' : '可编辑本轮发送的摘录'}
              </small>
              <textarea
                aria-label={part.label + '发送预览'}
                value={part.text}
                onChange={(e) =>
                  p.setRefs((rs) =>
                    rs.map((r) => (r.key === part.key ? { ...r, text: e.target.value } : r)),
                  )
                }
              />
            </>
          )}
        </div>
      )}
      {issue && (
        <p role="alert" className="ca-error">
          {issue}
        </p>
      )}
      {!!p.refs.length && (
        <div className="ca-chips">
          {p.refs.map((r) => (
            <div className="ca-chip" key={r.key}>
              <button
                type="button"
                title="查看本轮引用"
                aria-label={'预览' + r.label}
                onClick={() => {
                  setMenu(null);
                  setPreview(r.key);
                }}
              >
                <FileText size={15} />
                <span>{r.label}</span>
                <small>{r.file ? '原文件' : '摘录'}</small>
              </button>
              <button type="button" aria-label={'移除' + r.label} onClick={() => remove(r.key)}>
                <X size={13} />
              </button>
            </div>
          ))}
        </div>
      )}
      <textarea
        ref={area}
        aria-label={p.followup ? '继续追问' : '普通对话问题'}
        aria-controls={menu ? list : undefined}
        aria-activedescendant={menu && choices[active] ? list + '-' + active : undefined}
        aria-autocomplete="list"
        rows={2}
        disabled={p.pending || reading}
        value={p.question}
        placeholder={p.caseTitle ? '提问，或输入 @ 引用本案文件…' : '有什么想讨论的？'}
        onChange={(e) => update(e.target.value, e.target.selectionStart)}
        onClick={(e) =>
          setMenu(p.caseTitle ? matchMention(p.question, e.currentTarget.selectionStart) : null)
        }
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
          if (menu && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
            e.preventDefault();
            setActive((i) =>
              choices.length
                ? (i + (e.key === 'ArrowDown' ? 1 : -1) + choices.length) % choices.length
                : 0,
            );
            return;
          }
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            if (menu) {
              if (choices[active]) void choose(choices[active]);
            } else if (p.canSend) p.send();
          }
        }}
      />
      <div className="ca-composer-bar">
        <div>
          {p.caseTitle && (
            <button
              type="button"
              className="ca-context-trigger"
              aria-label="引用本案信息"
              title="添加本案文件或信息（@）"
              disabled={p.pending || reading}
              aria-expanded={!!menu}
              onClick={() => {
                setPreview('');
                setIssue('');
                setActive(0);
                setMenu(menu ? null : { kind: 'all', filter: '' });
              }}
            >
              <Paperclip size={17} />
              <span>添加资料</span>
            </button>
          )}
        </div>
        <button
          className="ca-send"
          type="button"
          aria-label={p.pending ? '停止接收' : '发送给' + p.service}
          title={p.pending ? '停止接收' : '发送'}
          disabled={p.pending ? p.stopping : !p.canSend || reading || !!menu}
          onClick={p.pending ? p.stop : p.send}
        >
          {p.pending ? (
            <Square size={14} />
          ) : reading ? (
            <LoaderCircle size={16} />
          ) : (
            <ArrowUp size={19} />
          )}
        </button>
      </div>
    </div>
  );
}
