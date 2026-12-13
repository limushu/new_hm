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
export type WechatStatus = {
  available: boolean;
  source: boolean;
  syncedAt: string | null;
  binding: string | null;
  challenge: {
    id: string;
    expiresAt: string;
    code: string;
    scanned: boolean;
    qrImage: string | null;
  } | null;
  deliveries: { day: string; state: SmsState }[];
};
type WechatAction =
  | { action: 'status' | 'begin' }
  | { action: 'cancel'; challenge: string }
  | { action: 'unsubscribe'; binding: string };
export const scheduledTasks = {
  wechat: (request: WechatAction) =>
    nativeInvoke<WechatStatus>('digest_wechat_settings', { request }),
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
