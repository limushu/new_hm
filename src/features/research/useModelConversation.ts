import { useEffect, useEffectEvent, useRef, useState, useLayoutEffect } from 'react';
import {
  modelChat,
  modelHistory,
  type Connection,
  type Decision,
  type AgentStep,
  type InboxMessage,
  type ModelStatus,
} from '../../services/modelChat';
import { errorMessage, isOperationError } from '../../services/errors';
import { modelActions } from '../../services/modelPresentation';
import { wechatIntent } from './chatToolIntent';
import { archiveChatDocument } from './chatDocuments';
import {
  recentChat,
  planning,
  planGoal,
  storedTurn,
  forgetChat,
  rememberChat,
  messageForAssistant,
  type AssistantTurn,
  type PendingReply,
  type ContextPart,
} from './caseAssistant';
export function useModelConversation({
  caseId,
  caseAgent = false,
  planningMode = false,
  autoLocal = false,
  workspaceRead = false,
  canMessage = false,
  reviewTarget,
  editTarget,
  researchProvider,
  wordMaterials = [],
  initialQuestion = '',
  sessionId,
  fresh = false,
  service,
  refs,
  onBusy,
  setError,
  beforeSend,
  restore,
  afterSend,
  archiveDocument,
}: {
  caseId: string;
  caseAgent?: boolean;
  planningMode?: boolean;
  autoLocal?: boolean;
  workspaceRead?: boolean;
  canMessage?: boolean;
  reviewTarget?: string;
  researchProvider?: string;
  editTarget?: string;
  wordMaterials?: { id: string; name: string }[];
  initialQuestion?: string;
  sessionId?: string;
  fresh?: boolean;
  service: Connection;
  refs: ContextPart[];
  onBusy?: (busy: boolean) => void;
  setError: (error: string) => void;
  beforeSend: () => void;
  restore: (parts: ContextPart[]) => void;
  afterSend: () => void;
  archiveDocument?: (session: string, turn: number, name: string) => Promise<string>;
}) {
  const scope = JSON.stringify([caseId, service.id, service.profile]);
  const initialChat = fresh || sessionId ? undefined : recentChat(scope);
  const website = service.login === 'website';
  const [partial, setPartial] = useState('');
  const [steps, setSteps] = useState<AgentStep[]>([]);
  const [running, setRunning] = useState<string>();
  const [stopping, setStopping] = useState(false);
  const [retrying, setRetrying] = useState(0);
  const [otherDraft, setOtherDraft] = useState<{
    text: string;
    parts: ContextPart[];
    original: boolean;
  }>();
  const [connectionError, setConnectionError] = useState('');
  const active = useRef<{ id: string; ready: boolean; stopped: boolean } | null>(null);
  const [activeModel, setActiveModel] = useState<string>();
  const [windowTokens, setWindowTokens] = useState<number | null>(null);
  const [status, setStatus] = useState<ModelStatus>('closed'),
    [question, setQuestion] = useState(initialQuestion),
    [handle, setHandle] = useState<string | null>(() => initialChat?.handle ?? null);
  const editorText = useRef(question);
  useLayoutEffect(() => {
    editorText.current = question;
  }, [question]);
  useEffect(() => {
    setOtherDraft(undefined);
  }, [scope, sessionId]);
  const [turns, setTurns] = useState<AssistantTurn[]>(() => initialChat?.turns ?? []),
    [pending, setPending] = useState(''),
    [uncertain, setUncertain] = useState(() => !!initialChat?.pending);
  const [toCollect, setToCollect] = useState<PendingReply | undefined>(() => initialChat?.pending);
  const [opening, setOpening] = useState(!!sessionId);
  const [paused, setPaused] = useState(false);
  const [turnIssue, setTurnIssue] = useState<{ question: string; detail: string }>();
  const attempts = useRef(0);
  const [reconcile, setReconcile] = useState(false);
  const archiveRef = useRef(archiveDocument);
  useEffect(() => {
    archiveRef.current = archiveDocument;
  }, [archiveDocument]);
  useEffect(() => {
    let live = true;
    const current = sessionId ?? (fresh ? null : recentChat(scope)?.handle) ?? null;
    setOpening(true);
    void (async () => {
      let id = current;
      if (!fresh && !id && !recentChat(scope)) {
        id =
          (await modelHistory.list()).find(
            (s) =>
              !s.archived &&
              s.caseId === caseId &&
              s.provider === service.id &&
              s.connection === service.profile,
          )?.id ?? null;
      }
      if (!id || !live) return;
      const job = await modelChat.pending(caseId, service.id, service.profile, id);
      const values = await modelHistory.open(id);
      if (!live) return;
      if (!values.length && !job) {
        const controls = await modelChat.control(caseId, id, { action: 'list' });
        if (!live) return;
        if (!controls?.messages?.length && !controls?.goal) throw Error('这段对话在本机没有记录。');
      }
      setHandle(id);
      setTurns(values);
      setSteps([]);
      setToCollect(job ?? undefined);
      setUncertain(!!job);
      rememberChat(scope, id, values, job ?? undefined);
      const archive = archiveRef.current;
      if (archive) {
        values.forEach((turn, index) => {
          if (!turn.verifiedOutputs) return;
          for (const name of turn.documents ?? []) {
            if (!turn.fileIds?.[name] && !turn.fileErrors?.[name])
              void archiveChatDocument(archive, id!, index, name, true);
          }
        });
      }
    })()
      .catch((reason) => {
        if (live) {
          setTurns([]);
          setHandle(null);
          setUncertain(!!sessionId);
          setError(errorMessage(reason));
        }
      })
      .finally(() => {
        if (live) setOpening(false);
      });
    return () => {
      live = false;
    };
  }, [sessionId, fresh, scope, setError, website, caseId, service.id, service.profile]);
  useEffect(() => {
    let live = true;
    let checking = false;
    let checkedCatalog = false;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      if (!live || checking) return;
      checking = true;
      clearTimeout(timer);
      try {
        const scope = sessionId
          ? { caseId, connection: service.profile, session: sessionId }
          : undefined;
        let a = await modelChat.status(service.id, scope);
        const refreshWindow = modelActions(service.id).refreshWindow;
        if (
          a.status === 'ready' &&
          a.connection === service.profile &&
          !a.windowTokens &&
          refreshWindow &&
          !checkedCatalog
        ) {
          checkedCatalog = true;
          if (live) {
            setStatus('ready');
            setConnectionError('');
          }
          try {
            if (live && (await refreshWindow())) {
              a = await modelChat.status(service.id, scope);
            }
          } catch {
            /* Upgrade old catalogs without blocking an existing conversation. */
          }
        }
        const s = a.status === 'ready' && a.connection !== service.profile ? 'configure' : a.status;
        if (live) {
          setStatus(s);
          setActiveModel(s === 'ready' ? (a.model ?? undefined) : undefined);
          setWindowTokens(s === 'ready' ? (a.windowTokens ?? null) : null);
          if (s === 'ready') setConnectionError('');
        }
      } catch (error) {
        if (live) {
          setStatus('loading');
          if (isOperationError(error) && error.code === 'model_profile_unavailable')
            setConnectionError(errorMessage(error));
        }
      }
      checking = false;
      if (live && website) timer = setTimeout(poll, 2000);
    }
    void poll();
    window.addEventListener('focus', poll);
    return () => {
      live = false;
      clearTimeout(timer);
      window.removeEventListener('focus', poll);
    };
  }, [service.id, service.profile, website, caseId, sessionId]);
  useEffect(
    () => () => {
      const r = active.current;
      if (r) {
        r.stopped = true;
        if (r.ready) void modelChat.stop(r.id).catch(() => {});
      }
    },
    [],
  );
  function replace(turns: AssistantTurn[]) {
    setTurns(turns);
    if (handle || toCollect) rememberChat(scope, handle, turns, toCollect);
  }
  function clear() {
    attempts.current = 0;
    setOtherDraft(undefined);
    setPaused(false);
    setTurnIssue(undefined);
    forgetChat(scope);
    setTurns([]);
    setHandle(null);
    setUncertain(false);
    setToCollect(undefined);
    setReconcile(false);
    setPending('');
    setQuestion('');
    setPartial('');
  }
  async function reset() {
    await modelChat.reset(caseId, service.id, service.profile);
    clear();
    rememberChat(scope, null, []);
  }
  async function connect() {
    setConnectionError('');
    try {
      await modelChat.connect(service.id);
    } catch (error) {
      setConnectionError(errorMessage(error));
    }
  }
  async function disconnect() {
    await modelChat.disconnect(service.id);
    forgetChat();
    clear();
    setConnectionError('');
    setStatus('closed');
  }
  async function runTurn(
    original?: PendingReply,
    decision?: Decision,
    suggestion?: string,
    allowRegister = workspaceRead,
    queued?: InboxMessage,
    pinGoal = false,
  ) {
    const text = original?.text ?? suggestion ?? question.trim();
    if (!text || opening || status !== 'ready' || (!original && uncertain) || active.current)
      return;
    const planOnly = !original && !queued && (planningMode || planning(text));
    const parts = queued ? [] : refs;
    if (planOnly && !planGoal(text).trim()) throw Error('请写下想让助手规划的目标。');
    if (planOnly && (refs.length || researchProvider))
      throw Error('仅拟计划使用当前对话，请先移除引用或关闭专项研究。');
    let annotate = queued ? undefined : reviewTarget;
    let edit = queued ? undefined : editTarget;
    if (
      !original &&
      !planOnly &&
      !queued &&
      caseId !== '00000000-0000-0000-0000-000000000000' &&
      !edit &&
      !annotate
    ) {
      const commenting =
        /(?:添加|加上|插入|挂上?|写入|打上|标上|逐段加|加)(?:[一二三四五六七八九十\d]*条)?(?:Word\s*)?批注|(?:在|给).{0,18}(?:原件|原文档|原文|文档).{0,8}批注|以.{0,5}批注形式.{0,8}(?:落盘|写入)/i.test(
          text,
        );
      const replacing =
        /(?:直接|就地|本地)修改(?:这份|该|本份)?(?:原件|原文档|文档|原文)|(?:修改|改写)原件|(?:把|将).{1,100}(?:替换为|改为|改成)/s.test(
          text,
        );
      if (
        (commenting || replacing) &&
        !/(?:不要|不必|无需|不需要).{0,6}(?:批注|修改|改写)|(?:是否|能否|如何|怎么).{0,12}(?:批注|修改)/.test(
          text,
        )
      ) {
        const cited = refs.filter((p) => p.key.startsWith('file:') && /\.docx$/i.test(p.label));
        const target =
          cited.length === 1
            ? cited[0].key.slice(5)
            : !cited.length && caseAgent && wordMaterials.length === 1
              ? wordMaterials[0].id
              : null;
        if (!target) throw Error('请用 @ 选中要写入的一份 Word 原件，再发送这条要求。');
        if (commenting) annotate = target;
        else edit = target;
      }
    }
    if (
      !original &&
      (edit || annotate) &&
      refs.some((p) => p.key.startsWith('file:') && p.key !== 'file:' + (edit ?? annotate))
    )
      throw Error('写回原件时请只引用目标 Word 文件。');
    const skill = original || queued ? undefined : refs.find((r) => r.skill)?.skill;
    if (skill && (edit || annotate || researchProvider))
      throw Error('请先移除技能，或关闭原件操作和专项研究。');
    const localFiles =
      original || edit || annotate || queued
        ? []
        : refs.flatMap((part) => (part.local ? [part.local] : []));
    if (localFiles.length && researchProvider)
      throw Error('本机查阅仅供主办模型使用。请先关闭专项研究，或单独提供研究摘录。');
    const labels = original?.labels ?? parts.map((p) => p.label);
    const payload =
      original || queued
        ? text
        : messageForAssistant(
            text,
            edit || annotate ? refs.filter((p) => p.key !== 'file:' + (edit ?? annotate)) : refs,
          );
    if (!original || decision) attempts.current = 0;
    setTurnIssue(undefined);
    setPaused(false);
    if (!original && !queued) beforeSend();
    if (!original && !queued) {
      editorText.current = '';
      setQuestion('');
    }
    // Text entered while a request is running belongs to the next draft.
    // Never silently attach the previous turn's references to that new text.
    function restoreQuestion() {
      const previous = original ? [] : refs;
      if (editorText.current.length) {
        setOtherDraft({ text, parts: previous, original: true });
      } else {
        setQuestion(text);
        restore(previous);
      }
    }
    setPending(text);
    setPartial('');
    if (!original) setSteps([]);
    setStopping(false);
    const rref = { id: queued?.id ?? crypto.randomUUID(), ready: false, stopped: false };
    let received = '';
    const turn = (answer: string, state: AssistantTurn['state']): AssistantTurn => ({
      question: text,
      answer,
      refs: labels,
      state,
    });
    active.current = rref;
    onBusy?.(true);
    let receipt: PendingReply = original ?? { requestId: rref.id, text, labels };
    let accepted = !!original;
    let liveStream = '';
    async function closeUnresumable() {
      if (!liveStream || accepted) return;
      setToCollect(undefined);
      if (!turns.length && !queued && !pinGoal) {
        const panel = await modelChat
          .control(caseId, liveStream, { action: 'list' })
          .catch(() => null);
        if (!panel?.goal && !panel?.messages.length) {
          setHandle(null);
          forgetChat(scope);
          return;
        }
      }
      rememberChat(scope, liveStream, turns);
    }
    function keepReceipt() {
      setToCollect(receipt);
      rememberChat(scope, receipt.conversationId ?? handle, turns, receipt);
    }
    try {
      const r = await modelChat.send(
        {
          caseId,
          ...(queued ? { queueRevision: queued.revision } : {}),
          ...(pinGoal ? { goal: text } : {}),
          ...(skill ? { skill } : {}),
          ...(localFiles.length ? { localFiles } : {}),
          ...(!original && annotate ? { annotateMaterial: annotate } : {}),
          ...(!original && edit ? { editMaterial: edit } : {}),
          ...(planOnly
            ? { planOnly: true }
            : !original && !queued && autoLocal
              ? { autoLocal: true }
              : {}),
          ...(!queued && !planOnly && caseAgent ? { caseAgent: true } : {}),
          ...(!queued && !planOnly && allowRegister ? { workspaceRead: true } : {}),
          wechat: !queued && !planOnly && canMessage ? wechatIntent(text) : undefined,
          ...(!original && !queued && researchProvider
            ? { researchProvider, researchFirst: true }
            : {}),
          provider: service.id,
          connection: service.profile,
          conversationId: original?.conversationId ?? handle,
          requestId: rref.id,
          ...(original ? { collectRequestId: original.requestId } : {}),
          decision,
          input: {
            question: payload,
            files:
              original || annotate || edit ? [] : parts.flatMap((p) => (p.file ? [p.file] : [])),
          },
          display: { question: text, refs: labels },
          history: [],
        },
        (event) => {
          if (event.type === 'ready') {
            rref.ready = true;
            if (rref.stopped) void modelChat.stop(rref.id).catch(() => {});
          } else if (event.type === 'retrying') {
            setRetrying(event.text);
          } else if (event.type === 'running') {
            liveStream = event.text;
            accepted = false;
            receipt = { ...receipt, conversationId: event.text, interaction: undefined };
            setToCollect(undefined);
            setRunning(receipt.requestId);
            setHandle(event.text);
          } else if (event.type === 'submitted') {
            accepted = true;
            receipt = { ...receipt, conversationId: event.text };
            setHandle(event.text);
            keepReceipt();
          } else if (event.type === 'step') {
            if (event.text.direction || event.text.goal) {
              received = '';
              setPartial('');
            }
            if (event.text.plan) receipt = { ...receipt, plan: event.text.plan };
            setSteps((prior) => [...prior, event.text]);
          } else {
            received += event.text;
            setPartial(received);
          }
        },
      );
      if (r.state === 'stopped') {
        await closeUnresumable();
        if ((r.answer || received).trim()) {
          if (accepted) setPartial(r.answer || received);
          else replace([...turns, turn(r.answer || received, 'stopped')]);
        }
        if (accepted) keepReceipt();
        if (!accepted && (!original || liveStream) && !queued) restoreQuestion();
        setUncertain(accepted);
        setPaused(true);
        return;
      }
      if (r.state === 'waiting' && r.interaction && r.conversationId) {
        setSteps(r.steps ?? []);
        receipt = {
          ...receipt,
          conversationId: r.conversationId,
          interaction: r.interaction,
          plan: r.steps?.filter((s) => s.plan).at(-1)?.plan ?? receipt.plan,
        };
        setHandle(r.conversationId);
        keepReceipt();
        setUncertain(true);
        setError('');
        window.dispatchEvent(new Event('anjian:chat-history-changed'));
        return;
      }
      if (r.state === 'waiting') throw Error('等待选择的内容未能读取。');
      if (!r.conversationId || !r.answer.trim()) throw Error('未取得完整答复，请检查模型连接。');
      const completed = {
        ...turn(r.answer, r.state),
        requestId: receipt.requestId,
        saved: r.historySaved !== false,
        steps: r.steps,
        documents: r.documents ?? [],
        suggestions: r.suggestions ?? [],
        fileIds: {} as Record<string, string>,
      };
      const next = [...turns, completed];
      rememberChat(scope, r.conversationId, next);
      setTurns(next);
      setPending('');
      setPartial('');
      setHandle(r.conversationId);
      setToCollect(undefined);
      setUncertain(false);
      if (!queued) afterSend();
      if (r.historySaved === false)
        setError('已收到答复，但本机历史未能保存。可以先复制这条答复，再检查磁盘空间。');
      else {
        window.dispatchEvent(new Event('anjian:chat-history-changed'));
        if (archiveDocument && completed.documents.length) {
          const ordinal = turns.filter(storedTurn).length;
          for (const name of completed.documents) {
            void archiveChatDocument(archiveDocument, r.conversationId, ordinal, name);
          }
        }
      }
    } catch (e) {
      const dailyLimit = isOperationError(e) && e.code === 'model_quota_exhausted';
      const missing =
        dailyLimit ||
        (isOperationError(e) &&
          [
            'model_reply_unavailable',
            'model_delivery_absent',
            'model_turn_ended',
            'model_action_required',
            'agent_lease_changed',
            'agent_settings_changed',
            'agent_round_changed',
          ].includes(e.code));
      if (
        handle &&
        isOperationError(e) &&
        ['model_conversation_changed', 'model_turn_pending'].includes(e.code)
      )
        setReconcile(true);
      await closeUnresumable();
      const noReceipt = !accepted || (isOperationError(e) && e.code === 'model_delivery_absent');
      if (
        !queued &&
        (((!original || liveStream) && (noReceipt || missing)) || (dailyLimit && !question.trim()))
      )
        restoreQuestion();
      if (!accepted && isOperationError(e) && e.code === 'agent_secret_input') {
        setError(errorMessage(e));
        return;
      }
      const hasPartialTurn = !!received.trim() && (!accepted || missing);
      if (hasPartialTurn) replace([...turns, turn(received, 'interrupted')]);
      if (isOperationError(e) && e.code === 'model_login_required') setStatus('login');
      if (missing) {
        setToCollect(undefined);
        if (original) window.dispatchEvent(new Event('anjian:chat-history-changed'));
        if (!turns.length) {
          setHandle(null);
          forgetChat(scope);
        } else rememberChat(scope, handle, turns);
      } else if (accepted) {
        if (original && receipt.conversationId) {
          const saved = await modelChat
            .pending(caseId, service.id, service.profile, receipt.conversationId)
            .catch(() => null);
          if (saved?.requestId === original.requestId) {
            receipt = saved;
            // A choice may have been committed before the connection broke.
            if (saved.interaction?.id !== original.interaction?.id)
              window.dispatchEvent(new Event('anjian:chat-history-changed'));
          }
        }
        keepReceipt();
      }
      setUncertain(accepted && !missing);
      if (rref.stopped && accepted && !missing) {
        setPaused(true);
        return;
      }
      if (
        accepted &&
        !missing &&
        !rref.stopped &&
        isOperationError(e) &&
        e.code === 'model_reply_pending' &&
        attempts.current < 4
      ) {
        return;
      }
      if (receipt.interaction && !missing) throw e;
      setPaused(true);
      if (!hasPartialTurn) setTurnIssue({ question: text, detail: errorMessage(e) });
    } finally {
      setPending('');
      active.current = null;
      setRetrying(0);
      setRunning(undefined);
      setStopping(false);
      onBusy?.(false);
    }
  }
  const awaitingReply = !!toCollect && !toCollect.interaction && !paused && !turnIssue;
  const receiveOriginal = useEffectEvent(async () => {
    if (!toCollect || paused || active.current || toCollect.interaction) return;
    attempts.current++;
    try {
      await runTurn(toCollect);
    } catch (e) {
      setPaused(true);
      setTurnIssue({ question: toCollect.text, detail: errorMessage(e) });
    }
  });
  useEffect(() => {
    if (!awaitingReply || !uncertain || pending || opening || status !== 'ready') return;
    const timer = window.setTimeout(
      () => void receiveOriginal(),
      Math.min(8000, 1000 * 2 ** attempts.current),
    );
    return () => window.clearTimeout(timer);
  }, [awaitingReply, uncertain, pending, opening, status, toCollect?.requestId]);
  async function syncNext() {
    if (!handle || active.current) return;
    const job = await modelChat.recoverNext(caseId, service.id, service.profile, handle);
    setReconcile(false);
    if (!job) {
      setUncertain(false);
      setError('此会话已是最新，可以继续提问。');
      return;
    }
    setSteps([]);
    setToCollect(job);
    setUncertain(true);
    rememberChat(scope, handle, turns, job);
    await runTurn(job);
  }
  function stop() {
    setPaused(true);
    const r = active.current;
    if (!r) return;
    setStopping(true);
    r.stopped = true;
    if (r.ready)
      void modelChat.stop(r.id).catch((e) => {
        setError(errorMessage(e));
        setStopping(false);
      });
  }
  return {
    steps,
    latestPlan: steps.filter((s) => s.plan).at(-1)?.plan ?? toCollect?.plan,
    activeModel,
    windowTokens,
    status,
    opening,
    handle,
    connectionError,
    question,
    setQuestion,
    turns,
    pending,
    partial,
    retrying,
    otherDraft,
    discardOtherDraft: () => setOtherDraft(undefined),
    swapDraft: () => {
      if (active.current || !otherDraft || uncertain) return;
      setOtherDraft(
        question || refs.length
          ? { text: question, parts: refs, original: !otherDraft.original }
          : undefined,
      );
      setQuestion(otherDraft.text);
      restore(otherDraft.parts);
    },
    stopping,
    awaitingReply,
    paused,
    turnIssue,
    uncertain,
    send: (suggestion?: string, allowRegister = workspaceRead) =>
      runTurn(undefined, undefined, suggestion, allowRegister),
    requestId: running ?? toCollect?.requestId,
    sendQueued: (row: InboxMessage) => runTurn(undefined, undefined, row.text, false, row),
    startGoal: (text: string, pin: boolean) =>
      runTurn(undefined, undefined, text, workspaceRead, undefined, pin),
    interaction: toCollect?.interaction,
    selectedChoices: toCollect?.choices,
    waitingQuestion: toCollect?.text,
    respond: (decision: Decision) => (toCollect ? runTurn(toCollect, decision) : Promise.resolve()),
    syncNext: reconcile ? syncNext : undefined,
    collect: toCollect
      ? () => {
          attempts.current = 0;
          return runTurn(toCollect);
        }
      : undefined,
    stop,
    reset,
    connect,
    disconnect,
    replace,
  };
}
