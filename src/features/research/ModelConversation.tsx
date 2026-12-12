import { useEffect, useRef, useState } from 'react';
import { Square, FileText } from 'lucide-react';
import Button from '../../components/Button';
import Dialog from '../../components/Dialog';
import AttachmentPicker from './AttachmentPicker';
import { useAction } from '../../components/useAction';
import type { CaseFile, SaveAction, Workspace } from '../../domain/types';
import {
  labels,
  researchQuestion,
  type ModelProfile,
  type ModelProvider,
  type Provider,
} from './research';
import {
  chatDriver,
  priorContext,
  readDraft,
  settleThread,
  startThread,
  threadKey,
  writeDraft,
  type ChatInput,
  type ChatTurn,
  type FilePreview,
} from './conversation';

type Props = {
  item: CaseFile;
  data: Workspace;
  save: SaveAction;
  provider: ModelProvider;
  profile: ModelProfile;
  initialQuestion: string;
  initialExcerpt: string;
  reviewWith: Provider[];
  onReview: (p: Provider, s: string) => void;
};
type Preview = { input: ChatInput; files: FilePreview[]; past: ReturnType<typeof priorContext> };
export default function ModelConversation({
  item,
  data,
  save,
  provider,
  profile,
  initialQuestion,
  initialExcerpt,
  reviewWith,
  onReview,
}: Props) {
  const key = threadKey(item.id, provider, profile.connection);
  const [question, setQuestion] = useState(initialQuestion),
    [excerpt, setExcerpt] = useState(initialExcerpt);
  const [ids, setIds] = useState<string[]>([]);
  const [preview, setPreview] = useState<Preview | null>(null),
    [turns, setTurns] = useState<ChatTurn[]>([]);
  const [ready, setReady] = useState(false),
    [streaming, setStreaming] = useState(false),
    [stopping, setStopping] = useState(false);
  const [notice, setNotice] = useState(''),
    [draftError, setDraftError] = useState(''),
    [clear, setClear] = useState(false);
  const live = useRef(true),
    items = useRef<ChatTurn[]>([]),
    active = useRef<{ id: string; ready: boolean; stop: boolean } | null>(null);
  const savedAt = useRef(0),
    savedTurn = useRef(''),
    writes = useRef<Promise<void>>(Promise.resolve());
  const canPersist = useRef(true);
  const a = useAction();
  const busy = a.busy || streaming || !ready;
  function persist(snapshot: ChatTurn[]) {
    if (!canPersist.current) return Promise.resolve();
    const operation = writes.current.then(() => writeDraft(key, snapshot));
    writes.current = operation.catch(() => {
      if (live.current) setDraftError('本机草稿未能保存，请在关闭前将需要保留的答复存到案件材料。');
    });
    return operation;
  }
  function display(value: ChatTurn[]) {
    items.current = value;
    if (live.current) setTurns(value);
  }
  function updateLast(id: string, patch: Partial<ChatTurn>) {
    const next = items.current.map((t) => (t.id === id ? { ...t, ...patch } : t));
    display(next);
    return next;
  }
  useEffect(() => {
    live.current = true;
    let closed = false;
    void settleThread(key)
      .then(() => readDraft(key))
      .then((list) => {
        if (!closed) {
          display(list);
          setReady(true);
        }
      })
      .catch(() => {
        if (!closed) {
          canPersist.current = false;
          setReady(true);
          setDraftError('本机草稿暂时不可用，本次对话请在关闭前保存到材料。');
        }
      });
    return () => {
      closed = true;
      live.current = false;
      const r = active.current;
      if (r) {
        r.stop = true;
        if (r.ready) void chatDriver.stop(r.id).catch(() => {});
      }
    };
  }, [key]);
  function edit() {
    setPreview(null);
    setNotice('');
    a.setError('');
  }
  async function prepare() {
    if (!question.trim()) throw Error('请先填写研究问题');
    const files = await chatDriver.files(item.id, ids, provider);
    if (!live.current) return;
    const refs = files.map(({ sample: _, ...file }) => file);
    setPreview({
      input: { question: researchQuestion(question, excerpt), files: refs },
      files,
      past: priorContext(items.current),
    });
  }
  async function send(draft: Preview) {
    if (active.current) return;
    if (!live.current) return;
    const finish = startThread(key);
    const id = crypto.randomUUID(),
      r = { id, ready: false, stop: false };
    active.current = r;
    setStreaming(true);
    setStopping(false);
    setPreview(null);
    setNotice('');
    const row: ChatTurn = { id, ...draft.input, answer: '', state: 'pending' };
    let partial = '';
    display([...items.current, row]);
    try {
      // Persist intent before dispatch. On restart it becomes interrupted, never an automatic resend.
      await persist(items.current).catch(() => {});
      if (r.stop || !live.current) {
        await persist(updateLast(id, { state: 'stopped' }));
        return;
      }
      setQuestion('');
      setExcerpt('');
      setIds([]);
      const end = await chatDriver.stream(
        {
          requestId: id,
          caseId: item.id,
          provider,
          connection: profile.connection,
          input: draft.input,
          history: draft.past,
        },
        (event) => {
          if (event.type === 'ready') {
            r.ready = true;
            if (r.stop) void chatDriver.stop(id).catch(() => {});
            return;
          }
          if (
            event.type !== 'delta' ||
            !items.current.some((t) => t.id === id && t.state === 'pending')
          )
            return;
          partial += event.text;
          const next = updateLast(id, { answer: partial });
          if (Date.now() - savedAt.current > 600) {
            savedAt.current = Date.now();
            void persist(next).catch(() => {});
          }
        },
      );
      if (end.state === 'waiting') throw Error('此材料研究模式无法处理交互选项。');
      await persist(updateLast(id, { answer: end.answer, state: end.state }));
    } catch (e) {
      // Never mark a server-completed answer failed just because its local checkpoint failed.
      const current = items.current.find((t) => t.id === id);
      if (current?.state === 'pending') {
        const failed = updateLast(id, {
          state: r.stop ? 'stopped' : 'interrupted',
          error: String(e),
        });
        await persist(failed).catch(() => {});
      }
    } finally {
      active.current = null;
      finish();
      if (live.current) {
        setStreaming(false);
        setStopping(false);
      }
    }
  }
  function stop() {
    const r = active.current;
    if (!r) return;
    r.stop = true;
    setStopping(true);
    if (r.ready)
      void chatDriver.stop(r.id).catch((e) => {
        if (live.current) {
          a.setError(String(e));
          setStopping(false);
        }
      });
  }
  const last = turns.at(-1);
  return (
    <div className="research-conversation">
      <div className="research-thread-heading">
        <span>{profile.model}</span>
        {turns.length > 0 && (
          <Button variant="ghost" disabled={busy} onClick={() => setClear(true)}>
            新对话
          </Button>
        )}
      </div>
      {turns.map((t, i) => (
        <article key={t.id} className="research-turn">
          <h3>
            第 {i + 1} 轮 · {labels[provider]}
          </h3>
          <details>
            <summary>本轮问题与材料</summary>
            <pre>{t.question}</pre>
            {t.files.map((f) => (
              <div key={f.id} className="research-file-line">
                {f.name} · {f.mime === 'text/plain' ? '正文' : '原件'}
              </div>
            ))}
          </details>
          {t.answer && <pre>{t.answer}</pre>}
          {t.state === 'pending' && (
            <span role="status">{t.answer ? '正在生成…' : '正在等待答复…'}</span>
          )}
          {t.state === 'length' && (
            <p className="field-hint">已达到服务方的输出上限，可继续追问。</p>
          )}
          {(t.state === 'stopped' || t.state === 'interrupted') && (
            <div>
              <p role="status">
                {t.state === 'stopped'
                  ? '已停止接收，已收到的文字已保留。'
                  : t.error || '连接已中断，已保留收到的文字。'}
              </p>
              {t.id === last?.id && (
                <Button
                  variant="ghost"
                  disabled={busy}
                  onClick={() => {
                    setQuestion(t.question);
                    setExcerpt('');
                    setIds(t.files.map((f) => f.id));
                    edit();
                    setNotice('请重新核对后发送，服务方可能再次计费。');
                  }}
                >
                  重新准备这条提问
                </Button>
              )}
            </div>
          )}
        </article>
      ))}
      {last?.answer && !busy && (
        <div className="feature-toolbar">
          <Button
            disabled={savedTurn.current === last.id + last.answer.length}
            onClick={() =>
              void a.run(async () => {
                await save('create_text_document', {
                  target: { caseId: item.id, proceedingId: null, parentId: null },
                  name: '案件研究-' + new Date().toISOString().slice(0, 10) + '.md',
                  body: turns
                    .map((t) =>
                      [
                        '## ' + t.question,
                        ...t.files.map((f) => '附件 · ' + f.name),
                        t.answer,
                        t.state === 'complete' ? '' : '（未完整生成）',
                      ]
                        .filter(Boolean)
                        .join('\n\n'),
                    )
                    .join('\n\n'),
                });
                savedTurn.current = last.id + last.answer.length;
                setNotice('研究草稿已保存到本案材料');
              })
            }
          >
            保存到本案材料
          </Button>
          {reviewWith.map((p) => (
            <Button variant="ghost" key={p} onClick={() => onReview(p, last.answer)}>
              用 {labels[p]} 复核
            </Button>
          ))}
        </div>
      )}
      <label>
        {turns.length ? '继续追问' : '研究问题'}
        <textarea
          rows={3}
          aria-label="研究问题"
          placeholder="例如：本案的主要争点是什么？哪些事实还需要举证？"
          value={question}
          disabled={busy}
          onChange={(e) => {
            setQuestion(e.target.value);
            edit();
          }}
        />
      </label>
      <AttachmentPicker
        materials={data.materials}
        caseId={item.id}
        provider={provider}
        busy={busy}
        ids={ids}
        setIds={setIds}
        edit={edit}
      />
      <details>
        <summary>添加材料摘录{excerpt ? ' · 已选择' : ''}</summary>
        <Button
          variant="ghost"
          icon={FileText}
          disabled={busy}
          onClick={() => {
            const summary = data.caseDetails?.find((x) => x.caseId === item.id)?.notes;
            const proc = data.proceedings?.find(
              (x) => x.id === item.currentProceedingId && x.caseId === item.id,
            );
            setExcerpt((old) =>
              [
                old,
                item.title,
                proc && [proc.name, proc.stage].filter(Boolean).join(' · '),
                summary,
              ]
                .filter(Boolean)
                .join('\n\n'),
            );
            edit();
          }}
        >
          引用本案概况
        </Button>
        <label>
          发送前可删改、脱敏
          <textarea
            rows={3}
            disabled={busy}
            placeholder="也可以粘贴其他材料的相关段落"
            value={excerpt}
            onChange={(e) => {
              setExcerpt(e.target.value);
              edit();
            }}
          />
        </label>
      </details>
      {preview && (
        <section className="research-preview">
          <strong>
            将发送到 {labels[provider]} · {profile.model}
          </strong>
          {provider === 'compatible' && <p>{profile.endpoint}</p>}
          <pre>{preview.input.question}</pre>
          {preview.files.map((f) => (
            <div key={f.id}>
              <strong>{f.name}</strong> · {f.mime === 'text/plain' ? '文档正文' : '文件原件'}
              {f.sample && (
                <details>
                  <summary>正文预览</summary>
                  <pre>{f.sample}</pre>
                </details>
              )}
            </div>
          ))}
          {!!preview.past.length && (
            <details>
              <summary>随本次发送的历史 · {preview.past.length} 轮</summary>
              {preview.past.map((t, i) => (
                <div key={i}>
                  <pre>{t.question + '\n' + t.answer}</pre>
                  {t.files.map((f) => (
                    <p key={f.id}>{f.name}</p>
                  ))}
                </div>
              ))}
            </details>
          )}
          <p className="field-hint">确认后发送，可能使用服务额度。</p>
        </section>
      )}
      <div className="feature-toolbar">
        {streaming ? (
          <Button icon={Square} disabled={stopping} onClick={stop}>
            {stopping ? '正在停止…' : '停止生成'}
          </Button>
        ) : (
          <Button
            variant="primary"
            disabled={busy || !question.trim()}
            onClick={() => void a.run(() => (preview ? send(preview) : prepare()))}
          >
            {preview ? '确认发送' : '预览本次提问'}
          </Button>
        )}
        {preview && (
          <Button variant="ghost" disabled={busy} onClick={() => setPreview(null)}>
            返回编辑
          </Button>
        )}
      </div>
      {notice && <p role="status">{notice}</p>}
      {draftError && <p role="alert">{draftError}</p>}
      {a.error && <p role="alert">{a.error}</p>}
      {clear && (
        <Dialog
          title="开始新对话"
          submitLabel="清除本机对话"
          onClose={() => setClear(false)}
          onSubmit={async () => {
            await persist([]);
            display([]);
            savedTurn.current = '';
            setIds([]);
            setQuestion('');
            setExcerpt('');
            edit();
          }}
        >
          <p>将清除本机此案件在当前连接中的对话。已存到本案材料的草稿会保留。</p>
        </Dialog>
      )}
    </div>
  );
}
