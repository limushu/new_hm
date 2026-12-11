import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Copy,
  ArrowUpRight,
  BookOpenText,
  Check,
  CheckCheck,
  ChevronDown,
  ClipboardList,
  FileText,
  ListChecks,
  ListTree,
  LoaderCircle,
  NotebookPen,
  PanelTopOpen,
  ScanLine,
  SquarePen,
  X,
} from 'lucide-react';
import Button from '../../components/Button';
import { useAction } from '../../components/useAction';
import { useModelConversation } from './useModelConversation';
import {
  caseContext,
  confirmWork,
  proposeWork,
  starters,
  type CaseWork,
  type ContextPart,
  type WorkDraft,
} from './caseAssistant';
import { officialChat, type ModelStatus, type Connection } from '../../services/modelChat';
import ChatComposer from './ChatComposer';
import WorkDraftEditor from './WorkDraftEditor';
import './case-assistant.css';

const actions = [ListTree, ScanLine, ListChecks];
const statusText: Record<ModelStatus, string> = {
  ready: '已连接',
  closed: '未连接',
  login: '等待登录',
  loading: '正在连接',
  unsupported: '当前平台不支持',
  configure: '需要配置',
};
export default function CaseChat({
  caseId,
  work,
  onBusy,
  service = officialChat,
  onConfigure,
  standalone = false,
  onClose,
  onServices,
  chooseCase,
}: {
  caseId: string;
  work?: CaseWork;
  onBusy?: (busy: boolean) => void;
  service?: Connection;
  onConfigure?: () => void;
  standalone?: boolean;
  onClose?: () => void;
  onServices?: () => void;
  chooseCase?: () => void;
}) {
  const website = service.login === 'website',
    openLabel = website ? '打开智合官方登录页' : '配置模型连接',
    detailsLabel = website ? '查看智合工作台' : '查看模型连接';
  const [refs, setRefs] = useState<ContextPart[]>([]),
    [account, setAccount] = useState(false);
  const [draft, setDraft] = useState<(WorkDraft & { index: number }) | null>(null);
  const stream = useRef<HTMLDivElement>(null);
  const [copied, setCopied] = useState<number | null>(null);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(copyTimer.current), []);
  async function copyAnswer(answer: string, i: number) {
    await navigator.clipboard.writeText(answer);
    setCopied(i);
    clearTimeout(copyTimer.current);
    copyTimer.current = setTimeout(() => setCopied(null), 1800);
  }
  const a = useAction(),
    { setError } = a;
  const options = useMemo(() => (work ? caseContext(work) : []), [work?.item, work?.data]);
  const chat = useModelConversation({
    caseId,
    service,
    refs,
    onBusy,
    setError,
    beforeSend: () => {
      setRefs([]);
      setAccount(false);
    },
    restore: setRefs,
    afterSend: () => setDraft(null),
  });
  const {
    status,
    question,
    setQuestion,
    turns,
    pending,
    partial,
    stopping,
    uncertain,
    send,
    collect,
  } = chat;
  useEffect(() => {
    if (stream.current && (turns.length || pending))
      stream.current.scrollTop = stream.current.scrollHeight;
  }, [turns.length, pending]);
  useEffect(() => {
    if (draft)
      stream.current?.querySelector<HTMLElement>('.ca-draft textarea,.ca-draft input')?.focus();
  }, [draft?.id]);
  useEffect(() => {
    if (!account) return;
    const close = (e: PointerEvent) => {
      if (!(e.target as Element).closest('.ca-account,.ca-status')) setAccount(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setAccount(false);
      }
    };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', key, true);
    return () => {
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('keydown', key, true);
    };
  }, [account]);
  function clearEditor() {
    setDraft(null);
    setRefs([]);
  }
  async function open() {
    if (website) await chat.connect();
    else onConfigure?.();
    setAccount(false);
  }
  async function saveDraft() {
    if (!draft || !work) return;
    await confirmWork(work, draft);
    const next = turns.map((turn, index) =>
      index !== draft.index
        ? turn
        : {
            ...turn,
            receipts: {
              ...turn.receipts,
              [draft.kind]: draft.kind === 'record' ? '已存为工作记录' : '已添加到本案待办',
            },
          },
    );
    chat.replace(next);
    setDraft(null);
  }
  const empty = !turns.length && !pending;
  return (
    <section
      className={
        'case-assistant' + (standalone ? ' ca-standalone' : '') + (empty ? ' ca-empty' : '')
      }
      aria-label={service.label + '普通对话'}
    >
      <header className="ca-header">
        <div className="ca-identity">
          <BookOpenText size={18} aria-hidden="true" />
          <strong>案件助手</strong>
          {work && (
            <span className="ca-case-name" title={work.item.title}>
              {work.item.title}
            </span>
          )}
          {chooseCase && (
            <button
              type="button"
              className="ca-context-trigger"
              disabled={a.busy}
              onClick={chooseCase}
            >
              选择案件
            </button>
          )}
        </div>
        <div className="ca-head-tools">
          <button
            type="button"
            className="ca-status"
            aria-label={service.label + '连接 · ' + statusText[status]}
            title={statusText[status]}
            aria-expanded={account}
            onClick={() => setAccount(!account)}
          >
            <i data-ready={status === 'ready'} aria-hidden="true" />
            <span>{service.label}</span>
            <ChevronDown size={13} />
          </button>
          {(turns.length > 0 || uncertain) && (
            <button
              type="button"
              className="ca-icon"
              title="开始新话题"
              aria-label="开始新话题"
              disabled={a.busy}
              onClick={() =>
                void a.run(async () => {
                  await chat.reset();
                  clearEditor();
                })
              }
            >
              <SquarePen size={18} />
            </button>
          )}
          {onClose && (
            <button
              type="button"
              aria-label="关闭"
              title="关闭"
              className="ca-icon"
              disabled={a.busy}
              onClick={onClose}
            >
              <X size={18} />
            </button>
          )}
        </div>
        {account && (
          <div className="ca-account">
            <strong>
              {service.label} · {statusText[status]}
            </strong>
            {onServices && (
              <Button
                variant="ghost"
                disabled={a.busy}
                onClick={() => {
                  setAccount(false);
                  onServices();
                }}
              >
                切换模型与服务
              </Button>
            )}
            <p>
              {website
                ? '登录在智合官方窗口完成。额度以主站提示为准。'
                : '使用本机保存的模型配置和凭据。'}
            </p>
            <Button
              variant="ghost"
              icon={PanelTopOpen}
              disabled={a.busy || status === 'unsupported'}
              onClick={() => void a.run(open)}
            >
              {status === 'ready' ? detailsLabel : openLabel}
            </Button>
            {website && status === 'ready' && (
              <Button
                variant="ghost"
                disabled={a.busy}
                onClick={() =>
                  void a.run(async () => {
                    await chat.disconnect();
                    clearEditor();
                    setAccount(false);
                  })
                }
              >
                断开本机连接
              </Button>
            )}
          </div>
        )}
      </header>
      <div className="ca-scroll" ref={stream} aria-label="对话内容">
        {empty ? (
          <div className="ca-welcome">
            <span className="ca-welcome-mark">
              <BookOpenText size={25} />
            </span>
            <h2>{work ? '这个案件，想从哪里开始？' : '今天想讨论什么？'}</h2>
          </div>
        ) : (
          <div className="ca-messages" role="log" aria-live="polite">
            {turns.map((t, i) => (
              <article
                key={i}
                className="ca-turn research-turn"
                aria-label={'第 ' + (i + 1) + ' 轮'}
              >
                <div className="ca-question">
                  <span className="ca-sr">我问</span>
                  {t.question}
                  {t.refs.length > 0 && (
                    <small>
                      <FileText size={12} />
                      {t.refs.join('、')}
                    </small>
                  )}
                </div>
                <div className="ca-reply">
                  <div className="ca-byline">
                    <BookOpenText size={15} />
                    {service.label}
                  </div>
                  <div className="ca-answer">
                    {t.answer.split(/\n\s*\n/).map((p, j) => (
                      <p key={j}>{p}</p>
                    ))}
                  </div>
                  {t.state === 'length' && (
                    <small className="field-hint">已达到模型的单次回复长度，可以继续追问。</small>
                  )}
                  {(t.state === 'stopped' || t.state === 'interrupted') && (
                    <small className="field-hint">仅收到部分答复。本轮不会加入后续追问。</small>
                  )}
                  <div className="ca-actions">
                    <button
                      type="button"
                      title={copied === i ? '已复制' : '复制回答'}
                      aria-label={copied === i ? '已复制' : '复制回答'}
                      onClick={() => void a.run(() => copyAnswer(t.answer, i))}
                    >
                      {copied === i ? <Check size={15} /> : <Copy size={15} />}
                    </button>
                    {work && t.state !== 'stopped' && t.state !== 'interrupted' && (
                      <>
                        {(['record', 'task'] as const).map((kind) => {
                          const done = t.receipts?.[kind];
                          const Icon = done
                            ? CheckCheck
                            : kind === 'record'
                              ? NotebookPen
                              : ClipboardList;
                          return (
                            <button
                              type="button"
                              key={kind}
                              title={done || (kind === 'record' ? '存为工作记录' : '提取待办')}
                              disabled={!!done || a.busy}
                              onClick={() =>
                                setDraft({ ...proposeWork(caseId, kind, t.answer), index: i })
                              }
                            >
                              <Icon size={15} />
                              <span className="ca-sr">
                                {done || (kind === 'record' ? '存为工作记录' : '提取待办')}
                              </span>
                            </button>
                          );
                        })}
                      </>
                    )}
                  </div>
                  {draft?.index === i && (
                    <WorkDraftEditor
                      draft={draft}
                      setDraft={setDraft}
                      title={work?.item.title ?? ''}
                      busy={a.busy}
                      save={() => void a.run(saveDraft)}
                      close={() => setDraft(null)}
                    />
                  )}
                </div>
              </article>
            ))}
            {pending && (
              <div className="ca-live">
                <div className="ca-question">{pending}</div>
                {partial && (
                  <div className="ca-answer">
                    <p>{partial}</p>
                  </div>
                )}
                <span>
                  <LoaderCircle size={15} />
                  {service.label}正在回答…
                </span>
              </div>
            )}
          </div>
        )}
      </div>
      <footer className="ca-dock">
        {(a.error || chat.connectionError || (collect && !pending)) && (
          <div role="alert" className="ca-error">
            {a.error || chat.connectionError || '这轮答复尚待取回。'}
            {collect && !pending && (
              <button
                type="button"
                disabled={a.busy || status !== 'ready'}
                onClick={() => void a.run(collect)}
              >
                取回上次答复
              </button>
            )}
            {uncertain && (
              <button type="button" onClick={() => void a.run(open)}>
                {detailsLabel}
              </button>
            )}
          </div>
        )}
        {status !== 'ready' && (
          <div className="ca-connect">
            <span>
              {status === 'unsupported'
                ? '当前平台暂不支持此连接'
                : status === 'login'
                  ? '请在官方窗口完成登录'
                  : status === 'loading'
                    ? '正在等待模型服务'
                    : '连接' + service.label + '后即可发送'}
            </span>
            {status !== 'unsupported' && (
              <button type="button" disabled={a.busy} onClick={() => void a.run(open)}>
                {status === 'closed' || status === 'configure' ? openLabel : detailsLabel}
                <ArrowUpRight size={13} />
              </button>
            )}
          </div>
        )}
        <ChatComposer
          caseId={caseId}
          materials={work?.data.materials ?? []}
          options={options}
          website={website}
          service={service.label}
          refs={refs}
          setRefs={setRefs}
          question={question}
          setQuestion={setQuestion}
          followup={!!turns.length}
          pending={!!pending}
          stopping={stopping}
          canSend={status === 'ready' && !uncertain && !a.busy && !!question.trim()}
          send={() => void a.run(send)}
          stop={chat.stop}
          caseTitle={work?.item.title}
        />
        {empty && (
          <div className="ca-starters">
            {starters.map((s, i) => {
              const Icon = actions[i];
              return (
                <button
                  key={s.id}
                  type="button"
                  disabled={a.busy}
                  onClick={() => {
                    setQuestion(s.question);
                    setError('');
                    (
                      stream.current?.parentElement?.querySelector(
                        '.ca-composer > textarea',
                      ) as HTMLTextAreaElement | null
                    )?.focus();
                  }}
                >
                  <Icon size={17} />
                  <span>{s.title}</span>
                </button>
              );
            })}
          </div>
        )}
      </footer>
    </section>
  );
}
