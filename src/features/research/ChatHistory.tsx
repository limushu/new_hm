import { useState } from 'react';
import { ChevronLeft, MessageSquare, Search } from 'lucide-react';
import type { SessionSummary } from '../../services/modelChat';
import { useChatSessions } from './useChatSessions';
import { errorMessage } from '../../services/errors';
import { generalChatId, type AssistantNavigation } from './caseAssistant';
export default function ChatHistory({
  cases,
  openSession,
  caseId,
  caseOnly = false,
  searchContent,
  close,
  busy = false,
  currentId,
}: {
  cases: Pick<AssistantNavigation['cases'][number], 'id' | 'title'>[];
  openSession: (row: SessionSummary) => void;
  caseId: string;
  caseOnly?: boolean;
  searchContent?: (query: string) => void;
  close?: () => void;
  busy?: boolean;
  currentId?: string | null;
}) {
  const { rows, loading, error: loadError } = useChatSessions();
  const [error, setError] = useState('');
  const [query, setQuery] = useState(''),
    [onlyCase, setOnlyCase] = useState(caseId !== generalChatId);
  const names = new Map(cases.map((c) => [c.id, c.title]));
  const needle = query.trim().toLocaleLowerCase();
  const matches = rows.filter(
    (r) =>
      (r.caseId === generalChatId || names.has(r.caseId)) &&
      (!(caseOnly || onlyCase) || r.caseId === caseId) &&
      [r.title, names.get(r.caseId) ?? '独立对话'].some((s) =>
        s.toLocaleLowerCase().includes(needle),
      ),
  );
  return (
    <section
      className={close ? 'ca-history' : 'ca-history ca-case-history'}
      aria-label={caseOnly ? '本案历史对话' : close ? '本机历史对话' : '本案对话'}
    >
      <header>
        {close && (
          <button aria-label="返回当前对话" onClick={close} type="button">
            <ChevronLeft size={17} />
          </button>
        )}
        <h2>{caseOnly ? '本案历史对话' : close ? '历史对话' : '本案对话'}</h2>
      </header>
      <div className="ca-history-filters">
        <label>
          <Search size={15} />
          <input
            autoFocus={!!close}
            type="search"
            placeholder={close && !caseOnly ? '搜索标题或案名' : '搜索本案对话'}
            aria-label="搜索历史对话"
            maxLength={searchContent ? 120 : undefined}
            onKeyDown={(e) => {
              if (
                e.key === 'Enter' &&
                !e.nativeEvent.isComposing &&
                needle &&
                (caseOnly || onlyCase)
              )
                searchContent?.(query.trim());
            }}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        {close && !caseOnly && caseId !== generalChatId && (
          <button type="button" aria-pressed={onlyCase} onClick={() => setOnlyCase(!onlyCase)}>
            {onlyCase ? '仅本案' : '所有案件'}
          </button>
        )}
      </div>
      <div className="ca-history-list">
        {needle && searchContent && (caseOnly || onlyCase) && (
          <button type="button" aria-label="搜本案原话" onClick={() => searchContent(query.trim())}>
            <Search size={16} />
            <span>
              <strong>搜本案原话「{query.trim()}」</strong>
              <small>在本机查找问题、答复和要点</small>
            </span>
          </button>
        )}
        {matches.map((row) => (
          <button
            type="button"
            key={row.id}
            disabled={busy}
            aria-current={row.id === currentId ? 'page' : undefined}
            onClick={() => {
              try {
                openSession(row);
                close?.();
              } catch (e) {
                setError(errorMessage(e));
              }
            }}
          >
            <MessageSquare size={16} />
            <span>
              <strong>{row.title}</strong>
              <small>
                {close && !caseOnly
                  ? (names.get(row.caseId) ?? '独立对话')
                  : ({
                      'zhihe-main': '智合',
                      deepseek: 'DeepSeek',
                      openai: 'OpenAI',
                      compatible: '自定义模型',
                    }[row.provider] ?? row.provider)}
              </small>
            </span>
            <time>{new Date(row.updated).toLocaleDateString()}</time>
          </button>
        ))}
        {(error || loadError) && <p role="alert">{error || loadError}</p>}
        {!error && !loadError && !matches.length && (
          <p>
            {loading
              ? '正在读取历史对话…'
              : query
                ? '没有匹配的会话标题。'
                : '本案还没有会话记录。'}
          </p>
        )}
      </div>
    </section>
  );
}
