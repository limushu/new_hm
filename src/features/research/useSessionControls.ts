import { useEffect, useEffectEvent, useRef, useState } from 'react';
import {
  modelChat,
  type ControlCommand,
  type InboxMessage,
  type SessionControls,
} from '../../services/modelChat';
import { errorMessage } from '../../services/errors';

type Options = {
  caseId: string;
  session: string | null;
  request?: string;
  ready: boolean;
  busy: boolean;
  visible: boolean;
  refreshKey: string;
  send: (message: InboxMessage) => Promise<void>;
  error: (value: string) => void;
};
export function useSessionControls({
  caseId,
  session,
  request,
  ready,
  busy,
  visible,
  refreshKey,
  send,
  error,
}: Options) {
  const [snapshot, setSnapshot] = useState<{ session: string; value: SessionControls }>();
  const [updating, setUpdating] = useState(false);
  const [armed, setArmed] = useState<string>();
  const generation = useRef(0);
  const inFlight = useRef(false);
  const lastSent = useRef<string | undefined>(undefined);
  const current = session && snapshot?.session === session ? snapshot.value : undefined;
  const head = current?.messages.find((m) => m.mode === 'queue');
  async function refresh() {
    const version = ++generation.current;
    if (!session) return;
    const value = await modelChat.control(caseId, session, { action: 'list' });
    if (value && Array.isArray(value.messages) && version === generation.current) {
      setSnapshot({ session, value });
      if (!value.messages.some((row) => row.mode === 'queue')) setArmed(undefined);
    }
  }
  const reload = useEffectEvent(async () => {
    try {
      await refresh();
    } catch (e) {
      if (current) error(errorMessage(e));
    }
  });
  useEffect(() => {
    setArmed(undefined);
    setSnapshot(undefined);
    lastSent.current = undefined;
    return () => {
      generation.current++;
    };
  }, [session, caseId]);
  useEffect(() => {
    if (visible && session) void reload();
  }, [session, visible, caseId, refreshKey, request, busy]);

  async function change(command: ControlCommand) {
    if (!session || inFlight.current) return false;
    inFlight.current = true;
    setUpdating(true);
    const version = ++generation.current;
    try {
      const value = await modelChat.control(caseId, session, command);
      if (!value || !Array.isArray(value.messages)) throw Error('无法读取当前任务');
      if (version === generation.current) setSnapshot({ session, value });
      else await refresh();
      if (command.action === 'add' && command.mode === 'queue') setArmed(session);
      if (!value.messages.some((row) => row.mode === 'queue')) setArmed(undefined);
      return true;
    } catch (e) {
      error(errorMessage(e));
      await refresh().catch(() => {});
      return false;
    } finally {
      inFlight.current = false;
      setUpdating(false);
    }
  }
  const pump = useEffectEvent(async () => {
    if (!head || !session || head.held || lastSent.current === head.id || inFlight.current) return;
    lastSent.current = head.id;
    try {
      await send(head);
    } catch (e) {
      setArmed(undefined);
      error(errorMessage(e));
    } finally {
      await refresh().catch((e) => {
        setArmed(undefined);
        error(errorMessage(e));
      });
    }
  });
  const running = !!session && armed === session;
  const eligible =
    !!head &&
    !head.held &&
    ready &&
    !busy &&
    visible &&
    !updating &&
    current?.goal?.phase !== 'paused';
  useEffect(() => {
    if (running && eligible) void pump();
  }, [running, eligible, head?.id, head?.revision]);
  return {
    panel: current,
    updating,
    running,
    eligible,
    change,
    toggleQueue: () => {
      if (running) setArmed(undefined);
      else if (session && eligible) {
        lastSent.current = undefined;
        setArmed(session);
      }
    },
    add: (mode: InboxMessage['mode'], text: string) =>
      request && text.trim()
        ? change({ action: 'add', request, mode, text: text.trim() })
        : Promise.resolve(false),
  };
}
export type ControlState = ReturnType<typeof useSessionControls>;
