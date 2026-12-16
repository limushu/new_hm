import { useEffect, useState } from 'react';
import { Bookmark, ChevronLeft, Search } from 'lucide-react';
import Dialog from '../../components/Dialog';
import Button from '../../components/Button';
import { errorMessage } from '../../services/errors';
import {
  modelHistory,
  type CaseNote,
  type Connection,
  type NoteRequest,
  type RecallExcerpt,
  type TurnAddress,
} from '../../services/modelChat';
import './case-notes.css';

export type NoteStart =
  | (TurnAddress & { suggestion?: string })
  | { version: string }
  | { excerpt: RecallExcerpt }
  | { query: string };

type View = { kind: 'list' } | { kind: 'source' | 'edit' | 'forget'; row: CaseNote };

function Source({ row }: { row: CaseNote }) {
  return (
    <div className="note-source">
      <strong>
        {row.title} · 第 {row.turn + 1} 轮
      </strong>
      <p>{row.question}</p>
      {!!row.refs.length && <small>当时引用 · {row.refs.join('、')}</small>}
      <p>{row.answer}</p>
      {row.excerpts?.map((part, i) => (
        <details key={i}>
          <summary>
            当时查阅 · {part.name}
            {part.version && ' · ' + part.version.slice(0, 12)}
          </summary>
          <p>{part.quote}</p>
        </details>
      ))}
    </div>
  );
}

// Keep the current chat and its draft mounted when checking an older answer.
export default function CaseNotes({
  caseId,
  service,
  model,
  start,
  changed,
  close,
  reading,
  ledger,
}: {
  caseId: string;
  service: Connection;
  model?: string;
  start?: NoteStart;
  changed: () => void;
  close: () => void;
  reading: boolean;
  ledger: () => void;
}) {
  const [rows, setRows] = useState<CaseNote[]>([]);
  const [view, setView] = useState<View>({ kind: 'list' });
  const [query, setQuery] = useState(start && 'query' in start ? start.query : '');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [initial, setInitial] = useState(start && 'query' in start ? undefined : start);
  const [revision, setRevision] = useState(0);
  const { id, profile } = service;
  const needle = query.trim();
  const list = view.kind === 'list';
  function edit(row: CaseNote, suggestion?: string) {
    setText(row.text ?? suggestion ?? (Array.from(row.answer).length <= 400 ? row.answer : ''));
    setView({ kind: 'edit', row });
  }
  useEffect(() => {
    if (!list) return;
    let live = true;
    setBusy(true);
    setError('');
    const request: NoteRequest = initial
      ? 'version' in initial
        ? { action: 'trace', version: initial.version }
        : 'excerpt' in initial
          ? { action: 'source', session: initial.excerpt.session, turn: initial.excerpt.turn }
          : { action: 'source', session: initial.session, turn: initial.turn }
      : needle
        ? { action: 'search', query: needle }
        : { action: 'list' };
    const timer = setTimeout(
      () => {
        void modelHistory
          .caseNotes(caseId, { id, profile }, request)
          .then((data) => {
            if (!live) return;
            if (initial) {
              if (!data[0]) throw Error('在本案中找不到这轮已保存的问答。');
              if ('version' in initial) {
                if (data[0].version !== initial.version) throw Error('要点已更正或撤回。');
                setView({ kind: 'source', row: data[0] });
              } else if ('excerpt' in initial) {
                const { role, quote, session, turn } = initial.excerpt;
                const row = data[0];
                if (
                  row.session !== session ||
                  row.turn !== turn ||
                  !(role === 'user' ? row.question : row.answer).includes(quote)
                )
                  throw Error('这段原话已变化，请重新搜索。');
                setView({ kind: 'source', row });
              } else edit(data[0], initial.suggestion);
            } else setRows(data);
          })
          .catch((e) => {
            if (live) {
              setRows([]);
              setError(errorMessage(e));
            }
          })
          .finally(() => {
            if (live) setBusy(false);
          });
      },
      needle ? 180 : 0,
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [caseId, id, profile, initial, needle, revision, list]);
  async function inspect(row: CaseNote) {
    setError('');
    setNotice('');
    setBusy(true);
    try {
      const [data] = await modelHistory.caseNotes(caseId, service, {
        action: 'source',
        session: row.session,
        turn: row.turn,
      });
      if (!data) throw Error('原对话已不可用。');
      setView({ kind: 'source', row: data });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  async function update(request: NoteRequest, message: string) {
    setBusy(true);
    setError('');
    try {
      const result = await modelHistory.caseNotes(caseId, service, request);
      setRows(result);
      changed();
      setInitial(undefined);
      setQuery('');
      setView({ kind: 'list' });
      setNotice(message);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  function back() {
    setError('');
    setNotice('');
    setInitial(undefined);
    setView({ kind: 'list' });
    setRevision((v) => v + 1);
  }
  const connectionLabel = [service.label, model].filter(Boolean).join(' · ');
  const tooLong = Array.from(text.trim()).length > 400;
  return (
    <Dialog
      title="本案要点"
      showFooter={false}
      className="ca-note-dialog"
      onClose={close}
      headerActions={
        list && (
          <button type="button" className="note-ledger" onClick={ledger}>
            证据摘录
          </button>
        )
      }
    >
      <div className="ca-notes">
        {view.kind === 'list' ? (
          <>
            <label className="note-search">
              <Search size={15} />
              <input
                type="search"
                maxLength={120}
                aria-label="搜索本案历史原话"
                placeholder="搜索本案历史问题或回答"
                value={query}
                onChange={(e) => {
                  setNotice('');
                  setQuery(e.target.value);
                  setInitial(undefined);
                }}
              />
            </label>
            <p className="note-guide">
              {needle ? (
                '仅在本机搜索，最多显示最近 30 轮匹配片段。点「查看原话」核对完整问答。'
              ) : (
                <>
                  选择「本轮查阅本案」才会带入已授权要点。当前连接为 {connectionLabel}。
                  {!reading && '当前只使用选中引用。'}
                </>
              )}
            </p>
            {busy ? (
              <p role="status">正在读取…</p>
            ) : (
              <>
                {notice && (
                  <p className="note-success" role="status">
                    {notice}
                  </p>
                )}
                {!error && !rows.length && (
                  <div className="note-empty">
                    <Bookmark size={22} />
                    <strong>{needle ? '没有找到相关问答' : '还没有保存要点'}</strong>
                    <p>
                      {needle
                        ? '换个关键词试试。'
                        : '从回答下方选择「记为本案要点」，或搜索一段历史问答。'}
                    </p>
                  </div>
                )}
                {rows.map((row) => (
                  <article key={row.session + ':' + row.turn} className="note-entry">
                    <div className="note-meta">
                      {row.version && <code>{row.version.slice(0, 8)}</code>}
                      <span>
                        {row.title} · 第 {row.turn + 1} 轮
                      </span>
                    </div>
                    {needle ? (
                      <>
                        {row.text?.toLocaleLowerCase().includes(needle.toLocaleLowerCase()) && (
                          <p>要点 · {row.text}</p>
                        )}
                        {row.question && <p>我 · {row.question}</p>}
                        {row.answer && <p>助手 · {row.answer}</p>}
                      </>
                    ) : (
                      <p>{row.text || row.question}</p>
                    )}
                    <div className="note-controls">
                      <button type="button" onClick={() => void inspect(row)}>
                        查看原话
                      </button>
                      {row.version && !needle && (
                        <>
                          <button type="button" onClick={() => edit(row)}>
                            更正
                          </button>
                          <button type="button" onClick={() => setView({ kind: 'forget', row })}>
                            撤回
                          </button>
                          <button
                            className="note-toggle"
                            type="button"
                            aria-pressed={row.enabled}
                            onClick={() =>
                              void update(
                                { action: 'share', version: row.version!, enabled: !row.enabled },
                                row.enabled
                                  ? '当前连接已停用这条要点。'
                                  : '已授权当前连接使用这条要点。',
                              )
                            }
                          >
                            {row.enabled ? '已允许 · 停用' : '允许当前连接使用'}
                          </button>
                        </>
                      )}
                    </div>
                  </article>
                ))}
                {!needle && rows.length > 0 && (
                  <p className="note-guide">
                    按问题中的相邻汉字、英文和编号匹配，匹配程度相同时优先近期更正。最多 6 条、4
                    KB。停用或撤回只影响后续引用，已发出的消息和原对话保留。
                  </p>
                )}
              </>
            )}
          </>
        ) : (
          <>
            <button type="button" className="note-back" disabled={busy} onClick={back}>
              <ChevronLeft size={15} />
              返回要点
            </button>
            {view.kind === 'source' && (
              <>
                {view.row.version && (
                  <div className="note-source">
                    <strong>本案要点 · {view.row.version.slice(0, 8)}</strong>
                    <p>{view.row.text}</p>
                  </div>
                )}
                <Source row={view.row} />
                <Button onClick={() => edit(view.row)}>
                  {view.row.version ? '更正要点' : '记为本案要点'}
                </Button>
              </>
            )}
            {view.kind === 'edit' && (
              <>
                <label className="note-field">
                  {view.row.version ? '更正要点' : '记为本案要点'}
                  <textarea
                    value={text}
                    rows={5}
                    autoFocus
                    placeholder="只保留下次办案需要的事实或要求，最多 400 字"
                    onChange={(e) => setText(e.target.value)}
                  />
                </label>
                <p className="note-guide">
                  {Array.from(text.trim()).length} / 400 · 保存后允许 {connectionLabel}{' '}
                  在本案后续查卷对话中使用。{view.row.version && '其他连接需重新授权。'}
                </p>
                {view.row.answer && (
                  <details>
                    <summary>核对原问答</summary>
                    <Source row={view.row} />
                  </details>
                )}
                <div className="note-buttons">
                  <Button variant="ghost" onClick={initial ? close : back} disabled={busy}>
                    取消
                  </Button>
                  <Button
                    disabled={busy || tooLong || !text.trim()}
                    onClick={() =>
                      void update(
                        {
                          action: 'save',
                          session: view.row.session,
                          turn: view.row.turn,
                          version: view.row.version,
                          text,
                        },
                        '已保存到本案要点。',
                      )
                    }
                  >
                    保存要点
                  </Button>
                </div>
              </>
            )}
            {view.kind === 'forget' && (
              <>
                <strong>从所有连接撤回这条要点？</strong>
                <p>{view.row.text}</p>
                <small>保留原对话，后续请求不再添加这条要点。</small>
                <div className="note-buttons">
                  <Button variant="ghost" disabled={busy} onClick={back}>
                    取消
                  </Button>
                  <Button
                    variant="danger"
                    disabled={busy}
                    onClick={() =>
                      void update({ action: 'forget', version: view.row.version! }, '已撤回要点。')
                    }
                  >
                    确认撤回
                  </Button>
                </div>
              </>
            )}
          </>
        )}
        {error && (
          <p role="alert">
            {error}{' '}
            <button type="button" onClick={back}>
              刷新列表
            </button>
          </p>
        )}
      </div>
    </Dialog>
  );
}
