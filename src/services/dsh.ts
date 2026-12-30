import { AssistantWriters } from './assistantWriters';
import type { WordPreview } from '../domain/types';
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
  kind: 'question' | 'approval' | 'material' | 'provide' | 'archive' | 'filing' | 'delivery';
  detail: {
    title?: string;
    action?: string;
    text?: string;
    note?: string;
    toolName?: string;
    callId?: string;
    displayReason?: Record<string, string>;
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
    | 'tasks'
    | 'boundary';
  turn?: number;
  step?: number;
  boundary?: 'turn/start' | 'step/start' | 'step/end' | 'turn/end';
  finish?: string;
  code?: number;
  message?: string;
  attachments?: { key: string; name: string }[];
  answer?: boolean;
  reply?: import('../../desktop/dsh/ui/question-reply').QuestionReplyData;
  paths?: string[];
  file?: Artifact;
  filing?: boolean;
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
  // Local service receipts only. SDK output paths are handled separately.
  providerFile?: {
    session: string;
    ordinal: number;
    name: string;
    error?: string;
    verified: boolean;
  };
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
  compactionCalls?: number;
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
export type GoalSnapshot = {
  id: string;
  revision: number;
  objective: string;
  phase: 'active' | 'blocked' | 'paused' | 'complete';
  blockedReason?: { message: string };
};
export type EventData =
  | import('./assistantPlugins').PageStatus
  | { type: 'prepared'; view: EventData[] }
  | { type: 'inbox'; items: { message: string; text: string; files: string[] }[] }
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
        | 'controlled'
        | 'settled'
        | 'cancel'
        | 'ready'
        | 'status';
      id?: string;
      text?: string;
      status?: string;
      panel?: string;
      goal?: GoalSnapshot;
      activation?: 'armed' | 'disarmed';
      message?: string;
      command?: string;
      rejected?: string;
      reason?: string;
    };
export type History = {
  skillError?: string | null;
  rows: { session: string; title: string; time: number }[];
  skills: { name: string; description: string; body?: string }[];
};
type Session = { id: string; session: string; workspace: string; deviceScope?: string };
function notifyArchive(e: Entry) {
  if (e.kind === 'receipt' && (e.material || e.filing) && !e.failed)
    window.dispatchEvent(new Event(assistantArchived));
}
export type WechatAccess = {
  enabled: boolean;
  saved: boolean;
  expected?: string;
  label?: string;
  problem?: string;
};

function start(
  caseId: string,
  route: Route,
  session: string | undefined,
  receive: (value: EventData) => void,
  prepare = false,
  im?: { scope: string; version: string },
) {
  const onEvent = new Channel<EventData>();
  onEvent.onmessage = (e) => {
    if (e.type === 'entry' && (e.material || e.filing) && !e.failed) {
      window.dispatchEvent(new Event(workspaceChanged));
      notifyArchive(e);
    }
    receive(e);
  };
  return nativeInvoke<Session>('dsh_open', { caseId, route, session, onEvent, prepare, im });
}

export const writers = new AssistantWriters(start, (id, message) =>
  nativeInvoke<void>('dsh_dispatch', { id, message }),
);

export const harness = {
  wechatAccess: (id: string, enabled?: boolean, expected?: string) =>
    nativeInvoke<WechatAccess>('dsh_wechat_access', { id, enabled, expected }),
  pinMaterial: (caseId: string, key: string) =>
    nativeInvoke<FileRef>('dsh_pin_material', { caseId, key }),
  openFolder: ({ caseId, route }: OutputScope) =>
    nativeInvoke<boolean>('dsh_output', { caseId, route, action: 'folder' }),
  revealLocal: ({ caseId, route }: OutputScope, path: string) =>
    nativeInvoke<boolean>('dsh_output', { caseId, route, path, action: 'revealLocal' }),
  previewWord: ({ caseId, route }: OutputScope, file: Artifact) =>
    nativeInvoke<WordPreview>('dsh_output', { caseId, route, file, action: 'previewWord' }),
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
  stageImage: async (caseId: string, file: File) => {
    if (!file.size || file.size > 20 * 1024 * 1024) throw Error('请粘贴不超过 20 MB 的图片。');
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type))
      throw Error('粘贴图片支持 PNG、JPEG 和 WebP 格式。');
    const bytes = new Uint8Array(await file.arrayBuffer());
    return nativeInvoke<string>('dsh_paste_image', bytes, { headers: { 'x-anjian-case': caseId } });
  },
  async installed() {
    return nativeInvoke<boolean>('model_dsh_installed');
  },
  async historyScope(caseId: string, route: Route) {
    const { scope, canPrepare } = await nativeInvoke<{ scope: string; canPrepare?: boolean }>(
      'dsh_history',
      {
        caseId,
        route,
        scopeOnly: true,
      },
    );
    if (!scope) throw Error('无法确认当前会话所属账号。');
    return { historyScope: scope, canPrepare };
  },
  skills: (caseId: string, route: Route) =>
    nativeInvoke<Pick<History, 'skills' | 'skillError'>>('dsh_history', {
      caseId,
      route,
      skillsOnly: true,
    }),
  history: (caseId: string, route: Route, historyOnly = false) =>
    nativeInvoke<History>('dsh_history', { caseId, route, historyOnly }),
  load: (caseId: string, route: Route, session: string, transcriptOnly = false) =>
    nativeInvoke<{ rows: Entry[]; view: EventData[]; workspace: string }>('dsh_history', {
      caseId,
      route,
      session,
      transcriptOnly,
    }),
  open(
    caseId: string,
    route: Route,
    session: string | undefined,
    receive: (value: EventData) => void,
    prepare = false,
    im?: { scope: string; version: string },
  ) {
    return im
      ? start(caseId, route, session, receive, prepare, im)
      : writers.open(caseId, route, session, receive, prepare);
  },
  dispatch(id: string, message: object) {
    return writers.direct(id, message);
  },
  async close(id: string) {
    await writers.close(id);
  },
};
