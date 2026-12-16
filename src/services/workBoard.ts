import { nativeInvoke } from '../platform/ipc';

export type BoardRoute = { caseId: string; provider: string; connection: string; session: string };
export type Member = { name: string; role: string };
export type Step = { task: string; member: number; after: number[]; hold: boolean };
export type Plan = { name: string; members: Member[]; steps: Step[] };
export type Version = { id: string; version: string };
export type Saved = { base: Version; plan: Plan };
export type Phase =
  | 'queued'
  | 'held'
  | 'running'
  | 'stopping'
  | 'waiting'
  | 'receiving'
  | 'complete'
  | 'truncated'
  | 'stopped'
  | 'failed'
  | 'interrupted';
export type Job = {
  request: string;
  session: string | null;
  phase: Phase;
  notes: string[];
  error: string | null;
  started: number | null;
  ended: number | null;
};
export type Run = Saved & {
  source: string;
  model: string;
  provider: string;
  connection: string;
  checkpoint: string;
  aside?: { include: boolean };
  started: number;
  items: Job[];
  paused: boolean;
};
export type Selection = { token: string; request: string; digest: string };
export type Preview = { selection: Selection; body: string; count: number; earlier: number };
export type Board = {
  saved: Saved[];
  runs: Run[];
  preview: Preview | null;
  model: string | null;
  supported: boolean;
  more: boolean;
  origin: string | null;
  summaries: Record<string, string>;
  answer?: { request: string; text: string; more: boolean };
};
export type Change =
  | { type: 'pause' | 'resume' | 'stopAll' }
  | { type: 'stop' | 'release' | 'hold'; index: number }
  | { type: 'assign'; index: number; member: number }
  | { type: 'message'; index: number; body: string };
export type Action =
  | { type: 'status'; before?: number }
  | { type: 'preview' | 'previewAside'; request: string }
  | { type: 'askAside'; selection: Selection; model: string; question: string; include: boolean }
  | { type: 'readAside'; base: Version }
  | { type: 'save'; base?: Version; plan: Plan }
  | { type: 'remove'; base: Version }
  | { type: 'start'; plan: Plan; selection: Selection; model: string }
  | { type: 'update'; base: Version; change: Change };
export const workBoard = (route: BoardRoute, action: Action) =>
  nativeInvoke<Board>('model_board', { ...route, action });
export const executing = (v: Job) => v.phase === 'running' || v.phase === 'stopping';
export const pending = (v: Job) => v.phase === 'held' || v.phase === 'queued';
export const waiting = (v: Job) => v.phase === 'waiting' || v.phase === 'receiving';
export const active = (v: Job) => executing(v) || pending(v) || waiting(v);

export type CompanionDevice = {
  id: string;
  name: string | null;
  challenge: string | null;
  control: boolean;
  state: 'invited' | 'waiting' | 'paired';
  online: boolean;
  seconds: number;
};
export type CompanionPanel = {
  endpoint: string | null;
  panel: { devices: CompanionDevice[]; total: number; code: string | null };
};
export type CompanionAction =
  | { type: 'list' | 'revokeAll' | 'open' }
  | { type: 'invite'; version: string }
  | { type: 'approve'; id: string; challenge: string; control: boolean }
  | { type: 'revoke'; id: string };
export const companion = (route: BoardRoute, run: string, action: CompanionAction) =>
  nativeInvoke<CompanionPanel | null>('model_companion', { address: { ...route, run }, action });
