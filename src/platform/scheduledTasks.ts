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
export type SmsState =
  | 'queued'
  | 'accepted'
  | 'checking'
  | 'delivered'
  | 'failed'
  | 'expired'
  | 'canceled'
  | 'unconfirmed';
export type ScheduledTaskStatus = {
  schedule: { enabled: boolean; time: string };
  runs: DailyDigest[];
  nextRun: string | null;
  backgroundError?: string;
  recipient: { masked: string; enabled: boolean } | null;
  deliveries: { day: string; state: SmsState }[];
};
export const scheduledTasks = {
  status: () => nativeInvoke<ScheduledTaskStatus>('scheduled_task_status'),
  configure: (enabled: boolean, time: string) =>
    nativeInvoke<ScheduledTaskStatus>('configure_daily_digest', { enabled, time }),
  run: () => nativeInvoke<ScheduledTaskStatus>('run_daily_digest'),
  challenge: (phone: string) =>
    nativeInvoke<{ challenge: string }>('digest_sms_settings', {
      request: { action: 'challenge', phone },
    }),
  verify: (challenge: string, code: string) =>
    nativeInvoke<ScheduledTaskStatus>('digest_sms_settings', {
      request: { action: 'verify', challenge, code },
    }),
  smsEnabled: (enabled: boolean) =>
    nativeInvoke<ScheduledTaskStatus>('digest_sms_settings', {
      request: { action: 'enable', enabled },
    }),
  unlink: () =>
    nativeInvoke<ScheduledTaskStatus>('digest_sms_settings', { request: { action: 'unlink' } }),
  watch: (notify: () => void) => watchNativeEvent('daily-digest-changed', notify),
};

export type DigestPlanner = { model?: string | null; provider: string; connection: string };
export type InboxStatus = {
  binding?: string;
  problem?: string | null;
  paired: boolean;
  enabled: boolean;
  active: boolean;
  planner?: DigestPlanner | null;
  receipts: { day: string; state: string }[];
};
export type PairingResult =
  | { stage: 'scan'; id: string; content: string }
  | { stage: 'waiting' | 'scanned' | 'pin' | 'connected' | 'expired' };
export const personalWechat = {
  messageStatus: (id: string) =>
    nativeInvoke<string | null>('personal_wechat', { request: { action: 'message_status', id } }),
  rejectDraft: (id: string) =>
    nativeInvoke<string>('personal_wechat', { request: { action: 'reject_draft', id } }),
  sendDraft: (session: string, id: string, binding: string) =>
    nativeInvoke<string>('personal_wechat', {
      request: { action: 'send_draft', session, id, binding },
    }),
  status: () => nativeInvoke<InboxStatus>('personal_wechat', { request: { action: 'status' } }),
  start: () => nativeInvoke<PairingResult>('personal_wechat', { request: { action: 'start' } }),
  poll: (id: string, pin?: string) =>
    nativeInvoke<PairingResult>('personal_wechat', { request: { action: 'poll', id, pin } }),
  cancel: (id: string) =>
    nativeInvoke<void>('personal_wechat', { request: { action: 'cancel', id } }),
  authorize: (enabled: boolean, planner: DigestPlanner | null) =>
    nativeInvoke<InboxStatus>('personal_wechat', {
      request: { action: 'authorize', enabled, planner },
    }),
  test: () => nativeInvoke<{ state: string }>('personal_wechat', { request: { action: 'test' } }),
  unlink: () => nativeInvoke<InboxStatus>('personal_wechat', { request: { action: 'unlink' } }),
};
