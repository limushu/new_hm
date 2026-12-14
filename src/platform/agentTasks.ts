import { nativeInvoke } from './ipc';
import { watchNativeEvent } from './events';

export type TaskState = 'active' | 'paused' | 'ended';
export type Repeat = 'once' | 'daily' | 'weekdays' | 'weekly';
export type TaskCalendar = { repeat: Repeat; date: string; time: string; zone: string };
export type TaskDefinition = {
  name: string;
  prompt: string;
  caseId: string;
  model?: string | null;
  workspaceRead?: boolean;
  wechatBinding?: string | null;
  provider: string;
  connection: string;
  reuse: boolean;
  calendar: TaskCalendar;
};
export type AgentTask = {
  id: string;
  spec: TaskDefinition;
  state: TaskState;
  nextAt: number | null;
};
export type AgentRun = {
  id: string;
  started: number;
  state:
    | 'running'
    | 'complete'
    | 'length'
    | 'waiting'
    | 'receiving'
    | 'delivering'
    | 'partial'
    | 'interrupted'
    | 'failed';
  session: string | null;
  issue: string | null;
  delivery?: string | null;
  caseId: string;
  provider: string;
  connection: string;
};
function request<T>(action: string, fields: Record<string, unknown> = {}) {
  return nativeInvoke<T>('automation_tasks', { request: { action, ...fields } });
}
export const agentTasks = {
  providers: (digest: boolean) => request<string[]>(digest ? 'digestProviders' : 'providers'),
  list: () => request<AgentTask[]>('list'),
  runs: (id: string) => request<AgentRun[]>('runs', { id }),
  save: (id: string | null, spec: TaskDefinition) => request<string>('save', { id, spec }),
  enable: (id: string, enabled: boolean) => request<void>('enable', { id, enabled }),
  run: (id: string) => request<void>('run', { id }),
  watch: (fn: () => void) => watchNativeEvent('automation-tasks-changed', fn),
};
