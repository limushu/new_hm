import { Channel } from '@tauri-apps/api/core';
import { nativeInvoke } from '../platform/ipc';
import { workspaceChanged } from '../platform/syncActivity';
import type { AskUserQuestionItem } from '../../desktop/dsh/ui/slots';

export type Route = {
  provider: string;
  model: string;
  connection: string;
  windowTokens?: number | null;
};
export type Row = {
  key: string;
  name: string;
  category?: string;
  available?: boolean;
  recommended?: boolean;
};
export type Decision = {
  type: 'ask';
  id: string;
  call?: string;
  kind: 'permission' | 'question' | 'approval' | 'templates' | 'material' | 'provide';
  detail: {
    title?: string;
    session?: string;
    text?: string;
    note?: string;
    confirm?: string;
    toolName?: string;
    reason?: string;
    args?: unknown;
    library?: string;
    existing?: boolean;
    rows?: Row[];
    duplicates?: number;
    incomplete?: boolean;
    skipped?: number;
    questions?: AskUserQuestionItem[];
    sessionId?: string;
  };
};
export type Entry = {
  type: 'entry';
  kind: 'assistant' | 'user' | 'title' | 'plan' | 'error' | 'tool' | 'result' | 'receipt';
  time: number;
  seq?: number;
  text?: string;
  name?: string;
  call?: string;
  failed?: boolean;
  material?: string;
  skill?: string;
  library?: string;
  items?: { content: string; status: string; activeForm?: string }[];
};
export type EventData =
  | Decision
  | Entry
  | {
      type:
        | 'phase'
        | 'command'
        | 'fatal'
        | 'failure'
        | 'accepted'
        | 'settled'
        | 'cancel'
        | 'ready'
        | 'status';
      id?: string;
      text?: string;
      status?: string;
      reason?: string;
    };
export type History = {
  rows: { session: string; title: string; time: number }[];
  skills: { name: string; body: string }[];
};
type Session = { id: string; session: string };
export const harness = {
  async installed() {
    return nativeInvoke<boolean>('model_dsh_installed').catch(() => false);
  },
  history: (caseId: string, route: Route) =>
    nativeInvoke<History>('dsh_history', { caseId, route }),
  load: (caseId: string, route: Route, session: string) =>
    nativeInvoke<{ rows: Entry[] }>('dsh_history', { caseId, route, session }),
  open(
    caseId: string,
    route: Route,
    session: string | undefined,
    receive: (value: EventData) => void,
  ) {
    const onEvent = new Channel<EventData>();
    onEvent.onmessage = (e) => {
      if (e.type === 'entry' && e.material) window.dispatchEvent(new Event(workspaceChanged));
      receive(e);
    };
    return nativeInvoke<Session>('dsh_open', { caseId, route, session, onEvent });
  },
  dispatch(id: string, message: object) {
    return nativeInvoke<void>('dsh_dispatch', { id, message });
  },
  async close(id: string) {
    await harness.dispatch(id, { type: 'close' }).catch(() => undefined);
  },
};
