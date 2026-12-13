import { useState } from 'react';
import { CalendarClock, Clock3, Pause, Play, SlidersHorizontal } from 'lucide-react';
import PageHeader from '../../components/PageHeader';
import Button from '../../components/Button';
import Dialog from '../../components/Dialog';
import { useAction } from '../../components/useAction';
import { scheduledTasks, type SmsState } from '../../platform/scheduledTasks';
import { Report, useDailyDigest } from './DigestReport';
import SmsSubscription from './SmsSubscription';
import WechatSubscription from './WechatSubscription';
import './automations.css';
import { errorMessage } from '../../services/errors';
import { useSubsystems } from '../../platform/SubsystemProvider';
import { supports } from '../../platform/subsystems';

const deliveryNames: Record<SmsState, string> = {
  queued: '短信待发送',
  accepted: '短信已受理，等待送达',
  checking: '正在核对短信回执',
  delivered: '短信已送达',
  failed: '短信投递失败',
  expired: '已错过短信发送时间',
  canceled: '已停止短信投递',
  unconfirmed: '短信送达未确认',
};
export default function ScheduledTasksPage({
  liveCases,
  openCase,
}: {
  liveCases: Set<string>;
  openCase: (id: string) => void;
}) {
  const { data, update, issue } = useDailyDigest();
  const { manifest } = useSubsystems();
  const action = useAction();
  const [draft, setDraft] = useState<string>(),
    [notice, setNotice] = useState('');
  const schedule = data?.schedule;
  return (
    <section aria-label="定时任务" className="workspace-page automation-page">
      <PageHeader title="定时任务" />
      {!data && !issue && <p role="status">正在读取任务…</p>}
      {(issue || action.error || data?.backgroundError) && (
        <p className="error-message" role="alert">
          {action.error || issue || errorMessage(data?.backgroundError)}
        </p>
      )}
      {data && schedule && (
        <>
          <article className="automation-plan">
            <div className="automation-row">
              <div className="automation-title">
                <span className="automation-symbol">
                  <CalendarClock />
                </span>
                <div>
                  <h2>每日待办摘要</h2>
                  <p>汇总各案件中尚未完成的待办。</p>
                </div>
              </div>
              <Button icon={SlidersHorizontal} onClick={() => setDraft(schedule.time)}>
                编辑时间
              </Button>
            </div>
            <dl className="automation-facts">
              <div>
                <dt>执行计划</dt>
                <dd>每天 {schedule.time}</dd>
              </div>
              <div>
                <dt>下次执行 · 本机时间</dt>
                <dd>{schedule.enabled ? data.nextRun || '等待调度' : '已暂停'}</dd>
              </div>
            </dl>
            <div className="automation-actions">
              <Button
                variant={schedule.enabled ? 'secondary' : 'primary'}
                icon={schedule.enabled ? Pause : Play}
                disabled={action.busy}
                onClick={() =>
                  void action.run(async () => {
                    update(await scheduledTasks.configure(!schedule.enabled, schedule.time));
                    setNotice(schedule.enabled ? '每日任务已暂停。' : '每日任务已启用。');
                  })
                }
              >
                {schedule.enabled ? '暂停任务' : '启用任务'}
              </Button>
              <Button
                variant="ghost"
                disabled={action.busy}
                onClick={() =>
                  void action.run(async () => {
                    update(await scheduledTasks.run());
                    setNotice('已生成本机摘要。');
                  })
                }
              >
                立即生成
              </Button>
            </div>
            <p className="automation-help">
              案笺打开或在托盘时执行，当天再次打开会补做。立即生成只更新本机记录。
            </p>
          </article>
          {supports(manifest, 'account-login') && (
            <>
              <WechatSubscription enabled={schedule.enabled} time={schedule.time} />
              <SmsSubscription data={data} update={update} />
            </>
          )}
          <section className="automation-history" aria-label="运行记录">
            <div className="automation-row">
              <h2>运行记录</h2>
              <small>最近 14 个执行日</small>
            </div>
            {data.runs.length ? (
              data.runs.map((run) => {
                const delivery = data.deliveries.find((d) => d.day === run.day);
                return (
                  <div key={run.day} className="automation-run">
                    <Report report={run} openCase={openCase} liveCases={liveCases} />
                    <small>{delivery ? deliveryNames[delivery.state] : '已生成摘要'}</small>
                  </div>
                );
              })
            ) : (
              <div className="automation-empty">
                <Clock3 />
                <p>还没有运行记录。点击「立即生成」可以先查看今天的摘要。</p>
              </div>
            )}
          </section>
          {notice && (
            <p className="field-hint" role="status">
              {notice}
            </p>
          )}
          {draft !== undefined && (
            <Dialog
              title="编辑执行时间"
              onClose={() => setDraft(undefined)}
              submitLabel="保存时间"
              submitDisabled={!draft}
              onSubmit={async () => {
                update(await scheduledTasks.configure(schedule.enabled, draft));
                setNotice('已保存执行时间。');
              }}
            >
              <label>
                每天执行的本机时间
                <input
                  required
                  type="time"
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                />
              </label>
            </Dialog>
          )}
        </>
      )}
    </section>
  );
}
