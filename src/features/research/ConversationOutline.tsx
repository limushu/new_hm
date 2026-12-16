import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ArrowDown,
  Copy,
  CornerDownLeft,
  FolderOpen,
  GitFork,
  ListTree,
  MessageSquarePlus,
  Quote,
  Search,
  SquarePen,
  X,
} from 'lucide-react';
import { storedTurn, type AssistantTurn } from './caseAssistant';
import type { TurnNavigation } from './turnNavigation';
import type { TurnFeedback } from '../../services/modelChat';
import { topics } from './AnswerFeedback';
import './conversation-outline.css';
import ActivityInspector from './ActivityInspector';

type Props = {
  caseId: string;
  session: string | null;
  files?: () => void;
  board?: () => void;
  nav: TurnNavigation;
  turns: AssistantTurn[];
  feedback?: Map<string, TurnFeedback>;
  review: (request: string) => void;
};
const filters = { all: '全部', steps: '办理', feedback: '反馈' };
export function ConversationOutline({
  nav,
  turns,
  feedback,
  review,
  caseId,
  session,
  files,
  board,
}: Props) {
  const [activity, setActivity] = useState(false);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<keyof typeof filters>('all');
  const [shortcuts, setShortcuts] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const launch = useRef<HTMLDivElement>(null);
  useEffect(() => {
    input.current?.focus({ preventScroll: true });
    const listener = (e: PointerEvent) => {
      if (
        e.target instanceof Element &&
        !launch.current?.contains(e.target) &&
        !e.target.closest('.ca-outline-toggle')
      )
        nav.close();
    };
    document.addEventListener('pointerdown', listener, true);
    return () => document.removeEventListener('pointerdown', listener, true);
  }, [nav.close]);
  const needle = query.trim().toLowerCase();
  const rows = turns.flatMap((t, index) => {
    const response = t.requestId ? feedback?.get(t.requestId)?.response : null;
    if ((filter === 'feedback' && !response) || (filter === 'steps' && !t.steps?.length)) return [];
    const match = (text: string) => text.toLowerCase().includes(needle);
    const kind = response ? topics[response.topic] : '';
    if (
      needle &&
      ![t.question, t.answer, kind, response?.detail ?? '', ...t.refs].some(match) &&
      !t.steps?.some((s) =>
        [
          s.label,
          s.detail,
          s.source?.name ?? '',
          s.source?.quote ?? '',
          s.receipt?.tool ?? '',
        ].some(match),
      )
    )
      return [];
    const offset = t.answer.toLowerCase().indexOf(needle);
    const start = offset > 30 ? offset - 30 : 0;
    return [
      { t, index, response, kind, teaser: (start ? '…' : '') + t.answer.slice(start, start + 130) },
    ];
  });
  return (
    <div ref={launch} role="region" aria-label="会话目录与办理记录" className="ca-outline">
      <div className="ca-outline-head">
        <strong>会话目录</strong>
        <small>
          {rows.length} / {turns.length} 轮
        </small>
        {board && session && (
          <button
            type="button"
            aria-label="任务与分支"
            title="分支、团队与工作流"
            onClick={() => {
              nav.close();
              board();
            }}
          >
            <GitFork size={15} />
            任务
          </button>
        )}
        {files && session && (
          <button
            type="button"
            aria-label="会话工作区"
            title="工作区文件与变更"
            onClick={() => {
              nav.close();
              files();
            }}
          >
            <FolderOpen size={15} />
            文件
          </button>
        )}
        <button type="button" title="关闭会话目录" aria-label="关闭会话目录" onClick={nav.close}>
          <X size={16} />
        </button>
      </div>
      {!activity && (
        <div className="ca-outline-filter">
          <Search size={15} />
          <input
            ref={input}
            type="search"
            maxLength={160}
            aria-label="搜索问答、办理和反馈"
            placeholder="搜索问答、办理和反馈"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                e.preventDefault();
                if (rows[0]) nav.reveal(rows[0].index);
              }
            }}
          />
        </div>
      )}
      <div className="ca-outline-tabs">
        {(Object.keys(filters) as (keyof typeof filters)[]).map((name) => (
          <button
            key={name}
            type="button"
            aria-pressed={!activity && filter === name}
            onClick={() => {
              setActivity(false);
              setFilter(name);
            }}
          >
            {filters[name]}
          </button>
        ))}
        {session && (
          <button
            type="button"
            aria-pressed={activity}
            onClick={() => {
              setActivity(!activity);
              setShortcuts(false);
            }}
          >
            运行
          </button>
        )}
        <button type="button" aria-expanded={shortcuts} onClick={() => setShortcuts(!shortcuts)}>
          快捷键
        </button>
      </div>
      {shortcuts && (
        <div className="ca-outline-help">
          <span>查找与目录</span>
          <kbd>Ctrl + F</kbd>
          <span>上一轮、下一轮</span>
          <kbd>Alt + ↑ / ↓</kbd>
          <span>消息菜单</span>
          <kbd>Shift + F10</kbd>
          <span>重命名会话</span>
          <kbd>F2</kbd>
          <span>补充当前请求</span>
          <kbd>Ctrl + Enter</kbd>
          <span>关闭当前面板</span>
          <kbd>Esc</kbd>
        </div>
      )}
      {activity && session ? (
        <ActivityInspector
          caseId={caseId}
          session={session}
          count={turns.length}
          go={(n) => {
            let ordinal = 0;
            const index = turns.findIndex((t) => storedTurn(t) && ++ordinal === n);
            if (index >= 0) nav.reveal(index);
          }}
        />
      ) : (
        <div className="ca-outline-results">
          {!rows.length && (
            <p>
              {needle
                ? '未找到匹配内容。'
                : filter === 'steps'
                  ? '还没有办理记录。'
                  : '还没有反馈。'}
            </p>
          )}
          {rows.map(({ t, index, response, kind, teaser }) => (
            <div key={index}>
              <button
                className="ca-outline-jump"
                type="button"
                onClick={() => nav.reveal(index)}
                title={t.question}
              >
                <small>
                  第 {index + 1} 轮{t.steps?.length ? ' · ' + t.steps.length + ' 步' : ''}
                  {t.refs.length ? ' · ' + t.refs.length + ' 份引用' : ''}
                  {t.state === 'complete' ? '' : ' · 未收全'}
                </small>
                <strong>{t.question}</strong>
                <span>{teaser}</span>
              </button>
              {response && t.requestId && (
                <button
                  type="button"
                  className="ca-trace-item"
                  onClick={() => {
                    review(t.requestId!);
                    nav.reveal(index);
                  }}
                >
                  <MessageSquarePlus size={13} />
                  <span>
                    {kind}
                    {response.detail ? ' · ' + response.detail : ''}
                  </span>
                </button>
              )}
              {!!t.steps?.length && (
                <details open={filter === 'steps' || !!needle}>
                  <summary>办理记录 · {t.steps.length} 步</summary>
                  {t.steps.map((s, k) => (
                    <button
                      key={k}
                      type="button"
                      className="ca-trace-item"
                      title={s.detail}
                      onClick={() => nav.reveal(index, k)}
                    >
                      <span>
                        {k + 1}. {s.label} · {s.detail}
                      </span>
                      <CornerDownLeft size={12} />
                    </button>
                  ))}
                </details>
              )}
            </div>
          ))}
        </div>
      )}
      <button
        type="button"
        className="ca-outline-last"
        onClick={() => {
          nav.close();
          nav.latest();
        }}
      >
        <ArrowDown size={14} />
        回到最新
      </button>
    </div>
  );
}

type MenuProps = {
  nav: TurnNavigation;
  copy: () => void;
  quote: () => void;
  edit: () => void;
  fork?: () => void;
  disabled: boolean;
};
export function TurnMenu({ nav, copy, quote, edit, fork, disabled }: MenuProps) {
  const ref = useRef<HTMLDivElement>(null);
  const m = nav.menu!;
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.showPopover();
    const fit = () => {
      const rect = el.getBoundingClientRect();
      el.style.left = Math.max(6, Math.min(m.x, window.innerWidth - rect.width - 8)) + 'px';
      el.style.top = Math.max(6, Math.min(m.y, window.innerHeight - rect.height - 8)) + 'px';
    };
    fit();
    el.querySelector('button')?.focus({ preventScroll: true });
    function outside(e: PointerEvent) {
      if (!el?.contains(e.target as Node)) nav.hideMenu();
    }
    document.addEventListener('pointerdown', outside, true);
    window.addEventListener('resize', fit);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('resize', fit);
      if (el.matches(':popover-open')) el.hidePopover();
    };
  }, [m]);
  function close() {
    m.anchor.focus({ preventScroll: true });
    nav.hideMenu();
  }
  return (
    <div
      ref={ref}
      popover="manual"
      role="menu"
      aria-label="消息操作"
      className="ca-turn-menu"
      onKeyDown={(e) => {
        if (['Escape', 'Tab'].includes(e.key)) {
          e.preventDefault();
          e.stopPropagation();
          close();
        }
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          e.stopPropagation();
          const list = Array.from(
            ref.current!.querySelectorAll<HTMLButtonElement>('button:enabled'),
          );
          list[
            (list.findIndex((v) => v === document.activeElement) +
              (e.key === 'ArrowUp' ? -1 : 1) +
              list.length) %
              list.length
          ]?.focus();
        }
      }}
    >
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          close();
          copy();
        }}
      >
        <Copy size={14} />
        {m.selection ? '复制选中内容' : m.question ? '复制问题' : '复制回答'}
      </button>
      <button
        type="button"
        role="menuitem"
        disabled={disabled}
        onClick={() => {
          close();
          quote();
        }}
      >
        <Quote size={14} />
        {m.selection ? '引用选中内容' : m.question ? '引用问题' : '引用回答'}
      </button>
      <button
        type="button"
        role="menuitem"
        disabled={disabled}
        onClick={() => {
          close();
          edit();
        }}
      >
        <SquarePen size={14} />
        编辑后再问
      </button>
      {fork && (
        <button
          type="button"
          role="menuitem"
          disabled={disabled}
          onClick={() => {
            close();
            fork();
          }}
        >
          <GitFork size={14} />
          从这里分支
        </button>
      )}
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          close();
          nav.show();
        }}
      >
        <ListTree size={14} />
        会话目录
      </button>
    </div>
  );
}
