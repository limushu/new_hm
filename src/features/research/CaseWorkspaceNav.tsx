import { useEffect, useRef, useState } from 'react';
import SessionRow from './SessionRow';
import {
  Pin,
  Folder,
  FolderOpen,
  MessageSquare,
  Search,
  SquarePen,
  MessagesSquare,
} from 'lucide-react';
import { generalChatId, type AssistantNavigation } from './caseAssistant';
import { useChatSessions } from './useChatSessions';
import type { SessionSummary } from '../../services/modelChat';
import { errorMessage } from '../../services/errors';

export default function CaseWorkspaceNav({
  cases,
  current,
  session,
  busy,
  enter,
  resume,
  fresh,
  drawer,
}: {
  cases: AssistantNavigation['cases'];
  current: string;
  session: string | null;
  busy: boolean;
  enter: (id: string | null) => void;
  resume: (s: SessionSummary) => void;
  fresh: () => void;
  drawer: boolean;
}) {
  const search = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (drawer) search.current?.focus();
  }, [drawer]);
  const { rows, error, loading } = useChatSessions();
  const [query, setQuery] = useState(''),
    [issue, setIssue] = useState('');
  const needle = query.trim().toLocaleLowerCase();
  const byCase = new Map<string, SessionSummary[]>();
  for (const row of rows) {
    if (row.archived) continue;
    const sessions = byCase.get(row.caseId);
    if (sessions) sessions.push(row);
    else byCase.set(row.caseId, [row]);
  }
  const groups = [{ id: generalChatId, title: '独立对话' }, ...cases].flatMap((group) => {
    const all = byCase.get(group.id) ?? [];
    const matchingCase = group.title.toLocaleLowerCase().includes(needle);
    const matches = matchingCase
      ? all
      : all.filter((r) => r.title.toLocaleLowerCase().includes(needle));
    return matchingCase || matches.length ? [{ ...group, matches }] : [];
  });
  return (
    <nav className="ca-workspaces" aria-label="案件工作区">
      <button className="ca-new-session" type="button" disabled={busy} onClick={fresh}>
        <SquarePen size={16} />
        新会话
      </button>
      <label className="ca-workspace-search">
        <Search size={15} />
        <input
          ref={search}
          type="search"
          aria-label="搜索案件或会话"
          placeholder="搜索案件或会话"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </label>
      <h3>工作区</h3>
      <div className="ca-workspace-list">
        {groups.map((group) => {
          const active = group.id === current;
          const Icon = group.id === generalChatId ? MessagesSquare : active ? FolderOpen : Folder;
          return (
            <div key={group.id}>
              <button
                className="ca-workspace-row"
                title={group.title}
                type="button"
                disabled={busy}
                aria-current={active ? 'location' : undefined}
                onClick={() => enter(group.id === generalChatId ? null : group.id)}
              >
                <Icon size={16} />
                <span>{group.title}</span>
              </button>
              {(active || needle) &&
                group.matches.map((r) => (
                  <SessionRow key={r.id} row={r} busy={busy}>
                    <button
                      className="ca-workspace-session"
                      type="button"
                      title={r.title}
                      disabled={busy}
                      aria-current={session === r.id ? 'page' : undefined}
                      onClick={() => {
                        try {
                          resume(r);
                        } catch (e) {
                          setIssue(errorMessage(e));
                        }
                      }}
                    >
                      {r.pinned ? (
                        <Pin size={13} aria-label="已置顶" />
                      ) : (
                        <MessageSquare size={13} />
                      )}
                      <span>{r.title}</span>
                    </button>
                  </SessionRow>
                ))}
            </div>
          );
        })}
        {loading && <small>正在读取会话…</small>}
        {(issue || error) && <small role="alert">{issue || error}</small>}
        {needle && !groups.length && <small>没有匹配的案件或会话</small>}
      </div>
    </nav>
  );
}
