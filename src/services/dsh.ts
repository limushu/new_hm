import { Channel } from '@tauri-apps/api/core';
import { nativeInvoke } from '../platform/ipc';
import { assistantArchived, workspaceChanged } from '../platform/syncActivity';
import type { AskUserQuestionItem } from '../../desktop/dsh/ui/slots';

import type { FileRef } from './modelChat';
export type Artifact = { path: string; name: string; size: number; sha256: string };
type OutputScope = { caseId: string; route: Route; session?: string; caseTitle?: string };
type Todo = { content: string; status: string; activeForm?: string };
export type Route = {
  kind?: 'site' | 'direct' | 'research';
  provider: string;
  model: string;
  connection: string;
  windowTokens?: number | null;
  reasoningEffort?: string;
};
export type Row = {
  key: string;
  name: string;
  available?: boolean;
};
export type Decision = {
  type: 'ask';
  id: string;
  call?: string;
  kind: 'question' | 'approval' | 'material' | 'provide' | 'archive';
  detail: {
    title?: string;
    text?: string;
    note?: string;
    toolName?: string;
    reason?: string;
    args?: unknown;
    rows?: Row[];
    questions?: AskUserQuestionItem[];
    sessionId?: string;
  };
};
export type Entry = {
  type: 'entry';
  kind:
    | 'assistant'
    | 'user'
    | 'title'
    | 'plan'
    | 'error'
    | 'tool'
    | 'result'
    | 'receipt'
    | 'artifacts'
    | 'tasks';
  attachments?: { key: string; name: string }[];
  answer?: boolean;
  paths?: string[];
  file?: Artifact;
  historyWarning?: boolean;
  todos?: Todo[];
  time: number;
  seq?: number;
  text?: string;
  name?: string;
  call?: string;
  failed?: boolean;
  material?: string;
  caseId?: string;
  archivedName?: string;
  skill?: string;
  library?: string;
  items?: Todo[];
};
export type Totals = {
  uncachedInputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  reasoningTokens?: number;
  reasoningCalls?: number;
  calls: number;
  childCalls: number;
  retries: number;
  tools: number;
  failures: number;
};
export type Usage = {
  turn: Totals;
  session: Totals;
  context: { projectedTokens?: number; pressureTokens?: number; contextWindow?: number };
  partial: boolean;
};
export type EventData =
  | { type: 'usage'; usage: Usage | null }
  | Decision
  | Entry
  | {
      type:
        | 'phase'
        | 'permission'
        | 'goal'
        | 'plan-mode'
        | 'skill-catalog'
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
  skillError?: string | null;
  rows: { session: string; title: string; time: number }[];
  skills: { name: string; description: string; body?: string }[];
};
type Session = { id: string; session: string; workspace: string };
function notifyArchive(e: Entry) {
  if (e.kind === 'receipt' && e.material && !e.failed)
    window.dispatchEvent(new Event(assistantArchived));
}
export const harness = {
  pinMaterial: (caseId: string, key: string) =>
    nativeInvoke<FileRef>('dsh_pin_material', { caseId, key }),
  openFolder: ({ caseId, route }: OutputScope) =>
    nativeInvoke<boolean>('dsh_output', { caseId, route, action: 'folder' }),
  revealLocal: ({ caseId, route }: OutputScope, path: string) =>
    nativeInvoke<boolean>('dsh_output', { caseId, route, path, action: 'revealLocal' }),
  inspectOutput: ({ caseId, route }: OutputScope, path: string) =>
    nativeInvoke<Artifact>('dsh_output', { caseId, route, action: 'inspect', path }),
  useOutput: (
    { caseId, route }: OutputScope,
    file: Artifact,
    action: 'open' | 'reveal' | 'export',
  ) => nativeInvoke<boolean>('dsh_output', { caseId, route, file, action }),
  archiveOutput: async ({ caseId, route, session, caseTitle }: OutputScope, file: Artifact) => {
    const receipt = await nativeInvoke<Entry>('archive_assistant_output', {
      caseId,
      route,
      session,
      caseTitle,
      file,
    });
    notifyArchive(receipt);
    return receipt;
  },
  pickFiles: () => nativeInvoke<string[]>('dsh_pick_files', {}),
  async installed() {
    return nativeInvoke<boolean>('model_dsh_installed');
  },
  history: (caseId: string, route: Route, historyOnly = false) =>
    nativeInvoke<History>('dsh_history', { caseId, route, historyOnly }),
  load: (caseId: string, route: Route, session: string) =>
    nativeInvoke<{ rows: Entry[]; view: EventData[]; workspace: string }>('dsh_history', {
      caseId,
      route,
      session,
    }),
  open(
    caseId: string,
    route: Route,
    session: string | undefined,
    receive: (value: EventData) => void,
  ) {
    const onEvent = new Channel<EventData>();
    onEvent.onmessage = (e) => {
      if (e.type === 'entry' && e.material && !e.failed) {
        window.dispatchEvent(new Event(workspaceChanged));
        notifyArchive(e);
      }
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
