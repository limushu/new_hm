import { copyPlainText } from '../../platform/clipboard';
import type { PdfLocation } from '../../services/pdfDocument';
import {
  Fragment,
  lazy,
  Suspense,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  BookOpen,
  Bookmark,
  ChevronLeft,
  History,
  FolderDown,
  Copy,
  ArrowUpRight,
  ArrowDown,
  Quote,
  Check,
  CheckCheck,
  ClipboardList,
  FileText,
  FolderOpen,
  ListChecks,
  ListTree,
  LoaderCircle,
  NotebookPen,
  PanelRight,
  PanelLeft,
  ScanLine,
  SquarePen,
  X,
} from 'lucide-react';
import { useBackNavigation } from '../../components/useBackNavigation';
import Dialog from '../../components/Dialog';
import { useSubsystems } from '../../platform/SubsystemProvider';
import { supports } from '../../platform/subsystems';
import { asksForCaseRegister, wechatIntent } from './chatToolIntent';
import WechatDraft from './WechatDraft';
import AssistantMark from '../../components/AssistantMark';
import { useAction } from '../../components/useAction';
import { useSessionControls } from './useSessionControls';
import SessionDock from './SessionDock';
import { AnswerFeedback, FeedbackButton, useAnswerFeedback } from './AnswerFeedback';
import ConversationActions from './ConversationActions';
import { useTurnNavigation } from './turnNavigation';
import { ConversationOutline, TurnMenu } from './ConversationOutline';
import CompactConversation from './CompactConversation';
import { useModelConversation } from './useModelConversation';
import {
  caseContext,
  forgetChat,
  confirmWork,
  proposeWork,
  starters,
  generalChatId,
  planning,
  storedTurn,
  type AssistantNavigation,
  type CaseWork,
  type ContextPart,
  type ComposerDraft,
  type WorkDraft,
} from './caseAssistant';
import {
  modelChat,
  modelHistory,
  officialChat,
  type ModelStatus,
  type SwitchModel,
  type ResourceIntent,
  type SkillDraft,
  type SkillChoice,
  type Connection,
} from '../../services/modelChat';
import { modelActions } from '../../services/modelPresentation';
import type { Mode } from './AssistantMode';
import ChatComposer from './ChatComposer';
import { compactCommand } from './composerCommands';
import ComposerModelPicker, { type ServiceOption } from './ComposerModelPicker';
import { useContextBudget } from './ContextMeter';
import CaseInspector from './CaseInspector';
import EvidenceBook from './EvidenceBook';
import type { Address as EvidenceAddress } from '../../services/evidence';
import CaseNotes, { type NoteStart } from './CaseNotes';
import CompositionReview from './CompositionReview';
import ResourceLibrary, { ResourceAction } from './ResourceLibrary';
import SkillLibrary from './SkillLibrary';
import LocalPanels, { AnswerPanelButton } from './LocalPanels';
import { useLocalPanels } from './useLocalPanels';
import ToolPermissions from './ToolPermissions';
import AgentSettings from './AgentSettings';
import EvidenceComparisonCard from './EvidenceComparisonCard';
import ChatHistory from './ChatHistory';
import CaseWorkspaceNav from './CaseWorkspaceNav';
import AgentSteps from './AgentSteps';
import WorkspaceFiles from './WorkspaceFiles';
import Extensions from './Extensions';
import WorkBoard, { type BoardTarget } from './WorkBoard';
import type { Review as FileReview } from '../../services/workspaceFiles';
import WorkPlan from './WorkPlan';
import ReviewProposal from './ReviewProposal';
import { archiveChatDocument, describeTransfer, useChatDocuments } from './chatDocuments';
import { errorMessage } from '../../services/errors';
import WordWorkspace, { type OpenWord } from '../materials/WordWorkspace';
import DocumentSplit from '../materials/DocumentSplit';
import AssistantGuide from './AssistantGuide';
import { productHint } from './caseCapabilities';
const MaterialPreview = lazy(() => import('../materials/Preview'));
const ObjectInspector = lazy(() => import('../cases/ObjectInspector'));
import AssistantAnswer from './AssistantAnswer';
import TurnChoice from './TurnChoice';
import { canCiteMaterial } from './materialReference';
import { useChatMaterials } from './useChatMaterials';
import WorkProposalCard, { readWorkReceipt, WorkLink } from './WorkProposalCard';
import type { ResourceRef } from '../../case-system/contracts';
import WorkDraftEditor from './WorkDraftEditor';
import './case-assistant.css';
import './case-workspace.css';

const actions = [ListTree, ScanLine, ListChecks];
function ReplyByline() {
  return (
    <div className="ca-byline">
      <AssistantMark size={17} />
      案件助手
    </div>
  );
}
const statusText: Record<ModelStatus, string> = {
  ready: '已连接',
  closed: '未连接',
  login: '等待登录',
  loading: '正在连接',
  unsupported: '当前平台不支持',
  configure: '需要配置',
};
export default function CaseChat({
  capabilities,
  experts = [],
  caseId,
  work,
  saveMaterial,
  onBusy,
  service = officialChat,
  onConfigure,
  standalone = false,
  embedded = false,
  visible = true,
  focusRequest,
  onClose,
  onServices,
  serviceOptions,
  onSelectService,
  onManageService,
  modelChoices,
  chooseModel,
  navigation,
}: {
  capabilities?: import('../../services/modelChat').Capabilities;
  experts?: { id: string; label: string }[];
  caseId: string;
  work?: CaseWork;
  saveMaterial?: CaseWork['save'];
  onBusy?: (busy: boolean) => void;
  service?: Connection;
  onConfigure?: () => void;
  standalone?: boolean;
  embedded?: boolean;
  visible?: boolean;
  focusRequest?: number;
  onClose?: () => void;
  onServices?: () => void;
  serviceOptions?: ServiceOption[];
  modelChoices?: (provider: string) => Promise<{ id: string; name: string }[]>;
  chooseModel?: (provider: string, id: string) => Promise<void>;
  onSelectService?: (id: string) => void;
  onManageService?: () => void;
  navigation?: AssistantNavigation;
}) {
  const website = service.login === 'website',
    openLabel = website ? '打开智合官方登录页' : '配置模型连接',
    detailsLabel = website ? '继续登录' : '查看模型连接';
  const [mode, setMode] = useState<Mode>('ask');
  const [resetting, setResetting] = useState(false);
  const [onceCase, setCaseAgent] = useState(false);
  const caseAgent = mode === 'auto' ? !!work : onceCase;
  function changeMode(next: Mode) {
    setCaseAgent(false);
    setWorkspaceRead(false);
    setMode(next);
  }
  const [connector, setConnector] = useState<import('../../services/connectors').Proposed>();
  const [boardPanel, setBoard] = useState<BoardTarget>();
  const [aside, setAside] = useState<{ request: string; question: string }>();
  const [filePanel, setFiles] = useState<true | FileReview>();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [permissionPanel, setPermissionPanel] = useState(false);
  const [resource, setResource] = useState<{
    intent: ResourceIntent;
    request?: string;
    draft?: SkillDraft;
  }>();
  const [skillPanel, setSkillPanel] = useState<SkillDraft | true>();
  const [ledger, setLedger] = useState<true | EvidenceAddress>();
  const [notePanel, setNotePanel] = useState<NoteStart | true>();
  const [contextRevision, refreshContext] = useState(0);
  const [compactSession, setCompactSession] = useState<string>();
  const [rejecting, setRejecting] = useState<number>();
  const [workspaceRead, setWorkspaceRead] = useState(false);
  const [confirmRegister, setConfirmRegister] = useState(false);
  const { manifest } = useSubsystems();
  const canMessage = supports(manifest, 'personal-wechat');
  const [workspaceExpanded, setWorkspaceMenu] = useState(
    () => window.matchMedia('(min-width: 1180px)').matches,
  );
  const [inspected, setInspected] = useState<ResourceRef>();
  const [word, setWord] = useState<OpenWord | null>(null);
  const [guide, setGuide] = useState<string | { tools: true }>();
  const documentState = useChatDocuments();
  const workspaceMenu = !word && !embedded && workspaceExpanded;
  const workspaceToggle = useRef<HTMLButtonElement>(null);
  const composerInput = useRef<HTMLTextAreaElement>(null);
  const [transfer, setTransfer] = useState<{ edit: SwitchModel; label: string }>();
  const [researchProvider, setResearchProvider] = useState('');
  const [connectedResearch, setConnectedResearch] = useState('');
  useEffect(() => {
    if (!researchProvider || !visible) return;
    let active = true;
    async function refresh() {
      try {
        const access = await modelChat.status(researchProvider);
        if (active) setConnectedResearch(access.status === 'ready' ? researchProvider : '');
      } catch {
        if (active) setConnectedResearch('');
      }
    }
    void refresh();
    window.addEventListener('focus', refresh);
    return () => {
      active = false;
      window.removeEventListener('focus', refresh);
    };
  }, [researchProvider, visible]);
  const [railWide, setRailWide] = useState(() => window.matchMedia('(min-width: 1180px)').matches);
  useEffect(() => {
    const media = window.matchMedia('(min-width: 1180px)');
    const resize = () => {
      setRailWide(media.matches);
      setWorkspaceMenu(media.matches);
    };
    media.addEventListener('change', resize);
    return () => media.removeEventListener('change', resize);
  }, []);
  function closeWorkspace() {
    setWorkspaceMenu(false);
    workspaceToggle.current?.focus();
  }
  useEffect(() => {
    if (!workspaceMenu || railWide) return;
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeWorkspace();
      }
    };
    document.addEventListener('keydown', key, true);
    return () => document.removeEventListener('keydown', key, true);
  }, [workspaceMenu, railWide]);
  const chatSurface = useRef<HTMLElement>(null);
  const [wideScreen, setWideScreen] = useState(false);
  const [compactHeader, setCompactHeader] = useState(false);
  const [wideInspector, setWideInspector] = useState(() => {
      if (!embedded) return true;
      try {
        return localStorage.getItem('anjian.caseInspector.open') !== 'false';
      } catch {
        return true;
      }
    }),
    [narrowInspector, setNarrowInspector] = useState(false);
  const inspector = !word && !!work && (wideScreen ? wideInspector : narrowInspector);
  function toggleInspector(open: boolean) {
    if (!wideScreen) {
      setNarrowInspector(open);
      return;
    }
    setWideInspector(open);
    if (embedded) {
      try {
        localStorage.setItem('anjian.caseInspector.open', String(open));
      } catch {
        /* Storage may be unavailable. */
      }
    }
  }
  const inspectorToggle = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const surface = chatSurface.current;
    if (!surface) return;
    let lastWide: boolean | undefined;
    const observer = new ResizeObserver(([entry]) => {
      const width = entry.contentRect.width;
      if (!width) return;
      setCompactHeader(!embedded && width < 410);
      const next = width >= (embedded ? 960 : 740);
      if (next === lastWide) return;
      lastWide = next;
      setWideScreen(next);
      setNarrowInspector(false);
    });
    observer.observe(surface);
    return () => observer.disconnect();
  }, [embedded]);
  useEffect(() => {
    if (!visible || !narrowInspector || wideScreen) return;
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setNarrowInspector(false);
        inspectorToggle.current?.focus();
      }
    };
    document.addEventListener('keydown', escape, true);
    return () => document.removeEventListener('keydown', escape, true);
  }, [narrowInspector, wideScreen, visible]);
  const files = useMemo(
    () =>
      work?.data.materials.filter(
        (m) => m.caseId === caseId && !m.deletedAt && m.kind === 'file',
      ) ?? [],
    [work?.data.materials, caseId],
  );
  const draftKey = (id: string) => JSON.stringify([id, service.id, service.profile]);
  const currentDraftKey = draftKey(caseId);
  const transferKey = navigation?.sessionId ? 'transfer:' + navigation.sessionId : undefined;
  const savedDraft = navigation?.drafts.get(transferKey ?? currentDraftKey);
  const [editId, setEditId] = useState(savedDraft?.editId);
  const [reviewId, setReviewId] = useState(savedDraft?.reviewId);
  useEffect(() => {
    if (transferKey) navigation?.drafts.delete(transferKey);
  }, [transferKey, navigation?.drafts]);
  useEffect(() => {
    if (embedded && navigation?.browse) navigation.drafts.delete(currentDraftKey);
  }, [embedded, navigation?.browse, navigation?.drafts, currentDraftKey]);
  const [refs, setRefs] = useState<ContextPart[]>(() => savedDraft?.refs ?? []);
  const [reasking, setReasking] = useState<{
    index: number;
    prior: ComposerDraft;
    expert: string;
  }>();
  const [draft, setDraft] = useState<(WorkDraft & { index: number }) | null>(null);
  const stream = useRef<HTMLDivElement>(null);
  const [copied, setCopied] = useState<number | null>(null);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(copyTimer.current), []);
  async function copyAnswer(answer: string, i: number) {
    await copyPlainText(answer);
    setCopied(i);
    clearTimeout(copyTimer.current);
    copyTimer.current = setTimeout(() => setCopied(null), 1800);
  }
  const [historyOpen, setHistoryOpen] = useState(false),
    [voiceActive, setVoiceActive] = useState(false);
  const historyToggle = useRef<HTMLButtonElement>(null);
  function closeHistory() {
    setHistoryOpen(false);
    historyToggle.current?.focus();
  }
  useBackNavigation(closeHistory, 30, embedded && visible && historyOpen);
  const [composerVersion, setComposerVersion] = useState(0);
  const a = useAction(),
    { setError } = a;
  const options = useMemo(() => (work ? caseContext(work) : []), [work?.item, work?.data]);
  const citations = useRef(refs);
  citations.current = refs;
  function addReference(part: ContextPart) {
    if (citations.current.some((r) => r.key === part.key)) return;
    if (citations.current.length >= 8) throw Error('每轮最多选择 8 项。');
    const next = [...citations.current, part];
    citations.current = next;
    setRefs(next);
  }
  const archive = useChatMaterials(
    work,
    capabilities?.originalExtensions ?? [],
    service.id,
    addReference,
    a.busy || voiceActive || historyOpen,
  );
  const editing = archive.busy || voiceActive;
  const chat = useModelConversation({
    planningMode: mode === 'plan',
    autoLocal: mode === 'auto',
    workspaceRead,
    canMessage,
    wordMaterials: files.filter((f) => /\.docx$/i.test(f.name)),
    editTarget: refs.some((r) => r.key === 'file:' + editId) ? editId : undefined,
    reviewTarget: refs.some((r) => r.key === 'file:' + reviewId) ? reviewId : undefined,
    researchProvider: researchProvider || undefined,
    caseAgent,
    sessionId: navigation?.sessionId,
    fresh: navigation?.fresh,
    caseId,
    initialQuestion: savedDraft?.question,
    service,
    refs,
    onBusy,
    setError,
    beforeSend: () => {
      setCaseAgent(false);
      setWorkspaceRead(false);
      navigation?.drafts.delete(draftKey(caseId));
      setRefs([]);
      archive.clear();
    },
    restore: setRefs,
    afterSend: () => {
      if (mode === 'plan') setMode('ask');
      setDraft(null);
      if (reasking) {
        restoreComposer();
        return;
      }
      setReviewId(undefined);
      setEditId(undefined);
      setResearchProvider('');
    },
    archiveDocument: work
      ? (id, turn, name) => work.save('archive_chat_document', { caseId, id, turn, name })
      : undefined,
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
    setCaseAgent(false);
    setWorkspaceRead(false);
    setPermissionPanel(false);
    setSettingsOpen(false);
    setFiles(undefined);
    setBoard(undefined);
    setAside(undefined);
    setConnector(undefined);
  }, [caseId, service.id, service.profile, chat.handle, chat.activeModel]);
  useEffect(() => {
    setMode('ask');
  }, [caseId, service.id, service.profile, chat.activeModel, navigation?.sessionId]);
  const canUsePanels = supports(manifest, 'local-panels');
  const localPanels = useLocalPanels(caseId, chat.handle, visible && canUsePanels);
  const feedback = useAnswerFeedback(caseId, chat.handle, turns.some(storedTurn));
  const controls = useSessionControls({
    caseId,
    session: chat.handle,
    request: chat.requestId,
    ready:
      status === 'ready' &&
      !uncertain &&
      !a.busy &&
      !editing &&
      !chat.opening &&
      !chat.paused &&
      !chat.turnIssue &&
      !reasking,
    busy: !!pending || chat.awaitingReply,
    visible,
    refreshKey: turns.length + '-' + chat.steps.length,
    send: chat.sendQueued,
    error: setError,
  });
  const goalCommand = /^[／/](?:goal|目标)(?:\s+|$)/iu;
  const goalText = goalCommand.test(question)
    ? question.replace(goalCommand, '').trim()
    : undefined;
  async function sendGoal() {
    if (
      !goalText ||
      goalText.length > 4000 ||
      mode === 'plan' ||
      researchProvider ||
      reviewId ||
      editId
    ) {
      throw Error('请在普通会话中写下 1 到 4000 字的目标，关闭仅拟计划、原件操作和专项研究。');
    }
    if (
      chat.handle &&
      !(await controls.change({
        action: 'set_goal',
        text: goalText,
        revision: controls.panel?.goal?.revision,
      }))
    )
      return;
    await chat.startGoal(goalText, !chat.handle);
  }
  const skillLocked = a.busy || editing || chat.opening || !!pending || !!uncertain;
  const lastFocus = useRef(0);
  useEffect(() => {
    if (
      !embedded ||
      !visible ||
      !focusRequest ||
      focusRequest === lastFocus.current ||
      chat.opening
    )
      return;
    if (historyOpen || narrowInspector) {
      setHistoryOpen(false);
      setNarrowInspector(false);
      return;
    }
    const frame = requestAnimationFrame(() => {
      lastFocus.current = focusRequest;
      const input = composerInput.current;
      if (input && !input.disabled) input.focus();
      else
        chatSurface.current
          ?.querySelector<HTMLButtonElement>('.ca-turn-choice button:enabled, .ca-send:enabled')
          ?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [embedded, visible, focusRequest, chat.opening, historyOpen, narrowInspector]);

  function fillComposer(value: string) {
    setQuestion(value);
    requestAnimationFrame(() => {
      composerInput.current?.focus();
      composerInput.current?.setSelectionRange(value.length, value.length);
    });
  }
  function selectSkill(item: SkillChoice) {
    if (skillLocked) return false;
    const rest = refs.filter((r) => !r.skill);
    setSkillPanel(undefined);
    if (rest.length >= 8 || reviewId || editId || researchProvider || planOnly) {
      setError(
        rest.length >= 8
          ? '每轮最多选择 8 项，请先移除一项。'
          : '请先退出仅拟计划、原件操作或专项研究，再选用技能。',
      );
      return false;
    }
    setRefs([
      ...rest,
      {
        key: 'skill:' + item.id,
        label: item.name + ' · v' + item.version,
        skill: { id: item.id, revision: item.revision },
        text: item.description,
      },
    ]);
    requestAnimationFrame(() => composerInput.current?.focus());
    return true;
  }
  function editQuestion(index: number) {
    if (skillLocked || reasking) return;
    setReasking({ index, prior: { question, refs, reviewId, editId }, expert: researchProvider });
    setRefs([]);
    setReviewId(undefined);
    setEditId(undefined);
    setResearchProvider('');
    setComposerVersion((v) => v + 1);
    setError('');
    fillComposer(turns[index].question);
  }
  function restoreComposer() {
    if (!reasking) return;
    const { prior, expert } = reasking;
    setReasking(undefined);
    setRefs(prior.refs);
    setEditId(prior.editId);
    setReviewId(prior.reviewId);
    setResearchProvider(expert);
    setComposerVersion((v) => v + 1);
    setError('');
    fillComposer(prior.question);
  }
  const turnNumber = (index: number) => turns.slice(0, index).filter(storedTurn).length;
  const planOnly = mode === 'plan' || planning(question);
  const hint = !planOnly && !pending && !uncertain && productHint(question);
  const contextBudget = useContextBudget(
    caseId,
    service,
    chat.handle,
    !planOnly && caseAgent,
    question,
    refs,
    turns.length,
    !!pending || chat.opening || !visible,
    !planOnly && workspaceRead,
    !planOnly && canMessage ? wechatIntent(question) : undefined,
    !!researchProvider ||
      refs.some((r) => r.key === 'file:' + reviewId || r.key === 'file:' + editId),
    contextRevision,
    planOnly,
    chat.activeModel,
  );
  const nav = useTurnNavigation(
    stream,
    chat.handle,
    turns.length + Number(!!pending || !!chat.interaction),
    visible && !historyOpen && !narrowInspector && (!workspaceMenu || railWide) && !word,
  );
  const menu = nav.menu;
  const boardVisible = !!chat.handle && !!navigation?.continueSession;
  const clicked = menu && turns[menu.index];
  const chosen =
    menu && clicked && (menu.selection || (menu.question ? clicked.question : clicked.answer));
  function quoteTurn(value: string, index: number, kind = '答复') {
    const chars = Array.from(value.trim());
    if (!chars.length) return;
    const quote =
      chars.slice(0, 4000).join('') + (chars.length > 4000 ? '…（仅引用前 4000 字）' : '');
    fillComposer(
      [
        question,
        '第 ' +
          (index + 1) +
          ' 轮' +
          kind +
          '摘录\n' +
          quote
            .split('\n')
            .map((line) => '> ' + line)
            .join('\n') +
          '\n\n',
      ]
        .filter(Boolean)
        .join('\n'),
    );
  }
  useEffect(() => {
    if (draft)
      stream.current?.querySelector<HTMLElement>('.ca-draft textarea,.ca-draft input')?.focus();
  }, [draft?.id]);
  function enterCase(id: string | null, text: string, browse = !!id) {
    if (!navigation || a.busy || editing) return;
    const source = draftKey(caseId),
      dest = draftKey(id ?? generalChatId);
    if (browse && !work && id && text.trim()) {
      const previous = navigation.drafts.get(dest);
      navigation.drafts.set(dest, {
        question: [previous?.question, text].filter(Boolean).join('\n\n'),
        refs: previous?.refs ?? [],
      });
      navigation.drafts.delete(source);
    } else navigation.drafts.set(source, { question: text, refs });
    navigation.enter(id, browse);
  }
  function selectWordMode(mode: 'edit' | 'review', id?: string) {
    const hints = {
      edit: '请根据以下要求修改原件：',
      review: '请审阅这份文档，在需要修改的段落旁添加批注。',
    };
    const previous = reviewId ? hints.review : editId ? hints.edit : undefined;
    setEditId(mode === 'edit' ? id : undefined);
    setReviewId(mode === 'review' ? id : undefined);
    if (!question.trim() || question === previous) setQuestion(id ? hints[mode] : '');
    requestAnimationFrame(() => composerInput.current?.focus());
  }
  function clearEditor() {
    setCaseAgent(false);
    setWorkspaceRead(false);
    setMode('ask');
    setReasking(undefined);
    setReviewId(undefined);
    setEditId(undefined);
    setResearchProvider('');
    setDraft(null);
    archive.clear();
    setComposerVersion((v) => v + 1);
    setRefs([]);
  }
  async function open() {
    if (website) await chat.connect();
    else onConfigure?.();
  }
  async function newSession() {
    setResetting(true);
    try {
      await chat.reset();
      navigation?.drafts.delete(draftKey(caseId));
      clearEditor();
      setHistoryOpen(false);
      if (!railWide) closeWorkspace();
      navigation?.newSession();
      requestAnimationFrame(() => composerInput.current?.focus());
    } finally {
      setResetting(false);
    }
  }
  async function saveDraft(value: WorkDraft & { index: number }, decision: 'confirm' | 'reject') {
    const turn = turns[value.index];
    if (!work || !chat.handle || !turn?.requestId || !storedTurn(turn))
      throw Error('对话记录已变化，请重新打开后核对。');
    const result = await confirmWork(
      work,
      value,
      chat.handle,
      turnNumber(value.index),
      turn.requestId,
      decision,
    );
    const next = turns.map((item, index) =>
      index !== value.index
        ? item
        : {
            ...item,
            receipts: {
              ...item.receipts,
              [value.kind]: result.label,
              [value.kind + '_receipt']: JSON.stringify(result),
            },
          },
    );
    chat.replace(next);
    refreshContext((x) => x + 1);
    setDraft(null);
  }
  async function continueWith(edit: SwitchModel) {
    if (!navigation?.continueSession || edit.session !== chat.handle || pending || uncertain)
      throw Error('请先处理当前提问。');
    await modelChat.switchModel(edit);
    forgetChat(currentDraftKey);
    navigation.drafts.delete(currentDraftKey);
    navigation.drafts.set('transfer:' + edit.session, {
      question,
      refs: refs.filter((r) => !r.skill),
      reviewId,
      editId,
    });
    navigation.continueSession(edit.session, edit.targetProvider, edit.targetConnection);
  }
  async function selectRoute(provider: string, model?: string, connection?: string) {
    const target = serviceOptions?.find((o) => o.id === provider);
    if (!chat.handle || !turns.length || !navigation?.continueSession || !target?.connection) {
      navigation?.drafts.set(currentDraftKey, {
        question,
        refs: refs.filter((r) => !r.skill),
        reviewId,
        editId,
      });
      if (model) await chooseModel?.(provider, model);
      else onSelectService?.(provider);
      return;
    }
    if (turns.some((t) => t.saved === false))
      throw Error('答复尚未写入本机历史，请先复制答复并检查磁盘空间。');
    const edit: SwitchModel = {
      session: chat.handle,
      caseId,
      provider: service.id,
      connection: service.profile,
      targetProvider: provider,
      targetConnection: connection ?? target.connection,
      model: model || target.model || undefined,
      confirmTransfer: false,
    };
    if (provider !== service.id || status !== 'ready') {
      setTransfer({ edit, label: target.name });
      return;
    }
    await continueWith(edit);
  }
  const activeQuestion = pending || chat.waitingQuestion || chat.turnIssue?.question || '';
  const openUsage = modelActions(service.id).usage;
  const empty = !turns.length && !activeQuestion && !chat.interaction;
  const streamingAnswer = useDeferredValue(partial);
  const historyButton = navigation && (
    <button
      type="button"
      className="ca-icon ca-history-toggle"
      title="历史对话"
      aria-label="历史对话"
      ref={historyToggle}
      aria-expanded={historyOpen}
      disabled={a.busy || editing}
      onClick={() => {
        setHistoryOpen(!historyOpen);
      }}
    >
      <History size={16} />
      {embedded && <span>历史对话</span>}
    </button>
  );
  const [snapshot, setSnapshot] = useState('');
  const [evidence, setEvidence] = useState<{ id: string; location: PdfLocation; caseId: string }>();
  const selectedPdf =
    evidence?.caseId === caseId
      ? files.find((f) => f.id === evidence.id && /\.pdf$/i.test(f.name))
      : undefined;
  function openMaterial(id: string, location?: PdfLocation) {
    const file = files.find((f) => f.id === id);
    if (file && location && /\.pdf$/i.test(file.name)) setEvidence({ id, location, caseId });
    else if (file && /\.docx$/i.test(file.name))
      setWord({ name: file.name, source: { kind: 'caseMaterial', caseId, id } });
    else navigation?.openCase?.(caseId, 'materials', id);
  }
  return (
    <section
      ref={chatSurface}
      onKeyDown={nav.key}
      className={
        'case-assistant' +
        (standalone ? ' ca-standalone' : '') +
        (empty ? ' ca-empty' : '') +
        (navigation && workspaceMenu && railWide ? ' ca-with-workspaces' : '') +
        (inspector ? ' ca-with-inspector' : '')
      }
      aria-label={service.label + '普通对话'}
    >
      {selectedPdf && evidence && (
        <Suspense fallback={null}>
          <MaterialPreview
            item={selectedPdf}
            location={evidence.location}
            onClose={() => setEvidence(undefined)}
          />
        </Suspense>
      )}
      {work && inspected && (
        <Suspense fallback={null}>
          <ObjectInspector
            caseId={caseId}
            resource={inspected}
            data={work.data}
            save={work.save}
            onClose={() => setInspected(undefined)}
          />
        </Suspense>
      )}
      <header className="ca-header">
        <div className="ca-identity">
          {navigation && !embedded && (
            <button
              ref={workspaceToggle}
              type="button"
              className="ca-icon"
              aria-label={workspaceMenu ? '收起工作区' : '展开工作区'}
              title="工作区"
              aria-expanded={workspaceMenu}
              onClick={() => {
                setWorkspaceMenu(!workspaceMenu);
                setHistoryOpen(false);
                setNarrowInspector(false);
              }}
            >
              <PanelLeft size={18} />
            </button>
          )}
          {work && navigation?.openCase && !embedded ? (
            <button
              type="button"
              className="ca-project-link"
              title={'打开案件详情 · ' + work.item.title}
              aria-label={'打开案件详情 · ' + work.item.title}
              onClick={() => navigation.openCase?.(caseId)}
            >
              <FolderOpen size={17} />
              <span>{work.item.title}</span>
            </button>
          ) : !embedded ? (
            <AssistantMark size={21} />
          ) : (
            historyButton
          )}
          {!embedded && <strong>{work && caseAgent ? '案件智能体' : '案件助手'}</strong>}
          {work && !embedded && !navigation?.openCase && (
            <span className="ca-case-name" title={work.item.title}>
              {work.item.title}
            </span>
          )}
          {work && navigation && !embedded && (
            <button
              type="button"
              className="ca-icon ca-return"
              disabled={a.busy || editing}
              aria-label="返回独立对话"
              title="返回独立对话"
              onClick={() => enterCase(null, question)}
            >
              <ChevronLeft size={15} />
            </button>
          )}
        </div>
        <div className="ca-head-tools">
          {!embedded && historyButton}
          <ConversationActions compact={compactHeader && !historyOpen}>
            {!historyOpen && (!!turns.length || boardVisible) && (
              <button
                type="button"
                className="ca-icon ca-outline-toggle"
                aria-expanded={nav.outline}
                aria-label="会话目录"
                title="会话目录 · Ctrl + F"
                onClick={() => (nav.outline ? nav.close() : nav.show())}
              >
                <ListTree size={16} />
                {compactHeader && <span>目录</span>}
              </button>
            )}
            {!historyOpen && (
              <button
                type="button"
                className="ca-icon ca-notes-trigger"
                aria-label="技能库"
                title="技能库"
                disabled={skillLocked}
                onClick={() => setSkillPanel(true)}
              >
                <BookOpen size={16} />
                <span>技能</span>
              </button>
            )}
            {work && !historyOpen && (
              <button
                type="button"
                className="ca-icon ca-notes-trigger"
                title="本案要点、证据摘录与原话检索"
                aria-label="本案要点"
                disabled={a.busy || editing || chat.opening || !!pending}
                onClick={() => setNotePanel(true)}
              >
                <Bookmark size={16} />
                <span>
                  要点
                  {contextBudget?.notes?.versions.length
                    ? ' ' + contextBudget.notes.versions.length
                    : ''}
                </span>
              </button>
            )}
            {(!workspaceMenu || !navigation) && (turns.length > 0 || uncertain) && (
              <button
                type="button"
                className="ca-icon"
                title="开始新话题"
                aria-label="开始新话题"
                disabled={a.busy || editing || chat.opening}
                onClick={() => void a.run(newSession)}
              >
                <SquarePen size={16} />
                {(embedded || compactHeader) && <span className="ca-new-label">新对话</span>}
              </button>
            )}
          </ConversationActions>
          {work && !historyOpen && (
            <button
              ref={inspectorToggle}
              type="button"
              className="ca-icon ca-inspect-toggle"
              aria-label={inspector ? '隐藏案件概览' : '查看案件概览'}
              aria-expanded={inspector}
              title="案件概览"
              onClick={() => toggleInspector(!inspector)}
            >
              <PanelRight size={17} />
              <span>案卷</span>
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
      </header>
      {compactSession && chat.handle === compactSession && (
        <CompactConversation
          key={compactSession}
          caseId={caseId}
          session={compactSession}
          close={() => setCompactSession(undefined)}
          refresh={() => refreshContext((v) => v + 1)}
        />
      )}
      {settingsOpen && (
        <AgentSettings
          caseId={caseId}
          session={chat.handle}
          service={service}
          caseTitle={work?.item.title}
          close={() => {
            setSettingsOpen(false);
            refreshContext((n) => n + 1);
          }}
        />
      )}
      {permissionPanel && (
        <ToolPermissions
          session={chat.handle}
          inCase={!!work}
          enabled={work ? caseAgent : workspaceRead}
          destination={[service.label, chat.activeModel].filter(Boolean).join(' · ')}
          change={
            skillLocked || chat.interaction
              ? undefined
              : (enabled) => {
                  setMode('ask');
                  if (work) setCaseAgent(enabled);
                  else setWorkspaceRead(enabled);
                }
          }
          close={() => setPermissionPanel(false)}
        />
      )}
      {resource && (
        <ResourceLibrary
          intent={resource.intent}
          request={resource.request}
          draft={resource.draft}
          refresh={() => refreshContext((n) => n + 1)}
          caseId={caseId}
          caseTitle={work?.item.title}
          cases={navigation?.cases}
          save={work?.save ?? saveMaterial}
          close={() => setResource(undefined)}
          changed={(saved, attached) => {
            refreshContext((n) => n + 1);
            if (resource.request && attached) {
              const receipt = JSON.stringify({
                ...saved.base,
                skill: saved.skill,
                personal: saved.personal,
                count: saved.count,
              });
              chat.replace(
                turns.map((t) =>
                  t.requestId === resource.request
                    ? { ...t, receipts: { ...t.receipts, library_receipt: receipt } }
                    : t,
                ),
              );
            }
          }}
          open={(id, file) =>
            id === caseId ? openMaterial(file) : navigation?.openCase?.(id, 'materials', file)
          }
        />
      )}
      {connector && (
        <Extensions
          caseId={caseId}
          request={connector}
          close={() => setConnector(undefined)}
          insert={(value) => {
            fillComposer(
              [question.trimEnd(), '以下为外部工具结果，作为资料核对：\n' + value]
                .filter(Boolean)
                .join('\n\n'),
            );
            setConnector(undefined);
          }}
        />
      )}
      {localPanels.intent && (
        <LocalPanels
          caseId={caseId}
          intent={localPanels.intent}
          close={localPanels.close}
          disabled={skillLocked || !!reasking}
          insert={(text) => {
            fillComposer([question.trimEnd(), text].filter(Boolean).join('\n\n'));
            localPanels.close();
          }}
        />
      )}
      {skillPanel && (
        <SkillLibrary
          resource={
            supports(manifest, 'skill-resources')
              ? (intent) => {
                  setSkillPanel(undefined);
                  setResource({ intent });
                }
              : undefined
          }
          caseId={caseId}
          panels={
            canUsePanels
              ? () => {
                  setSkillPanel(undefined);
                  localPanels.manage();
                }
              : undefined
          }
          initial={skillPanel === true ? undefined : skillPanel}
          close={() => setSkillPanel(undefined)}
          changed={(rows) => {
            refreshContext((n) => n + 1);
            setRefs((prev) =>
              prev.filter(
                (r) =>
                  !r.skill ||
                  rows.some(
                    (v) => v.enabled && v.id === r.skill?.id && v.revision === r.skill.revision,
                  ),
              ),
            );
          }}
          useSkill={selectSkill}
          ask={() => {
            setQuestion(
              (question.trim() ? question.trim() + '\n' : '') +
                '请把上面的方法整理为可复用的技能，移除具体案情和身份信息，起草后交给我审核。',
            );
            setSkillPanel(undefined);
            requestAnimationFrame(() => composerInput.current?.focus());
          }}
        />
      )}
      {filePanel && chat.handle && (
        <WorkspaceFiles
          key={chat.handle}
          caseId={caseId}
          session={chat.handle}
          review={filePanel === true ? undefined : filePanel}
          close={() => setFiles(undefined)}
        />
      )}
      {work && ledger && (
        <EvidenceBook
          key={caseId}
          caseId={caseId}
          start={ledger === true ? undefined : ledger}
          close={() => setLedger(undefined)}
          fill={(text) => {
            fillComposer([question.trimEnd(), text].filter(Boolean).join('\n\n'));
            setLedger(undefined);
          }}
        />
      )}
      {work && notePanel && (
        <CaseNotes
          caseId={caseId}
          service={service}
          model={chat.activeModel}
          reading={caseAgent}
          ledger={() => {
            setNotePanel(undefined);
            setLedger(true);
          }}
          start={notePanel === true ? undefined : notePanel}
          changed={() => refreshContext((x) => x + 1)}
          close={() => setNotePanel(undefined)}
        />
      )}
      {transfer && (
        <Dialog
          title={'在当前会话使用' + transfer.label + '？'}
          submitLabel="切换并保留会话"
          onClose={() => setTransfer(undefined)}
          onSubmit={async () => {
            try {
              await continueWith({ ...transfer.edit, confirmTransfer: true });
            } catch (e) {
              throw errorMessage(e);
            }
          }}
        >
          <p>
            切换时不会发送内容。下次提问时，新服务可收到最近最多 6
            轮问答的文字摘录，可能包含案情。不会附带历史附件或要点授权。
          </p>
          <p>
            草稿和待发送的引用会保留。发送前请核对引用和本案查阅范围。若要隔离历史，请先开始新话题。
          </p>
        </Dialog>
      )}
      {rejecting !== undefined && chat.handle && (
        <Dialog
          title="放弃本轮全部建议？"
          submitLabel="确认放弃"
          danger
          onClose={() => setRejecting(undefined)}
          onSubmit={async () => {
            try {
              await modelHistory.rejectWord(caseId, chat.handle!, turnNumber(rejecting));
              refreshContext((x) => x + 1);
              chat.replace(
                turns.map((t, i) =>
                  i === rejecting
                    ? { ...t, receipts: { ...t.receipts, word_rejected: 'rejected' } }
                    : t,
                ),
              );
            } catch (e) {
              throw errorMessage(e);
            }
          }}
        >
          <p>不会写入原件。放弃后这组建议将无法再采纳。如需保留选择，请返回并点「暂不写入」。</p>
        </Dialog>
      )}
      {historyOpen && navigation && (
        <ChatHistory
          cases={navigation.cases}
          importRoute={{ provider: service.id, connection: service.profile }}
          openSession={(row) => {
            if (row.id !== chat.handle) navigation.openSession(row);
          }}
          caseId={caseId}
          caseOnly={embedded}
          searchContent={work ? (query) => setNotePanel({ query }) : undefined}
          currentId={chat.handle}
          close={closeHistory}
        />
      )}
      <div className="ca-work-area" hidden={historyOpen}>
        {navigation && workspaceMenu && (
          <>
            <CaseWorkspaceNav
              drawer={!railWide}
              cases={navigation.cases}
              current={caseId}
              session={chat.handle}
              busy={a.busy || editing || chat.opening}
              fresh={() => void a.run(newSession)}
              enter={(id) => {
                if (!railWide) closeWorkspace();
                if ((id ?? generalChatId) !== caseId) enterCase(id, question, false);
              }}
              resume={(s) => {
                if (!railWide) closeWorkspace();
                if (s.id !== chat.handle) navigation.openSession(s);
              }}
            />
            {!railWide && (
              <button
                type="button"
                className="ca-workspace-scrim"
                aria-label="关闭工作区导航"
                onClick={closeWorkspace}
              />
            )}
          </>
        )}
        <div
          ref={archive.surface}
          className="ca-chat-column"
          inert={(inspector && !wideScreen) || (!!navigation && workspaceMenu && !railWide)}
        >
          {archive.over && (
            <div className="ca-drop-overlay">
              <FolderDown size={26} />
              <strong>松开以归档到本案并引用</strong>
              <span>{work?.item.title}</span>
            </div>
          )}
          {boardVisible && chat.handle && (
            <WorkBoard
              key={chat.handle}
              turns={turns}
              visible={visible && !historyOpen}
              route={{
                caseId,
                session: chat.handle,
                provider: service.id,
                connection: service.profile,
              }}
              show={boardPanel}
              toggle={setBoard}
              aside={aside}
              closeAside={(sent) => {
                if (sent) setQuestion((value) => (value === sent ? '' : value));
                setAside(undefined);
              }}
              quoteAside={
                !reasking && !editing && !chat.opening && !chat.interaction
                  ? (text) => {
                      setQuestion((value) =>
                        [value.trimEnd(), '以下是单独提问得到的答复，供核对。\n' + text]
                          .filter(Boolean)
                          .join('\n\n'),
                      );
                      setBoard(undefined);
                      requestAnimationFrame(() => composerInput.current?.focus());
                    }
                  : undefined
              }
              provider={service.label}
              open={
                a.busy || editing || chat.opening || !!pending || !!reasking
                  ? undefined
                  : (target) => {
                      if (!navigation?.continueSession || !chat.handle) return;
                      navigation.drafts.set('transfer:' + chat.handle, {
                        question,
                        refs,
                        reviewId,
                        editId,
                      });
                      navigation.continueSession(target, service.id, service.profile);
                    }
              }
            />
          )}
          {nav.outline && (
            <ConversationOutline
              board={boardVisible ? () => setBoard(true) : undefined}
              files={supports(manifest, 'session-files') ? () => setFiles(true) : undefined}
              caseId={caseId}
              session={chat.handle}
              nav={nav}
              turns={turns}
              feedback={feedback.items}
              review={feedback.setTarget}
            />
          )}
          {menu && clicked && chosen && (
            <TurnMenu
              nav={nav}
              disabled={skillLocked || !!reasking}
              copy={() =>
                void a.run(() => copyAnswer(chosen, menu.question ? -menu.index - 1 : menu.index))
              }
              quote={() => quoteTurn(chosen, menu.index, menu.question ? '问题' : '答复')}
              edit={() => editQuestion(menu.index)}
              fork={
                boardVisible &&
                clicked.requestId &&
                storedTurn(clicked) &&
                clicked.state === 'complete'
                  ? () => setBoard(clicked.requestId)
                  : undefined
              }
            />
          )}
          <div className="ca-scroll" ref={stream} tabIndex={-1} aria-label="对话内容">
            {empty ? (
              <div className="ca-welcome">
                <span className="ca-welcome-mark">
                  <AssistantMark size={30} />
                </span>
                <h2>
                  {embedded
                    ? '本案想从哪里着手？'
                    : work
                      ? '今天要推进哪件事？'
                      : '今天想讨论什么？'}
                </h2>
              </div>
            ) : (
              <div className="ca-messages" role="log" aria-live="polite">
                {turns.map((t, i) => (
                  <article
                    key={(chat.handle ?? '') + ':' + i}
                    className="ca-turn research-turn"
                    tabIndex={0}
                    data-turn={i}
                    onContextMenu={(e) => nav.context(e, i)}
                    aria-label={'第 ' + (i + 1) + ' 轮'}
                  >
                    {t.imported && (
                      <small className="ca-imported-turn">
                        本机导入 · {t.imported.kind === 'deepseek' ? 'DeepSeek' : '消息 JSON'}
                        {t.imported.at ? ' · ' + t.imported.at : ''} · 摘要 {t.imported.digest} ·
                        需主动引用才会带入提问
                      </small>
                    )}
                    <div className="ca-question-line">
                      <div className="ca-question-tools">
                        <button
                          type="button"
                          title="复制问题"
                          aria-label={copied === -i - 1 ? '已复制问题' : '复制问题'}
                          onClick={() =>
                            void copyAnswer(t.question, -i - 1).catch(() =>
                              setError('未能写入剪贴板，请选中原文复制。'),
                            )
                          }
                        >
                          {copied === -i - 1 ? <Check size={15} /> : <Copy size={15} />}
                        </button>
                        <button
                          type="button"
                          title="编辑后再问"
                          aria-label="编辑后再问"
                          disabled={skillLocked || !!reasking}
                          onClick={() => editQuestion(i)}
                        >
                          <SquarePen size={15} />
                        </button>
                      </div>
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
                    </div>
                    <div className="ca-reply">
                      <ReplyByline />
                      <div className="ca-answer-bubble">
                        {t.imported ? (
                          <div className="ca-answer ca-imported-answer">{t.answer}</div>
                        ) : (
                          <AssistantAnswer text={t.answer} />
                        )}
                      </div>
                      {work &&
                        chat.handle &&
                        storedTurn(t) &&
                        t.steps?.map(
                          (step, idx) =>
                            step.comparison && (
                              <EvidenceComparisonCard
                                key={idx}
                                comparison={step.comparison}
                                organize={() =>
                                  setLedger({
                                    session: chat.handle!,
                                    turn: turnNumber(i),
                                    step: idx,
                                  })
                                }
                                superseded={
                                  !!t.steps
                                    ?.slice(idx + 1)
                                    .some((next) => next.direction || next.comparison)
                                }
                                steps={t.steps!}
                                openMaterial={openMaterial}
                                address={{ caseId, session: chat.handle!, turn: turnNumber(i) }}
                                note={(suggestion) =>
                                  setNotePanel({
                                    session: chat.handle!,
                                    turn: turnNumber(i),
                                    suggestion,
                                  })
                                }
                                disabled={a.busy || editing || !!pending || t.state !== 'complete'}
                              />
                            ),
                        )}
                      {storedTurn(t) &&
                        t.state === 'complete' &&
                        t.steps?.map(
                          (s, k) =>
                            s.connector && (
                              <button
                                type="button"
                                key={k}
                                className="ca-file-review"
                                disabled={skillLocked}
                                onClick={() => setConnector(s.connector)}
                              >
                                核对扩展调用
                              </button>
                            ),
                        )}
                      {boardVisible &&
                        t.requestId &&
                        t.state === 'complete' &&
                        storedTurn(t) &&
                        t.steps?.map(
                          ({ workflow }, idx) =>
                            workflow && (
                              <button
                                type="button"
                                key={idx}
                                className="ca-file-review"
                                onClick={() => setBoard({ request: t.requestId!, plan: workflow })}
                              >
                                <ListTree size={16} />
                                核对分工 · {workflow.members.length} 人 · {workflow.steps.length} 步
                              </button>
                            ),
                        )}
                      <WorkPlan
                        plan={t.steps?.filter((step) => step.plan).at(-1)?.plan}
                        disabled={skillLocked || !!reasking || planOnly}
                        fill={(text) =>
                          fillComposer([question.trimEnd(), text].filter(Boolean).join('\n\n'))
                        }
                      />
                      <AgentSteps
                        steps={t.steps}
                        methods={{
                          caseId,
                          select: selectSkill,
                          disabled: skillLocked || !!chat.interaction || planOnly || !!reasking,
                        }}
                        organize={
                          work && t.state === 'complete' && !a.busy && !editing && !pending
                            ? setLedger
                            : undefined
                        }
                        openHistory={work ? (excerpt) => setNotePanel({ excerpt }) : undefined}
                        openMaterial={work ? openMaterial : undefined}
                        address={
                          chat.handle && storedTurn(t)
                            ? { caseId, session: chat.handle, turn: turnNumber(i) }
                            : undefined
                        }
                      />
                      {chat.handle &&
                        storedTurn(t) &&
                        supports(manifest, 'session-files') &&
                        t.steps?.map((s, step) =>
                          s.workspace ? (
                            <button
                              type="button"
                              className="ca-file-review"
                              key={step}
                              onClick={() => setFiles({ turn: turnNumber(i), step })}
                            >
                              <FolderOpen size={16} />
                              核对工作区变更
                            </button>
                          ) : null,
                        )}
                      {work &&
                        chat.handle &&
                        storedTurn(t) &&
                        t.requestId &&
                        t.state === 'complete' &&
                        t.steps?.map(({ work: proposal }) => {
                          if (!proposal || (draft?.index === i && draft.kind === proposal.kind))
                            return null;
                          const value = {
                            id: proposal.proposalId,
                            caseId,
                            index: i,
                            ...proposal,
                            due: proposal.due ?? '',
                          };
                          return (
                            <WorkProposalCard
                              key={proposal.proposalId}
                              inspect={setInspected}
                              proposal={proposal}
                              title={work.item.title}
                              turn={t}
                              busy={a.busy || editing || chat.opening || !!pending || !!draft}
                              open={() => setDraft(value)}
                              reject={() => void a.run(() => saveDraft(value, 'reject'))}
                            />
                          );
                        })}
                      {work &&
                        storedTurn(t) &&
                        t.requestId &&
                        t.steps?.map(
                          (step, idx) =>
                            step.composition && (
                              <CompositionReview
                                key={'composition-' + idx}
                                proposal={step.composition}
                                caseId={caseId}
                                caseTitle={work.item.title}
                                request={t.requestId!}
                                disabled={skillLocked || planOnly}
                                open={openMaterial}
                                save={work.save}
                                material={t.receipts?.composition_receipt}
                                saved={(material) =>
                                  chat.replace(
                                    turns.map((row) =>
                                      row.requestId === t.requestId
                                        ? {
                                            ...row,
                                            receipts: {
                                              ...row.receipts,
                                              composition_receipt: material,
                                            },
                                          }
                                        : row,
                                    ),
                                  )
                                }
                              />
                            ),
                        )}
                      {t.steps?.map(
                        (step, idx) =>
                          step.resource &&
                          !t.steps?.some((s) => s.composition) && (
                            <ResourceAction
                              key={'resource-' + idx}
                              intent={step.resource}
                              disabled={skillLocked || planOnly}
                              receipt={t.receipts?.library_receipt}
                              open={(intent) =>
                                setResource({
                                  intent,
                                  draft:
                                    step.receipt?.followUp === 'skill.draft'
                                      ? t.steps?.find((s) => s.skill)?.skill
                                      : undefined,
                                  request: storedTurn(t) ? t.requestId : undefined,
                                })
                              }
                            />
                          ),
                      )}
                      {t.steps?.map(
                        (step, idx) =>
                          step.skill &&
                          !t.steps?.some(
                            (s) =>
                              s.receipt?.followUp === 'skill.draft' &&
                              s.resource?.action === 'collect',
                          ) && (
                            <button
                              type="button"
                              className="ca-skill-review"
                              key={idx}
                              disabled={skillLocked}
                              onClick={() => setSkillPanel(step.skill)}
                            >
                              <BookOpen size={15} />
                              审阅技能草案 · {step.skill.name}
                            </button>
                          ),
                      )}
                      {chat.handle &&
                        storedTurn(t) &&
                        t.steps?.map(
                          (step) =>
                            step.message && (
                              <WechatDraft
                                key={step.message.id}
                                session={chat.handle!}
                                draft={step.message}
                              />
                            ),
                        )}
                      {work &&
                        chat.handle &&
                        storedTurn(t) &&
                        t.steps
                          ?.filter((step) => step.edit)
                          .map((step) => (
                            <ReviewProposal
                              key={step.edit!.material}
                              step={step}
                              busy={a.busy}
                              written={!!t.receipts?.word_edit}
                              rejected={!!t.receipts?.word_rejected}
                              reject={() => setRejecting(i)}
                              receipt={t.receipts?.word_selection}
                              authorReceipt={t.receipts?.word_author}
                              open={() => openMaterial(step.edit!.material)}
                              apply={(selected, author, confirmedMixed) =>
                                void a.run(async () => {
                                  const turn = turnNumber(i);
                                  await work.save('apply_chat_word_edit', {
                                    caseId,
                                    id: chat.handle!,
                                    turn,
                                    selected,
                                    author,
                                    confirmedMixed,
                                  });
                                  refreshContext((x) => x + 1);
                                  chat.replace(
                                    turns.map((x, j) =>
                                      j === i
                                        ? {
                                            ...x,
                                            receipts: {
                                              ...x.receipts,
                                              word_edit: '已应用',
                                              word_selection: JSON.stringify(selected),
                                              ...(author && { word_author: author }),
                                            },
                                          }
                                        : x,
                                    ),
                                  );
                                })
                              }
                            />
                          ))}
                      {chat.handle &&
                        storedTurn(t) &&
                        (t.state === 'complete' || t.state === 'length') &&
                        (t.documents ?? []).map((name) => {
                          const session = chat.handle!;
                          const ordinal = turnNumber(i);
                          const progress = documentState(session, ordinal, name);
                          const id =
                            t.fileIds?.[name] ??
                            (progress?.phase === 'filed' ? progress.id : undefined);
                          const filed = id && files.some((material) => material.id === id);
                          const loading = progress?.phase === 'retrieving';
                          const timing = describeTransfer(
                            progress && progress.phase !== 'retrieving'
                              ? (progress.timing ?? t.transferTimes?.[name])
                              : t.transferTimes?.[name],
                          );
                          const failed =
                            progress?.phase === 'failed'
                              ? progress.error
                              : t.fileErrors?.[name] && errorMessage(t.fileErrors[name]);
                          return (
                            <button
                              key={name}
                              type="button"
                              className="ca-output"
                              disabled={loading}
                              title={
                                [filed ? '打开本案 Word 原件' : failed, timing]
                                  .filter(Boolean)
                                  .join(' · ') || undefined
                              }
                              onClick={() => {
                                if (filed) openMaterial(id);
                                else if (work)
                                  void archiveChatDocument(
                                    (session, turn, name) =>
                                      work.save('archive_chat_document', {
                                        caseId,
                                        id: session,
                                        turn,
                                        name,
                                      }),
                                    session,
                                    ordinal,
                                    name,
                                  );
                                else
                                  setWord({
                                    name,
                                    source: {
                                      kind: 'chatOutput',
                                      caseId,
                                      id: session,
                                      turn: ordinal,
                                      name,
                                    },
                                  });
                              }}
                            >
                              <FileText size={21} />
                              <span>
                                <strong>{name}</strong>
                                <small>
                                  {filed
                                    ? '已存入本案材料 · 打开 Word'
                                    : loading
                                      ? '正在取回 · 可继续对话'
                                      : failed
                                        ? '取回失败 · 点击重试'
                                        : work
                                          ? '尚未归档 · 点击取回'
                                          : '打开 Word 文档'}
                                </small>
                                {timing && <small>{timing}</small>}
                              </span>
                              {filed ? <ArrowUpRight size={15} /> : <FolderDown size={15} />}
                            </button>
                          );
                        })}
                      {t.state === 'length' && (
                        <small className="field-hint">
                          已达到模型的单次回复长度，可以继续追问。
                        </small>
                      )}
                      {(t.state === 'stopped' || t.state === 'interrupted') && (
                        <small className="field-hint">仅收到部分答复。本轮不会加入后续追问。</small>
                      )}
                      <div className="ca-actions">
                        {work &&
                          chat.handle &&
                          i === turns.length - 1 &&
                          t.state !== 'stopped' &&
                          t.state !== 'interrupted' && (
                            <button
                              type="button"
                              title={
                                snapshot === chat.handle + ':' + turns.length
                                  ? '对话已存入材料'
                                  : '保存整段对话'
                              }
                              disabled={a.busy || snapshot === chat.handle + ':' + turns.length}
                              onClick={() =>
                                void a.run(async () => {
                                  await work.save('archive_chat_transcript', {
                                    caseId,
                                    id: chat.handle!,
                                  });
                                  setSnapshot(chat.handle + ':' + turns.length);
                                })
                              }
                            >
                              <FolderDown size={15} />
                              <span className="ca-action-label">
                                {snapshot === chat.handle + ':' + turns.length
                                  ? '对话已存入材料'
                                  : '保存整段对话'}
                              </span>
                            </button>
                          )}
                        <button
                          type="button"
                          title={copied === i ? '已复制' : '复制回答'}
                          aria-label={copied === i ? '已复制' : '复制回答'}
                          onClick={() => void a.run(() => copyAnswer(t.answer, i))}
                        >
                          {copied === i ? <Check size={15} /> : <Copy size={15} />}
                          <span className="ca-action-label">
                            {copied === i ? '已复制' : '复制'}
                          </span>
                        </button>
                        <button
                          type="button"
                          title="引用回答"
                          aria-label="引用回答"
                          disabled={skillLocked || !!reasking}
                          onClick={() => quoteTurn(t.answer, i)}
                        >
                          <Quote size={15} />
                        </button>
                        {t.state === 'complete' && t.answer && !t.imported && (
                          <AnswerPanelButton
                            {...localPanels.answer}
                            input={t.answer}
                            disabled={skillLocked || !!reasking}
                          />
                        )}

                        {chat.handle && storedTurn(t) && t.state === 'complete' && t.requestId && (
                          <FeedbackButton id={t.requestId} feedback={feedback} />
                        )}
                        {t.state === 'complete' && t.answer && (
                          <button
                            type="button"
                            disabled={skillLocked}
                            title="将回答整理为技能"
                            aria-label="将回答整理为技能"
                            onClick={() =>
                              setSkillPanel({
                                name: '',
                                description: '',
                                instructions: t.answer,
                                inputs: '',
                                outcome: '',
                                dependencies: [],
                              })
                            }
                          >
                            <BookOpen size={15} />
                          </button>
                        )}
                        {work && chat.handle && storedTurn(t) && t.state === 'complete' && (
                          <button
                            type="button"
                            aria-label="记为本案要点"
                            title="记为本案要点"
                            disabled={a.busy || editing || chat.opening || !!pending}
                            onClick={() =>
                              setNotePanel({ session: chat.handle!, turn: turnNumber(i) })
                            }
                          >
                            <Bookmark size={15} />
                            <span className="ca-sr">记为本案要点</span>
                          </button>
                        )}
                        {work &&
                          chat.handle &&
                          storedTurn(t) &&
                          t.requestId &&
                          t.state === 'complete' && (
                            <>
                              {(['record', 'task'] as const).map((kind) => {
                                if (t.steps?.some((s) => s.work?.kind === kind)) return null;
                                const done = t.receipts?.[kind];
                                const Icon = done
                                  ? CheckCheck
                                  : kind === 'record'
                                    ? NotebookPen
                                    : ClipboardList;
                                return (
                                  <Fragment key={kind}>
                                    <button
                                      type="button"
                                      title={
                                        done || (kind === 'record' ? '存为工作记录' : '提取待办')
                                      }
                                      disabled={
                                        !!done ||
                                        a.busy ||
                                        editing ||
                                        chat.opening ||
                                        !!pending ||
                                        !!draft
                                      }
                                      onClick={() =>
                                        setDraft({
                                          ...proposeWork(caseId, kind, t.answer),
                                          index: i,
                                        })
                                      }
                                    >
                                      <Icon size={15} />
                                      <span className="ca-sr">
                                        {done || (kind === 'record' ? '存为工作记录' : '提取待办')}
                                      </span>
                                    </button>
                                    {done && (
                                      <WorkLink
                                        kind={kind}
                                        objectId={readWorkReceipt(t, kind)?.id}
                                        inspect={setInspected}
                                      />
                                    )}
                                  </Fragment>
                                );
                              })}
                            </>
                          )}
                      </div>
                      {chat.handle && t.requestId && feedback.target === t.requestId && (
                        <AnswerFeedback
                          key={t.requestId + ':' + !!feedback.items}
                          id={t.requestId}
                          feedback={feedback}
                          onQuote={
                            !skillLocked && !reasking
                              ? (detail) =>
                                  fillComposer(
                                    [question, '更正第 ' + (i + 1) + ' 轮答复：' + detail]
                                      .filter(Boolean)
                                      .join('\n'),
                                  )
                              : undefined
                          }
                        />
                      )}
                      {draft?.index === i && (
                        <WorkDraftEditor
                          draft={draft}
                          setDraft={setDraft}
                          title={work?.item.title ?? ''}
                          busy={a.busy}
                          save={() => void a.run(() => saveDraft(draft, 'confirm'))}
                          close={() => setDraft(null)}
                        />
                      )}
                    </div>
                  </article>
                ))}
                {(activeQuestion || chat.interaction) && (
                  <div className="ca-live">
                    <div className="ca-question" role="group" aria-label="我的提问">
                      {activeQuestion}
                    </div>
                    <div className="ca-reply">
                      <ReplyByline />
                      <div className="ca-answer-bubble">
                        {streamingAnswer && <AssistantAnswer text={streamingAnswer} />}
                        {(!chat.interaction || !!pending) &&
                          ((pending && !streamingAnswer) || (!pending && chat.awaitingReply)) && (
                            <span className="ca-thinking" role="status">
                              <LoaderCircle size={15} />
                              {chat.retrying
                                ? '连接未建立，正在重试 ' + chat.retrying + '/2…'
                                : chat.steps.at(-1)?.detail.endsWith('…')
                                  ? chat.steps.at(-1)?.detail
                                  : '思考中'}
                            </span>
                          )}
                        {!pending && !chat.interaction && chat.paused && (
                          <div
                            className="ca-turn-status"
                            role={chat.turnIssue ? 'alert' : 'status'}
                          >
                            {chat.turnIssue?.detail || '已停止接收'}
                            {collect && (
                              <button
                                type="button"
                                className="inline-link"
                                disabled={a.busy || status !== 'ready'}
                                onClick={() => void a.run(collect)}
                              >
                                继续接收
                              </button>
                            )}
                            {chat.syncNext && (
                              <button
                                type="button"
                                className="inline-link"
                                disabled={a.busy || status !== 'ready'}
                                onClick={() => void a.run(chat.syncNext!)}
                              >
                                同步会话
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                      <WorkPlan
                        plan={chat.latestPlan}
                        phase={
                          chat.interaction && !pending
                            ? '等待确认'
                            : chat.paused
                              ? '已暂停'
                              : '办理中'
                        }
                      />
                      <AgentSteps steps={chat.steps} />
                      {chat.interaction && (
                        <TurnChoice
                          key={chat.interaction.id}
                          choice={chat.interaction}
                          pictures={
                            chat.handle
                              ? { session: chat.handle, choice: chat.interaction.id, caseId }
                              : undefined
                          }
                          receiver={service.label}
                          manage={() => setPermissionPanel(true)}
                          busy={a.busy || status !== 'ready'}
                          submitting={!!pending}
                          respond={(choice) => void a.run(() => chat.respond(choice))}
                        />
                      )}
                    </div>
                  </div>
                )}
                {!pending &&
                  !uncertain &&
                  !reasking &&
                  !question &&
                  !!turns.at(-1)?.suggestions?.length && (
                    <div
                      className="ca-choice-options ca-suggestions"
                      role="group"
                      aria-label="建议追问"
                    >
                      <span className="ca-suggestions-label">建议追问</span>
                      {turns.at(-1)?.suggestions?.map((text) => (
                        <button
                          key={text}
                          type="button"
                          disabled={editing || chat.opening}
                          title="填入输入框，可编辑后发送"
                          onClick={() => fillComposer(text)}
                        >
                          {text}
                        </button>
                      ))}
                    </div>
                  )}
              </div>
            )}
          </div>
          <footer className="ca-dock">
            {nav.away && !nav.outline && (
              <button
                className="ca-goto-last"
                type="button"
                aria-label="回到最新"
                title="回到最新"
                onClick={nav.latest}
              >
                <ArrowDown size={16} />
              </button>
            )}
            <SessionDock
              key={chat.handle ?? 'new'}
              control={controls}
              restore={!question.trim() ? fillComposer : undefined}
              resume={
                !pending && chat.paused && collect && !chat.interaction
                  ? () => void a.run(collect)
                  : undefined
              }
            />
            {chat.otherDraft && !pending && !uncertain && !reasking && (
              <div className="ca-reask" role="group" aria-label="保留的草稿">
                <span title={chat.otherDraft.text}>
                  {chat.otherDraft.original ? '上次问题' : '另一份草稿'} · {chat.otherDraft.text}
                </span>
                <button type="button" onClick={chat.swapDraft} disabled={editing}>
                  {chat.otherDraft.original ? '取回问题' : '切回草稿'}
                </button>
                <button type="button" onClick={chat.discardOtherDraft} aria-label="移除保留的草稿">
                  移除
                </button>
              </div>
            )}
            {reasking && !pending && !uncertain && (
              <div className="ca-reask">
                <span>
                  重新提问 · 第 {reasking.index + 1} 轮
                  {turns[reasking.index]?.refs.length ? ' · 请重新选择引用' : ''}
                </span>
                <button type="button" onClick={restoreComposer} disabled={editing}>
                  取消并返回草稿
                </button>
              </div>
            )}
            {hint && (
              <button
                type="button"
                className="ca-capability-hint"
                title={hint.name}
                onClick={() => setGuide(hint.name)}
              >
                <span>功能入口 · {hint.path}</span>
                <ArrowUpRight size={14} />
              </button>
            )}
            {(a.error || chat.connectionError) && (
              <div role="alert" className="ca-error">
                {a.error || chat.connectionError}
                {chat.syncNext && !pending && (
                  <button
                    type="button"
                    disabled={a.busy || status !== 'ready'}
                    onClick={() => void a.run(chat.syncNext!)}
                  >
                    同步本案对话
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
                      ? '请完成账号授权'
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
            {(archive.busy || archive.notice || chat.opening) && (
              <div className="ca-archive-notice" role="status">
                {archive.busy
                  ? '正在归档材料…'
                  : chat.opening
                    ? '正在打开历史对话…'
                    : archive.notice}
                {archive.notice && (
                  <button type="button" aria-label="收起归档提示" onClick={archive.clear}>
                    <X size={14} />
                  </button>
                )}
              </div>
            )}
            {(!chat.interaction || !!pending) && (
              <ChatComposer
                mode={mode}
                changeMode={changeMode}
                key={composerVersion}
                inputRef={composerInput}
                editId={editId}
                onEdit={(id) => selectWordMode('edit', id)}
                reviewId={reviewId}
                onReview={(id) => selectWordMode('review', id)}
                modelPicker={
                  <ComposerModelPicker
                    label={service.label}
                    activeModel={chat.activeModel}
                    provider={service.id}
                    options={serviceOptions || []}
                    modelChoices={modelChoices}
                    chooseModel={async (provider, id, connection) => {
                      await a.run(() => selectRoute(provider, id, connection));
                    }}
                    state={statusText[status]}
                    ready={status === 'ready'}
                    disabled={
                      a.busy || editing || !!pending || uncertain || chat.opening || !!reasking
                    }
                    select={(id) => void a.run(() => selectRoute(id))}
                    manage={onManageService || (() => void a.run(open))}
                    more={onServices}
                    guide={() => setGuide('')}
                    usage={
                      openUsage && status === 'ready' ? () => void a.run(openUsage) : undefined
                    }
                    disconnect={
                      website && ['ready', 'login', 'loading'].includes(status)
                        ? () =>
                            void a.run(async () => {
                              await chat.disconnect();
                              clearEditor();
                            })
                        : undefined
                    }
                  />
                }
                budget={contextBudget}
                onNote={work ? (version) => setNotePanel({ version }) : undefined}
                windowTokens={chat.windowTokens}
                experts={experts}
                researchProvider={researchProvider}
                researchConnected={researchProvider === connectedResearch}
                onResearchProvider={setResearchProvider}
                connectResearch={(id) =>
                  void a.run(async () => {
                    const access = await modelChat.status(id);
                    if (access.status === 'ready') setConnectedResearch(id);
                    else await modelChat.connect(id);
                  })
                }
                visible={visible}
                pick={archive.pick}
                locked={archive.busy || chat.opening || resetting}
                onVoiceActivity={setVoiceActive}
                caseId={caseId}
                cases={navigation?.cases}
                onEnterCase={navigation ? (id, text) => enterCase(id, text) : undefined}
                browseMaterials={!!navigation?.browse}
                materials={files}
                add={addReference}
                options={options}
                provider={service.id}
                originals={capabilities?.originalExtensions ?? []}
                service={service.label}
                caseAgent={caseAgent}
                workspaceRead={workspaceRead}
                onMode={() => setPermissionPanel(true)}
                onSettings={() => setSettingsOpen(true)}
                panels={canUsePanels ? localPanels.composer : undefined}
                pages={{
                  panels: canUsePanels ? localPanels.manage : undefined,
                  skills: () => setSkillPanel(true),
                  tools: () => setGuide({ tools: true }),
                  help: () => setGuide(''),
                  settings:
                    status === 'ready' && !reasking ? () => setSettingsOpen(true) : undefined,
                  permissions: () => setPermissionPanel(true),
                  evidence: work ? () => setLedger(true) : undefined,
                  notes: work ? () => setNotePanel(true) : undefined,
                  tasks: boardVisible ? () => setBoard(true) : undefined,
                  files:
                    chat.handle && supports(manifest, 'session-files')
                      ? () => setFiles(true)
                      : undefined,
                }}
                openCompaction={() => {
                  if (chat.handle) setCompactSession(chat.handle);
                }}
                selectSkill={selectSkill}
                commandScope={chat.handle}
                refs={refs}
                setRefs={setRefs}
                question={question}
                setQuestion={setQuestion}
                followup={!!turns.length}
                pending={!!pending || chat.awaitingReply}
                stopping={stopping}
                buffering={controls.updating}
                askAside={
                  boardVisible &&
                  chat.requestId &&
                  pending &&
                  !chat.interaction &&
                  !reasking &&
                  capabilities?.history === 'messages' &&
                  capabilities.backgroundTasks
                    ? () => setAside({ request: chat.requestId!, question })
                    : undefined
                }
                enqueue={
                  chat.requestId && chat.handle && !chat.interaction && !reasking
                    ? async (mode, text) => {
                        if (await controls.add(mode, text))
                          setQuestion((value) => (value === text ? '' : value));
                      }
                    : undefined
                }
                canSend={
                  status === 'ready' &&
                  !uncertain &&
                  !a.busy &&
                  !editing &&
                  !chat.opening &&
                  !!question.trim()
                }
                send={() => {
                  if (compactCommand.test(question)) {
                    if (chat.handle) {
                      setQuestion(question.replace(compactCommand, ''));
                      setCompactSession(chat.handle);
                    } else setError('建立会话后才可以压缩早期问答。');
                    return;
                  }
                  if (goalText !== undefined) {
                    void a.run(sendGoal);
                    return;
                  }
                  if (!planOnly && !workspaceRead && asksForCaseRegister(question)) {
                    if (mode === 'auto' && !work) void a.run(() => send(undefined, true));
                    else setConfirmRegister(true);
                  } else void a.run(send);
                }}
                stop={chat.stop}
                caseTitle={work?.item.title}
              />
            )}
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
                        if (work) {
                          const keys = i === 2 ? ['summary', 'tasks', 'events'] : ['summary'];
                          const combined = [...refs];
                          for (const part of options)
                            if (
                              keys.includes(part.key) &&
                              !combined.some((r) => r.key === part.key) &&
                              combined.length < 8
                            )
                              combined.push(part);
                          setRefs(combined);
                        }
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
        </div>
        {word && <DocumentSplit />}
        {word && (
          <WordWorkspace
            key={JSON.stringify(word.source)}
            file={word}
            save={work?.save}
            onClose={() => setWord(null)}
          />
        )}
        {inspector && work && (
          <>
            {!wideScreen && (
              <button
                type="button"
                className="ca-inspector-scrim"
                aria-label="返回对话"
                onClick={() => toggleInspector(false)}
              />
            )}
            <CaseInspector
              provider={service.id}
              openWord={openMaterial}
              onFileChanged={(id, name) => {
                const original = files.find((file) => file.id === id)?.name;
                const extension = (value: string) => /\.[^.]+$/.exec(value)?.[0].toLowerCase();
                if (
                  name &&
                  original &&
                  extension(original) === extension(name) &&
                  canCiteMaterial(name, capabilities?.originalExtensions ?? [])
                ) {
                  const update = (r: ContextPart) =>
                    r.key === 'file:' + id
                      ? {
                          ...r,
                          label: name,
                          local: r.local ? { ...r.local, name } : undefined,
                          file: r.file ? { ...r.file, name } : undefined,
                        }
                      : r;
                  setRefs((current) => current.map(update));
                  return;
                }
                setRefs((current) => current.filter((r) => r.key !== 'file:' + id));
                if (editId === id) setEditId(undefined);
                if (reviewId === id) setReviewId(undefined);
              }}
              startWithFiles={embedded}
              openSession={embedded ? undefined : navigation?.openSession}
              sessionId={chat.handle}
              openCase={navigation?.openCase}
              overlay={!wideScreen}
              work={work}
              options={options}
              files={files}
              refs={refs}
              originals={capabilities?.originalExtensions ?? []}
              busy={a.busy || editing}
              add={addReference}
              close={() => {
                toggleInspector(false);
                inspectorToggle.current?.focus();
              }}
            />
          </>
        )}
      </div>
      {guide !== undefined && (
        <AssistantGuide
          scope={{
            caseId,
            caseRead: caseAgent,
            register: workspaceRead,
            wechat: canMessage ? wechatIntent(question) : undefined,
            draft:
              status === 'ready'
                ? {
                    provider: service.id,
                    connection: service.profile,
                    model: chat.activeModel ?? '',
                    session: chat.handle,
                    question,
                    planOnly,
                  }
                : undefined,
          }}
          initialQuery={typeof guide === 'string' ? guide : ''}
          initialTools={typeof guide !== 'string'}
          permissions={() => {
            setGuide(undefined);
            setPermissionPanel(true);
          }}
          settings={
            status === 'ready' && !pending && !reasking && !chat.interaction
              ? () => {
                  setGuide(undefined);
                  setSettingsOpen(true);
                }
              : undefined
          }
          close={() => setGuide(undefined)}
        />
      )}
      {confirmRegister && (
        <Dialog
          title="查阅在办案件台账"
          submitLabel="查阅并发送"
          onClose={() => setConfirmRegister(false)}
          onSubmit={async () => {
            await a.run(() => send(undefined, true));
          }}
        >
          <p>本轮可向当前模型提供进行中案件的名称、节点、工作记录摘录和待办日期。</p>
        </Dialog>
      )}
    </section>
  );
}
