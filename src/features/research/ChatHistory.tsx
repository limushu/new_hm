import { useEffect, useState } from 'react';
import { ChevronLeft, MessageSquare, Search } from 'lucide-react';
import { modelHistory, type SessionSummary } from '../../services/modelChat';
import { errorMessage } from '../../services/errors';
import { generalChatId, type AssistantNavigation } from './caseAssistant';
export default function ChatHistory({
  navigation,
  caseId,
  close,
}: {
  navigation: AssistantNavigation;
  caseId: string;
  close: () => void;
}) {
  const [rows, setRows] = useState<SessionSummary[]>([]),
    [loading, setLoading] = useState(true),
    [error, setError] = useState('');
  const [query, setQuery] = useState(''),
    [onlyCase, setOnlyCase] = useState(caseId !== generalChatId);
  useEffect(() => {
    let live = true;
    void modelHistory
      .list()
      .then((v) => {
        if (live) setRows(v);
      })
      .catch((e) => {
        if (live) setError(errorMessage(e));
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, []);
  const names = new Map(navigation.cases.map((c) => [c.id, c.title]));
  const needle = query.trim().toLocaleLowerCase();
  const matches = rows.filter(
    (r) =>
      (r.caseId === generalChatId || names.has(r.caseId)) &&
      (!onlyCase || r.caseId === caseId) &&
      [r.title, names.get(r.caseId) ?? '独立对话'].some((s) =>
        s.toLocaleLowerCase().includes(needle),
      ),
  );
  return (
    <section className="ca-history" aria-label="本机历史对话">
      <header>
        <button aria-label="返回当前对话" onClick={close} type="button">
          <ChevronLeft size={17} />
        </button>
        <h2>历史对话</h2>
      </header>
      <div className="ca-history-filters">
        <label>
          <Search size={15} />
          <input
            autoFocus
            type="search"
            placeholder="搜索标题或案名"
            aria-label="搜索历史对话"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        {caseId !== generalChatId && (
          <button type="button" aria-pressed={onlyCase} onClick={() => setOnlyCase(!onlyCase)}>
            {onlyCase ? '仅本案' : '所有案件'}
          </button>
        )}
      </div>
      <div className="ca-history-list">
        {matches.map((row) => (
          <button
            type="button"
            key={row.id}
            onClick={() => {
              try {
                navigation.openSession(row);
                close();
              } catch (e) {
                setError(errorMessage(e));
              }
            }}
          >
            <MessageSquare size={16} />
            <span>
              <strong>{row.title}</strong>
              <small>{names.get(row.caseId) ?? '独立对话'}</small>
            </span>
            <time>{new Date(row.updated).toLocaleDateString()}</time>
          </button>
        ))}
        {error && <p role="alert">{error}</p>}
        {!error && !matches.length && (
          <p>
            {loading ? '正在读取历史对话…' : query ? '没有匹配的对话。' : '还没有已完成的对话。'}
          </p>
        )}
      </div>
    </section>
  );
}
