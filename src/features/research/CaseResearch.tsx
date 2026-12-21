import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { BookOpenCheck, ArrowUpRight, Settings2 } from 'lucide-react';
import Button from '../../components/Button';
import Dialog from '../../components/Dialog';
import Select from '../../components/Select';
import { useAction } from '../../components/useAction';
import type { CaseFile, Workspace, SaveAction } from '../../domain/types';
import { nativeRuntime } from '../../services/repository';
import { ConnectionDialog } from './ResearchSettings';
import ZhiheDraft from './ZhiheDraft';
import DshChat from './dsh/DshChat';
import { harness } from '../../services/dsh';
import { channelFor, type Channel, type SwitchState } from '../../services/assistantTopics';
import {
  generalChatId,
  forgetRecentSession,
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
  type ModelProvider,
  primaryTool,
  promptKey,
  argsFor,
  type Catalog,
  type Provider,
  type Turn,
} from './research';
import './research.css';
import './case-assistant.css';
import './case-workspace.css';
import type { Route } from '../../services/dsh';
import type { AssistantConnections } from '../../services/assistantConnections';
import {
  assistantScope,
  bindProfile,
  chatProvider,
  primaryPreference,
  savedPrimary,
  type AssistantProfile,
} from './assistantStartup';

function ResearchSurface({
  embedded,
  visible,
  onClose,
  children,
}: {
  embedded: boolean;
  visible: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  if (embedded) return <div className="ca-inline-chat">{children}</div>;
  return (
    <Dialog
      title="案件助手"
      visible={visible}
      className="case-research-dialog ca-dialog"
      onClose={onClose}
      showFooter={false}
    >
      {children}
    </Dialog>
  );
}

export default function CaseResearch(props: Parameters<typeof ResearchWorkspace>[0]) {
  // Reset the entire navigation state, including website handles and draft
  // references, when the host replaces the active case without unmounting.
  return <ResearchWorkspace key={props.embedded ? props.item?.id : undefined} {...props} />;
}

function ResearchWorkspace({
  item: initialCase,
  connections,
  focusRequest,
  data,
  save,
  onDismiss,
  embedded = false,
  entry,
  drafts: sharedDrafts,
  onEnterCase,
  onGeneralAgent,
  onOpenCase,
  visible = true,
}: {
  item?: CaseFile;
  connections?: AssistantConnections;
  focusRequest?: number;
  onDismiss?: () => void;
  embedded?: boolean;
  entry?: CaseChatEntry;
  drafts?: Map<string, ComposerDraft>;
  onEnterCase?: (id: string, entry?: CaseChatEntry) => void;
  onGeneralAgent?: (entry?: CaseChatEntry) => void;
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
    carry?: SwitchState;
  }>({
    id: initialCase?.id ?? null,
    browse: !!entry?.browse,
    sessionId: entry?.sessionId,
    historicalConnection: entry?.connection,
  });
  const snapshot = useRef<SwitchState | undefined>(undefined);
  const drafts = useRef(new Map<string, ComposerDraft>());
  // The case page owns its scope. A historical or missing selection must not
  // silently turn an embedded conversation into an unbound one.
  const selectedId = embedded ? initialCase?.id : location.id;
  const item = data.cases.find((c) => c.id === selectedId && !c.deletedAt);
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
        const connection = website ? officialChat.profile : chatConnection;
        if (!connection) throw Error('请先选择模型连接。');
        onEnterCase(id, { provider: website ? officialChat.id : provider, connection, browse });
      } else if (!id && embedded && onGeneralAgent) onGeneralAgent();
      else if (!embedded) setLocation({ id, browse });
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
      setWebsite(target === officialChat.id);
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
      setWebsite(s.provider === 'zhihe-main');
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
  const [website, setWebsite] = useState(!entry || entry.provider === officialChat.id);
  const [mainBusy, setMainBusy] = useState(false);
  const [sdk, setSdk] = useState<boolean>();
  const choseService = useRef(!!entry);
  const [restoring, setRestoring] = useState(true);
  const [showServices, setShowServices] = useState(false);
  const sessions = useRef(new Map<string, string>());
  const [drivers, setDrivers] = useState<Record<string, Capabilities>>({});
  const [catalog, setCatalog] = useState<Catalog | null>(null),
    [toolName, setTool] = useState(''),
    [extra, setExtra] = useState('{}');
  const [researchTurns, setResearchTurns] = useState<Turn[]>([]);
  const [profiles, setProfiles] = useState<Partial<Record<ModelProvider, AssistantProfile | null>>>(
    {},
  );
  const [web, setWeb] = useState(false),
    [link, setLink] = useState(''),
    [pinned, setPinned] = useState('');
  const [notice, setNotice] = useState('');
  const a = useAction();
  const scopeId = item?.id ?? generalChatId;
  const chatConnection =
    provider !== 'zhihe'
      ? (location.historicalConnection ?? profiles[provider]?.connection)
      : undefined;
  function closeAssistant() {
    if (a.busy || mainBusy) return;
    setOpen(false);
    setShowServices(false);
    onDismiss?.();
  }
  useEffect(() => {
    if (!open || !nativeRuntime || (embedded && scopeId === generalChatId)) return;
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
      .then(async ([installed, s, d, o, shared, url, { catalog: drivers, plan }, sessions]) => {
        if (!live) return;
        const availableProfiles = { deepseek: d, openai: o, compatible: shared, chatgpt: plan };
        const bound = await Promise.all(
          primaryModels.map(
            async (id) =>
              [id, await bindProfile(scopeId, installed, id, availableProfiles[id])] as const,
          ),
        );
        if (!live) return;
        setSdk(installed);
        setProfiles(Object.fromEntries(bound));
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
        const available = primaryModels.filter((k) => !!c[k]);
        if (!choseService.current) {
          const web = drivers.some(([id, c]) => id === officialChat.id && c.installed);
          const selected = savedPrimary();
          const savedModel = chatProvider(selected ?? undefined);
          if (selected === officialChat.id && web) setWebsite(true);
          else if (selected === 'zhihe' && item && s.configured) {
            setWebsite(false);
            setProvider('zhihe');
          } else if ((savedModel && c[savedModel]) || (installed && available.length)) {
            setProvider(savedModel && c[savedModel] ? savedModel : available[0]);
            setWebsite(false);
          } else if (latest) navigation.openSession(latest);
          else {
            const primary =
              available[0] ?? (web || !item || !s.configured ? officialChat.id : 'zhihe');
            setWebsite(primary === officialChat.id);
            if (primary !== officialChat.id) setProvider(primary as Provider);
          }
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
  }, [open, scopeId, revision, embedded]);
  useEffect(() => {
    if (!open || website || provider !== 'zhihe' || !configured.zhihe) return;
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
  }, [configured.zhihe, website, provider, open, revision]);
  const tool = catalog?.tools.find((t) => t.name === toolName);
  const edit = () => {
    setNotice('');
    a.setError('');
  };
  const channels = useMemo(() => {
    const all: Channel[] = [];
    if (drivers[officialChat.id]?.installed !== false)
      all.push(
        channelFor({
          kind: 'site',
          provider: officialChat.id,
          connection: officialChat.profile,
          model: '智合',
        }),
      );
    for (const id of primaryModels) {
      const current = profiles[id];
      if (!current || drivers[id]?.installed === false) continue;
      all.push(
        channelFor(
          {
            provider: id,
            model: current.model,
            connection: current.connection,
            windowTokens: current.windowTokens,
            ...(sdk ? {} : { kind: 'direct' as const }),
          },
          current.historyScope,
        ),
      );
    }
    return all;
  }, [drivers, profiles, sdk]);

  function showTopic(id: string, target: Channel, session?: string, carry?: SwitchState) {
    const destination = target.route;
    const next = chatProvider(destination.provider);
    if (next) setProvider(next);
    choseService.current = true;
    setWebsite(destination.kind === 'site');
    if (!destination.kind)
      sessions.current.set(assistantScope(id, destination, target.historyScope), session ?? '');
    setLocation((current) => ({
      id: id === generalChatId ? null : id,
      browse: false,
      revision: (current.revision ?? 0) + 1,
      ...(destination.kind
        ? { sessionId: session, historicalConnection: destination.connection }
        : {}),
      carry,
    }));
  }

  function selectService(v: string) {
    choseService.current = true;
    try {
      localStorage.setItem(primaryPreference, v);
    } catch {
      /* The selected service remains usable for this session. */
    }
    setShowServices(false);
    if (v === (website ? officialChat.id : provider)) return;
    const target = channels.find((c) => c.route.provider === v);
    if (target) {
      // A provider change selects the next route of the open topic. Never
      // substitute the most recent conversation of the receiving provider.
      const active = snapshot.current ?? location.carry;
      const source = active?.caseId === scopeId ? active : undefined;
      const existing = source?.visits.find((r) => r.channel === target.key);
      if (existing && !source?.frames.has(target.key)) {
        a.setError('这段记录暂时不可用，请检查原连接后从历史重开。');
        return;
      }
      if (snapshot.current) navigation.drafts.delete('assistant:' + scopeKey);
      showTopic(scopeId, target, existing?.session, source && { ...source, channel: target.key });
    } else {
      setLocation({ id: location.id, browse: false, carry: snapshot.current });
      setWebsite(v === officialChat.id);
      if (v !== officialChat.id) setProvider(v as Provider);
    }
    edit();
  }
  const services = [
    {
      id: officialChat.id,
      name: '智合 · 主站普通对话',
      disabled: drivers[officialChat.id]?.installed === false,
    },
    ...primaryModels
      .filter((id) => id !== 'chatgpt' || drivers[id]?.installed)
      .map((id) => ({
        id,
        name: labels[id],
        disabled: drivers[id]?.installed === false,
      })),
    ...(item ? [{ id: 'zhihe', name: '智合 · 数字员工', disabled: false }] : []),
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
  async function switchAssistantModel(
    service: string,
    model: string,
    connection: string,
    directSession?: string,
  ) {
    const id = chatProvider(service);
    const before = id && profiles[id];
    if (!id || !before || provider !== id) throw Error('请先连接供应商。');
    if (route.kind === 'direct' && directSession) {
      const current = await modelChat.status(id, {
        caseId: scopeId,
        session: directSession,
        connection: route.connection,
      });
      if (current.status !== 'ready' || current.connection !== route.connection)
        throw Error('请先重新连接这段对话的原账号。');
    }
    await selectDefaultModel(id, before, model);
    const next = await bindProfile(scopeId, !!sdk, id, await modelProfile(id));
    if (
      !next ||
      next.model !== model ||
      next.connection !== connection ||
      next.historyScope !== before.historyScope
    ) {
      setRevision((n) => n + 1);
      throw Error('模型连接已变化，请重新选择。');
    }
    // Older automation transcripts use the provider's own thread store.
    // Rebind its existing ID there; it cannot be resumed as an SDK session.
    if (route.kind === 'direct' && directSession) {
      await modelChat.switchModel({
        session: directSession,
        caseId: scopeId,
        provider: id,
        connection: route.connection,
        targetProvider: id,
        targetConnection: next.connection,
        model: next.model,
        confirmTransfer: false,
      });
      forgetRecentSession(directSession);
      navigation.continueSession?.(directSession, id, next.connection);
    }
    setProfiles((current) => ({ ...current, [id]: next }));
    setConfigured((current) => ({ ...current, [id]: next.model }));
  }
  const profile = provider === 'zhihe' ? null : profiles[provider];
  // A saved automation has a provider receipt, not an SDK session ID. Use
  // its existing account-bound history until a new topic is requested.
  const providerSession = !!location.sessionId && !!location.historicalConnection;
  const route: Route = website
    ? { kind: 'site', provider: officialChat.id, connection: officialChat.profile, model: '智合' }
    : provider === 'zhihe'
      ? {
          kind: 'research',
          provider,
          connection: catalog?.connection ?? '',
          model: '智合 · 数字员工',
        }
      : {
          provider,
          connection: (sdk && !providerSession ? profile?.connection : chatConnection) ?? '',
          model: profile?.model || labels[provider],
          windowTokens: profile?.windowTokens,
          ...(sdk === false || providerSession ? { kind: 'direct' as const } : {}),
        };
  const channel = channelFor(
    route,
    route.kind === 'site' || route.kind === 'research' ? undefined : profile?.historyScope,
  );
  const carry =
    location.carry?.caseId === scopeId && location.carry.channel === channel.key
      ? location.carry
      : undefined;
  const scopeKey = assistantScope(scopeId, route, profile?.historyScope, location.sessionId);
  const resume =
    sessions.current.get(scopeKey) ??
    (!route.kind &&
    entry?.provider === route.provider &&
    (entry.historyScope
      ? entry.historyScope === profile?.historyScope
      : entry.connection === route.connection)
      ? entry.harnessSession
      : undefined);
  async function askResearch(text: string) {
    if (!tool || !catalog || !configured.zhihe)
      throw Error('请先在模型与服务中连接智合数字员工并选择工具。');
    const answer = await invoke<string>('research_call', {
      connection: catalog.connection,
      name: tool.name,
      arguments: argsFor(tool, extra, text, researchTurns),
    });
    setResearchTurns((prev) => [...prev, { question: text, answer }]);
  }
  useEffect(() => setResearchTurns([]), [scopeId]);
  if (!nativeRuntime) return null;
  if (embedded && (!item || item.id === generalChatId))
    return <p role="alert">当前案件不可用，请先打开已保存的案件。</p>;
  return (
    <section className={embedded ? 'case-research-inline' : 'case-research'}>
      {!embedded && !onDismiss && (
        <Button icon={BookOpenCheck} onClick={() => setOpen(true)}>
          案件助手
        </Button>
      )}
      {open && (
        <ResearchSurface embedded={embedded} visible={visible} onClose={closeAssistant}>
          {showServices && (
            <Dialog
              title="模型与服务"
              className="ca-services-dialog"
              showFooter={false}
              onClose={() => setShowServices(false)}
            >
              <div className="ca-services">
                <div className="research-heading">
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
                  模型与服务
                  <Select
                    aria-label="研究服务"
                    value={website ? 'zhihe-main' : provider}
                    disabled={a.busy || mainBusy}
                    onValueChange={(v) => {
                      chooseFromComposer(v);
                    }}
                  >
                    {services.map(({ id, name, disabled }) => (
                      <option key={id} value={id} disabled={disabled}>
                        {name}
                        {disabled
                          ? ' · 当前平台不支持'
                          : id !== officialChat.id && !configured[id as Provider]
                            ? ' · 未连接'
                            : ''}
                      </option>
                    ))}
                  </Select>
                </label>
                {!website && item && provider === 'zhihe' && (
                  <>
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
                          onClick={() =>
                            void a.run(() => invoke('research_open', { caseId: item.id }))
                          }
                        >
                          {pinned ? '打开已关联会话' : '打开智合网页'}
                        </Button>
                      </div>
                    </details>
                  </>
                )}
                {website && item && (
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
          ) : (
            <DshChat
              connections={connections}
              prepare={visible && !route.kind && !!profile?.canPrepare}
              key={scopeId}
              scopeKey={scopeKey}
              sessionKey={scopeKey + JSON.stringify([location.revision, location.sessionId])}
              topicNavigation={{ channel, channels, snapshot, initial: carry }}
              caseId={scopeId}
              embedded={embedded}
              focusRequest={focusRequest}
              title={item?.title}
              work={item ? { item, data, save } : undefined}
              efforts={route.kind ? undefined : profile?.reasoningEfforts}
              route={route}
              navigation={navigation}
              services={services}
              selectService={chooseFromComposer}
              research={
                route.kind === 'research'
                  ? {
                      turns: researchTurns,
                      send: askResearch,
                      clear: () => setResearchTurns([]),
                      tool: toolName,
                    }
                  : undefined
              }
              resume={resume || undefined}
              rememberSession={(id) => sessions.current.set(scopeKey, id ?? '')}
              openWorkspace={(id, session, target = channel) => {
                if (id === scopeId) {
                  showTopic(id, target, session);
                  return;
                }
                if (embedded) return;
                const next = {
                  provider: target.route.provider,
                  connection: target.route.connection,
                  ...(target.route.kind
                    ? { sessionId: session }
                    : {
                        harnessSession: session,
                        historyScope: target.historyScope,
                      }),
                };
                if (id === generalChatId) onGeneralAgent?.(next);
                else if (onEnterCase) onEnterCase(id, next);
                else showTopic(id, target, session);
              }}
              onBusy={setMainBusy}
              onClose={embedded ? undefined : closeAssistant}
              onServices={() => setShowServices(true)}
              models={availableModels}
              choose={switchAssistantModel}
            />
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
            typeof settings === 'string' ? settings : website ? 'zhihe-main' : provider
          }
          onClose={() => {
            setSettings(false);
            setRevision((r) => r + 1);
          }}
        />
      )}
    </section>
  );
}
