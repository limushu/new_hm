import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ChevronRight,
  FolderOpen,
  Laptop,
  MessageSquarePlus,
  RefreshCw,
  Search,
} from 'lucide-react';
import type { Header, Index, RPC, Target } from '../../services/remote/contracts';
import { generalChatId } from '../../services/assistantTopics';
import Chat from './Chat';

type Props = { call: RPC; online: boolean; status: string; change: number; manage: () => void };
export default function Phone({ call, online, status, change, manage }: Props) {
  const [data, setData] = useState<Index>();
  const [error, setError] = useState('');
  const [selected, setSelected] = useState<Target>();
  const [query, search] = useState('');
  const [pending, only] = useState(false);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const [expanded, setExpanded] = useState(new Set<string>());
  const read = useCallback(async () => {
    if (!online || lock.current) return;
    setBusy(true);
    lock.current = true;
    try {
      const value = await call('index', {});
      setData(value);
      setError('');
    } catch (e) {
      setError(String(e));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }, [call, online]);
  useEffect(() => {
    if (selected || !online) return;
    const timer = setTimeout(() => void read(), 150);
    return () => clearTimeout(timer);
  }, [change, selected, online, read]);
  useEffect(() => {
    if (!online || selected) return;
    const timer = setInterval(() => void read(), 30000);
    return () => clearInterval(timer);
  }, [online, read, selected]);
  const open = (h: Header) => setSelected({ caseId: h.caseId, session: h.id });
  const active = data?.topics.filter((t) => t.running || t.waiting).length ?? 0;
  const room = data?.cases.find((c) => c.id === selected?.caseId);
  const q = query.trim().toLowerCase();
  if (room && data && selected)
    return (
      <Chat
        key={room.id}
        room={room}
        start={selected}
        index={data}
        call={call}
        change={change}
        online={online}
        status={status}
        back={() => setSelected(undefined)}
      />
    );
  return (
    <div className="remote-list">
      <div className="remote-tools">
        <button type="button" onClick={manage}>
          <Laptop />
          我的电脑 <i data-connected={online} />
          <small>{status}</small>
        </button>
        <button
          type="button"
          aria-label="刷新会话"
          disabled={!online || busy}
          onClick={() => void read()}
        >
          <RefreshCw className={busy ? 'remote-spin' : ''} />
        </button>
      </div>
      <label className="remote-search">
        <Search />
        <input
          type="search"
          placeholder="搜索案件或会话"
          aria-label="搜索案件或会话"
          value={query}
          onChange={(e) => search(e.target.value)}
        />
      </label>
      <div className="remote-tabs">
        <button type="button" aria-pressed={!pending} onClick={() => only(false)}>
          全部会话
        </button>
        <button type="button" aria-pressed={pending} onClick={() => only(true)}>
          进行中 {active || ''}
        </button>
      </div>
      {!online && <p role="status">请让电脑保持唤醒并运行案笺。连接恢复后会自动刷新。</p>}
      {error && <p role="alert">{error}</p>}
      {data?.partial && <p role="alert">部分会话暂时无法读取，请刷新。</p>}
      {data && !data.models.length && <p>请先在电脑的设置中连接模型。</p>}
      <div className="remote-groups">
        {!data && online && <p role="status">正在读取电脑上的会话…</p>}
        {data?.cases.map((c) => {
          const match = c.title.toLowerCase().includes(q);
          const topics = data.topics.filter(
            (t) =>
              t.caseId === c.id &&
              (!pending || t.running || t.waiting) &&
              (match || t.title.toLowerCase().includes(q)),
          );
          if ((pending || !match) && !topics.length) return null;
          const show = expanded.has(c.id) || !!q || pending;
          const rows = show ? topics : topics.slice(0, 4);
          return (
            <section key={c.id}>
              <header>
                <FolderOpen />
                <strong>{c.title}</strong>
                <button
                  type="button"
                  aria-label={'新建会话 · ' + c.title}
                  disabled={!online || !data.models.length}
                  onClick={() => setSelected({ caseId: c.id, session: '' })}
                >
                  <MessageSquarePlus />
                </button>
              </header>
              {rows.map((t) => (
                <button
                  type="button"
                  className="remote-topic"
                  key={t.id}
                  onClick={() => open(t)}
                  disabled={!online}
                >
                  <span>{t.title || '未命名会话'}</span>
                  <small data-active={t.waiting || t.running}>
                    {t.waiting
                      ? '待确认'
                      : t.running
                        ? '运行中'
                        : new Date(t.time).toLocaleDateString('zh-CN', {
                            month: 'numeric',
                            day: 'numeric',
                          })}
                  </small>
                  <ChevronRight />
                </button>
              ))}
              {topics.length > 4 && !q && !pending && (
                <button
                  type="button"
                  className="remote-more"
                  onClick={() => {
                    const next = new Set(expanded);
                    if (show) next.delete(c.id);
                    else next.add(c.id);
                    setExpanded(next);
                  }}
                >
                  {show ? '收起' : '查看全部 ' + topics.length + ' 条会话'}
                </button>
              )}
              {!rows.length && !pending && c.id === generalChatId && (
                <small>点右侧图标新建独立对话</small>
              )}
            </section>
          );
        })}
        {data && (pending || q) && <div className="remote-blank">没有符合条件的会话</div>}
      </div>
    </div>
  );
}
