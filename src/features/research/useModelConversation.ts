import { useEffect, useRef, useState } from 'react';
import {
  modelChat,
  modelHistory,
  type Connection,
  type ModelStatus,
} from '../../services/modelChat';
import { errorMessage, isOperationError } from '../../services/errors';
import {
  recentChat,
  forgetChat,
  rememberChat,
  messageForAssistant,
  type AssistantTurn,
  type PendingReply,
  type ContextPart,
} from './caseAssistant';
export function useModelConversation({
  caseId,
  initialQuestion = '',
  sessionId,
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
  initialQuestion?: string;
  sessionId?: string;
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
  const website = service.login === 'website';
  const [partial, setPartial] = useState('');
  const [stopping, setStopping] = useState(false);
  const [connectionError, setConnectionError] = useState('');
  const [archivingDocument, setArchivingDocument] = useState('');
  const active = useRef<{ id: string; ready: boolean; stopped: boolean } | null>(null);
  const [status, setStatus] = useState<ModelStatus>('closed'),
    [question, setQuestion] = useState(initialQuestion),
    [handle, setHandle] = useState<string | null>(() => recentChat(scope)?.handle ?? null);
  const [turns, setTurns] = useState<AssistantTurn[]>(() => recentChat(scope)?.turns ?? []),
    [pending, setPending] = useState(''),
    [uncertain, setUncertain] = useState(() => !!recentChat(scope)?.pending);
  const [toCollect, setToCollect] = useState<PendingReply | undefined>(
    () => recentChat(scope)?.pending,
  );
  const [opening, setOpening] = useState(!!sessionId);
  useEffect(() => {
    if (!sessionId) return;
    let live = true;
    setOpening(true);
    void modelHistory
      .open(sessionId)
      .then((values) => {
        if (!live) return;
        if (!values.length) throw Error('这段对话在本机没有记录。');
        setHandle(sessionId);
        setTurns(values);
        setToCollect(undefined);
        setUncertain(false);
        rememberChat(scope, sessionId, values);
      })
      .catch((reason) => {
        if (live) {
          setTurns([]);
          setHandle(null);
          setUncertain(true);
          setError(errorMessage(reason));
        }
      })
      .finally(() => {
        if (live) setOpening(false);
      });
    return () => {
      live = false;
    };
  }, [sessionId, scope, setError]);
  useEffect(() => {
    let live = true;
    let checking = false;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      if (!live || checking) return;
      checking = true;
      clearTimeout(timer);
      try {
        const a = await modelChat.status(service.id);
        const s = a.status === 'ready' && a.connection !== service.profile ? 'configure' : a.status;
        if (live) {
          setStatus(s);
          if (s === 'ready') setConnectionError('');
        }
      } catch {
        if (live) setStatus('loading');
      }
      checking = false;
      if (live && website) timer = setTimeout(poll, 2000);
    }
    void poll();
    if (website) window.addEventListener('focus', poll);
    return () => {
      live = false;
      clearTimeout(timer);
      if (website) window.removeEventListener('focus', poll);
    };
  }, [service.id, service.profile, website]);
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
    forgetChat(scope);
    setTurns([]);
    setHandle(null);
    setUncertain(false);
    setToCollect(undefined);
    setPending('');
    setQuestion('');
    setPartial('');
  }
  async function reset() {
    await modelChat.reset(caseId, service.id, service.profile);
    clear();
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
  async function runTurn(original?: PendingReply) {
    const text = original?.text ?? question.trim();
    if (!text || opening || status !== 'ready' || (!original && uncertain) || active.current)
      return;
    const labels = original?.labels ?? refs.map((p) => p.label);
    const payload = original ? text : messageForAssistant(text, refs);
    if (!original && website && new TextEncoder().encode(payload).length > 32768)
      throw Error('本次提问和引用文字较长，请删减或分两次发送。');
    beforeSend();
    if (!original) setQuestion('');
    setPending(text);
    setPartial('');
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
    onBusy?.(true);
    const receipt = original ?? { requestId: rref.id, text, labels };
    function keepReceipt() {
      setToCollect(receipt);
      rememberChat(scope, handle, turns, receipt);
    }
    try {
      const r = await modelChat.send(
        {
          caseId,
          provider: service.id,
          connection: service.profile,
          conversationId: handle,
          requestId: rref.id,
          ...(original ? { collectRequestId: original.requestId } : {}),
          input: {
            question: payload,
            files: original ? [] : refs.flatMap((p) => (p.file ? [p.file] : [])),
          },
          display: { question: text, refs: labels },
          history: [],
        },
        (event) => {
          if (event.type === 'ready') {
            rref.ready = true;
            if (rref.stopped) void modelChat.stop(rref.id).catch(() => {});
          } else {
            received += event.text;
            setPartial(received);
          }
        },
      );
      if (r.state === 'stopped') {
        if ((r.answer || received).trim())
          replace([...turns, turn(r.answer || received, 'stopped')]);
        if (website && rref.ready) keepReceipt();
        setUncertain(website);
        setError('已停止接收。服务方可能仍在处理上一条消息。');
        return;
      }
      if (!r.conversationId || !r.answer.trim()) throw Error('未取得完整答复，请检查模型连接。');
      const completed = {
        ...turn(r.answer, r.state),
        documents: r.documents ?? [],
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
      setQuestion('');
      afterSend();
      if (r.historySaved === false)
        setError('已收到答复，但本机历史未能保存。可以先复制这条答复，再检查磁盘空间。');
      else {
        window.dispatchEvent(new Event('anjian:chat-history-changed'));
        if (archiveDocument && completed.documents.length) {
          const ordinal = turns.filter(
            (t) => t.state !== 'stopped' && t.state !== 'interrupted',
          ).length;
          let failure = '';
          const fileIds: Record<string, string> = {};
          for (const name of completed.documents) {
            setArchivingDocument(name);
            try {
              fileIds[name] = await archiveDocument(r.conversationId, ordinal, name);
            } catch (error) {
              failure = errorMessage(error);
            }
          }
          const archived = [...turns, { ...completed, fileIds }];
          rememberChat(scope, r.conversationId, archived);
          setTurns(archived);
          if (failure) setError(failure);
        }
      }
    } catch (e) {
      const definitelyUnsent =
        !rref.ready ||
        (isOperationError(e) &&
          [
            'main_chat_upload',
            'main_chat_file_names',
            'resource_not_found',
            'research_attachment_empty',
            'research_attachment_changed',
            'research_attachment_invalid',
            'research_attachment_large',
            'research_attachment_format',
            'main_chat_dirty',
            'main_chat_changed',
            'main_chat_login',
            'research_arguments_invalid',
          ].includes(e.code));
      if (!original && (definitelyUnsent || !website)) {
        setQuestion(text);
        restore(refs);
      }
      if (received.trim()) replace([...turns, turn(received, 'interrupted')]);
      if (isOperationError(e) && e.code === 'main_chat_login') setStatus('login');
      const missing = isOperationError(e) && e.code === 'model_reply_unavailable';
      if (missing) {
        setToCollect(undefined);
        rememberChat(scope, handle, turns);
      } else if (website && rref.ready && !definitelyUnsent) {
        keepReceipt();
      }
      setUncertain(
        (website && !definitelyUnsent && (rref.ready || !!original)) ||
          (isOperationError(e) &&
            ['model_thread_changed', 'research_endpoint_expired'].includes(e.code)),
      );
      throw e;
    } finally {
      setPending('');
      setArchivingDocument('');
      active.current = null;
      setStopping(false);
      onBusy?.(false);
    }
  }
  function stop() {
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
    archivingDocument,
    status,
    opening,
    handle,
    connectionError,
    question,
    setQuestion,
    turns,
    pending,
    partial,
    stopping,
    uncertain,
    send: () => runTurn(),
    collect: toCollect ? () => runTurn(toCollect) : undefined,
    stop,
    reset,
    connect,
    disconnect,
    replace,
  };
}
