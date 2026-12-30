import { useEffect, useEffectEvent, useRef, useState, useLayoutEffect } from 'react';
import {
  modelChat,
  modelHistory,
  type Connection,
  type Decision,
  type AgentStep,
  type ModelStatus,
} from '../../services/modelChat';
import { errorMessage, isOperationError } from '../../services/errors';
import { modelActions } from '../../services/modelPresentation';
import { archiveChatDocument, type ArchiveDocument } from './chatDocuments';
import {
  recentChat,
  storedTurn,
  forgetChat,
  rememberChat,
  type AssistantTurn,
  type PendingReply,
  type ContextPart,
} from './caseAssistant';
export function useModelConversation({
  caseId,
  enabled,
  initialQuestion = '',
  sessionId,
  fresh = false,
  service,
  refs,
  setError,
  beforeSend,
  restore,
  archiveDocument,
}: {
  caseId: string;
  enabled: boolean;
  initialQuestion?: string;
  sessionId?: string;
  fresh?: boolean;
  service: Connection;
  refs: ContextPart[];
  setError: (error: string) => void;
  beforeSend: () => void;
  restore: (parts: ContextPart[]) => void;
  archiveDocument?: ArchiveDocument;
}) {
  const scope = JSON.stringify([caseId, service.id, service.profile]);
  const initialChat = !enabled || fresh || sessionId ? undefined : recentChat(scope);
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
    if (!enabled) return;
    let live = true;
    if (fresh && !sessionId) rememberChat(scope, null, []);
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
              void archiveChatDocument(archive, { caseId, id: id!, turn: index, name }, true);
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
  }, [enabled, sessionId, fresh, scope, setError, website, caseId, service.id, service.profile]);
  useEffect(() => {
    if (!enabled) return;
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
  }, [enabled, service.id, service.profile, website, caseId, sessionId]);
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
  async function runTurn(original?: PendingReply, decision?: Decision) {
    const text = original?.text ?? question.trim();
    if (
      !enabled ||
      !text ||
      opening ||
      status !== 'ready' ||
      (!original && uncertain) ||
      active.current
    )
      return;
    const labels = original?.labels ?? refs.map((p) => p.label);
    if (!original || decision) attempts.current = 0;
    setTurnIssue(undefined);
    setPaused(false);
    if (!original) beforeSend();
    if (!original) {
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
    const rref = { id: crypto.randomUUID(), ready: false, stopped: false };
    let received = '';
    const turn = (answer: string, state: AssistantTurn['state']): AssistantTurn => ({
      question: text,
      answer,
      refs: labels,
      state,
    });
    active.current = rref;
    let receipt: PendingReply = original ?? { requestId: rref.id, text, labels };
    let accepted = !!original;
    let liveStream = '';
    async function closeUnresumable() {
      if (!liveStream || accepted) return;
      setToCollect(undefined);
      if (!turns.length) {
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
          provider: service.id,
          connection: service.profile,
          conversationId: original?.conversationId ?? handle,
          requestId: rref.id,
          ...(original ? { collectRequestId: original.requestId } : {}),
          decision,
          input: {
            question: text,
            files: original ? [] : refs.flatMap((p) => (p.file ? [p.file] : [])),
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
        if (!accepted && (!original || liveStream)) restoreQuestion();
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
      if (r.historySaved === false)
        setError('已收到答复，但本机历史未能保存。可以先复制这条答复，再检查磁盘空间。');
      else {
        window.dispatchEvent(new Event('anjian:chat-history-changed'));
        if (archiveDocument && completed.documents.length) {
          const ordinal = turns.filter(storedTurn).length;
          for (const name of completed.documents) {
            void archiveChatDocument(archiveDocument, {
              caseId,
              id: r.conversationId,
              turn: ordinal,
              name,
            });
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
      if (((!original || liveStream) && (noReceipt || missing)) || (dailyLimit && !question.trim()))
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
    if (!enabled || !awaitingReply || !uncertain || pending || opening || status !== 'ready')
      return;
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
    send: () => runTurn(),
    requestId: running ?? toCollect?.requestId,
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
