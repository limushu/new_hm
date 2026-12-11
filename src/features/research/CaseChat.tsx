import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUp,
  ArrowUpRight,
  BookOpenText,
  Check,
  CheckCheck,
  ChevronDown,
  ClipboardList,
  CornerDownLeft,
  FileText,
  ListChecks,
  ListTree,
  LoaderCircle,
  NotebookPen,
  PanelTopOpen,
  Plus,
  ScanLine,
  SquarePen,
  Square,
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
import ContextPicker from './ContextPicker';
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
}: {
  caseId: string;
  work?: CaseWork;
  onBusy?: (busy: boolean) => void;
  service?: Connection;
  onConfigure?: () => void;
  standalone?: boolean;
}) {
  const website = service.login === 'website',
    openLabel = website ? '打开智合官方登录页' : '配置模型连接',
    detailsLabel = website ? '查看智合工作台' : '查看模型连接';
  const [refs, setRefs] = useState<ContextPart[]>([]),
    [picking, setPicking] = useState(false),
    [account, setAccount] = useState(false);
  const [draft, setDraft] = useState<(WorkDraft & { index: number }) | null>(null);
  const input = useRef<HTMLTextAreaElement>(null),
    stream = useRef<HTMLDivElement>(null);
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
      setPicking(false);
      setAccount(false);
    },
    afterSend: () => {
      setRefs([]);
      setDraft(null);
      requestAnimationFrame(() => input.current?.focus());
    },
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
  function clearEditor() {
    setDraft(null);
    setRefs([]);
    setPicking(false);
  }
  async function open() {
    if (website) await chat.connect();
    else onConfigure?.();
    setAccount(false);
  }
  function pickPart(part: ContextPart) {
    setRefs((current) =>
      current.some((c) => c.key === part.key)
        ? current.filter((c) => c.key !== part.key)
        : [...current, part],
    );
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
      className={'case-assistant' + (standalone ? ' ca-standalone' : '')}
      aria-label={service.label + '普通对话'}
    >
      <header className="ca-header">
        <div className="ca-identity">
          <span className="ca-mark">
            <BookOpenText size={19} />
          </span>
          <div>
            <strong>{standalone ? '案件助手' : '当前案件'}</strong>
            <span title={work?.item.title}>{work?.item.title || '独立对话'}</span>
          </div>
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
        </div>
        {account && (
          <div className="ca-account">
            <strong>
              {service.label} · {statusText[status]}
            </strong>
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
            <span className="ca-kicker">
              <span /> 办案工作台
            </span>
            <h2>今天想从哪里着手？</h2>
            <p>
              {work
                ? '围绕本案讨论问题，把有用的结论留在案卷里。'
                : '可以直接提问，也可以从一个办案问题开始。'}
            </p>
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
                      input.current?.focus();
                    }}
                  >
                    <Icon size={17} />
                    <span>
                      <strong>{s.title}</strong>
                      <small>{s.description}</small>
                    </span>
                    <ArrowUpRight size={14} />
                  </button>
                );
              })}
            </div>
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
                    案件助手 <span>{service.label}</span>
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
                  {work && t.state !== 'stopped' && t.state !== 'interrupted' && (
                    <div className="ca-actions">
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
                            disabled={!!done || a.busy}
                            onClick={() =>
                              setDraft({ ...proposeWork(caseId, kind, t.answer), index: i })
                            }
                          >
                            <Icon size={15} />
                            {done || (kind === 'record' ? '存为工作记录' : '提取待办')}
                          </button>
                        );
                      })}
                    </div>
                  )}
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
        {picking && work && (
          <ContextPicker
            options={options}
            caseId={caseId}
            materials={work.data.materials}
            refs={refs}
            recipient={service.label}
            close={() => setPicking(false)}
            pickPart={pickPart}
            edit={(key, text) =>
              setRefs((current) => current.map((x) => (x.key === key ? { ...x, text } : x)))
            }
          />
        )}
        <div className="ca-composer">
          {!!refs.length && (
            <div className="ca-chips">
              {refs.map((p) => (
                <button
                  key={p.key}
                  type="button"
                  disabled={a.busy}
                  aria-label={'移除' + p.label}
                  onClick={() => pickPart(p)}
                >
                  <FileText size={13} />
                  {p.label}
                  <X size={12} />
                </button>
              ))}
            </div>
          )}
          <textarea
            ref={input}
            aria-label={turns.length ? '继续追问' : '普通对话问题'}
            value={question}
            rows={2}
            disabled={!!pending}
            placeholder={turns.length ? '继续追问，或讨论下一步…' : '问问案件助手…'}
            onChange={(e) => setQuestion(e.target.value)}
            onKeyDown={(e) => {
              if (
                e.key === 'Enter' &&
                !e.shiftKey &&
                !e.nativeEvent.isComposing &&
                e.keyCode !== 229
              ) {
                e.preventDefault();
                if (!a.busy) void a.run(send);
              }
            }}
          />
          <div className="ca-composer-bar">
            {work ? (
              <button
                type="button"
                className="ca-context-trigger"
                disabled={a.busy}
                aria-expanded={picking}
                onClick={() => setPicking(!picking)}
              >
                <Plus size={16} />
                引用本案信息
              </button>
            ) : (
              <span className="ca-local">
                <BookOpenText size={14} />
                独立话题
              </span>
            )}
            <span className="ca-submit-group">
              <span className="ca-key-hint">
                <CornerDownLeft size={12} /> 发送
              </span>
              <button
                type="button"
                className="ca-send"
                aria-label={pending ? '停止接收' : '发送给' + service.label}
                title={pending ? '停止接收' : '发送给' + service.label}
                disabled={
                  pending ? stopping : status !== 'ready' || uncertain || a.busy || !question.trim()
                }
                onClick={() => (pending ? chat.stop() : void a.run(send))}
              >
                {pending ? <Square size={15} /> : <ArrowUp size={18} />}
              </button>
            </span>
          </div>
        </div>
        <div className="ca-footnote">
          <Check size={12} />
          {refs.length ? '仅发送问题和选中的引用' : '案件资料默认不随问题发送'}
          <span>·</span>答复请核验
        </div>
      </footer>
    </section>
  );
}
