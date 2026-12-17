import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowUp,
  BookOpen,
  Check,
  ChevronDown,
  Files,
  History,
  LoaderCircle,
  Square,
  SquarePen,
  X,
  Settings2,
  FolderOpen,
  PanelLeft,
  ChevronLeft,
} from 'lucide-react';
import {
  harness,
  type Route,
  type EventData,
  type Decision,
  type Entry,
  type History as Saved,
} from '../../../services/dsh';
import type { AssistantNavigation } from '../caseAssistant';
import type { ModelChoice } from '../../../services/modelChat';
import { resolveSubmitMode } from '../../../../desktop/dsh/ui/submission-policy';
import bar from '../../../../desktop/dsh/ui/InputBar.module.css';
import { DecisionCard } from './Decision';
import { VoiceInput } from '../../../components/VoiceTextArea';
import { modelChat, type ResourceCollection, type SkillBase } from '../../../services/modelChat';
import ResourceLibrary from '../ResourceLibrary';
import { Transcript } from './Transcript';
import './dsh.css';

type Props = {
  caseId: string;
  title?: string;
  route: Route;
  navigation: AssistantNavigation;
  onBusy: (busy: boolean) => void;
  onClose?: () => void;
  onServices: () => void;
  onPrevious: () => void;
  models: (service: string) => Promise<ModelChoice[]>;
  choose: (service: string, model: string) => Promise<void>;
};
const reason: Record<string, string> = {
  dsh_runtime_install: '无法解包本机运行环境，请检查磁盘空间和写入权限。',
  dsh_runtime_missing: '安装文件缺少 DSH 运行环境，请使用完整安装包修复。',
  dsh_runtime_checksum: '安装文件校验失败。请从正式发布页重新安装。',
  dsh_runtime_exit: 'DSH 已退出，可重新打开会话后继续。',
  dsh_session_busy: '上一轮正在退出，请稍后重试。',
  dsh_session_closed: '当前会话已关闭，请从历史记录恢复。',
};
type Host = { id: string; session: string };
export default function DshChat({
  caseId,
  route,
  title,
  navigation,
  onBusy,
  onClose,
  onServices,
  onPrevious,
  models,
  choose,
}: Props) {
  const [panel, show] = useState<'history' | 'models' | 'skills' | 'cases' | 'menu'>();
  const [saved, setSaved] = useState<Saved>({ rows: [], skills: [] });
  const [libraries, setLibraries] = useState<ResourceCollection[]>([]);
  const [library, openLibrary] = useState<SkillBase>();
  const [listening, listen] = useState(false);
  const [choices, setChoices] = useState<ModelChoice[]>([]);
  const [rows, log] = useState<Entry[]>([]);
  const [draft, edit] = useState('');
  const [busy, setBusy] = useState(false);
  const [phase, setPhase] = useState('');
  const [error, report] = useState('');
  const [questions, ask] = useState<Decision[]>([]);
  const [queued, queue] = useState<string[]>([]);
  const [filter, search] = useState('');
  const live = useRef<Host | undefined>(undefined);
  const recorded = useRef(false);
  const session = useRef<string | undefined>(undefined);
  const generation = useRef(0);
  const ready = useRef(false);
  const inbox = useRef(new Map<string, string>());
  const input = useRef<HTMLTextAreaElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const question = questions[0];
  const append = useCallback((s: string) => {
    edit((prev) => (prev && prev !== '/' ? prev + '\n' + s : s));
    show(undefined);
    requestAnimationFrame(() => input.current?.focus());
  }, []);
  const answer = useCallback(async (id: string, value: unknown) => {
    if (!live.current) throw Error('会话已结束');
    await harness.dispatch(live.current.id, { type: 'answer', id, value });
  }, []);
  function close() {
    generation.current++;
    const run = live.current;
    if (!recorded.current) session.current = undefined;
    live.current = undefined;
    ready.current = false;
    if (run) void harness.close(run.id);
    inbox.current.clear();
  }
  function stop() {
    close();
    setBusy(false);
    setPhase('');
    ask([]);
    queue([]);
    report('已停止本轮。已保存的文件和技能仍然保留。');
  }
  useEffect(
    () => () => {
      close();
      onBusy(false);
    },
    [onBusy],
  );
  useEffect(() => {
    onBusy(busy || !!question || listening);
  }, [busy, question, listening, onBusy]);
  useEffect(() => {
    const el = scroller.current;
    if (el && (stick.current || question)) el.scrollTop = el.scrollHeight;
  }, [rows, phase, question, queued, error]);
  useEffect(() => {
    const el = input.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = Math.min(180, Math.max(46, el.scrollHeight)) + 'px';
  }, [draft, question, panel]);
  useEffect(() => {
    if (panel === 'history' || panel === 'skills') {
      if (panel === 'skills')
        void modelChat
          .resources(caseId, { action: 'collections' })
          .then((v) => {
            if (v.kind === 'collections') setLibraries(v.rows);
          })
          .catch((e) => report(String(e)));
      let current = true;
      void harness
        .history(caseId, route)
        .then((s) => {
          if (current) setSaved(s);
        })
        .catch((e) => report(String(e)));
      return () => {
        current = false;
      };
    }
    if (panel === 'models')
      void models(route.provider)
        .then(setChoices)
        .catch((e) => report(String(e)));
  }, [panel, caseId, route.connection]);
  function failed(e: unknown) {
    const text = String(e);
    report(reason[text] ?? text);
    setBusy(false);
    setPhase('');
    ask([]);
    queue([]);
    const restore = [...inbox.current.values()].join('\n');
    if (restore) edit((s) => s || restore);
    close();
  }
  function deliver(id: string, text: string) {
    if (!live.current) return;
    const g = generation.current;
    void harness.dispatch(live.current.id, { type: 'query', id, text }).catch((e) => {
      if (g === generation.current) failed(e);
    });
  }
  function receive(e: EventData) {
    if (e.type === 'ready') {
      ready.current = true;
      for (const [id, text] of inbox.current) deliver(id, text);
      setPhase('正在处理…');
    } else if (e.type === 'accepted') inbox.current.delete(e.id!);
    else if (e.type === 'entry') {
      recorded.current = true;
      if (e.kind === 'user')
        queue((q) => q.filter((t, i) => t !== e.text || i !== q.indexOf(e.text!)));
      if (
        e.kind === 'assistant' ||
        e.kind === 'tool' ||
        e.kind === 'result' ||
        e.kind === 'receipt'
      )
        setPhase('');
      log((items) => [...items, e]);
    } else if (e.type === 'status') {
      setBusy(e.status === 'running');
      if (e.status === 'idle') {
        setPhase('');
        queue([]);
      }
    } else if (e.type === 'ask') {
      show(undefined);
      ask((items) => [...items, e]);
      setPhase('');
    } else if (e.type === 'settled' || e.type === 'cancel') {
      ask((items) => items.filter((q) => q.id !== e.id && q.call !== e.id));
      setPhase('');
    } else if (e.type === 'phase') setPhase(e.text ?? '');
    else if (e.type === 'command') {
      if (e.text)
        log((items) =>
          items.at(-1)?.text === e.text
            ? items
            : [...items, { type: 'entry', kind: 'assistant', time: Date.now(), text: e.text }],
        );
      setBusy(false);
      setPhase('');
      queue([]);
    } else if (e.type === 'fatal' || e.type === 'failure') failed(e.text ?? '本轮未完成。');
  }
  function submit(accelerated = false) {
    const text = draft.trim();
    if (!text || questions.length || listening) return;
    const mode = resolveSubmitMode('queue', busy, accelerated ? 'accelerated' : 'enter', false);
    if (mode !== 'queue') return;
    const id = crypto.randomUUID();
    inbox.current.set(id, text);
    stick.current = true;
    edit('');
    report('');
    show(undefined);
    setBusy(true);
    queue((q) => [...q, text]);
    if (ready.current) {
      deliver(id, text);
      return;
    }
    if (live.current || inbox.current.size > 1) return;
    setPhase('正在启动 DSH…');
    const g = ++generation.current;
    const early: EventData[] = [];
    void harness
      .open(caseId, route, session.current, (e) => {
        if (g !== generation.current) return;
        if (live.current) receive(e);
        else early.push(e);
      })
      .then((host) => {
        if (g !== generation.current) return harness.close(host.id);
        live.current = host;
        session.current = host.session;
        for (const event of early) receive(event);
      })
      .catch((e) => {
        if (g === generation.current) failed(e);
      });
  }
  async function topic(id?: string) {
    if (busy || question) return;
    close();
    const g = generation.current;
    session.current = id;
    recorded.current = !!id;
    show(undefined);
    log([]);
    edit('');
    report('');
    queue([]);
    ask([]);
    setPhase('');
    stick.current = true;
    if (id) {
      try {
        const result = await harness.load(caseId, route, id);
        if (g === generation.current) log(result.rows);
      } catch (e) {
        if (g === generation.current) failed(e);
      }
    }
    input.current?.focus();
  }
  const toggle = (p: typeof panel) => {
    show(panel === p ? undefined : p);
    search('');
  };
  const current = rows.find((r) => r.kind === 'title')?.text;
  const locked = busy || !!question || listening;
  return (
    <section className="dsh" aria-label="DSH 案件助手">
      {library && (
        <ResourceLibrary
          intent={{ action: 'browse', base: library }}
          caseId={caseId}
          caseTitle={title}
          cases={navigation.cases}
          close={() => openLibrary(undefined)}
          open={(target, id) => navigation.openCase?.(target, 'materials', id)}
          changed={() => show(undefined)}
          refresh={() => show(undefined)}
        />
      )}

      <header>
        <button title="在案件间切换" disabled={locked} onClick={() => toggle('cases')}>
          <PanelLeft size={18} />
          <span>{title ?? '独立对话'}</span>
          <ChevronDown size={14} />
        </button>
        <span className="dsh-current">{current ?? '案件助手'}</span>
        <button disabled={locked} onClick={() => void topic()} title="新会话" aria-label="新会话">
          <SquarePen size={18} />
        </button>
        <button
          disabled={locked}
          onClick={() => toggle('history')}
          title="历史会话"
          aria-label="历史会话"
        >
          <History size={18} />
        </button>
        <button onClick={() => toggle('skills')} title="技能">
          <BookOpen size={18} />
          技能
        </button>
        {onClose && (
          <button disabled={locked} aria-label="关闭案件助手" onClick={onClose}>
            <X size={19} />
          </button>
        )}
      </header>
      {panel && (
        <aside className="dsh-panel" aria-label="会话选项">
          <header>
            <strong>
              {
                {
                  history: '历史会话',
                  models: '切换模型',
                  skills: '我的技能',
                  cases: '选择案件',
                  menu: '会话工具',
                }[panel]
              }
            </strong>
            <button aria-label="收起" onClick={() => show(undefined)}>
              <X size={17} />
            </button>
          </header>
          {panel === 'history' && (
            <>
              <small>
                {route.model} · {title ?? '独立对话'}
              </small>
              {saved.rows.map((row) => (
                <button key={row.session} onClick={() => void topic(row.session)}>
                  {row.title}
                </button>
              ))}
              {!saved.rows.length && <p>这里会保存当前模型的会话。</p>}
              <button onClick={onPrevious}>
                <ChevronLeft size={16} />
                查看旧版会话和工具
              </button>
            </>
          )}
          {panel === 'skills' && (
            <>
              <small>此账户在本机保存的 DSH 技能</small>
              {saved.skills.map((s) => (
                <details key={s.name}>
                  <summary>{s.name}</summary>
                  <div className="dsh-preview">{s.body}</div>
                  <button onClick={() => append('请使用 ' + s.name + ' 技能，')}>
                    在对话中使用
                  </button>
                </details>
              ))}
              {!saved.skills.length && <p>保存后可直接说出技能名称来使用。</p>}
              <button onClick={() => append('请帮我创建一个可重复使用的技能，')}>创建技能</button>
              <small>模板库</small>
              {libraries.map((l) => (
                <button
                  key={l.base.id}
                  onClick={() => {
                    show(undefined);
                    openLibrary(l.base);
                  }}
                >
                  {l.title} · {l.count} 份
                </button>
              ))}
              <button onClick={() => append('请查找可复用的模板，待我勾选后保存到模板库。')}>
                从本机查找模板
              </button>
            </>
          )}
          {panel === 'models' && (
            <>
              {choices.map((c) => (
                <button
                  key={c.id}
                  onClick={() =>
                    void choose(route.provider, c.id)
                      .then(() => show(undefined))
                      .catch((e) => report(String(e)))
                  }
                >
                  {c.id === route.model && <Check size={15} />}
                  {c.name}
                </button>
              ))}
              <button onClick={onServices}>
                <Settings2 size={16} />
                模型与服务
              </button>
            </>
          )}
          {panel === 'cases' && (
            <>
              <input
                type="search"
                placeholder="搜索案件"
                value={filter}
                onChange={(e) => search(e.target.value)}
              />
              <button
                onClick={() => {
                  show(undefined);
                  navigation.enter(null, false);
                }}
              >
                独立对话
              </button>
              {navigation.cases
                .filter((c) => (c.title + c.detail).includes(filter))
                .map((c) => (
                  <button
                    key={c.id}
                    onClick={() => {
                      show(undefined);
                      navigation.enter(c.id, false);
                    }}
                  >
                    {c.title}
                    <small>{c.detail}</small>
                  </button>
                ))}
            </>
          )}
          {panel === 'menu' && (
            <>
              <button onClick={() => toggle('skills')}>
                <BookOpen size={16} />
                使用技能
              </button>
              <button onClick={() => toggle('cases')} disabled={locked}>
                <FolderOpen size={16} />
                选择案件
              </button>
              <button onClick={onServices} disabled={locked}>
                <Settings2 size={16} />
                模型与服务
              </button>
              <button onClick={onPrevious} disabled={locked}>
                <History size={16} />
                旧版会话和工具
              </button>
            </>
          )}
        </aside>
      )}
      <div
        className="dsh-scroll"
        ref={scroller}
        onClick={() => show(undefined)}
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 90;
        }}
      >
        <div className="dsh-content">
          <Transcript
            rows={rows}
            running={busy}
            open={
              navigation.openCase
                ? (id) => navigation.openCase?.(caseId, 'materials', id)
                : undefined
            }
          />
          {queued.map((m, i) => (
            <div key={i} className="dsh-user">
              {m}
              <small>{busy && rows.length ? '已排队' : '正在发送…'}</small>
            </div>
          ))}
          {busy && !question && (
            <div className="dsh-status" role="status">
              <LoaderCircle size={15} className="dsh-loading" />
              {phase || '处理中…'}
            </div>
          )}
          {error && <p role="alert">{error}</p>}
        </div>
      </div>
      <div className={'dsh-bottom' + (!rows.length && !busy && !error ? ' dsh-empty' : '')}>
        {!rows.length && !busy && !error && (
          <h2>{title ? '这个案件需要我帮你做什么？' : '有什么可以帮你？'}</h2>
        )}
        {question ? (
          <>
            <div className="dsh-wait">
              <span>等待你回答{questions.length > 1 ? ' · ' + questions.length + ' 项' : ''}</span>
              <button onClick={stop}>停止任务</button>
            </div>
            <DecisionCard
              caseId={caseId}
              key={question.id}
              item={question}
              send={answer}
              append={append}
              model={route.model}
            />
          </>
        ) : (
          <div className={bar.root}>
            <div className={bar.card}>
              <textarea
                aria-label="向案件助手提问"
                ref={input}
                value={draft}
                rows={2}
                placeholder={
                  busy ? '补充消息，按 Enter 排队…' : '提问，输入 @ 选择案件，/ 选择技能'
                }
                onChange={(e) => {
                  const v = e.target.value;
                  if (!busy && v === '@') {
                    toggle('cases');
                    edit('');
                    return;
                  }
                  if (v === '/') show('skills');
                  else if (panel === 'skills' && draft === '/') show(undefined);
                  edit(v);
                }}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                  if (e.key === 'Enter' && !e.shiftKey && !e.altKey) {
                    e.preventDefault();
                    submit(e.ctrlKey || e.metaKey);
                  }
                  if (e.key === 'Escape') show(undefined);
                }}
              />
              <div className={bar.row}>
                <div className={bar.tools}>
                  <button title="会话工具" aria-label="会话工具" onClick={() => toggle('menu')}>
                    <Files size={18} />
                  </button>
                  <button disabled={locked} onClick={() => toggle('models')} title="切换模型">
                    <span>{route.model}</span>
                    <ChevronDown size={14} />
                  </button>
                </div>
                <div className={bar.trailing}>
                  <small>DSH</small>
                  <VoiceInput
                    compact
                    value={draft}
                    onValueChange={edit}
                    onVoiceActivity={listen}
                    disabled={busy}
                  />
                  {busy && (
                    <button aria-label="停止任务" className={bar.primary} onClick={stop}>
                      <Square size={15} fill="currentColor" />
                    </button>
                  )}
                  {(!busy || draft.trim()) && (
                    <button
                      className={bar.primary}
                      disabled={!draft.trim() || listening}
                      onClick={() => submit()}
                      aria-label={busy ? '排队发送' : '发送'}
                    >
                      <ArrowUp size={19} />
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
