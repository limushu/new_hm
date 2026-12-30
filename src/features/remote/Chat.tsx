import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ArrowUp,
  ChevronLeft,
  FileText,
  LoaderCircle,
  Paperclip,
  RefreshCw,
  Square,
  X,
} from 'lucide-react';
import { base64url } from 'jose';
import type { Index, Room, RPC, Target, Thread } from '../../services/remote/contracts';
import { limit } from '../../services/remote/files';
import { lastExchange } from '../../services/assistantTopics';
import { DecisionCard } from '../research/dsh/Decision';
import { Transcript } from '../research/dsh/Transcript';
import { historyView } from '../research/dsh/conversation';
import Preview from './Preview';
import '../research/dsh/dsh.css';
import './remote.css';

type Props = {
  room: Room;
  index: Index;
  start: Target;
  call: RPC;
  change: number;
  online: boolean;
  status: string;
  back: () => void;
};
function merge(old: Thread | undefined, next: Thread, earlier = false): Thread {
  if (!old || old.header.id !== next.header.id) return next;
  if (earlier) return { ...old, entries: [...next.entries, ...old.entries], offset: next.offset };
  // Each relay frame deserializes the question again. The SDK's composer
  // ties its selection and free-text draft to the identity of this array.
  const pending = next.pending.map((decision) => {
    if (decision.kind !== 'question') return decision;
    const prior = old.pending.find((d) => d.id === decision.id);
    return prior && JSON.stringify(prior) === JSON.stringify(decision) ? prior : decision;
  });
  if (next.offset >= old.offset && next.offset <= old.offset + old.entries.length)
    return {
      ...next,
      pending,
      entries: [...old.entries.slice(0, next.offset - old.offset), ...next.entries],
      offset: old.offset,
    };
  return { ...next, pending };
}
export default function Chat({ room, index, start, call, change, online, status, back }: Props) {
  const initial = index.topics.find((h) => h.id === start.session && h.caseId === room.id);
  const [target, go] = useState(start);
  const [thread, show] = useState<Thread>();
  const [busy, setBusy] = useState(false);
  const [preview, inspect] = useState('');
  const [text, edit] = useState('');
  const [file, attach] = useState<File>();
  const [error, report] = useState('');
  const [options, setOptions] = useState<string[]>([]);
  const [provider, choose] = useState(initial?.provider ?? index.models[0]?.id);
  const [model, pick] = useState(initial?.model ?? index.models[0]?.model);
  const [echo, setEcho] = useState('');
  const d = index.models.find((m) => m.id === provider);
  const running = !!thread?.header.running;
  const scroll = useRef<HTMLDivElement>(null),
    follow = useRef(true);
  const snapshot = useRef<Thread | undefined>(undefined);
  const outstanding = useRef(false),
    again = useRef(false),
    epoch = useRef(0);
  const active = useRef(false);
  const ready = online && (!target.session || !!thread) && !busy;
  const refresh = useCallback(
    async (earlier = false) => {
      if (!online || !target.session || document.visibilityState === 'hidden') return;
      if (outstanding.current) {
        again.current = true;
        return;
      }
      const version = epoch.current;
      outstanding.current = true;
      try {
        do {
          again.current = false;
          const old = snapshot.current;
          const next = await call('read', {
            ...target,
            ...(earlier ? { before: old?.offset } : { cursor: old?.cursor }),
          });
          if (version !== epoch.current) return;
          const merged = merge(old, next, earlier);
          snapshot.current = merged;
          const el = scroll.current;
          const height = el?.scrollHeight ?? 0;
          show(merged);
          if (earlier && el)
            requestAnimationFrame(() => {
              el.scrollTop += el.scrollHeight - height;
            });
          if (
            !earlier &&
            merged.entries.some((e) => e.kind === 'user') &&
            (!next.header.running || next.entries.some((e) => e.kind === 'user'))
          )
            setEcho('');
          earlier = false;
        } while (again.current);
      } catch (e) {
        if (version === epoch.current) report(String(e));
      } finally {
        if (version === epoch.current) outstanding.current = false;
      }
    },
    [call, target, online],
  );
  useEffect(() => {
    void refresh();
    const resume = () => void refresh();
    document.addEventListener('visibilitychange', resume);
    const timer = setInterval(resume, running ? 4500 : 24000);
    return () => {
      epoch.current++;
      outstanding.current = false;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', resume);
    };
  }, [refresh, running]);
  useEffect(() => {
    if (change) void refresh();
  }, [change, refresh]);
  useLayoutEffect(() => {
    if (follow.current && scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight;
  }, [thread, echo]);
  const run = async (fn: () => Promise<void>) => {
    if (active.current) return;
    active.current = true;
    setBusy(true);
    report('');
    try {
      await fn();
    } catch (e) {
      report(e instanceof Error ? e.message : String(e));
    } finally {
      active.current = false;
      setBusy(false);
    }
  };
  const submit = (command?: string) =>
    void run(async () => {
      if (!ready || (!command && !text.trim() && !file)) return;
      const message = command ?? text.trim();
      follow.current = true;
      if (!command) setEcho(message || file?.name || '正在发送附件');
      try {
        const next = await call('send', {
          ...target,
          text: message,
          provider,
          model,
          file:
            !command && file
              ? {
                  name: file.name,
                  data: base64url.encode(new Uint8Array(await file.arrayBuffer())),
                }
              : undefined,
        });
        if (!command) {
          edit('');
          attach(undefined);
        }
        if (next.session !== target.session) {
          snapshot.current = undefined;
          show(undefined);
          go(next);
        } else await refresh();
      } catch (e) {
        setEcho('');
        throw e;
      }
    });
  const chooseProvider = (id: string) => {
    const entry = index.models.find((m) => m.id === id);
    if (entry) {
      choose(id);
      pick(entry.model);
      setOptions([]);
    }
  };
  const goal = thread?.goal;
  const pending = thread?.pending[0];
  const tokens = thread?.usage?.turn;
  const rows = thread?.entries ?? [];
  const reply = useCallback(
    async (id: string, value: unknown) => {
      await call('decide', { ...target, id, value });
      await refresh();
    },
    [call, target, refresh],
  );
  const appendDraft = useCallback((s: string) => edit((v) => v + s), []);
  return (
    <div className="dsh remote-chat">
      <div className="remote-tools">
        <button type="button" aria-label="返回全部会话" onClick={back}>
          <ChevronLeft />
        </button>
        <div>
          <strong>{thread?.header.title || initial?.title || '新会话'}</strong>
          <small>
            <i data-connected={online} />
            {room.title} · {status}
          </small>
        </div>
        <button
          type="button"
          aria-label="刷新消息"
          disabled={!online}
          onClick={() => {
            report('');
            void refresh();
          }}
        >
          <RefreshCw />
        </button>
      </div>
      <div
        ref={scroll}
        className="remote-scroll"
        onScroll={(e) => {
          const v = e.currentTarget;
          follow.current = v.scrollHeight - v.scrollTop - v.clientHeight < 64;
        }}
      >
        {!!thread?.offset && (
          <button type="button" className="remote-more" onClick={() => void refresh(true)}>
            查看更早的消息
          </button>
        )}
        {!target.session && !echo && (
          <div className="remote-start">
            <strong>{room.title}</strong>
            <p>消息和附件将在电脑上处理</p>
          </div>
        )}
        {target.session && !thread && online && !error && <p role="status">正在读取电脑会话…</p>}
        {rows.length > 0 && (
          <div className="dsh-content">
            <Transcript
              rows={rows}
              view={historyView(rows)}
              running={running}
              ctx={{
                caseId: room.id,
                route: { connection: '', provider, model },
                session: target.session,
                materials: new Map(),
                previewWord: () => {},
                onReceipt: () => {},
              }}
              remoteOutput={(path, label) => (
                <button
                  type="button"
                  className="remote-output"
                  key={path}
                  onClick={() => inspect(path)}
                >
                  <FileText />
                  {label || path.split('/').at(-1)}
                </button>
              )}
            />
          </div>
        )}
        {echo && <div className="remote-echo">{echo}</div>}
        {online && (running || echo) && !pending && (
          <p role="status" className="remote-progress">
            <LoaderCircle className="remote-spin" />
            {busy ? '正在发送…' : thread?.phase || '正在处理…'}
          </p>
        )}
        {thread?.queued.map((msg, i) => (
          <p key={i}>排队中 · {msg}</p>
        ))}
      </div>
      {pending && (
        <fieldset className="remote-decision" disabled={!online}>
          <strong>待确认 · {room.title}</strong>
          <DecisionCard
            key={pending.id}
            item={pending}
            send={reply}
            model={thread!.header.model}
            append={appendDraft}
          />
        </fieldset>
      )}
      {!online && <p role="status">正在重连电脑。任务由电脑继续执行，消息不会自动重发。</p>}
      {error && <p role="alert">{error}</p>}
      {goal && goal.phase !== 'complete' && (
        <div className="remote-goal">
          <span>{goal.objective}</span>
          <button
            type="button"
            disabled={!ready || !!pending}
            onClick={() => submit(goal.phase === 'active' ? '/goal pause' : '/goal resume')}
          >
            {goal.phase === 'active' ? '暂停目标' : '继续目标'}
          </button>
        </div>
      )}
      {!!thread && thread.header.provider !== provider && (
        <div className="remote-goal">
          切换服务后保留原会话。
          <button type="button" onClick={() => edit((lastExchange(rows) ?? '') + text)}>
            引用上一轮
          </button>
        </div>
      )}
      <div className="remote-compose">
        {file && (
          <button
            className="remote-output"
            type="button"
            disabled={busy}
            onClick={() => attach(undefined)}
          >
            {file.name}
            <X />
          </button>
        )}
        <textarea
          placeholder={running ? '补充消息，发送后排队' : '给电脑上的助手发消息'}
          aria-label="远程消息"
          rows={2}
          value={text}
          disabled={busy}
          onChange={(e) => edit(e.target.value)}
        />
        <div>
          <label aria-label="选择附件" className="remote-attach">
            <Paperclip />
            <input
              type="file"
              aria-label="上传附件"
              hidden
              disabled={busy || provider === 'zhihe-main'}
              accept=".doc,.docx,.pdf,.md,.txt,.jpg,.jpeg,.png,.webp"
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = '';
                if (!f) return;
                if (!f.size || f.size > limit) {
                  report('请选择 8 MB 以内的非空文件');
                  return;
                }
                report('');
                attach(f);
              }}
            />
          </label>
          <select
            disabled={!ready || running || !!pending}
            aria-label="模型服务"
            value={provider}
            onChange={(e) => chooseProvider(e.target.value)}
          >
            {index.models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
          {d?.id !== 'zhihe-main' &&
            (options.length ? (
              <select
                disabled={!ready || running || !!pending}
                aria-label="选择模型"
                value={model}
                onChange={(e) => pick(e.target.value)}
              >
                {[...new Set([model, ...options])].map((m) => (
                  <option key={m}>{m}</option>
                ))}
              </select>
            ) : (
              <button
                type="button"
                className="remote-model"
                disabled={!ready || running || !!pending}
                onClick={() =>
                  void run(async () => {
                    const list = await call('choices', { caseId: room.id, provider });
                    setOptions(list);
                    if (list.length < 2) report('当前连接仅有一个可选模型');
                  })
                }
              >
                {model} ﹀
              </button>
            ))}
          {running && (
            <button
              type="button"
              aria-label="停止任务"
              disabled={!online}
              onClick={() =>
                void call('stop', target)
                  .then(() => refresh())
                  .catch((e) => report(String(e)))
              }
            >
              <Square fill="currentColor" />
            </button>
          )}
          {(!running || text || file) && (
            <button
              type="button"
              aria-label="发送消息"
              className="remote-send"
              disabled={!ready || !!pending || (!text.trim() && !file)}
              onClick={() => submit()}
            >
              <ArrowUp />
            </button>
          )}
        </div>
      </div>
      {!!tokens && (
        <small className="remote-usage">
          {tokens.calls} 次调用 · 未缓存 {tokens.uncachedInputTokens.toLocaleString()} · 输出{' '}
          {tokens.outputTokens.toLocaleString()}
        </small>
      )}
      {preview && (
        <Preview
          call={call}
          target={target}
          room={room}
          item={preview}
          close={() => {
            inspect('');
            void refresh();
          }}
        />
      )}
    </div>
  );
}
