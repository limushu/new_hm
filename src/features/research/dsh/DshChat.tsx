import { useModelConversation } from '../useModelConversation';
import { useChatDocuments } from '../chatDocuments';
import TurnChoice from '../TurnChoice';
import { providerTranscript } from './providerTranscript';
import type { Turn } from '../research';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowUp,
  BookOpen,
  ChevronDown,
  Plus,
  ShieldCheck,
  ShieldPlus,
  ShieldAlert,
  ClipboardList,
  Target,
  FileText,
  Library,
  PanelRight,
  LoaderCircle,
  Square,
  SquarePen,
  X,
  Settings2,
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
  type History as Saved,
} from '../../../services/dsh';
import type { AssistantNavigation, CaseWork } from '../caseAssistant';
import type { FileRef, ModelChoice } from '../../../services/modelChat';
import { resolveSubmitMode } from '../../../../desktop/dsh/ui/submission-policy';
import bar from '../../../../desktop/dsh/ui/InputBar.module.css';
import { UsageBar } from './Usage';
import Dialog from '../../../components/Dialog';
import { DecisionCard } from './Decision';
import { VoiceInput } from '../../../components/VoiceTextArea';
import { modelChat, type ResourceCollection, type SkillBase } from '../../../services/modelChat';
import ResourceLibrary from '../ResourceLibrary';
import { Transcript, TodoPanel } from './Transcript';
import {
  ComposerMenu,
  menuItems,
  downloadConversation,
  type MenuItem,
  actions,
} from './ComposerMenu';
import './dsh.css';
import { useComposerDrop } from './ComposerDrop';
import { Activity } from './Activity';
import { restoredRows, turnView } from './turns';
import { errorMessage } from '../../../services/errors';
import { CaseFiles, useCasePreview, usePanes, Workspaces } from './Workspace';

type Props = {
  scopeKey: string;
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

  openWorkspace: (id: string, session?: string) => void;
  title?: string;
  route: Route;
  efforts?: string[];
  navigation: AssistantNavigation;
  onBusy: (busy: boolean) => void;
  onClose?: () => void;
  onServices: () => void;
  work?: CaseWork;
  models: (service: string) => Promise<ModelChoice[]>;
  choose: (service: string, model: string, connection: string) => Promise<void>;
};
const reason: Record<string, string> = {
  dsh_runtime_install: '本机运行环境不可用，请使用完整安装包修复。',
  dsh_runtime_missing: '安装文件不完整，请使用完整安装包修复。',
  dsh_runtime_checksum: '安装文件校验失败。请从正式发布页重新安装。',
  dsh_runtime_exit: '助手已退出，可重新打开会话后继续。',
  dsh_session_busy: '上一轮正在退出，请稍后重试。',
  dsh_session_closed: '当前会话已关闭，请从历史记录恢复。',
};
const presets = [
  { name: 'read-only', label: '仅可查看', icon: ShieldCheck },
  { name: 'workspace-write', label: '工作区内修改', icon: ShieldPlus },
  { name: 'danger-full-access', label: '完全权限', icon: ShieldAlert },
];
const effortLabels: Record<string, string> = {
  none: '关闭',
  minimal: '最低',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '极高',
  max: '最大',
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
  panes,
  scopeKey,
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
  const [panel, show] = useState<
    'models' | 'skills' | 'menu' | 'commands' | 'permission' | 'references' | 'library'
  >();
  const [cursor, hover] = useState(0);
  const [usage, setUsage] = useState<Usage | null>();
  const [detail, showDetail] = useState<'usage' | 'context'>();
  const [switching, setSwitching] = useState(false);
  // Effort is a local preference scoped to this account and model. It is
  // not part of the chat identity, history lookup, or message text.
  const effortKey = JSON.stringify([
    'assistant.effort',
    route.provider,
    route.connection,
    route.model,
  ]);
  const [preference, setPreference] = useState(() => {
    try {
      return localStorage.getItem(effortKey) ?? '';
    } catch {
      return '';
    }
  });
  const levels = efforts.filter((id) => Object.hasOwn(effortLabels, id));
  const effort = levels.includes(preference) ? preference : '';
  const effortLabel = effort ? effortLabels[effort] : '默认';
  const [reading, setReading] = useState(false);
  const [permission, setPermission] = useState('workspace-write');
  const [risk, setRisk] = useState<{ typed: boolean; acknowledged: boolean }>();
  const [planning, plan] = useState(false);
  const [goal, project] = useState<{ text: string; status?: string; reason?: string }>();
  const [revision, refresh] = useState(0);
  const card = useRef<HTMLDivElement>(null);
  const [saved, setSaved] = useState<Saved>({ rows: [], skills: [] });
  const [libraries, setLibraries] = useState<ResourceCollection[]>([]);
  const [library, openLibrary] = useState<SkillBase>();
  const [listening, listen] = useState(false);
  const [choices, setChoices] = useState<ModelChoice[]>([]);
  const [agentRows, log] = useState<Entry[]>([]);
  const direct = route.kind === 'site' || route.kind === 'direct';
  const draftKey = 'assistant:' + scopeKey;
  const [agentDraft, editAgent] = useState(() => navigation.drafts.get(draftKey)?.question ?? '');
  const [agentBusy, setBusy] = useState(false);
  const [since, setSince] = useState(0);
  const [outcome, setOutcome] = useState<'idle' | 'failed' | 'stopped' | 'finished'>('idle');
  const [selected, setSelected] = useState<FileRef[]>(
    () => navigation.drafts.get(draftKey)?.refs.flatMap((r) => (r.file ? [r.file] : [])) ?? [],
  );
  const [paths, setPaths] = useState<string[]>(
    () => navigation.drafts.get(draftKey)?.localPaths ?? [],
  );
  const [pendingFiles, setPendingFiles] = useState(0);
  const pendingAttachments = useRef(new Map<string, { files: FileRef[]; paths: string[] }>());
  const { open: previewMaterial, view: materialPreview } = useCasePreview(work);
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
  const canSubmit = !!draft.trim() || (!route.kind && !!attachments);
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
  const [queued, queue] = useState<string[]>([]);
  const sidebarLabel = embedded ? '本案会话' : '案件工作区';
  const workspace = useRef<string | undefined>(undefined);
  const live = useRef<Host | undefined>(undefined);
  const recorded = useRef(false);
  const session = useRef<string | undefined>(undefined);
  const generation = useRef(0);
  const ready = useRef(false);
  const inbox = useRef(new Map<string, string>());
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
  const stick = useRef(true);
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
    if (!live.current) throw Error('会话已结束');
    await harness.dispatch(live.current.id, { type: 'answer', id, value });
  }, []);
  function close() {
    generation.current++;
    const run = live.current;
    if (!recorded.current) session.current = undefined;
    live.current = undefined;
    ready.current = false;
    const stopped = run ? harness.close(run.id) : Promise.resolve();
    inbox.current.clear();
    pendingAttachments.current.clear();
    return stopped;
  }
  function stop() {
    if (direct) {
      chat.stop();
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
    [onBusy],
  );
  useEffect(() => {
    if (focusRequest) input.current?.focus();
  }, [focusRequest]);
  useEffect(() => {
    onBusy(busy || switching || !!question || listening);
  }, [busy, switching, question, listening, onBusy]);
  useEffect(() => {
    const el = scroller.current;
    if (el && (stick.current || question)) el.scrollTop = el.scrollHeight;
  }, [rows, phase, question, queued, error]);
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    // Keep the last message above the dock when a task expands or the draft grows.
    // A reader who has scrolled up keeps their own position.
    const observer = new ResizeObserver(() => {
      if (stick.current && el.clientHeight) el.scrollTop = el.scrollHeight;
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const el = input.current;
    if (!el || CSS.supports('field-sizing', 'content')) return;
    el.style.height = 'auto';
    el.style.height = Math.min(180, Math.max(36, el.scrollHeight)) + 'px';
  }, [draft, question, panel]);
  useEffect(() => {
    let current = true;
    if (panel === 'skills' || panel === 'commands' || panel === 'menu' || panel === 'library') {
      if (panel === 'library') {
        void modelChat
          .resources(caseId, { action: 'collections' })
          .then((v) => {
            if (v.kind === 'collections') setLibraries(v.rows);
          })
          .catch((e) => report(String(e)));
        return;
      }
      if (route.kind) {
        setReading(false);
        return;
      }
      setReading(true);
      void harness
        .history(caseId, route)
        .then((s) => {
          if (current) {
            setSaved(s);
            if (s.skillError && (panel === 'commands' || panel === 'skills')) report(s.skillError);
          }
        })
        .catch((e) => {
          if (current) report(String(e));
        })
        .finally(() => {
          if (current) setReading(false);
        });
      return () => {
        current = false;
      };
    }
    setReading(panel === 'models');
    if (panel === 'models') {
      setChoices([]);
      void models(route.provider)
        .then((v) => {
          if (current) setChoices(v);
        })
        .catch((e) => {
          if (current) report(String(e));
        })
        .finally(() => {
          if (current) setReading(false);
        });
    }
    return () => {
      current = false;
    };
  }, [panel, caseId, route.connection, revision]);
  function failed(e: unknown) {
    const text = String(e);
    setOutcome('failed');
    report(reason[text] ?? errorMessage(e));
    const missed = Array.from(pendingAttachments.current.values());
    if (missed.length) {
      setSelected((prev) => [
        ...new Map([...missed.flatMap((m) => m.files), ...prev].map((f) => [f.id, f])).values(),
      ]);
      setPaths((prev) => [...new Set([...missed.flatMap((m) => m.paths), ...prev])]);
    }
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
    const refs = pendingAttachments.current.get(id);
    void harness
      .dispatch(live.current.id, {
        type: 'query',
        id,
        text,
        attachments: refs?.files ?? [],
        paths: refs?.paths ?? [],
      })
      .catch((e) => {
        if (g === generation.current) failed(e);
      });
  }
  function receive(e: EventData) {
    if (e.type === 'usage') {
      setUsage(e.usage);
      return;
    }
    if (e.type === 'ready') {
      ready.current = true;
      for (const [id, text] of inbox.current) deliver(id, text);
      setPhase('正在处理…');
    } else if (e.type === 'accepted') {
      inbox.current.delete(e.id!);
      pendingAttachments.current.delete(e.id!);
    } else if (e.type === 'permission' && e.text) setPermission(e.text);
    else if (e.type === 'plan-mode') plan(e.text === 'on');
    else if (e.type === 'goal')
      project(
        e.text && e.status !== 'clear' && e.status !== 'complete'
          ? { text: e.text, status: e.status, reason: e.reason }
          : undefined,
      );
    else if (e.type === 'skill-catalog') refresh((n) => n + 1);
    else if (e.type === 'entry') {
      recorded.current = true;
      rememberSession(session.current);
      if (e.kind === 'error') setOutcome('failed');
      if (e.kind === 'user' && !e.answer)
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
      if (e.status === 'running') setBusy(true);
      if (e.status === 'idle' && !inbox.current.size) {
        setBusy(false);
        setOutcome((previous) => (previous === 'failed' ? 'failed' : 'finished'));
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
    } else if (e.type === 'phase')
      setPhase(e.text?.includes('DSH') ? '正在准备会话…' : (e.text ?? ''));
    else if (e.type === 'command') {
      if (e.text)
        log((items) =>
          items.at(-1)?.text === e.text
            ? items
            : [...items, { type: 'entry', kind: 'assistant', time: Date.now(), text: e.text }],
        );
    } else if (e.type === 'fatal' || e.type === 'failure') failed(e.text ?? '本轮未完成。');
  }
  function submit(accelerated = false, command?: string) {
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
      stick.current = true;
      setSince(Date.now());
      setOutcome('idle');
      if (research) {
        const request = draft.trim();
        edit('');
        setBusy(true);
        queue([request]);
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
    const mode = resolveSubmitMode('queue', busy, accelerated ? 'accelerated' : 'enter', false);
    if (mode !== 'queue') return;
    const id = crypto.randomUUID();
    inbox.current.set(id, text);
    if (includeFiles && attachments) {
      pendingAttachments.current.set(id, { files: selected, paths });
      setSelected([]);
      setPaths([]);
    }
    if (!busy) {
      setSince(Date.now());
      setOutcome('idle');
    }
    stick.current = true;
    if (!command) edit('');
    report('');
    show(undefined);
    setBusy(true);
    queue((q) => [...q, text]);
    if (ready.current) {
      deliver(id, text);
      return;
    }
    if (live.current || inbox.current.size > 1) return;
    setPhase('正在准备会话…');
    const g = ++generation.current;
    const early: EventData[] = [];
    void harness
      .open(
        caseId,
        effort ? { ...route, reasoningEffort: effort } : route,
        session.current,
        (e) => {
          if (g !== generation.current) return;
          if (live.current) receive(e);
          else early.push(e);
        },
      )
      .then((host) => {
        if (g !== generation.current) return harness.close(host.id);
        live.current = host;
        workspace.current = host.workspace;
        session.current = host.session;
        for (const event of early) receive(event);
      })
      .catch((e) => {
        if (g === generation.current) failed(e);
      });
  }
  async function topic(id?: string, preserveDraft = false) {
    if (busy || question || pendingFiles) return;
    if (direct) {
      navigation.drafts.delete(draftKey);
      if (id) navigation.continueSession?.(id, route.provider, route.connection);
      else navigation.newSession();
      return;
    }
    if (research) research.clear();
    else rememberSession(id);
    close();
    const g = generation.current;
    session.current = id;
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
    stick.current = true;
    if (id) {
      setSwitching(true);
      try {
        const result = await harness.load(caseId, route, id);
        if (g === generation.current) {
          workspace.current = result.workspace;
          log(restoredRows(result.rows, result.view));
          for (const event of result.view) if (event.type !== 'entry') receive(event);
        }
      } catch (e) {
        if (g === generation.current) failed(e);
      } finally {
        setSwitching(false);
      }
    }
    input.current?.focus();
  }
  const initialResume = useRef(resume);
  useEffect(() => {
    if (!route.kind && initialResume.current) void topic(initialResume.current, true);
  }, []);
  const toggle = (p: typeof panel) => {
    show(panel === p ? undefined : p);
    hover(
      p === 'permission'
        ? Math.max(
            0,
            presets.findIndex((o) => o.name === permission),
          )
        : 0,
    );
  };
  const current = rows.find((r) => r.kind === 'title')?.text;
  const locked =
    switching || (direct && chat.opening) || busy || !!question || listening || !!pendingFiles;
  const popup = panel && panel !== 'library' ? panel : undefined;
  const { history, active: lastPlan } = turnView(rows, since, busy);
  const currentSession = direct ? (chat.handle ?? undefined) : session.current;
  const ctx = {
    caseId,
    route,
    session: currentSession,
    workspace: workspace.current,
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
  const preset = presets.find((o) => o.name === permission);
  const ModeIcon = preset?.icon ?? ShieldCheck;
  const empty = !rows.length && !queued.length && !busy && !error && !question;
  const modeName = preset?.label ?? '会话权限';
  const commandFragment = /^\s*\/([^\s/]*$)/.exec(draft)?.[1];
  const refFragment = /(?:^|\s)@([^\s@]*)$/.exec(draft)?.[1];
  const entries = (): MenuItem[] => {
    switch (popup) {
      case 'permission':
        return presets.map((o) => ({
          ...o,
          section: '权限',
          description: '',
          active: o.name === permission,
        }));
      case 'models':
        return [
          ...(levels.length
            ? ['', ...levels].map((id) => ({
                section: '思考强度',
                name: id,
                label: id ? effortLabels[id] : '模型默认',
                description: id,
                active: id === effort,
                disabled: locked,
              }))
            : []),
          ...choices.map((m) => ({
            section: '模型',
            name: m.id,
            label: m.name,
            description: '',
            active: m.id === route.model,
          })),
          ...services
            .filter((s) => s.id !== route.provider)
            .map((s) => ({
              name: s.id,
              label: s.name,
              section: '服务',
              description: '',
              disabled: s.disabled || locked,
            })),
          {
            section: '模型',
            name: 'settings',
            label: '模型与服务',
            description: '',
            icon: Settings2,
          },
        ];
      case 'references': {
        const match = (v: string) => v.toLowerCase().includes((refFragment ?? '').toLowerCase());
        return [
          ...(work?.data.materials ?? [])
            .filter(
              (m) => m.caseId === caseId && !m.deletedAt && m.kind === 'file' && match(m.name),
            )
            .map((m) => ({
              section: '材料',
              name: m.id,
              label: m.name,
              description: '本案材料',
              icon: FileText,
            })),
          ...(embedded ? [] : navigation.cases)
            .filter((c) => match(c.title + c.detail))
            .map((c) => ({
              section: '案件',
              name: c.id,
              label: c.title,
              description: c.detail,
              icon: FolderOpen,
              disabled: locked,
            })),
        ];
      }
      case 'menu':
        return [
          ...menuItems(saved.skills, false, '').map((o) => ({
            ...o,
            disabled:
              o.section === '指令' && !['export', 'usage', 'context'].includes(o.name) && locked,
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
          { section: '工作区', name: 'library', label: '模板库', description: '', icon: Library },
        ];
      case 'skills':
      case 'commands':
        return menuItems(saved.skills, popup === 'skills', commandFragment ?? '').map((o) => ({
          ...o,
          disabled:
            o.section === '指令' && !['export', 'usage', 'context'].includes(o.name) && locked,
        }));
      default:
        return [];
    }
  };
  const supports = (name: string) =>
    !route.kind ||
    ['model', 'export', 'feedback', 'cases', 'library'].includes(name) ||
    (name === 'file' && direct && !!work);
  const options = entries().filter(
    (o) => !['commands', 'menu'].includes(popup ?? '') || supports(o.name),
  );
  const matchIndex = Math.min(cursor, Math.max(0, options.length - 1));
  const focus = () => requestAnimationFrame(() => input.current?.focus());
  const withoutToken = () =>
    commandFragment !== undefined
      ? ''
      : refFragment === undefined
        ? draft
        : draft.slice(0, -(refFragment.length + 1));
  function pick(o: MenuItem) {
    if (o.disabled) return;
    const prefix = withoutToken();
    show(undefined);
    hover(0);
    focus();
    if (o.section === '技能') {
      edit('/' + (o.name === 'dsh-doc' ? '助手使用说明' : o.name) + ' ' + prefix);
      return;
    }
    if (o.section === '材料') {
      edit(prefix);
      attach(o.name, o.label);
      return;
    }
    if (o.section === '案件') {
      edit(prefix);
      if (!embedded && o.name !== caseId) navigation.enter(o.name, false);
      return;
    }
    if (o.section === '服务') {
      if (!locked) selectService(o.name);
      return;
    }
    if (o.section === '思考强度') {
      if (locked || o.name === effort) return;
      setSwitching(true);
      void close()
        .then(() => {
          setPreference(o.name);
          try {
            if (o.name) localStorage.setItem(effortKey, o.name);
            else localStorage.removeItem(effortKey);
          } catch {
            report('本次选择仅在当前对话生效。');
          }
        })
        .finally(() => setSwitching(false));
      return;
    }
    if (o.section === '模型') {
      if (o.name === 'settings') {
        onServices();
        return;
      }
      const next = choices.find((m) => m.id === o.name);
      if (!locked && next && next.id !== route.model) {
        setSwitching(true);
        report('');
        void close()
          .then(() => choose(route.provider, next.id, next.connection))
          .catch((e) => report(String(e)))
          .finally(() => setSwitching(false));
      }
      return;
    }
    if (o.section === '权限') {
      if (o.name === permission) return;
      if (o.name === 'danger-full-access') setRisk({ typed: false, acknowledged: false });
      else submit(false, '/permission ' + o.name);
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
        show('models');
        break;
      case 'permission':
        toggle('permission');
        break;
      case 'compact':
        submit(false, '/compact');
        break;
      case 'feedback':
        edit(prefix + '关于本次对话的反馈：');
        break;
      case 'export':
        if (!rows.length) report('当前会话还没有可导出的内容。');
        else
          try {
            downloadConversation(rows);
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
      case 'skills':
      case 'library':
        toggle(o.name);
        break;
    }
  }
  function change(value: string) {
    edit(value);
    hover(0);
    if (/^\s*\/[^\s/]*$/.test(value)) show('commands');
    else if (/(?:^|\s)@[^\s@]*$/.test(value)) show('references');
    else show(undefined);
  }
  function fire(accelerated = false) {
    const slash = /^\/(\w+)(?:\s|$)/.exec(draft.trim())?.[1];
    if (route.kind && slash && actions.some((a) => a.name === slash) && !supports(slash)) {
      report('当前服务不支持此指令。可通过发送栏切换模型与服务。');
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
      !popup &&
      /^\/(?:permission|权限)\s+danger-full-access$/.test(draft.trim()) &&
      permission !== 'danger-full-access'
    ) {
      if (!locked) setRisk({ typed: true, acknowledged: false });
      return;
    }
    if (
      popup === 'commands' &&
      /^\/(goal|plan|compact)$/.test(draft.trim()) &&
      options[matchIndex]?.name === draft.trim().slice(1)
    ) {
      if (!options[matchIndex].disabled) submit(accelerated);
      return;
    }
    if (popup && options[matchIndex]) {
      pick(options[matchIndex]);
      return;
    }
    if (draft.trim() === '/') {
      show('commands');
      return;
    }
    if (draft.trim() === '@') {
      show('references');
      return;
    }
    const action = actions.find(
      (o) => '/' + o.name === draft.trim() && !['goal', 'plan', 'compact'].includes(o.name),
    );
    if (action && supports(action.name)) {
      pick(action);
      return;
    }
    submit(accelerated);
  }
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
          active={currentSession}
          route={route}
          title={current ?? rows.find((r) => r.kind === 'user')?.text}
          locked={locked}
          modal={panes.modal === 'workspaces'}
          close={() => panes.set('workspaces', false)}
          open={(id, topicId) => {
            if (locked || (embedded && id !== caseId)) return;
            show(undefined);
            panes.collapse();
            if (id !== caseId) openWorkspace(id, topicId);
            else if (!topicId || topicId !== currentSession) void topic(topicId);
          }}
        />
      )}
      <section
        className="dsh"
        inert={!!panes.modal}
        aria-label="案件助手"
        onKeyDown={(e) => {
          if (e.key === 'Escape' && panel) {
            e.stopPropagation();
            show(undefined);
            focus();
          }
        }}
      >
        {risk && (
          <Dialog
            title="确认启用完全权限？"
            onClose={() => setRisk(undefined)}
            submitLabel="启用完全权限"
            submitDisabled={!risk.acknowledged || locked}
            onSubmit={async () => {
              if (!risk.acknowledged || locked) return false;
              submit(false, risk.typed ? undefined : '/permission danger-full-access');
            }}
          >
            <p>
              启用后，助手可以直接修改文件、执行外部命令，并减少对敏感操作的确认。仅在你信任当前任务时启用。
            </p>
            <label>
              <input
                type="checkbox"
                checked={risk.acknowledged}
                onChange={(e) => setRisk({ ...risk, acknowledged: e.target.checked })}
              />{' '}
              我已了解风险，并愿意继续
            </label>
          </Dialog>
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
            onClick={() => {
              show(undefined);
              panes.set('workspaces', !panes.left);
            }}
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
          {!route.kind && (
            <button
              disabled={!!question}
              onClick={() => {
                toggle('skills');
                focus();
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
              onClick={() => {
                show(undefined);
                panes.set('files', !panes.right);
              }}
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
        <div
          className="dsh-scroll"
          ref={scroller}
          onClick={() => show(undefined)}
          onScroll={(e) => {
            const el = e.currentTarget;
            stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 90;
          }}
        >
          <div className={empty ? 'dsh-content dsh-empty' : 'dsh-content'}>
            {empty && <h2>{title ? '这个案件需要我帮你做什么？' : '有什么可以帮你？'}</h2>}
            <Transcript
              rows={history}
              ctx={ctx}
              running={busy}
              open={work ? previewMaterial : undefined}
            />
            {queued.map((m, i) => (
              <div key={i} className="dsh-user">
                {m.replace(/^\/dsh-doc(?=\s|$)/, '/助手使用说明')}
                <small>{busy && rows.length ? '已排队' : '正在发送…'}</small>
              </div>
            ))}
            {!busy && (
              <Activity rows={rows} state={outcome} phase="" since={since} waiting={false} />
            )}
            {direct && chat.connectionError && <p role="alert">{chat.connectionError}</p>}
            {error && <p role="alert">{error}</p>}
          </div>
        </div>
        <div className={question ? 'dsh-bottom dsh-awaiting' : 'dsh-bottom'}>
          {busy && (
            <Activity
              rows={rows}
              state="running"
              phase={phase}
              since={since}
              waiting={!!question}
            />
          )}
          {!question && goal && (
            <div className="dsh-goal">
              <Target size={15} />
              <span title={goal.reason || goal.text}>
                {goal.status === 'blocked'
                  ? '目标受阻'
                  : goal.status === 'paused'
                    ? '目标已暂停'
                    : '目标'}{' '}
                · {goal.text}
              </span>
              <button
                onClick={() =>
                  submit(false, goal.status === 'active' ? '/goal pause' : '/goal resume')
                }
              >
                {goal.status === 'active' ? '暂停' : '继续'}
              </button>
              <button title="查看目标" onClick={() => submit(false, '/goal')}>
                查看
              </button>
            </div>
          )}
          {!question && lastPlan && lastPlan.length > 0 && (
            <TodoPanel key={since} items={lastPlan} running={busy} waiting={!!question} />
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
                <span>
                  等待你回答{questions.length > 1 ? ' · ' + questions.length + ' 项' : ''}
                </span>
                <button onClick={stop}>停止任务</button>
              </div>
              <DecisionCard
                key={question.id}
                item={question}
                send={answer}
                append={append}
                model={route.model}
              />
            </>
          ) : (
            <div className={bar.root}>
              <div className={bar.card} ref={card} data-composer-drop={dropping || undefined}>
                {popup && (
                  <ComposerMenu
                    items={options}
                    anchor={card}
                    index={matchIndex}
                    hover={hover}
                    pick={pick}
                    kind={popup}
                    dismiss={() => show(undefined)}
                    loading={reading}
                  />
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
                  onChange={(e) => change(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                    if (
                      popup &&
                      options.length &&
                      ['ArrowUp', 'ArrowDown', 'Tab'].includes(e.key)
                    ) {
                      e.preventDefault();
                      if (e.key === 'Tab') pick(options[matchIndex]);
                      else
                        hover(
                          (matchIndex + options.length + (e.key === 'ArrowUp' ? -1 : 1)) %
                            options.length,
                        );
                      return;
                    }
                    if (e.key === 'Enter' && !e.shiftKey && !e.altKey) {
                      e.preventDefault();
                      fire(e.ctrlKey || e.metaKey);
                    }
                  }}
                />
                <div className={bar.row}>
                  <div className={bar.tools}>
                    <button
                      className={bar.add}
                      title="添加"
                      aria-label="会话工具"
                      aria-haspopup="listbox"
                      aria-expanded={popup === 'menu'}
                      onClick={() => {
                        toggle('menu');
                        focus();
                      }}
                    >
                      <Plus size={18} />
                    </button>
                    {!route.kind && (
                      <button
                        className="dsh-mode"
                        aria-haspopup="listbox"
                        aria-expanded={popup === 'permission'}
                        disabled={locked}
                        onClick={() => {
                          toggle('permission');
                          focus();
                        }}
                        title={'权限 · ' + modeName}
                      >
                        <ModeIcon size={16} />
                        <span>{modeName}</span>
                        <ChevronDown size={13} />
                      </button>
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
                    {planning && (
                      <button
                        className="dsh-mode dsh-planning"
                        title="退出计划模式"
                        onClick={() => submit(false, '/plan off')}
                      >
                        <ClipboardList size={15} />
                        <span>计划</span>
                        <X size={13} />
                      </button>
                    )}
                  </div>
                  <div className={bar.trailing}>
                    <button
                      disabled={locked}
                      onClick={() => {
                        toggle('models');
                        focus();
                      }}
                      title="切换模型"
                      aria-haspopup="listbox"
                      aria-expanded={popup === 'models'}
                    >
                      <span>
                        {switching
                          ? '正在切换…'
                          : route.kind === 'direct'
                            ? (chat.activeModel ?? route.model)
                            : route.model}
                      </span>
                      {!!levels.length && !switching && (
                        <small
                          className="assistant-effort"
                          aria-label={'思考强度 · ' + effortLabel}
                        >
                          {effortLabel}
                        </small>
                      )}
                      <ChevronDown size={14} />
                    </button>
                    <VoiceInput
                      compact
                      value={draft}
                      onValueChange={edit}
                      onVoiceActivity={listen}
                      disabled={busy}
                    />
                    {busy && !research && (
                      <button aria-label="停止任务" className={bar.primary} onClick={stop}>
                        <Square size={15} fill="currentColor" />
                      </button>
                    )}
                    {(!busy || (canSubmit && !route.kind)) && (
                      <button
                        className={bar.primary}
                        disabled={
                          !canSubmit ||
                          switching ||
                          listening ||
                          !!pendingFiles ||
                          (direct && (chat.opening || chat.uncertain))
                        }
                        onClick={() => fire()}
                        aria-label={busy ? '排队发送' : '发送'}
                      >
                        <ArrowUp size={19} />
                      </button>
                    )}
                  </div>
                </div>
              </div>
              {!route.kind && (
                <UsageBar
                  data={usage}
                  open={detail}
                  show={showDetail}
                  account={route.provider === 'chatgpt'}
                  limit={route.windowTokens}
                />
              )}
            </div>
          )}
        </div>
      </section>
      {materialPreview}
      {work && panes.right && (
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
