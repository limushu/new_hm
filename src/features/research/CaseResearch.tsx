import { useEffect, useRef, useState, type ReactNode } from 'react';
import { BookOpenCheck, ArrowUpRight, Plus, Settings2 } from 'lucide-react';
import Button from '../../components/Button';
import Dialog from '../../components/Dialog';
import Select from '../../components/Select';
import { useAction } from '../../components/useAction';
import type { CaseFile, Workspace, SaveAction } from '../../domain/types';
import { nativeRuntime, command } from '../../services/repository';
import { ConnectionDialog } from './ResearchSettings';
import ModelConversation from './ModelConversation';
import ZhiheDraft from './ZhiheDraft';
import CaseChat from './CaseChat';
import DshChat from './dsh/DshChat';
import { harness } from '../../services/dsh';
import {
  generalChatId,
  type AssistantNavigation,
  type CaseChatEntry,
  type ComposerDraft,
} from './caseAssistant';
import { modelChat, modelHistory, officialChat, type Capabilities } from '../../services/modelChat';
import {
  invoke,
  labels,
  status,
  modelProfile,
  primaryModels,
  selectDefaultModel,
  type ModelProfile,
  type ModelProvider,
  primaryTool,
  promptKey,
  argsFor,
  researchQuestion,
  type Catalog,
  type Provider,
  type Turn,
} from './research';
import './research.css';

function ResearchSurface({
  embedded,
  visible,
  normalChat,
  onClose,
  actions,
  children,
}: {
  embedded: boolean;
  visible: boolean;
  normalChat: boolean;
  onClose: () => void;
  actions: ReactNode;
  children: ReactNode;
}) {
  if (embedded)
    return (
      <div className={normalChat ? 'ca-inline-chat' : 'ca-inline-research'}>
        {actions}
        {children}
      </div>
    );
  return (
    <Dialog
      title="案件助手"
      visible={visible}
      className={'case-research-dialog' + (normalChat ? ' ca-dialog' : '')}
      headerActions={actions}
      onClose={onClose}
      showFooter={false}
    >
      {children}
    </Dialog>
  );
}

function chatProvider(id?: string) {
  return primaryModels.find((p) => p === id);
}
const primaryPreference = 'anjian.assistant.primaryProvider';
function savedPrimary() {
  try {
    return localStorage.getItem(primaryPreference);
  } catch {
    return null;
  }
}

export default function CaseResearch({
  item: initialCase,
  focusRequest,
  data,
  save,
  onDismiss,
  embedded = false,
  entry,
  drafts: sharedDrafts,
  onEnterCase,
  onOpenCase,
  visible = true,
}: {
  item?: CaseFile;
  focusRequest?: number;
  onDismiss?: () => void;
  embedded?: boolean;
  entry?: CaseChatEntry;
  drafts?: Map<string, ComposerDraft>;
  onEnterCase?: (id: string, entry?: CaseChatEntry) => void;
  onOpenCase?: AssistantNavigation['openCase'];
  visible?: boolean;
  data: Workspace;
  save: SaveAction;
}) {
  const [location, setLocation] = useState<{
    id: string | null;
    browse: boolean;
    sessionId?: string;
    historicalConnection?: string;
    revision?: number;
  }>({
    id: initialCase?.id ?? null,
    browse: !!entry?.browse,
    sessionId: entry?.sessionId,
    historicalConnection: entry?.connection,
  });
  const drafts = useRef(new Map<string, ComposerDraft>());
  const item =
    location.id === initialCase?.id
      ? initialCase
      : data.cases.find((c) => c.id === location.id && !c.deletedAt);
  const navigation: AssistantNavigation = {
    cases: data.cases
      .filter((c) => !c.deletedAt)
      .map((c) => {
        const flow = data.proceedings.find(
          (p) => p.caseId === c.id && p.id === c.currentProceedingId,
        );
        const detail = [
          flow?.caseNumber,
          flow?.court || flow?.name || data.statuses.find((s) => s.id === c.statusId)?.name,
        ]
          .filter(Boolean)
          .join(' · ');
        return { id: c.id, title: c.title, detail };
      }),
    drafts: sharedDrafts ?? drafts.current,
    openCase: onOpenCase,
    browse: location.browse,
    enter: (id, browse) => {
      if (id && onEnterCase) {
        if (!browse) {
          onEnterCase(id);
          return;
        }
        const connection = mainDraft ? officialChat.profile : chatConnection;
        if (!connection) throw Error('请先选择模型连接。');
        onEnterCase(id, { provider: mainDraft ? officialChat.id : provider, connection, browse });
      } else if (!embedded) setLocation({ id, browse });
    },
    sessionId: location.sessionId,
    fresh: !!location.revision,
    newSession: () =>
      setLocation((prev) => ({
        id: prev.id,
        browse: false,
        revision: (prev.revision ?? 0) + 1,
        // Historical connections can pin an automation model. New topics use the active profile.
      })),
    continueSession: (sessionId, target, historicalConnection) => {
      const next = chatProvider(target);
      if (next) setProvider(next);
      choseService.current = true;
      setMainDraft(target === officialChat.id);
      setAttachmentReview(false);
      setLocation({ id: location.id, browse: false, sessionId, historicalConnection });
    },
    openSession: (s) => {
      if (s.caseId !== generalChatId && !data.cases.some((c) => c.id === s.caseId && !c.deletedAt))
        throw Error('这个案件目前不在工作区。');
      const next = chatProvider(s.provider);
      if (!next && s.provider !== officialChat.id)
        throw Error('当前版本不支持这段对话的模型服务。');
      if (embedded && s.caseId !== initialCase?.id) throw Error('请选择本案的对话。');
      if (onEnterCase && s.caseId !== generalChatId) {
        onEnterCase(s.caseId, { provider: s.provider, connection: s.connection, sessionId: s.id });
        return;
      }
      if (next) setProvider(next);
      choseService.current = true;
      setMainDraft(s.provider === 'zhihe-main');
      setAttachmentReview(false);
      setLocation({
        id: s.caseId === generalChatId ? null : s.caseId,
        browse: false,
        sessionId: s.id,
        historicalConnection: s.connection,
      });
    },
  };
  const [open, setOpen] = useState(embedded || !!onDismiss),
    [settings, setSettings] = useState<boolean | Provider>(false),
    [revision, setRevision] = useState(0);
  const [configured, setConfigured] = useState<Partial<Record<Provider, string>>>({}),
    [provider, setProvider] = useState<Provider>(() => chatProvider(entry?.provider) ?? 'zhihe');
  const [mainDraft, setMainDraft] = useState(!entry || entry.provider === officialChat.id);
  const [mainBusy, setMainBusy] = useState(false);
  const [sdk, setSdk] = useState(false);
  const [previousChat, setPrevious] = useState(
    () => localStorage.getItem('anjian.assistant.ui') === 'classic',
  );
  const choseService = useRef(!!entry);
  const [restoring, setRestoring] = useState(embedded && !entry);
  const [showServices, setShowServices] = useState(false);
  const [attachmentReview, setAttachmentReview] = useState(false);
  const [drivers, setDrivers] = useState<Record<string, Capabilities>>({});
  const experts = Object.entries(drivers).flatMap(([id, c]) =>
    c.installed && c.researchExpert ? [{ id, label: c.researchExpert }] : [],
  );
  const [catalog, setCatalog] = useState<Catalog | null>(null),
    [toolName, setTool] = useState(''),
    [extra, setExtra] = useState('{}');
  const [question, setQuestion] = useState(''),
    [excerpt, setExcerpt] = useState(''),
    [doc, setDoc] = useState('');
  const [history, setHistory] = useState<Partial<Record<Provider, Turn[]>>>({});
  const [profiles, setProfiles] = useState<Partial<Record<ModelProvider, ModelProfile | null>>>({});
  const [seed, setSeed] = useState<{
    provider: Provider;
    question: string;
    excerpt: string;
  } | null>(null);
  const [preview, setPreview] = useState(false),
    [web, setWeb] = useState(false),
    [link, setLink] = useState(''),
    [pinned, setPinned] = useState('');
  const [notice, setNotice] = useState(''),
    [saved, setSaved] = useState('');
  const a = useAction();
  const scopeId = item?.id ?? generalChatId;
  const chatConnection =
    provider !== 'zhihe'
      ? (location.historicalConnection ?? profiles[provider]?.connection)
      : undefined;
  const normalChat = mainDraft || (provider !== 'zhihe' && !!chatConnection && !attachmentReview);
  function closeAssistant() {
    if (a.busy || mainBusy) return;
    setOpen(false);
    setShowServices(false);
    setPreview(false);
    onDismiss?.();
  }
  useEffect(() => {
    if (!open || !nativeRuntime) return;
    let live = true;
    void Promise.all([
      harness.installed(),
      status(),
      modelProfile('deepseek'),
      modelProfile('openai'),
      modelProfile('compatible'),
      item ? invoke<string | null>('research_thread', { caseId: item.id }) : Promise.resolve(null),
      modelChat.catalog().then(async (catalog) => ({
        catalog,
        plan: catalog.some(([id, c]) => id === 'chatgpt' && c.installed)
          ? await modelProfile('chatgpt')
          : null,
      })),
      embedded && !choseService.current
        ? modelHistory.list().catch((e) => {
            if (live) a.setError(String(e));
            return [];
          })
        : Promise.resolve([]),
    ])
      .then(([installed, s, d, o, shared, url, { catalog: drivers, plan }, sessions]) => {
        if (!live) return;
        setSdk(installed);
        setProfiles({ deepseek: d, openai: o, compatible: shared, chatgpt: plan });
        setDrivers(Object.fromEntries(drivers));
        const c = {
          zhihe: s.configured ? '数字员工' : '',
          deepseek: d?.model ?? '',
          openai: o?.model ?? '',
          compatible: shared?.model ?? '',
          chatgpt: plan?.model ?? '',
        };
        setConfigured(c);
        const latest = sessions.find(
          (row) =>
            !row.archived &&
            row.caseId === scopeId &&
            (row.provider === officialChat.id || chatProvider(row.provider)),
        );
        if (
          !choseService.current &&
          latest &&
          !(installed && !previousChat && (d || o || shared || plan))
        )
          navigation.openSession(latest);
        else if (!choseService.current) {
          const web = drivers.some(([id, c]) => id === officialChat.id && c.installed);
          const selected = savedPrimary();
          const preferred = primaryModels.find((k) => !!c[k]);
          const savedModel = chatProvider(selected ?? undefined);
          const primary =
            selected === officialChat.id && web
              ? officialChat.id
              : savedModel && c[savedModel]
                ? savedModel
                : selected === 'zhihe' && item && s.configured
                  ? 'zhihe'
                  : (preferred ?? (web || !item || !s.configured ? officialChat.id : 'zhihe'));
          setMainDraft(primary === officialChat.id);
          if (primary !== officialChat.id) setProvider(primary as Provider);
          choseService.current = true;
        }
        setLink(url ?? '');
        setPinned(url ?? '');
      })
      .catch((e) => {
        if (live) a.setError(String(e));
      })
      .finally(() => {
        if (live) setRestoring(false);
      });
    return () => {
      live = false;
    };
  }, [open, scopeId, revision]);
  useEffect(() => {
    if (!open || mainDraft || provider !== 'zhihe' || !configured.zhihe) return;
    let live = true;
    setCatalog(null);
    void invoke<Catalog>('research_tools')
      .then((c) => {
        if (live) {
          setCatalog(c);
          setTool(primaryTool(c.tools)?.name ?? '');
          setExtra('{}');
        }
      })
      .catch((e) => {
        if (live) a.setError(String(e));
      });
    return () => {
      live = false;
    };
  }, [configured.zhihe, mainDraft, provider, open, revision]);
  const turns = history[provider] ?? [];
  const tool = catalog?.tools.find((t) => t.name === toolName);
  const files = data.materials.filter(
    (m) => m.caseId === scopeId && !m.deletedAt && m.kind === 'file' && /\.(md|txt)$/i.test(m.name),
  );
  const prompt = researchQuestion(question, excerpt);
  const previous = turns.map((t) => '问：' + t.question + '\n答：' + t.answer).join('\n\n');
  const edit = () => {
    setPreview(false);
    setNotice('');
    a.setError('');
  };
  function selectService(v: string) {
    choseService.current = true;
    try {
      localStorage.setItem(primaryPreference, v);
    } catch {
      /* The selected service remains usable for this session. */
    }
    setShowServices(false);
    setLocation((current) => ({ id: current.id, browse: false }));
    setMainDraft(v === 'zhihe-main');
    setAttachmentReview(false);
    if (v !== 'zhihe-main') setProvider(v as Provider);
    setSeed(null);
    setExcerpt('');
    setQuestion('');
    setDoc('');
    edit();
  }
  const serviceOptions = [
    {
      id: officialChat.id,
      name: '智合',
      connection: officialChat.profile,
      fixed: '主站普通对话',
      model: '',
      disabled: drivers[officialChat.id]?.installed === false,
    },
    ...primaryModels
      .filter((id) => id !== 'chatgpt' || drivers[id]?.installed)
      .map((id) => ({
        id,
        name: labels[id],
        model: configured[id] || '',
        connection: profiles[id]?.connection,
        disabled: drivers[id]?.installed === false,
      })),
    ...(item
      ? [
          {
            id: 'zhihe',
            name: '智合 · 数字员工',
            fixed: 'MCP',
            model: configured.zhihe || '',
            disabled: false,
          },
        ]
      : []),
  ];
  function chooseFromComposer(id: string) {
    if (id !== officialChat.id && !configured[id as Provider]) {
      setSettings(id as Provider);
      return;
    }
    selectService(id);
  }
  async function availableModels(service: string) {
    const id = chatProvider(service);
    const profile = id && profiles[id];
    if (!profile) return [];
    return modelChat.choices(service, profile.connection);
  }
  async function chooseModel(service: string, model: string) {
    const id = chatProvider(service);
    const profile = id && profiles[id];
    if (!id || !profile) throw Error('请先连接供应商。');
    if (profile.model !== model) {
      await selectDefaultModel(id, profile, model);
      setRevision((n) => n + 1);
    }
    selectService(service);
  }
  const review = (p: Provider, answer: string) => {
    const q = '请复核这份初稿。哪些结论有依据，哪些需要补证或重新核对？';
    setSeed({ provider: p, question: q, excerpt: answer });
    setQuestion(q);
    setExcerpt(answer);
    setDoc('');
    choseService.current = true;
    setMainDraft(false);
    setProvider(p);
    edit();
    setNotice('已将所选答复放入摘录。核对并确认后才会发送给 ' + labels[p]);
  };
  async function send() {
    if (mainDraft || provider !== 'zhihe' || !configured.zhihe || !tool || !catalog)
      throw new Error('请先连接智合数字员工');
    if (!question.trim() && promptKey(tool)) throw new Error('请先填写研究问题');
    const args = argsFor(tool, extra, prompt, turns);
    if (!preview) {
      setPreview(true);
      return;
    }
    const answer = await invoke<string>('research_call', {
      connection: catalog.connection,
      name: toolName,
      arguments: args,
    });
    const asked = promptKey(tool) ? prompt : tool.name + ' ' + extra;
    setHistory((h) => ({
      ...h,
      [provider]: [...(h[provider] ?? []), { question: asked, answer }],
    }));
    setQuestion('');
    setExcerpt('');
    setDoc('');
    setSaved('');
    setPreview(false);
  }
  if (!nativeRuntime) return null;
  return (
    <section className={embedded ? 'case-research-inline' : 'case-research'}>
      {!embedded && !onDismiss && (
        <Button icon={BookOpenCheck} onClick={() => setOpen(true)}>
          案件助手
        </Button>
      )}
      {open && (
        <ResearchSurface
          embedded={embedded}
          visible={visible}
          normalChat={normalChat}
          actions={
            !normalChat && (
              <Button
                variant="ghost"
                icon={Settings2}
                disabled={a.busy || mainBusy}
                aria-expanded={showServices}
                onClick={() => setShowServices(!showServices)}
              >
                服务选项
              </Button>
            )
          }
          onClose={closeAssistant}
        >
          {showServices && (
            <Dialog
              title="模型与服务"
              className="ca-services-dialog"
              showFooter={false}
              onClose={() => setShowServices(false)}
            >
              <div className="ca-services">
                <div className="research-heading">
                  {sdk &&
                    provider !== 'zhihe' &&
                    (previousChat || location.sessionId || location.browse) && (
                      <Button
                        disabled={mainBusy}
                        onClick={() => {
                          localStorage.removeItem('anjian.assistant.ui');
                          setPrevious(false);
                          selectService(provider);
                        }}
                      >
                        新建 DSH 会话
                      </Button>
                    )}
                  <Button
                    variant="ghost"
                    icon={Settings2}
                    disabled={a.busy || mainBusy}
                    onClick={() => setSettings(true)}
                  >
                    连接设置
                  </Button>
                </div>
                <label>
                  {normalChat ? '打开其他服务的独立会话' : '本次使用'}
                  <Select
                    aria-label="研究服务"
                    value={mainDraft ? 'zhihe-main' : provider}
                    disabled={a.busy || mainBusy}
                    onValueChange={(v) => {
                      selectService(v);
                    }}
                  >
                    <option value="zhihe-main">
                      智合 · 主站普通对话
                      {drivers[officialChat.id]?.installed === false ? ' · 当前平台不支持' : ''}
                    </option>
                    {Object.entries(labels)
                      .filter(([k]) => !!item || k !== 'zhihe')
                      .filter(([k]) => k !== 'chatgpt' || drivers[k]?.installed)
                      .map(([k, v]) => (
                        <option key={k} value={k}>
                          {v}
                          {drivers[k]?.installed === false
                            ? ' · 当前平台不支持'
                            : configured[k as Provider]
                              ? ''
                              : ' · 未连接'}
                        </option>
                      ))}
                  </Select>
                </label>
                {item && !mainDraft && provider !== 'zhihe' && profiles[provider] && (
                  <Button
                    variant="ghost"
                    disabled={mainBusy}
                    onClick={() => {
                      setAttachmentReview(!attachmentReview);
                      setShowServices(false);
                    }}
                  >
                    {attachmentReview ? '返回普通对话' : '材料研究模式'}
                  </Button>
                )}
                {mainDraft && item && (
                  <details>
                    <summary>本机提问草稿</summary>
                    <ZhiheDraft key={item.id} item={item} data={data} save={save} />
                  </details>
                )}
              </div>
            </Dialog>
          )}
          {restoring ? (
            <p className="field-hint" role="status">
              正在打开本案对话…
            </p>
          ) : mainDraft ? (
            <CaseChat
              focusRequest={focusRequest}
              capabilities={drivers[officialChat.id]}
              experts={experts}
              key={scopeId + (location.sessionId ?? '') + (location.revision ?? '')}
              caseId={scopeId}
              saveMaterial={save}
              work={item ? { item, data, save } : undefined}
              embedded={embedded}
              visible={visible}
              onClose={embedded ? undefined : closeAssistant}
              onServices={() => setShowServices(true)}
              serviceOptions={serviceOptions}
              modelChoices={availableModels}
              chooseModel={chooseModel}
              onSelectService={chooseFromComposer}
              onManageService={() => setSettings(true)}
              navigation={navigation}
              onBusy={setMainBusy}
            />
          ) : provider !== 'zhihe' ? (
            chatConnection ? (
              attachmentReview && item && profiles[provider] ? (
                <ModelConversation
                  key={item.id + profiles[provider]!.connection}
                  item={item}
                  data={data}
                  save={save}
                  profile={profiles[provider]!}
                  provider={provider}
                  initialQuestion={seed?.provider === provider ? seed.question : ''}
                  initialExcerpt={seed?.provider === provider ? seed.excerpt : ''}
                  reviewWith={(Object.keys(labels) as Provider[]).filter(
                    (p) => p !== provider && !!configured[p],
                  )}
                  onReview={review}
                />
              ) : sdk &&
                !previousChat &&
                !location.sessionId &&
                !location.browse &&
                profiles[provider] ? (
                <DshChat
                  key={scopeId + provider + chatConnection}
                  caseId={scopeId}
                  route={{
                    provider,
                    connection: chatConnection,
                    model: profiles[provider]!.model,
                    windowTokens: profiles[provider]!.windowTokens,
                  }}
                  title={item?.title}
                  navigation={navigation}
                  onBusy={setMainBusy}
                  onClose={embedded ? undefined : closeAssistant}
                  onServices={() => setShowServices(true)}
                  onPrevious={() => {
                    localStorage.setItem('anjian.assistant.ui', 'classic');
                    setPrevious(true);
                  }}
                  models={availableModels}
                  choose={chooseModel}
                />
              ) : (
                <CaseChat
                  focusRequest={focusRequest}
                  capabilities={drivers[provider]}
                  experts={experts}
                  key={
                    scopeId +
                    provider +
                    chatConnection +
                    (location.sessionId ?? '') +
                    (location.revision ?? '')
                  }
                  caseId={scopeId}
                  saveMaterial={save}
                  work={item ? { item, data, save } : undefined}
                  embedded={embedded}
                  visible={visible}
                  onClose={embedded ? undefined : closeAssistant}
                  onServices={() => setShowServices(true)}
                  serviceOptions={serviceOptions}
                  modelChoices={availableModels}
                  chooseModel={chooseModel}
                  onSelectService={chooseFromComposer}
                  onManageService={() => setSettings(true)}
                  navigation={navigation}
                  service={{
                    id: provider,
                    label: labels[provider],
                    profile: chatConnection,
                    login: 'settings',
                  }}
                  onConfigure={() => setSettings(true)}
                  onBusy={setMainBusy}
                />
              )
            ) : (
              <Button variant="primary" onClick={() => setSettings(true)}>
                连接研究服务
              </Button>
            )
          ) : (
            item && (
              <>
                <p className="field-hint">
                  当前服务为智合数字员工。普通聊天可在上方选择「智合 · 主站普通对话」。
                </p>
                {provider === 'zhihe' && !!catalog && (
                  <details>
                    <summary>智合工具 · {toolName}</summary>
                    <Select
                      aria-label="智合工具"
                      value={toolName}
                      onValueChange={(v) => {
                        setTool(v);
                        setExtra('{}');
                        edit();
                      }}
                      disabled={a.busy}
                    >
                      {catalog.tools.map((t) => (
                        <option key={t.name} value={t.name}>
                          {t.name}
                        </option>
                      ))}
                    </Select>
                    {tool?.description && <p>{tool.description}</p>}
                    {tool && (
                      <label>
                        补充参数（JSON）
                        <textarea
                          value={extra}
                          disabled={a.busy}
                          onChange={(e) => {
                            setExtra(e.target.value);
                            edit();
                          }}
                        />
                        <small>
                          可用字段：
                          {Object.keys(tool.inputSchema.properties ?? {}).join('、') || '无'}。
                          {promptKey(tool)
                            ? '研究问题会自动填入 ' + promptKey(tool)
                            : '请按工具要求填写参数。'}
                        </small>
                      </label>
                    )}
                  </details>
                )}
                {!turns.length && !question && (
                  <div className="feature-toolbar">
                    {[
                      ['梳理争点', '请梳理双方可能的争点，列出每个争点需要查清的事实和对应证据。'],
                      ['核对法条', '请梳理适用法条，列明适用条件、生效时间和有待核对的官方出处。'],
                      [
                        '比较类案',
                        '请给出类案检索思路，区分可比事实与差异。仅在能核验时列出案号和出处。',
                      ],
                    ].map(([name, prompt]) => (
                      <Button
                        key={name}
                        variant="ghost"
                        onClick={() => {
                          setQuestion(prompt);
                          edit();
                        }}
                      >
                        {name}
                      </Button>
                    ))}
                  </div>
                )}
                {turns.map((t, i) => (
                  <article className="research-turn" key={i}>
                    <h3>
                      第 {i + 1} 轮 · {labels[provider]}
                    </h3>
                    <details>
                      <summary>已发送的问题与摘录</summary>
                      <pre>{t.question}</pre>
                    </details>
                    <pre>{t.answer}</pre>
                    {i === turns.length - 1 && (
                      <div className="feature-toolbar">
                        {(Object.keys(labels) as Provider[])
                          .filter((p) => p !== provider && configured[p])
                          .map((p) => (
                            <Button
                              key={p}
                              variant="ghost"
                              disabled={a.busy}
                              onClick={() => {
                                review(p, t.answer);
                              }}
                            >
                              用 {labels[p]} 复核
                            </Button>
                          ))}
                      </div>
                    )}
                  </article>
                ))}
                <label>
                  {turns.length ? '继续追问' : '研究问题'}
                  <textarea
                    rows={3}
                    placeholder="例如：本案的主要争点是什么？哪些事实还需要举证？"
                    value={question}
                    disabled={a.busy}
                    onChange={(e) => {
                      setQuestion(e.target.value);
                      edit();
                    }}
                  />
                </label>
                <details>
                  <summary>添加材料摘录{excerpt ? ' · 已选择' : ''}</summary>
                  {files.length > 0 && (
                    <div className="feature-toolbar">
                      <Select
                        aria-label="本案文本文档"
                        value={doc}
                        onValueChange={setDoc}
                        disabled={a.busy}
                      >
                        <option value="">本案文本文档</option>
                        {files.map((f) => (
                          <option key={f.id} value={f.id}>
                            {f.name}
                          </option>
                        ))}
                      </Select>
                      <Button
                        icon={Plus}
                        disabled={!doc || a.busy}
                        onClick={() =>
                          void a.run(async () => {
                            const text = await command('read_text_document', { id: doc });
                            setExcerpt((prev) => [prev, text].filter(Boolean).join('\n\n'));
                            edit();
                          })
                        }
                      >
                        加入摘录
                      </Button>
                    </div>
                  )}
                  <label>
                    发送前可删改、脱敏
                    <textarea
                      rows={4}
                      value={excerpt}
                      disabled={a.busy}
                      onChange={(e) => {
                        setExcerpt(e.target.value);
                        edit();
                      }}
                      placeholder="也可以粘贴其他材料的相关段落"
                    />
                  </label>
                </details>
                {preview && (
                  <div className="research-preview">
                    <strong>将发送到 {labels[provider]}</strong>
                    <p>请核对下列内容。本次调用可能消耗账号额度。</p>
                    <pre>
                      {provider === 'zhihe' && tool
                        ? JSON.stringify(argsFor(tool, extra, prompt, turns), null, 2)
                        : [previous, prompt].filter(Boolean).join('\n\n')}
                    </pre>
                  </div>
                )}
                <div className="feature-toolbar">
                  {configured[provider] ? (
                    <Button
                      variant="primary"
                      disabled={a.busy || (provider === 'zhihe' && !tool)}
                      onClick={() => void a.run(send)}
                    >
                      {a.busy ? '处理中…' : preview ? '确认发送' : '预览本次提问'}
                    </Button>
                  ) : (
                    <Button variant="primary" onClick={() => setSettings(true)}>
                      连接研究服务
                    </Button>
                  )}
                  {!!turns.length && (
                    <Button
                      disabled={a.busy || saved === provider + turns.length}
                      onClick={() =>
                        void a.run(async () => {
                          await save('create_text_document', {
                            target: { caseId: item.id, proceedingId: null, parentId: null },
                            name: '案件研究-' + new Date().toISOString().slice(0, 10) + '.md',
                            body: '# 案件研究草稿\n\n服务：' + labels[provider] + '\n\n' + previous,
                          });
                          setSaved(provider + turns.length);
                          setNotice('研究草稿已保存到本案材料');
                        })
                      }
                    >
                      保存到本案材料
                    </Button>
                  )}
                </div>
                <p className="field-hint">
                  当前对话按服务分开。需要保留时请保存到材料，引用前请核对原始依据。
                </p>
                <details open={web} onToggle={(e) => setWeb(e.currentTarget.open)}>
                  <summary>继续智合网页会话</summary>
                  <label>
                    本案会话链接
                    <input
                      value={link}
                      placeholder="可选，粘贴浏览器地址栏中的普通会话链接"
                      onChange={(e) => setLink(e.target.value)}
                    />
                  </label>
                  <div className="feature-toolbar">
                    <Button
                      disabled={a.busy || pinned === link}
                      onClick={() =>
                        void a.run(async () => {
                          await invoke('research_pin', {
                            caseId: item.id,
                            url: link.trim() || null,
                          });
                          setPinned(link);
                          setNotice(link ? '已记住本案会话' : '已移除本案会话链接');
                        })
                      }
                    >
                      保存链接
                    </Button>
                    <Button
                      icon={ArrowUpRight}
                      disabled={a.busy || pinned !== link}
                      onClick={() => void a.run(() => invoke('research_open', { caseId: item.id }))}
                    >
                      {pinned ? '打开已关联会话' : '打开智合网页'}
                    </Button>
                  </div>
                </details>
              </>
            )
          )}
          {notice && <p role="status">{notice}</p>}
          {a.error && (
            <p className="error-message" role="alert">
              {a.error}
            </p>
          )}
        </ResearchSurface>
      )}
      {settings && (
        <ConnectionDialog
          initialProvider={
            typeof settings === 'string' ? settings : mainDraft ? 'zhihe-main' : provider
          }
          onClose={() => {
            setSettings(false);
            setPreview(false);
            setRevision((r) => r + 1);
          }}
        />
      )}
    </section>
  );
}
