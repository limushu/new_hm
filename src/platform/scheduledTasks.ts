import { nativeInvoke } from './ipc';
import { watchNativeEvent } from './events';

export type DailyDigest = {
  day: string;
  generatedAt: string;
  overdue: number;
  today: number;
  upcoming: number;
  undated: number;
  items: { caseId: string; caseTitle: string; title: string; dueDate: string | null }[];
};
export type ScheduledTaskStatus = {
  schedule: { enabled: boolean; time: string };
  runs: DailyDigest[];
};
export const scheduledTasks = {
  status: () => nativeInvoke<ScheduledTaskStatus>('scheduled_task_status'),
  configure: (enabled: boolean, time: string) =>
    nativeInvoke<ScheduledTaskStatus>('configure_daily_digest', { enabled, time }),
  run: () => nativeInvoke<ScheduledTaskStatus>('run_daily_digest'),
  watch: (notify: () => void) => watchNativeEvent('daily-digest-changed', notify),
};
