import skeleton from '@deepseek-ai/dsh-client-ui-conversation/src/client/skeleton/ConversationRoot.module.css';
import {
  scrollMetrics,
  useScrollFollow,
} from '@deepseek-ai/dsh-client-ui-chat/src/client/chat/use-scroll-follow.ts';
import { zh as chatWords } from '@deepseek-ai/dsh-client-ui-chat/src/client/locale.ts';
import { IconChevronDownOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/src/client/icons/index.tsx';
import flow from '@deepseek-ai/dsh-client-ui-chat/src/client/chat/ChatView.module.css';
import hero from '@deepseek-ai/dsh-client-ui-conversation/src/client/skeleton/HeroShell.module.css';
import AssistantMark from '../../../components/AssistantMark';
import { InputControls } from '../../../../desktop/dsh/ui/InputControls';
import { Models, Permissions, ConfirmAccess } from './Selectors';
import { useProductIcons } from '../../../../desktop/dsh/ui/icon-sprite';
import { createConversationView, historyView } from './conversation';
import { PlanChip } from '../../../../desktop/dsh/ui/PlanModeControl';
import { zh as planWords } from '@deepseek-ai/dsh-client-ui-plan/src/client/locales.ts';
import { QueueDock, type Echo, type QueueAction } from '../../../../desktop/dsh/ui/QueueDock';
import { GoalBar, type GoalActionResult } from '../../../../desktop/dsh/ui/GoalBar';
import { zh as goalWords } from '@deepseek-ai/dsh-client-ui-goal/src/client/locales.ts';
import type { GoalSnapshot } from '../../../services/dsh';
import { useTriggers } from './Triggers';
import { Plugins } from './Plugins';
import { useModelConversation } from '../useModelConversation';
import { useTopic, type TopicNavigation } from './useTopic';
import { sameAddress, lastExchange, type Channel } from '../../../services/assistantTopics';
import { useChatDocuments } from '../chatDocuments';
import TurnChoice from '../TurnChoice';
import { providerTranscript } from './providerTranscript';
import type { Turn } from '../research';
import { useCallback, useEffect, useRef, useState, useMemo } from 'react';
import {
  BookOpen,
  FileText,
  Library,
  PanelRight,
  LoaderCircle,
  SquarePen,
  Puzzle,
  X,
  FolderOpen,
  PanelLeft,
  History,
} from 'lucide-react';
import {
  harness,
  type Route,
  type EventData,
  type Usage,
  type Decision,
  type Entry,
} from '../../../services/dsh';
import { storedTurn, type AssistantNavigation, type CaseWork } from '../caseAssistant';
import type { FileRef, ModelChoice } from '../../../services/modelChat';
import {
  resolveSubmitMode,
  DEFAULT_BUSY_ENTER_BEHAVIOR,
} from '../../../../desktop/dsh/ui/submission-policy';
import { SubmitMachine } from '@deepseek-ai/dsh-client-ui-conversation/src/client/input/machine.ts';
import { StopSequence } from '@deepseek-ai/dsh-client-ui-conversation/src/client/stop-sequence.ts';
import bar from '../../../../desktop/dsh/ui/InputBar.module.css';
import { UsageBar } from './Usage';
import { DecisionCard } from './Decision';
import { VoiceInput } from '../../../components/VoiceTextArea';
import { modelChat, type ResourceCollection, type SkillBase } from '../../../services/modelChat';
import ResourceLibrary from '../ResourceLibrary';
import { Transcript, TodoPanel } from './Transcript';
import { PluginSurface, usePluginPages } from './PluginPages';
import type { PageChoice } from '../../../services/assistantPlugins';
import { skillItems, downloadConversation, type MenuItem, actions } from './ComposerMenu';
import './dsh.css';
import { useComposerDrop } from './ComposerDrop';
import { Activity } from './Activity';
import { openAssistantPlugins } from '../../../services/assistantPlugins';
import { useSubsystems } from '../../../platform/SubsystemProvider';
import { supports as hasCapability } from '../../../platform/subsystems';
import { restoredRows, turnView } from './turns';
import { AssistantConnections } from '../../../services/assistantConnections';
import { effortLabels, effortPreferenceKey, savedEffort } from '../assistantStartup';
import { errorMessage } from '../../../services/errors';
import { CaseFiles, useCasePreview, usePanes, Workspaces } from './Workspace';

type Props = {
  connections?: AssistantConnections;
  prepare: boolean;
  scopeKey: string;
  topicNavigation: TopicNavigation;
  sessionKey: string;
  caseId: string;
  embedded: boolean;
  resume?: string;
  focusRequest?: number;
  rememberSession: (id?: string) => void;
  services: { id: string; name: string; disabled: boolean }[];
  selectService: (id: string) => void;
  research?: {
    turns: Turn[];
    send: (question: string) => Promise<void>;
    clear: () => void;
    tool: string;
  };

  openWorkspace: (id: string, session?: string, target?: Channel) => void;
  title?: string;
  route: Route;
  efforts?: string[];
  navigation: AssistantNavigation;
  onBusy: (busy: boolean) => void;
  onClose?: () => void;
  onServices: () => void;
  work?: CaseWork;
  models: (service: string) => Promise<ModelChoice[]>;
  choose: (
    service: string,
    model: string,
    connection: string,
    directSession?: string,
  ) => Promise<void>;
};
const reason: Record<string, string> = {
  dsh_runtime_install: '本机运行环境不可用，请使用完整安装包修复。',
  dsh_runtime_missing: '安装文件不完整，请使用完整安装包修复。',
  dsh_runtime_checksum: '安装文件校验失败。请从正式发布页重新安装。',
  dsh_runtime_exit: '助手已退出，可重新打开会话后继续。',
  dsh_session_busy: '上一轮正在退出，请稍后重试。',
  dsh_session_closed: '当前会话已关闭，请从历史记录恢复。',
};
type Host = { id: string; session: string };
// Keep workspace and pane preferences mounted across service changes.
// The keyed session owns only the active service's transient state and subscriptions.
export default function DshChat(props: Props) {
  const panes = usePanes(!!props.work, props.embedded);
  return (
    <div className="assistant-layout" ref={panes.layout}>
      <ChatSession key={props.sessionKey} {...props} panes={panes} />
    </div>
  );
}

function ChatSession({
  panes: basePanes,
  connections: sharedConnections,
  prepare,
  scopeKey,
  topicNavigation,
  caseId,
  embedded,
  resume,
  focusRequest,
  rememberSession,
  services,
  selectService,
  research,
  openWorkspace,
  route,
  efforts = [],
  title,
  navigation,
  onBusy,
  onClose,
  onServices,
  work,
  models,
  choose,
}: Props & { panes: ReturnType<typeof usePanes> }) {
  useProductIcons();
  const { manifest } = useSubsystems();
  const canManagePlugins = !route.kind || hasCapability(manifest, 'assistant-plugins');
  const [panel, show] = useState<'library' | 'plugins' | 'robot' | 'market'>();
  const [usage, setUsage] = useState<Usage | null>();
  const [detail, showDetail] = useState<'usage' | 'context'>();
  const [switching, setSwitching] = useState(false);
  // Effort is a local preference scoped to this account and model. It is
  // not part of the chat identity, history lookup, or message text.
  const effortKey = effortPreferenceKey(route);
  const [overrides, setOverrides] = useState<Record<string, string>>({});
  const preference = useMemo(() => {
    if (Object.hasOwn(overrides, effortKey)) return overrides[effortKey];
    return savedEffort(effortKey);
  }, [effortKey, overrides]);
  const levels = efforts.filter((id) => Object.hasOwn(effortLabels, id));
  const effort = levels.includes(preference) ? preference : '';
  const [permission, setPermission] = useState('workspace-write');
  const [risk, setRisk] = useState(false);
  const [planning, plan] = useState(false);
  const [goal, project] = useState<GoalSnapshot>();
  const [activation, setActivation] = useState<'armed' | 'disarmed'>('disarmed');
  const [revision, refresh] = useState(0);
  const card = useRef<HTMLDivElement>(null);
  const [libraries, setLibraries] = useState<ResourceCollection[]>([]);
  const [library, openLibrary] = useState<SkillBase>();
  const [listening, listen] = useState(false);

  const [agentRows, log] = useState<Entry[]>([]);
  const direct = route.kind === 'site' || route.kind === 'direct';
  const draftKey = 'assistant:' + scopeKey;
  const carried = topicNavigation.initial;
  const currentFiles = carried?.files.get(topicNavigation.channel.key);
  const localDraft = carried || navigation.fresh ? undefined : navigation.drafts.get(draftKey);
  const [agentDraft, editAgent] = useState(() => carried?.draft ?? localDraft?.question ?? '');
  const [agentBusy, setBusy] = useState(false);
  const [since, setSince] = useState(0);
  const [outcome, setOutcome] = useState<'idle' | 'failed' | 'stopped' | 'finished'>('idle');
  const [selected, setSelected] = useState<FileRef[]>(
    () => currentFiles?.selected ?? localDraft?.refs.flatMap((r) => (r.file ? [r.file] : [])) ?? [],
  );
  const [paths, setPaths] = useState<string[]>(
    () => currentFiles?.paths ?? localDraft?.localPaths ?? [],
  );
  const [pendingFiles, setPendingFiles] = useState(0);
  const [machine] = useState(() => new SubmitMachine());
  const [escapes] = useState(
    () =>
      new StopSequence(
        () => 500,
        () => {},
      ),
  );
  const [sending, setSending] = useState(false);
  const pending = useRef<
    | {
        id: string;
        attempt: NonNullable<SubmitMachine['sendingAttempt']>;
        command: boolean;
        admittedWhileBusy: boolean;
        reply?: (result: GoalActionResult) => void;
        files: FileRef[];
        paths: string[];
      }
    | undefined
  >(undefined);
  const preview = useCasePreview(basePanes, work);
  const { panes, open: previewMaterial, view: materialPreview, protectedEdit } = preview;
  const caseTitle = work?.item.id === caseId ? work.item.title : undefined;
  const attachments = paths.length + selected.length;

  const [phase, setPhase] = useState('');
  const [error, report] = useState('');
  const chat = useModelConversation({
    enabled: direct && !!route.connection,
    caseId,
    sessionId: navigation.sessionId,
    fresh: navigation.fresh,
    initialQuestion: agentDraft,
    service: {
      id: route.provider,
      profile: route.connection,
      label: route.model,
      login: route.kind === 'site' ? 'website' : 'settings',
    },
    refs: selected.map((file) => ({ key: 'file:' + file.id, label: file.name, text: '', file })),
    setError: report,
    beforeSend: () => setSelected([]),
    restore: (parts) => setSelected(parts.flatMap((p) => (p.file ? [p.file] : []))),
    archiveDocument: work
      ? (id, turn, name) => work.save('archive_chat_document', { caseId, id, turn, name })
      : undefined,
  });
  const transfer = useChatDocuments();
  const draft = direct ? chat.question : agentDraft;
  const edit = direct ? chat.setQuestion : editAgent;
  const busy = agentBusy || (direct && !!chat.pending);
  const rows = direct
    ? providerTranscript(chat, transfer)
    : research
      ? [
          ...providerTranscript(
            chat,
            transfer,
            research.turns.map((t) => ({ ...t, refs: [] })),
          ),
          ...agentRows,
        ]
      : agentRows;
  const pinFile = direct ? modelChat.original : harness.pinMaterial;
  const [questions, ask] = useState<Decision[]>([]);
  const [queued, queue] = useState<Echo[]>([]);
  const sidebarLabel = embedded ? '本案会话' : '案件工作区';
  // Opening a plugin from the transcript must not remount the conversation.
  useEffect(() => {
    if (!canManagePlugins) return;
    const open = (event: Event) => {
      if (event.defaultPrevented || !panes.layout.current?.getClientRects().length) return;
      event.preventDefault();
      panes.collapse();
      show(event instanceof CustomEvent && event.detail === 'market' ? 'market' : 'plugins');
    };
    window.addEventListener(openAssistantPlugins, open);
    return () => window.removeEventListener(openAssistantPlugins, open);
  }, [panes, canManagePlugins]);
  function toggleWorkspaces() {
    show(undefined);
    panes.set('workspaces', !panes.left);
  }
  function toggleCaseFiles() {
    show(undefined);
    if (pages.active) {
      pages.close();
      panes.set('files', true);
      return;
    }
    panes.set('files', !panes.right);
  }
  const workspace = useRef<string | undefined>(undefined);
  const [connections] = useState(() => sharedConnections ?? new AssistantConnections(harness));
  const live = useRef<Host | undefined>(undefined);
  const recorded = useRef(false);
  const session = useRef<string | undefined>(undefined);
  const pages = usePluginPages(caseId, canManagePlugins && panes.left, session.current);
  const openPage = (name: string) => {
    show(undefined);
    panes.collapse();
    pages.open(name);
  };
  const generation = useRef(0);
  const ready = useRef(false);
  const input = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (!panes.modal) return;
    const escape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      e.preventDefault();
      panes.collapse();
      requestAnimationFrame(() => input.current?.focus());
    };
    const el = panes.layout.current;
    el?.addEventListener('keydown', escape);
    return () => el?.removeEventListener('keydown', escape);
  }, [panes.modal]);
  const scroller = useRef<HTMLDivElement>(null);
  // Same threshold as ui-chat useChatReading. The case owns the scrollport
  // while the SDK tracks whether the reader is following the latest reply.
  const follow = useScrollFollow(true, 24 + 1);
  const [followingTail, setFollowingTail] = useState(true);
  const returnToBottom = useCallback(() => {
    const el = scroller.current;
    if (el) follow.toBottom(el, scrollMetrics(el), 'instant');
    setFollowingTail(true);
  }, [follow]);
  const question = questions[0];
  useEffect(() => {
    const key = draftKey;
    if (draft || attachments)
      navigation.drafts.set(key, {
        question: draft,
        localPaths: paths,
        refs: selected.map((file) => ({ key: file.id, label: file.name, text: '', file })),
      });
    else navigation.drafts.delete(key);
  }, [draft, draftKey, navigation.drafts, paths, selected, attachments]);
  function attachPaths(files: string[]) {
    if (!files.length) return;
    if (research || (direct && !work)) {
      report('请在案件中选择支持文件的服务后引用材料。');
      return;
    }
    setPaths((list) => [...new Set([...list, ...files])]);
    report('');
    show(undefined);
    focus();
  }
  const dropping = useComposerDrop(
    card,
    !question && !listening && !pendingFiles,
    attachPaths,
    report,
  );
  async function pasteImages(files: File[]) {
    if (research || (direct && !work)) {
      report('当前服务不能引用本地图片，请切换到支持附件的模型。');
      return;
    }
    const g = generation.current;
    setPendingFiles((n) => n + 1);
    try {
      const images = await Promise.allSettled(
        files.map((file) => harness.stageImage(caseId, file)),
      );
      if (g !== generation.current) return;
      attachPaths(images.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : [])));
      const failed = images.find((r) => r.status === 'rejected');
      if (failed)
        report(
          failed.reason instanceof Error ? failed.reason.message : '截图无法添加，请重新粘贴。',
        );
    } finally {
      setPendingFiles((n) => n - 1);
    }
  }
  function attach(id: string, name: string) {
    if (research) {
      report('数字员工只接受文字与工具参数。可在模型与服务中切换到主站对话以提供原件。');
      return;
    }
    if (!work || work.item.id !== caseId || selected.some((f) => f.id === id)) return;
    const g = generation.current;
    setPendingFiles((n) => n + 1);
    show(undefined);
    report('');
    focus();
    void pinFile(caseId, id)
      .then((file) => {
        if (g !== generation.current) return;
        if (file.name !== name) throw Error('材料已更名，请重新选择。');
        setSelected((list) => (list.some((x) => x.id === id) ? list : [...list, file]));
      })
      .catch((e) => {
        if (g === generation.current) report(name + ' · ' + errorMessage(e));
      })
      .finally(() => setPendingFiles((n) => n - 1));
  }
  function rename(id: string) {
    if (selected.some((f) => f.id === id)) {
      setSelected((list) => list.filter((f) => f.id !== id));
      report('所选材料已更改，已移除这份引用。请重新选择。');
    }
  }
  async function archiveDrops() {
    if (!caseTitle || !work || !paths.length || pendingFiles) return;
    const g = generation.current;
    const snapshot = paths;
    setPendingFiles((n) => n + 1);
    try {
      const result = await work.save('import_material_paths', {
        target: { caseId, proceedingId: null, parentId: null },
        paths: snapshot,
      });
      if (g !== generation.current) return;
      const failures = result.errors.map((e) =>
        typeof e === 'string' ? e : e.name + ' · ' + errorMessage(e.error),
      );
      const pinned: FileRef[] = [];
      for (const material of result.materials) {
        try {
          pinned.push(await pinFile(caseId, material.id));
        } catch (e) {
          failures.push(material.name + ' 已归档，无法引用 · ' + errorMessage(e));
        }
      }
      if (g !== generation.current) return;
      setSelected((list) => [...list, ...pinned.filter((f) => !list.some((x) => x.id === f.id))]);
      setPaths((list) => list.filter((p) => !snapshot.includes(p)));
      report(failures.join('\n'));
    } catch (e) {
      if (g === generation.current) report(errorMessage(e));
    } finally {
      setPendingFiles((n) => n - 1);
    }
  }
  const append = useCallback((s: string) => {
    edit((prev) => (prev && prev !== '/' ? prev + '\n' + s : s));
    show(undefined);
    requestAnimationFrame(() => input.current?.focus());
  }, []);
  const answer = useCallback(async (id: string, value: unknown) => {
    if (!connections.current) throw Error('会话已结束');
    await harness.dispatch(connections.current.id, { type: 'answer', id, value });
  }, []);
  const stoppedTurn = useRef<number | undefined>(undefined);
  const afterOpen = useRef<((ok: boolean) => void) | undefined>(undefined);
  const controls = useRef(new Map<string, (rejected?: string) => void>());
  function control(
    operation: QueueAction['kind'] | 'cancel' | 'page',
    message?: string,
    text?: string | PageChoice,
  ) {
    const host = live.current;
    if (!host || !ready.current) return Promise.reject(Error('连接未就绪'));
    const id = crypto.randomUUID();
    return new Promise<void>((resolve, reject) => {
      const finish = (rejected?: string) => {
        controls.current.delete(id);
        if (rejected) reject(Error(rejected));
        else resolve();
      };
      controls.current.set(id, finish);
      void harness
        .dispatch(host.id, { type: 'control', id, operation, message, text })
        .catch(() => finish('消息未送达'));
    });
  }
  async function ensureActive() {
    if (!ready.current && session.current) {
      await new Promise<void>((resolve, reject) => {
        if (afterOpen.current) return reject(Error('正在恢复会话'));
        afterOpen.current = (ok) => (ok ? resolve() : reject(Error('会话未能恢复')));
        if (!live.current) openHost();
      });
    }
  }
  const pageActions = {
    states: pages.states,
    open: openPage,
    loading: pages.loading,
    missing: pages.missing,
    async act(message: string, choice: PageChoice) {
      await ensureActive();
      await control('page', message, choice);
    },
  };
  async function updateQueue(message: string, action: QueueAction) {
    const text = action.kind === 'edit' ? action.content[0].text : undefined;
    await ensureActive();
    await control(action.kind, message, text);
    queue((list) =>
      list.flatMap((row) =>
        row.message !== message ? [row] : text !== undefined ? [{ ...row, text }] : [],
      ),
    );
  }
  function close(switchTopic = false) {
    const keep =
      switchTopic &&
      prepare &&
      recorded.current &&
      ready.current &&
      !pending.current &&
      !busy &&
      !question &&
      !queued.length &&
      !controls.current.size &&
      activation !== 'armed';
    afterOpen.current?.(false);
    afterOpen.current = undefined;
    for (const finish of controls.current.values()) finish('会话已关闭');
    generation.current++;
    if (!recorded.current) session.current = undefined;
    live.current = undefined;
    ready.current = false;
    machine.dispatch({ type: 'release' });
    escapes.reset();
    pending.current?.reply?.({ ok: false, error: { message: '会话已关闭', code: 'closed' } });
    pending.current = undefined;
    setSending(false);
    setActivation('disarmed');
    return connections.leave(keep, switchTopic);
  }
  function stop() {
    if (direct) {
      chat.stop();
      return;
    }
    if (ready.current && live.current) {
      const g = generation.current;
      void control('cancel').catch(() => {
        if (g === generation.current) report('停止请求未送达，请重试。');
      });
      return;
    }
    close();
    setOutcome('stopped');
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
    [onBusy, route.connection, route.model],
  );
  useEffect(() => {
    if (focusRequest) input.current?.focus();
  }, [focusRequest]);
  useEffect(() => {
    onBusy(busy || switching || !!question || listening || protectedEdit);
  }, [busy, switching, question, listening, protectedEdit, onBusy]);
  useEffect(() => {
    if (follow.active || question) returnToBottom();
  }, [rows, phase, question, queued, error, follow, returnToBottom]);
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    // Keep the last message above the dock when a task expands or the draft grows.
    // A reader who has scrolled up keeps their own position.
    const observer = new ResizeObserver(() => {
      if (el.clientHeight && (follow.active || follow.nearBottom(scrollMetrics(el))))
        returnToBottom();
    });
    const unbind = follow.bind(el);
    observer.observe(el);
    if (el.firstElementChild) observer.observe(el.firstElementChild);
    return () => {
      unbind();
      observer.disconnect();
    };
  }, [follow, returnToBottom]);
  useEffect(() => {
    const el = input.current;
    if (!el || CSS.supports('field-sizing', 'content')) return;
    el.style.height = 'auto';
    el.style.height = Math.max(36, el.scrollHeight) + 'px';
  }, [draft, question, panel]);
  function failed(e: unknown) {
    const text = String(e);
    setOutcome('failed');
    report(reason[text] ?? errorMessage(e));
    if (pending.current) settle(pending.current.id, false);
    setBusy(false);
    setPhase('');
    ask([]);
    queue([]);
    close();
  }
  function settle(id: string, ok: boolean, message = '指令未送达') {
    const request = pending.current;
    if (!request || id !== request.id) return;
    request.reply?.(ok ? { ok: true } : { ok: false, error: { message, code: 'command' } });
    const effects = machine.dispatch({ type: 'sink-settled', attempt: request.attempt, ok });
    pending.current = undefined;
    setSending(false);
    for (const effect of effects) {
      if (effect.type !== 'commit-draft' || request.command) continue;
      edit('');
      if (request.files.length)
        setSelected((list) => list.filter((file) => !request.files.some((f) => f.id === file.id)));
      if (request.paths.length)
        setPaths((list) => list.filter((path) => !request.paths.includes(path)));
    }
  }
  function deliver() {
    const request = pending.current;
    if (!live.current || !request) return;
    const g = generation.current;
    void harness
      .dispatch(live.current.id, {
        type: 'query',
        id: request.id,
        text: request.attempt.draftSnapshot,
        attachments: request.files,
        paths: request.paths,
      })
      .catch((e) => {
        if (g !== generation.current || pending.current?.id !== request.id) return;
        receive({ type: 'failure', id: request.id, text: reason[String(e)] ?? errorMessage(e) });
      });
  }
  function receive(e: EventData, restoring = false) {
    if (e.type === 'page-status') {
      pages.status(e, restoring);
      if (
        !restoring &&
        e.phase === 'installed' &&
        e.slot === 'sidebar-left' &&
        panes.dock('workspaces')
      )
        panes.set('workspaces', true);
      return;
    }
    if (e.type === 'prepared') {
      if (e.view.length) {
        log((entries) => restoredRows(entries, e.view));
        for (const row of e.view) if (row.type !== 'entry') receive(row, true);
      }
      return;
    }
    if (e.type === 'inbox') {
      queue((list) => [
        ...list.filter((item) => !item.message),
        ...e.items.map((item) => ({
          ...item,
          placement: 'queued' as const,
          requestId: list.find((row) => row.message === item.message)?.requestId ?? item.message,
        })),
      ]);
      return;
    }
    if (e.type === 'controlled') {
      if (e.id) controls.current.get(e.id)?.(e.rejected);
      return;
    }
    if (e.type === 'usage') {
      setUsage(e.usage);
      return;
    }
    if (e.type === 'ready') {
      const host = connections.current;
      if (!host) return;
      live.current = host;
      workspace.current = host.workspace;
      session.current = host.session;
      ready.current = true;
      afterOpen.current?.(true);
      afterOpen.current = undefined;
      if (pending.current) {
        deliver();
        setPhase('正在处理…');
      } else setPhase('');
    } else if (e.type === 'accepted') {
      if (e.id) {
        if (e.id !== pending.current?.id) return;
        queue((list) =>
          list.flatMap((row) =>
            row.requestId !== e.id
              ? [row]
              : e.message && !e.rejected
                ? [{ ...row, message: e.message }]
                : [],
          ),
        );
        if (e.rejected && !pending.current?.reply) report(e.rejected);
        settle(e.id, !e.rejected, e.rejected);
      }
    } else if (e.type === 'permission' && e.text) setPermission(e.text);
    else if (e.type === 'plan-mode') plan(e.text === 'on');
    else if (e.type === 'goal') {
      project(e.goal);
      if (e.activation) setActivation(e.activation);
    } else if (e.type === 'skill-catalog') refresh((n) => n + 1);
    else if (e.type === 'entry') {
      if (e.kind === 'result' && e.name === 'plugin_manager' && !e.failed) pages.refresh();
      recorded.current = true;
      rememberSession(session.current);
      if (e.kind === 'assistant' && e.turn !== undefined && e.turn === stoppedTurn.current) return;
      if (e.kind === 'boundary' && e.boundary === 'turn/end' && e.finish === 'aborted') {
        stoppedTurn.current = e.turn;
        setOutcome('stopped');
      }
      if (e.kind === 'boundary' && e.boundary === 'turn/start') {
        stoppedTurn.current = undefined;
        setOutcome('idle');
      }
      if (e.kind === 'error') setOutcome('failed');
      if (e.kind === 'user' && e.message)
        queue((q) => q.filter((item) => item.message !== e.message));
      if (
        e.kind === 'assistant' ||
        e.kind === 'tool' ||
        e.kind === 'result' ||
        e.kind === 'receipt'
      )
        setPhase('');
      log((items) => [...items, e]);
    } else if (e.type === 'status') {
      if (e.status === 'running') setBusy(true);
      if (e.status === 'idle' && !pending.current) {
        setBusy(false);
        setOutcome((previous) =>
          previous === 'failed' || previous === 'stopped' ? previous : 'finished',
        );
        setPhase('');
        queue((q) => q.filter((item) => !!item.message && item.placement === 'queued'));
      }
    } else if (e.type === 'ask') {
      ask((items) => [...items, e]);
      setPhase('');
    } else if (e.type === 'settled' || e.type === 'cancel') {
      ask((items) => items.filter((q) => q.id !== e.id && q.call !== e.id));
      setPhase('');
    } else if (e.type === 'phase')
      setPhase(e.text?.includes('DSH') ? '正在准备会话…' : (e.text ?? ''));
    else if (e.type === 'command') {
      if (e.text)
        log((items) =>
          items.at(-1)?.text === e.text
            ? items
            : [...items, { type: 'entry', kind: 'assistant', time: Date.now(), text: e.text }],
        );
    } else if (e.type === 'failure' && e.id && e.id !== pending.current?.id) return;
    else if (e.type === 'failure' && pending.current?.admittedWhileBusy) {
      const id = pending.current.id;
      queue((list) => list.filter((item) => item.requestId !== id));
      report(e.text ?? '这条消息未送达。');
      settle(id, false, e.text);
    } else if (e.type === 'fatal' || e.type === 'failure') failed(e.text ?? '本轮未完成。');
  }
  function commandResult(command: string): Promise<GoalActionResult> {
    return new Promise((resolve) => {
      if (!pending.current) submit(false, command, resolve);
      if (pending.current?.reply !== resolve)
        resolve({ ok: false, error: { message: '指令尚未提交，请稍后重试', code: 'busy' } });
    });
  }
  function submit(
    accelerated = false,
    command?: string,
    reply?: (result: GoalActionResult) => void,
  ) {
    if (thread.loading) return;
    if (!route.connection && !research) {
      onServices();
      return;
    }
    if (route.kind) {
      if (busy || command || !draft.trim() || pendingFiles || listening || switching) return;
      if (paths.length) {
        report('请先点击「归入本案并引用」，再向所选服务发送文件。');
        return;
      }
      if (direct && chat.status !== 'ready') {
        if (route.kind === 'site') void chat.connect();
        else onServices();
        return;
      }
      if (direct && (chat.uncertain || chat.opening)) return;
      show(undefined);
      report('');
      follow.setFollowing(true);
      setSince(Date.now());
      setOutcome('idle');
      if (research) {
        const request = draft.trim();
        edit('');
        setBusy(true);
        queue([{ requestId: crypto.randomUUID(), text: request, placement: 'transcript' }]);
        void research
          .send(request)
          .catch((e) => {
            report(errorMessage(e));
            edit((prev) => prev || request);
          })
          .finally(() => {
            setBusy(false);
            queue([]);
          });
      } else void chat.send().catch((e) => report(errorMessage(e)));
      return;
    }
    const text = (command ?? draft).trim().replace(/^\/助手使用说明(?=\s|$)/, '/dsh-doc');
    if ((!text && !attachments) || switching || questions.length || listening || pendingFiles)
      return;
    const includeFiles =
      !command && !/^\/(goal|plan|permission|compact|model|export|feedback)(?:\s|$)/.test(text);
    if (includeFiles && selected.length && !caseTitle) {
      report('请回到所选材料所属的案件。');
      return;
    }
    const mode = resolveSubmitMode(
      DEFAULT_BUSY_ENTER_BEHAVIOR,
      busy,
      accelerated ? 'accelerated' : 'enter',
      false,
    );
    const files = includeFiles ? selected : [];
    const localPaths = includeFiles ? paths : [];
    const [effect] = machine.dispatch({
      type: 'enter',
      mode,
      draft: text,
      occurrences: [],
      quotes: [],
      attachmentIds: [
        ...files.map((f) => f.id),
        ...localPaths,
      ] as import('@deepseek-ai/dsh-client-ui-conversation/src/client/contract/input.ts').DraftAttachmentId[],
    });
    // Unclaimed slash commands are resolved by the SDK's session/query.
    const sink =
      effect?.type === 'adjudicate'
        ? machine.dispatch({
            type: 'adjudicated',
            attempt: effect.attempt,
            outcome: undefined,
          })[0]
        : effect;
    if (sink?.type !== 'default-sink') return;
    pending.current = {
      id: crypto.randomUUID(),
      attempt: sink.attempt,
      command: !!command,
      admittedWhileBusy: busy,
      reply,
      files,
      paths: localPaths,
    };
    setSending(true);
    if (!busy) {
      setSince(Date.now());
      setOutcome('idle');
    }
    follow.setFollowing(true);
    report('');
    show(undefined);
    setBusy(true);
    const echo: Echo = {
      requestId: pending.current.id,
      text: text.replace(/^\/dsh-doc(?=\s|$)/, '/助手使用说明'),
      files: [
        ...files.map((file) => file.name),
        ...localPaths.map((path) => path.split(/[\\/]/).at(-1) || path),
      ],
      placement: busy || queued.length ? 'queued' : 'transcript',
    };
    if (!command) queue((q) => [...q, echo]);
    if (ready.current) {
      deliver();
      return;
    }
    if (!live.current && !afterOpen.current) openHost();
  }
  function openHost(warm = false) {
    if (!warm) setPhase('正在准备会话…');
    const g = generation.current;
    connections.connect(
      caseId,
      effort ? { ...route, reasoningEffort: effort } : route,
      session.current,
      (e) => {
        if (g !== generation.current) return;
        if (e.type === 'fatal' && connections.warming) {
          // A background start must not replace a readable transcript with
          // an error or retry a user's message. Keep the cold path available.
          void connections.leave();
          const id = session.current;
          if (id)
            void harness
              .load(caseId, route, id)
              .then(({ view }) => {
                if (g === generation.current && !connections.current && !pending.current)
                  receive({ type: 'prepared', view });
              })
              .catch(() => {});
          return;
        }
        receive(e);
      },
      warm,
      scopeKey,
    );
  }
  async function topic(id?: string, preserveDraft = false) {
    if (busy || question || pendingFiles || protectedEdit) return;
    pages.reset();
    if (materialPreview) preview.close();
    if (!preserveDraft) thread.reset();
    if (direct) {
      navigation.drafts.delete(draftKey);
      if (id) navigation.continueSession?.(id, route.provider, route.connection);
      else navigation.newSession();
      return;
    }
    if (research) research.clear();
    else rememberSession(id);
    close(true);
    workspace.current = undefined;
    const g = generation.current;
    session.current = id;
    stoppedTurn.current = undefined;
    setUsage(undefined);
    showDetail(undefined);
    setSince(0);
    setOutcome('idle');
    if (!preserveDraft) {
      setSelected([]);
      setPaths([]);
      edit('');
    }
    setPermission(id ? '' : 'workspace-write');
    plan(false);
    project(undefined);
    recorded.current = !!id;
    show(undefined);
    log([]);
    report('');
    queue([]);
    ask([]);
    setPhase('');
    follow.setFollowing(true);
    if (id) {
      setSwitching(true);
      try {
        const result = await harness.load(caseId, route, id, prepare);
        if (g === generation.current) {
          workspace.current = result.workspace;
          log(restoredRows(result.rows, result.view));
          for (const event of result.view) if (event.type !== 'entry') receive(event, true);
          if (prepare) openHost(true);
        }
      } catch (e) {
        if (g === generation.current) failed(e);
      } finally {
        if (g === generation.current) setSwitching(false);
      }
    }
    input.current?.focus();
  }
  const initialResume = useRef(resume);
  useEffect(() => {
    if (!route.kind && initialResume.current) void topic(initialResume.current, true);
  }, []);
  const currentSession = direct ? (chat.handle ?? undefined) : session.current;
  const thread = useTopic(topicNavigation, {
    caseId,
    session: currentSession,
    rows,
    workspace: workspace.current,
    draft,
    selected,
    paths,
    transfer,
    opening: switching || (direct && chat.opening),
    saved: !direct || (!chat.pending && !chat.uncertain && chat.turns.every(storedTurn)),
    report,
  });
  const previous = thread.parts.at(-1);
  const quotation =
    previous && previous.channel !== topicNavigation.channel.key && !busy && !thread.loading
      ? lastExchange(previous.rows)
      : undefined;
  const recipient =
    services.find((item) => item.id === route.provider)?.name.split(' · ')[0] ?? route.model;
  const current = thread.parts.length ? thread.title : rows.find((r) => r.kind === 'title')?.text;
  const locked =
    thread.loading ||
    protectedEdit ||
    switching ||
    sending ||
    (direct && chat.opening) ||
    busy ||
    !!question ||
    listening ||
    !!pendingFiles;
  const [conversationView] = useState(createConversationView);
  const view = useMemo(() => conversationView(agentRows), [agentRows, conversationView]);
  const { history, active: lastPlan } = turnView(rows, since, busy);
  useEffect(() => {
    if (!prepare || !route.connection) {
      if (connections.warming) void connections.leave();
      return;
    }
    // Start the local runtime while the user is composing. Never allocate a
    // visible session, resume a goal or submit a query just for opening the tab.
    if (switching) return;
    const g = generation.current;
    const timer = setTimeout(() => {
      if (g === generation.current && !pending.current && !connections.current) openHost(true);
    }, 0);
    return () => clearTimeout(timer);
  }, [prepare, route.connection, route.model, effort, currentSession, switching]);
  const ctx = {
    caseId,
    route,
    session: currentSession,
    workspace: workspace.current,
    previewWord: preview.previewWord,
    caseTitle,
    materials: new Map(
      (work?.data.materials ?? [])
        .filter((m) => m.kind === 'file' && m.caseId === caseId && !m.deletedAt)
        .map((m) => [m.id, m.name]),
    ),
    onReceipt: (entry: Entry) => {
      if (currentSession === session.current) log((prev) => [...prev, entry]);
    },
  };
  const empty =
    !thread.parts.length &&
    !thread.loading &&
    !rows.length &&
    !queued.length &&
    !busy &&
    !error &&
    !question;
  const references = (): MenuItem[] => {
    return [
      ...(work?.data.materials ?? [])
        .filter((m) => m.caseId === caseId && !m.deletedAt && m.kind === 'file')
        .map((m) => ({
          section: '材料',
          name: m.id,
          label: m.name,
          description: '本案材料',
          icon: FileText,
        })),
      ...(embedded ? [] : navigation.cases).map((c) => ({
        section: '案件',
        name: c.id,
        label: c.title,
        description: c.detail,
        icon: FolderOpen,
        disabled: locked,
      })),
    ];
  };
  const commands = (): MenuItem[] =>
    [
      ...actions.map((o) => ({
        ...o,
        disabled: locked && ['plan', 'compact', 'permission'].includes(o.name),
      })),
      ...(embedded
        ? []
        : [
            {
              section: '工作区',
              name: 'cases',
              label: '关联案件',
              description: '',
              icon: FolderOpen,
              disabled: locked,
            },
          ]),
      { section: '工作区', name: 'skills', label: '技能', description: '', icon: BookOpen },
      {
        section: '工作区',
        name: 'plugins',
        label: '插件',
        description: '管理本机插件和来源',
        icon: Puzzle,
      },
      { section: '工作区', name: 'library', label: '模板库', description: '', icon: Library },
    ].filter((o) => supports(o.name));
  const supports = (name: string) =>
    !route.kind ||
    (name === 'plugins' && canManagePlugins) ||
    ['model', 'export', 'feedback', 'cases', 'library'].includes(name) ||
    (name === 'file' && direct && !!work);
  const focus = () => requestAnimationFrame(() => input.current?.focus());
  // The installed skill registry belongs to this workspace, not to a menu or turn.
  // Coalesce the first click with idle preload. A failed read must remain retryable.
  const catalog = useMemo(() => {
    let inflight: Promise<MenuItem[]> | undefined;
    let saved: { items: MenuItem[]; until: number } | undefined;
    return () => {
      if (route.kind || !route.connection) return Promise.resolve([]);
      if (saved && saved.until > Date.now()) return Promise.resolve(saved.items);
      return (inflight ??= harness
        .skills(caseId, route)
        .then((s) => {
          if (s.skillError) throw Error(s.skillError);
          const items = skillItems(s.skills);
          saved = { items, until: Date.now() + 60000 };
          return items;
        })
        .finally(() => {
          inflight = undefined;
        }));
    };
  }, [caseId, route.provider, route.connection, route.kind, revision]);
  useEffect(() => {
    if (route.kind || !route.connection) return;
    const timer = setTimeout(() => void catalog().catch(() => {}), 80);
    return () => clearTimeout(timer);
  }, [catalog]);
  const triggers = useTriggers(currentSession ?? draftKey, draft, {
    commands,
    references,
    skills: () =>
      catalog().catch((e) => {
        report(errorMessage(e));
        return [];
      }),
    choose: (item, span) => {
      if (triggers.valid(span))
        pick(item, draft.slice(0, span.start) + draft.slice(span.end), span.start);
    },
    insert: (text, span) => {
      if (!triggers.valid(span)) return;
      edit(draft.slice(0, span.start) + text + draft.slice(span.end));
      restoreCaret(span.start + text.length);
    },
  });
  useEffect(() => {
    if (question || switching || panel) triggers.dismiss();
  }, [question, switching, panel]);
  useEffect(() => {
    if (triggers.slash) triggers.refresh();
  }, [catalog]);
  useEffect(() => {
    if (!triggers.slash) triggers.refresh();
  }, [work?.data.materials]);
  useEffect(() => {
    if (panel !== 'library') return;
    let current = true;
    void modelChat
      .resources(caseId, { action: 'collections' })
      .then((v) => {
        if (current && v.kind === 'collections') setLibraries(v.rows);
      })
      .catch((e) => {
        if (current) report(String(e));
      });
    return () => {
      current = false;
    };
  }, [panel, caseId]);
  function openSource(name: 'skill' | 'command') {
    show(undefined);
    triggers.toggleSource(name, input.current);
    focus();
  }
  function restoreCaret(at: number) {
    requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.setSelectionRange(at, at);
    });
  }
  function pick(o: MenuItem, prefix = draft, caret?: number) {
    if (o.disabled) return;
    show(undefined);
    focus();
    if (o.section === '材料') {
      edit(prefix);
      attach(o.name, o.label);
      if (caret !== undefined) restoreCaret(caret);
      return;
    }
    if (o.section === '案件') {
      edit(prefix);
      if (!embedded && o.name !== caseId) navigation.enter(o.name, false);
      return;
    }
    edit(prefix);
    switch (o.name) {
      case 'usage':
      case 'context':
        showDetail(o.name);
        break;
      case 'goal':
        edit('/goal ' + prefix);
        break;
      case 'plan':
        submit(false, planning ? '/plan off' : '/plan');
        break;
      case 'model':
        card.current?.querySelector<HTMLButtonElement>('[data-model-seat] button')?.click();
        break;
      case 'permission':
        card.current?.querySelector<HTMLButtonElement>('[data-permission-seat] button')?.click();
        break;
      case 'compact':
        submit(false, '/compact');
        break;
      case 'feedback':
        edit(prefix + '关于本次对话的反馈：');
        break;
      case 'export':
        if (!rows.length && !thread.parts.length) report('当前会话还没有可导出的内容。');
        else
          try {
            downloadConversation(thread.parts.length ? thread.parts.flatMap((p) => p.rows) : rows);
          } catch (e) {
            report(String(e));
          }
        break;
      case 'file':
        void harness
          .pickFiles()
          .then(attachPaths)
          .catch((e) => report(String(e)));
        break;
      case 'cases':
        panes.set('workspaces', true);
        break;
      case 'plugins':
        show('plugins');
        break;
      case 'skills':
        openSource('skill');
        break;
      case 'library':
        show('library');
        break;
    }
  }
  function change(el: HTMLTextAreaElement, composing: boolean) {
    edit(el.value);
    show(undefined);
    triggers.track(el.value, el.selectionStart, composing);
  }
  function fire(accelerated = false) {
    if (pending.current) return;
    const slash = /^\/(\w+)(?:\s|$)/.exec(draft.trim())?.[1];
    if (route.kind && slash && actions.some((a) => a.name === slash) && !supports(slash)) {
      report('当前服务不支持此指令。可通过发送栏切换模型与服务。');
      return;
    }
    if (canManagePlugins && /^\/plugins$/i.test(draft.trim())) {
      edit('');
      show('plugins');
      return;
    }
    const local = /^\s*\/(usage|context)(?:\s|$)/i.exec(draft);
    if (local && !route.kind) {
      show(undefined);
      showDetail(local[1].toLowerCase() === 'context' ? 'context' : 'usage');
      edit(draft.slice(local[0].length));
      return;
    }
    if (
      !route.kind &&
      !triggers.open &&
      /^\/(?:permission|权限)\s+danger-full-access$/.test(draft.trim()) &&
      permission !== 'danger-full-access'
    ) {
      if (!locked) setRisk(true);
      return;
    }
    if (triggers.arbitrate('enter')) return;
    if (['/', '@'].includes(draft.trim())) {
      triggers.track(draft, input.current?.selectionStart ?? draft.length);
      return;
    }
    const action = actions.find(
      (o) => '/' + o.name === draft.trim() && !['goal', 'plan', 'compact'].includes(o.name),
    );
    if (action && supports(action.name)) {
      pick(action, '');
      return;
    }
    submit(accelerated);
  }
  const tabs = currentSession ? pages.pages.filter((p) => p.slot === 'page') : [];
  const side =
    pages.active?.slot === 'sidebar-right' && panes.dock('files') && !materialPreview && !question;
  const surface = !question && pages.active && pages.scope && (
    <PluginSurface
      key={pages.active.digest}
      caseId={caseId}
      scope={pages.scope}
      page={pages.active}
      session={currentSession}
      side={side}
      close={pages.close}
      title={pages.title}
    />
  );
  return (
    <>
      {panes.modal && (
        <button
          type="button"
          className="ca-inspector-scrim"
          aria-label="关闭侧栏"
          onClick={panes.collapse}
        />
      )}
      {panes.left && (
        <Workspaces
          cases={navigation.cases}
          caseOnly={embedded}
          caseId={caseId}
          active={thread.active}
          channels={topicNavigation.channels}
          title={thread.title}
          locked={locked}
          modal={panes.modal === 'workspaces'}
          pages={pages}
          openPage={openPage}
          plugin={
            canManagePlugins
              ? (target) => {
                  panes.collapse();
                  show(target);
                }
              : undefined
          }
          close={() => panes.set('workspaces', false)}
          open={(id, selectedTopic) => {
            if (locked || (embedded && id !== caseId)) return;
            pages.close();
            show(undefined);
            panes.collapse();
            const target = topicNavigation.channels.find((c) => c.key === selectedTopic?.channel);
            if (
              id === caseId &&
              selectedTopic &&
              thread.active &&
              sameAddress(selectedTopic, thread.active)
            )
              return;
            if (id !== caseId || (target && target.key !== topicNavigation.channel.key))
              openWorkspace(id, selectedTopic?.session, target);
            else void topic(selectedTopic?.session);
          }}
        />
      )}
      <section
        className="dsh"
        data-plugin-open={!!surface && !side}
        data-plugin-tab={!!surface && pages.active?.slot === 'page'}
        inert={!!panes.modal}
        aria-label="案件助手"
        onKeyDown={(e) => {
          if (e.key === 'Escape' && panel === 'library') {
            e.stopPropagation();
            show(undefined);
            focus();
          }
        }}
      >
        {risk && (
          <ConfirmAccess
            locked={locked}
            cancel={() => setRisk(false)}
            confirm={() => {
              setRisk(false);
              submit(false);
            }}
          />
        )}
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
          <button
            title={sidebarLabel}
            aria-label={(panes.left ? '收起' : '展开') + sidebarLabel}
            aria-expanded={panes.left}
            onClick={toggleWorkspaces}
          >
            {embedded ? <History size={18} /> : <PanelLeft size={18} />}
            {embedded && <span>本案会话</span>}
          </button>
          <span className="dsh-current" title={[title, current].filter(Boolean).join(' · ')}>
            {embedded ? (
              <>
                {title || '当前案件'}
                {current && <span className="aw-chat-title"> · {current}</span>}
              </>
            ) : (
              (current ?? title ?? '独立对话')
            )}
          </span>
          {!route.kind && (
            <button
              title="打开工作区文件夹"
              aria-label="打开工作区文件夹"
              onClick={() => void harness.openFolder(ctx).catch((e) => report(errorMessage(e)))}
            >
              <FolderOpen size={18} />
            </button>
          )}
          <button disabled={locked} onClick={() => void topic()} title="新会话" aria-label="新会话">
            <SquarePen size={18} />
          </button>
          {canManagePlugins && (
            <button type="button" aria-label="插件" title="插件" onClick={() => show('plugins')}>
              <Puzzle size={17} />
              <span className="plug-caption">插件</span>
            </button>
          )}
          {!route.kind && (
            <button
              disabled={!!question}
              onClick={() => {
                openSource('skill');
              }}
              title="技能"
            >
              <BookOpen size={18} />
              技能
            </button>
          )}
          {work && (
            <button
              aria-label="案卷"
              title="案卷"
              aria-expanded={panes.right}
              onClick={toggleCaseFiles}
            >
              <PanelRight size={17} />
              <span>案卷</span>
            </button>
          )}
          {onClose && (
            <button disabled={locked} aria-label="关闭案件助手" onClick={onClose}>
              <X size={19} />
            </button>
          )}
        </header>
        {tabs.length > 0 && (
          <nav aria-label="会话视图" className="plugin-tabs">
            <button
              type="button"
              aria-current={pages.active?.slot !== 'page' ? 'page' : undefined}
              onClick={pages.close}
            >
              对话
            </button>
            {tabs.map((p) => (
              <button
                type="button"
                key={p.name}
                title={p.title}
                aria-current={pages.active?.name === p.name ? 'page' : undefined}
                onClick={() => openPage(p.name)}
              >
                {p.title}
              </button>
            ))}
          </nav>
        )}
        {panel && panel !== 'library' && (
          <Plugins
            initial={panel}
            inventory={pages.update}
            openPage={openPage}
            onChange={() => refresh((n) => n + 1)}
            caseId={caseId}
            caseTitle={title}
            cases={embedded ? undefined : navigation.cases}
            route={route.kind ? undefined : { ...route, reasoningEffort: effort || undefined }}
            close={() => show(undefined)}
          />
        )}
        {panel === 'library' && (
          <aside className="dsh-panel" aria-label="会话选项">
            <header>
              <strong>模板库</strong>
              <button aria-label="收起" onClick={() => show(undefined)}>
                <X size={17} />
              </button>
            </header>
            {panel === 'library' && (
              <>
                {!libraries.length && <p>当前还没有保存的模板库。</p>}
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
              </>
            )}
          </aside>
        )}
        <div className={flow.frame}>
          <div className={flow.root} data-chat-following-tail={followingTail ? '' : undefined}>
            <div
              tabIndex={-1}
              className={`dsh-scroll ${flow.scroll}`}
              ref={scroller}
              onClick={() => show(undefined)}
              onScroll={(e) => {
                const el = e.currentTarget;
                const active = follow.sample(scrollMetrics(el));
                if (active !== followingTail) setFollowingTail(active);
              }}
            >
              <div className={`dsh-content ${flow.column}${empty ? ' dsh-empty' : ''}`}>
                {empty && (
                  <div className={hero.stack}>
                    <h2 className={hero.headline}>
                      <AssistantMark size={30} />
                      <span>{title ? '这个案件需要我帮你做什么？' : '有什么可以帮你？'}</span>
                    </h2>
                    <div className="assistant-start-scope">
                      {work && caseTitle ? (
                        <button
                          type="button"
                          className={hero.workspace}
                          aria-label={'本次对话的案卷 · ' + caseTitle}
                          title={caseTitle}
                          aria-expanded={panes.right}
                          onClick={toggleCaseFiles}
                        >
                          <FolderOpen size={16} className={hero.folder} />
                          <span className={hero.workspaceLabel}>{caseTitle}</span>
                          <PanelRight size={14} className={hero.chevron} />
                        </button>
                      ) : (
                        <button
                          type="button"
                          className={hero.workspace}
                          aria-label={'本次对话的工作区 · ' + (title || '独立对话')}
                          aria-expanded={panes.left}
                          onClick={toggleWorkspaces}
                        >
                          <PanelLeft size={16} className={hero.folder} />
                          <span className={hero.workspaceLabel}>{title || '独立对话'}</span>
                          <IconChevronDownOutlineRegular size={12} className={hero.chevron} />
                        </button>
                      )}
                    </div>
                  </div>
                )}
                {thread.loading && <span role="status">正在读取本机对话…</span>}
                {thread.parts.length ? (
                  thread.parts.map((part, index) => {
                    const here = part.channel === topicNavigation.channel.key;
                    const source = here
                      ? topicNavigation.channel
                      : topicNavigation.channels.find((c) => c.key === part.channel);
                    if (!source) return null;
                    const running = here && index === thread.parts.length - 1 && busy;
                    return (
                      <Transcript
                        pages={here && part.session === currentSession ? pageActions : undefined}
                        key={JSON.stringify([part.channel, part.session, index])}
                        rows={turnView(part.rows, since, running).history}
                        view={
                          here
                            ? view
                            : historyView(thread.frames.get(part.channel)?.rows ?? part.rows)
                        }
                        ctx={
                          here
                            ? ctx
                            : {
                                ...ctx,
                                route: source.route,
                                session: part.session,
                                workspace: part.workspace,
                                onReceipt: (entry) => thread.receipt(part, entry),
                              }
                        }
                        running={running}
                        open={work ? previewMaterial : undefined}
                        openFiling={
                          navigation.openCase
                            ? (id) => navigation.openCase?.(id, 'materials')
                            : undefined
                        }
                      />
                    );
                  })
                ) : (
                  <Transcript
                    view={view}
                    pages={pageActions}
                    rows={history}
                    ctx={ctx}
                    running={busy}
                    open={work ? previewMaterial : undefined}
                    openFiling={
                      navigation.openCase
                        ? (id) => navigation.openCase?.(id, 'materials')
                        : undefined
                    }
                  />
                )}
                {queued
                  .filter((item) => item.placement === 'transcript')
                  .map((item) => (
                    <div key={item.requestId} className="dsh-user">
                      {[item.text, ...(item.files ?? [])].filter(Boolean).join(' ')}
                      <small>正在发送…</small>
                    </div>
                  ))}
                {(!busy || (!question && !chat.interaction)) && (
                  <Activity
                    view={view}
                    rows={rows}
                    state={busy ? 'running' : outcome}
                    phase={busy ? phase : ''}
                    since={since}
                  />
                )}
                {direct && chat.connectionError && <p role="alert">{chat.connectionError}</p>}
                {error && <p role="alert">{error}</p>}
              </div>
            </div>
          </div>
          {!followingTail && (
            <div className={flow.toBottomSlot}>
              <button
                type="button"
                className={flow.toBottom}
                aria-label={chatWords['chat.toBottom']}
                onClick={returnToBottom}
              >
                <IconChevronDownOutlineRegular size={16} />
              </button>
            </div>
          )}
        </div>
        <div
          className={question ? 'dsh-bottom dsh-awaiting' : 'dsh-bottom ' + skeleton.composerStack}
        >
          {!question && !route.kind && (
            <QueueDock
              pendingSubmissions={queued}
              running={busy}
              updateQueue={updateQueue}
              notify={(_, text) => report(text)}
              appendToDraft={(text) => {
                editAgent((d) => [d, text].filter(Boolean).join('\n'));
                return true;
              }}
            />
          )}
          {!question && (
            <GoalBar
              goal={goal}
              activation={activation}
              t={(key) => goalWords[key]}
              onPause={() => commandResult('/goal pause')}
              onClear={() => commandResult('/goal clear')}
              onResume={() => commandResult('/goal resume')}
              onEdit={(text) => commandResult('/goal edit ' + text)}
            />
          )}
          {!question && lastPlan && lastPlan.length > 0 && (
            <TodoPanel key={since} items={lastPlan} />
          )}
          {direct && chat.otherDraft && (
            <div className="dsh-wait">
              <button onClick={chat.swapDraft}>切换到上次未发出的草稿</button>
              <button onClick={chat.discardOtherDraft}>忽略</button>
            </div>
          )}
          {direct && chat.syncNext && (
            <div className="dsh-wait">
              <button
                disabled={busy}
                onClick={() => void chat.syncNext?.().catch((e) => report(errorMessage(e)))}
              >
                同步原会话
              </button>
            </div>
          )}
          {direct && chat.collect && !chat.interaction && !busy && (
            <div className="dsh-wait">
              <span>已提交，等待原请求的回复</span>
              <button
                disabled={chat.status !== 'ready' || chat.awaitingReply}
                onClick={() => void chat.collect?.().catch((e) => report(errorMessage(e)))}
              >
                接收回复
              </button>
            </div>
          )}
          {direct && chat.interaction ? (
            <TurnChoice
              key={chat.interaction.id}
              choice={chat.interaction}
              pictures={
                chat.handle
                  ? { session: chat.handle, choice: chat.interaction.id, caseId }
                  : undefined
              }
              receiver={route.model}
              busy={busy || chat.status !== 'ready'}
              submitting={busy}
              respond={(value) => void chat.respond(value).catch((e) => report(errorMessage(e)))}
            />
          ) : question ? (
            <>
              <div className="dsh-wait">
                <span role="status">
                  等待你回答{questions.length > 1 ? ' · ' + questions.length + ' 项' : ''}
                </span>
                <button onClick={stop}>停止任务</button>
              </div>
              <DecisionCard
                key={question.id}
                item={question}
                send={answer}
                openRobot={() => show('robot')}
                append={append}
                model={route.model}
              />
            </>
          ) : (
            <div className={bar.root}>
              <div
                className={bar.card}
                ref={card}
                data-composer-card=""
                data-composer-drop={dropping || undefined}
              >
                {triggers.view}
                {quotation && !draft.startsWith(quotation.trimEnd()) && (
                  <div className="dsh-attachments">
                    <span>{recipient} 还看不到上一轮</span>
                    <button
                      type="button"
                      className="dsh-archive-drops"
                      disabled={locked}
                      title={'将上轮问答放入草稿，可编辑后再发给' + recipient}
                      onClick={() => {
                        edit(quotation + draft);
                        restoreCaret(quotation.length + draft.length);
                      }}
                    >
                      引用上轮问答
                    </button>
                  </div>
                )}
                {(attachments > 0 || pendingFiles > 0) && (
                  <div className="dsh-attachments">
                    {selected.map((f) => (
                      <span className="dsh-mention-chip" key={f.id}>
                        <button title={'预览 ' + f.name} onClick={() => previewMaterial(f.id)}>
                          <FileText size={15} />
                          <span>{f.name}</span>
                        </button>
                        <button
                          aria-label={'移除 ' + f.name}
                          onClick={() => setSelected((list) => list.filter((x) => x.id !== f.id))}
                        >
                          <X size={14} />
                        </button>
                      </span>
                    ))}
                    {paths.map((path) => (
                      <span className="dsh-mention-chip" key={path} title={path}>
                        <FileText size={15} />
                        <span>{path.split(/[\\/]/).at(-1)}</span>
                        <button
                          disabled={!!pendingFiles}
                          aria-label={'移除 ' + path}
                          onClick={() => setPaths((list) => list.filter((x) => x !== path))}
                        >
                          <X size={14} />
                        </button>
                      </span>
                    ))}
                    {pendingFiles > 0 && <LoaderCircle size={15} className="dsh-loading" />}
                    {!!paths.length && caseTitle && (
                      <button
                        className="dsh-archive-drops"
                        disabled={!!pendingFiles}
                        title={'归入「' + caseTitle + '」材料并引用'}
                        onClick={() => void archiveDrops()}
                      >
                        归入本案并引用
                      </button>
                    )}
                    {!!attachments && (
                      <small>
                        {[
                          selected.length
                            ? direct
                              ? '发送时向' + route.model + '提供所选原件'
                              : '案卷材料使用工作区副本，保留原件'
                            : '',
                          paths.length
                            ? direct
                              ? '归入本案后才能发送'
                              : '本地文件按原路径引用'
                            : '',
                        ]
                          .filter(Boolean)
                          .join('，')}
                      </small>
                    )}
                  </div>
                )}
                <textarea
                  aria-label="向案件助手提问"
                  ref={input}
                  value={draft}
                  readOnly={sending}
                  onPaste={(e) => {
                    const images = Array.from(e.clipboardData.files).filter((f) =>
                      f.type.startsWith('image/'),
                    );
                    if (!images.length || sending || listening || switching) return;
                    e.preventDefault();
                    void pasteImages(images);
                  }}
                  onBlur={() => escapes.reset()}
                  rows={1}
                  placeholder={
                    busy
                      ? route.kind
                        ? '正在处理，可先写下一条消息'
                        : '补充消息，按 Enter 排队…'
                      : embedded
                        ? '发消息或创建任务，/ 调用指令，@ 本案材料'
                        : '发消息或创建任务，/ 调用指令，@ 文件或案件'
                  }
                  onChange={(e) => change(e.target, (e.nativeEvent as InputEvent).isComposing)}
                  onCompositionEnd={(e) => change(e.currentTarget, false)}
                  onClick={(e) => {
                    triggers.track(e.currentTarget.value, e.currentTarget.selectionStart);
                  }}
                  onKeyUp={(e) => {
                    if (
                      !e.nativeEvent.isComposing &&
                      ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)
                    )
                      triggers.track(e.currentTarget.value, e.currentTarget.selectionStart);
                  }}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                    if (e.key !== 'Escape') escapes.reset();
                    if (triggers.open) {
                      const key =
                        e.key === 'ArrowUp'
                          ? 'up'
                          : e.key === 'ArrowDown'
                            ? 'down'
                            : e.key === 'Escape'
                              ? 'escape'
                              : e.key === 'Tab'
                                ? e.shiftKey
                                  ? 'tabBack'
                                  : 'tab'
                                : undefined;
                      if (key && triggers.arbitrate(key)) {
                        e.preventDefault();
                        e.stopPropagation();
                        return;
                      }
                    }
                    if (
                      e.key === 'Escape' &&
                      !e.repeat &&
                      !triggers.open &&
                      !panes.modal &&
                      !route.kind &&
                      busy &&
                      live.current &&
                      !e.ctrlKey &&
                      !e.metaKey &&
                      !e.altKey &&
                      !e.shiftKey
                    ) {
                      e.preventDefault();
                      e.stopPropagation();
                      escapes.press({
                        sessionId: live.current.session as Parameters<
                          StopSequence['press']
                        >[0]['sessionId'],
                        generation: live.current,
                        turn: since,
                        region: e.currentTarget,
                        cancel: stop,
                      });
                      return;
                    }
                    if (pending.current) return;
                    if (e.key === 'Enter' && !e.shiftKey && !e.altKey) {
                      e.preventDefault();
                      fire(e.ctrlKey || e.metaKey);
                    }
                  }}
                />
                <InputControls
                  editor={input}
                  draft={draft}
                  empty={!draft.trim() && (Boolean(route.kind) || !attachments)}
                  running={busy}
                  sending={sending}
                  disabled={
                    thread.loading ||
                    switching ||
                    listening ||
                    Boolean(direct && (chat.opening || chat.uncertain))
                  }
                  uploadsPending={!!pendingFiles}
                  queueEnabled={!route.kind}
                  commandMenuOpen={triggers.launcher === 'command'}
                  toggleCommandMenu={() => openSource('command')}
                  submit={() => fire()}
                  stopAction={research ? undefined : stop}
                  modes={
                    <>
                      {!route.kind && (
                        <span data-permission-seat="">
                          <Permissions
                            locked={locked}
                            value={permission}
                            change={async (id) => {
                              const result = await commandResult('/permission ' + id);
                              if (!result.ok) report(result.error.message);
                              return result.ok;
                            }}
                          />
                        </span>
                      )}
                      {direct &&
                        (chat.status !== 'ready' ? (
                          <button
                            className="dsh-mode"
                            onClick={() =>
                              route.kind === 'site' ? void chat.connect() : onServices()
                            }
                          >
                            {route.kind === 'site'
                              ? chat.status === 'unsupported'
                                ? '此设备不支持智合主站'
                                : chat.status === 'loading'
                                  ? '正在连接智合…'
                                  : '登录智合'
                              : '连接设置'}
                          </button>
                        ) : (
                          <button className="dsh-mode" onClick={onServices}>
                            {route.kind === 'site' ? '主站对话' : '服务设置'}
                          </button>
                        ))}
                      {research && (
                        <button className="dsh-mode" onClick={onServices}>
                          {research.tool || '选择工具'}
                        </button>
                      )}
                      <PlanChip
                        useProjection={() => ({ active: planning, pending: false })}
                        locked={locked}
                        t={(key) => planWords[key]}
                        exitPlanMode={async () => {
                          const result = await commandResult('/plan off');
                          return result.ok ? null : result.error.message;
                        }}
                      />
                    </>
                  }
                  controls={
                    <>
                      <span data-model-seat="">
                        <Models
                          key={effortKey}
                          provider={route.provider}
                          model={route.model}
                          label={
                            route.kind === 'direct'
                              ? (chat.activeModel ?? route.model)
                              : route.model
                          }
                          levels={levels.map((id) => ({ id, name: effortLabels[id] }))}
                          effort={effort}
                          locked={locked || !!queued.length || (direct && chat.uncertain)}
                          services={services}
                          selectService={selectService}
                          settings={onServices}
                          load={models}
                          change={async (next) => {
                            setSwitching(true);
                            report('');
                            try {
                              await close();
                              await choose(
                                route.provider,
                                next.id,
                                next.connection,
                                direct ? currentSession : undefined,
                              );
                            } finally {
                              setSwitching(false);
                            }
                          }}
                          setEffort={async (next) => {
                            setSwitching(true);
                            try {
                              await close();
                              setOverrides((saved) => ({ ...saved, [effortKey]: next }));
                              try {
                                if (next) localStorage.setItem(effortKey, next);
                                else localStorage.removeItem(effortKey);
                              } catch {
                                report('本次选择仅在当前对话生效。');
                              }
                            } finally {
                              setSwitching(false);
                            }
                          }}
                        />
                      </span>
                      <VoiceInput
                        compact
                        value={draft}
                        onValueChange={edit}
                        onVoiceActivity={listen}
                        disabled={busy}
                      />
                    </>
                  }
                />
              </div>
              {!route.kind && (
                <div className={bar.dock}>
                  <UsageBar
                    data={usage}
                    open={detail}
                    show={showDetail}
                    account={route.provider === 'chatgpt'}
                    limit={route.windowTokens}
                  />
                </div>
              )}
            </div>
          )}
        </div>
        {!side && surface}
      </section>
      {side && surface}
      {materialPreview}
      {!side && work && (panes.right || preview.keepInspector) && (
        <CaseFiles
          work={work}
          navigation={navigation}
          provider={route.provider}
          modal={panes.modal === 'files'}
          locked={locked}
          close={() => panes.set('files', false)}
          addText={append}
          attach={attach}
          preview={previewMaterial}
          attachedIds={selected.map((f) => f.id)}
          rename={rename}
        />
      )}
    </>
  );
}
