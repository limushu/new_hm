import { useEffect, useState } from 'react';
import { useSubsystems } from '../../platform/SubsystemProvider';
import { supports } from '../../platform/subsystems';
import { personalWechat, type InboxStatus } from '../../platform/scheduledTasks';
import { PairWechat } from './PersonalWechat';
import Select from '../../components/Select';
import Button from '../../components/Button';
import { dateKey } from '../../domain/calendar';
import type { CaseFile } from '../../domain/types';
import {
  agentTasks,
  type AgentTask,
  type Repeat,
  type TaskCalendar,
  type TaskDefinition,
} from '../../platform/agentTasks';
import { errorMessage } from '../../services/errors';
import { generalChatId } from '../research/caseAssistant';
import TaskModelFields from './TaskModelFields';

export const repeatNames: Record<Repeat, string> = {
  once: '仅一次',
  daily: '每天',
  weekdays: '工作日（周一至周五）',
  weekly: '每周',
};
const zones = [
  '-12:00',
  '-11:00',
  '-10:00',
  '-09:30',
  '-09:00',
  '-08:00',
  '-07:00',
  '-06:00',
  '-05:00',
  '-04:00',
  '-03:30',
  '-03:00',
  '-02:00',
  '-01:00',
  '+00:00',
  '+01:00',
  '+02:00',
  '+03:00',
  '+03:30',
  '+04:00',
  '+04:30',
  '+05:00',
  '+05:30',
  '+05:45',
  '+06:00',
  '+06:30',
  '+07:00',
  '+08:00',
  '+08:45',
  '+09:00',
  '+09:30',
  '+10:00',
  '+10:30',
  '+11:00',
  '+12:00',
  '+12:45',
  '+13:00',
  '+14:00',
];
function initial(): TaskDefinition {
  const at = new Date(Date.now() + 3600000);
  return {
    name: '',
    prompt: '',
    caseId: generalChatId,
    provider: '',
    connection: '',
    reuse: true,
    calendar: {
      repeat: 'once',
      date: dateKey(at),
      time: at.toTimeString().slice(0, 5) + ':00',
      zone: 'system',
    },
  };
}
export default function TaskEditor({
  task,
  cases,
  close,
  saved,
}: {
  task?: AgentTask;
  cases: CaseFile[];
  close: () => void;
  saved: (id: string) => void;
}) {
  const [draft, setDraft] = useState<TaskDefinition>(() => task?.spec ?? initial());
  const [modelReady, setModelReady] = useState(false);
  const { manifest } = useSubsystems();
  const wechat = supports(manifest, 'personal-wechat');
  const [inbox, setInbox] = useState<InboxStatus>();
  const [pairing, setPairing] = useState(false);
  const [revision, setRevision] = useState(0);
  const [channelIssue, setChannelIssue] = useState('');
  useEffect(() => {
    if (!wechat) return;
    let live = true;
    personalWechat.status().then(
      (value) => {
        if (live) {
          setInbox(value);
          setChannelIssue('');
        }
      },
      (e) => {
        if (live) setChannelIssue(errorMessage(e));
      },
    );
    return () => {
      live = false;
    };
  }, [wechat, revision]);
  const [issue, setIssue] = useState(''),
    [busy, setBusy] = useState(false);
  const patch = (v: Partial<TaskDefinition>) => setDraft((d) => ({ ...d, ...v }));
  const calendar = (v: Partial<TaskCalendar>) =>
    setDraft((d) => ({ ...d, calendar: { ...d.calendar, ...v } }));
  return (
    <form
      className="task-form"
      onSubmit={async (e) => {
        e.preventDefault();
        if (busy || !modelReady) return;
        setBusy(true);
        setIssue('');
        try {
          saved(await agentTasks.save(task?.id ?? null, draft));
        } catch (err) {
          setIssue(errorMessage(err));
        } finally {
          setBusy(false);
        }
      }}
    >
      <div className="task-fields">
        <label className="task-field">
          任务名称
          <input
            required
            autoFocus
            maxLength={100}
            placeholder="例如：每周案件进展"
            value={draft.name}
            onChange={(e) => patch({ name: e.target.value })}
          />
        </label>
        <label className="task-field">
          任务内容
          <textarea
            required
            rows={4}
            maxLength={8000}
            placeholder="告诉案件助手要做什么，以及你希望看到的结果"
            value={draft.prompt}
            onChange={(e) => patch({ prompt: e.target.value })}
          />
        </label>
        <fieldset className="task-section">
          <legend>工作范围</legend>
          <div className="task-grid">
            <label className="task-field">
              关联工作区
              <Select
                aria-label="关联工作区"
                value={draft.workspaceRead ? 'portfolio' : draft.caseId}
                onValueChange={(id) =>
                  patch({
                    caseId: id === 'portfolio' ? generalChatId : id,
                    workspaceRead: id === 'portfolio',
                  })
                }
              >
                <option value={generalChatId}>独立会话</option>
                <option value="portfolio">在办案件台账</option>
                {cases.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.title || '未命名案件'}
                  </option>
                ))}
              </Select>
            </label>
            <label className="task-field">
              执行位置
              <Select
                aria-label="执行位置"
                value={draft.reuse ? 'reuse' : 'fresh'}
                onValueChange={(v) => patch({ reuse: v === 'reuse' })}
              >
                <option value="reuse">复用任务会话</option>
                <option value="fresh">每次新建会话</option>
              </Select>
            </label>
          </div>
          {draft.workspaceRead && (
            <p className="field-hint">执行时可向所选模型提供进行中案件的节点、记录和待办。</p>
          )}
        </fieldset>
        <TaskModelFields value={draft} change={patch} ready={setModelReady} />
        {wechat && (
          <fieldset className="task-section">
            <legend>结果通知</legend>
            <label className="task-wechat-option">
              <input
                type="checkbox"
                checked={!!draft.wechatBinding}
                disabled={!draft.wechatBinding && !inbox?.binding}
                onChange={(e) => patch({ wechatBinding: e.target.checked ? inbox?.binding : null })}
              />
              完成后发送到本人微信
            </label>
            {draft.wechatBinding && (
              <p className="field-hint">
                保存后，每次运行都会把完整答复发给这次绑定的微信，可随时关闭。
              </p>
            )}
            {inbox && !inbox.paired && (
              <Button variant="ghost" onClick={() => setPairing(true)}>
                扫码连接本人微信
              </Button>
            )}
            {channelIssue && (
              <p role="status">
                {channelIssue}{' '}
                <button type="button" onClick={() => setRevision((r) => r + 1)}>
                  重试
                </button>
              </p>
            )}
            {pairing && (
              <PairWechat
                onClose={() => setPairing(false)}
                onPaired={() => {
                  setPairing(false);
                  setRevision((r) => r + 1);
                }}
              />
            )}
          </fieldset>
        )}
        <fieldset className="task-section">
          <legend>运行时间</legend>
          <div className="task-grid">
            <label className="task-field">
              重复
              <Select
                aria-label="重复"
                value={draft.calendar.repeat}
                onValueChange={(value) => calendar({ repeat: value as Repeat })}
              >
                {Object.entries(repeatNames).map(([id, name]) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </Select>
            </label>
            <label className="task-field">
              {draft.calendar.repeat === 'once' ? '日期' : '开始日期'}
              <input
                type="date"
                required
                value={draft.calendar.date}
                onChange={(e) => calendar({ date: e.target.value })}
              />
            </label>
            <label className="task-field">
              时间
              <input
                type="time"
                step={1}
                required
                value={draft.calendar.time}
                onChange={(e) =>
                  calendar({
                    time: e.target.value.length === 5 ? e.target.value + ':00' : e.target.value,
                  })
                }
              />
            </label>
            <label className="task-field">
              时区
              <Select
                aria-label="时区"
                value={draft.calendar.zone}
                onValueChange={(zone) => calendar({ zone })}
              >
                <option value="system">
                  系统 · {Intl.DateTimeFormat().resolvedOptions().timeZone}
                </option>
                {zones.map((z) => (
                  <option key={z} value={z}>
                    UTC{z}
                  </option>
                ))}
              </Select>
            </label>
          </div>
        </fieldset>
        <p className="field-hint">案笺打开或驻留托盘时执行。重新打开会补做一次错过的任务。</p>
        {issue && (
          <p role="alert" className="error-message">
            {issue}
          </p>
        )}
      </div>
      <footer className="task-footer">
        <Button variant="ghost" onClick={close} disabled={busy}>
          取消
        </Button>
        <Button
          type="submit"
          variant="primary"
          disabled={busy || !draft.name.trim() || !draft.prompt.trim() || !modelReady}
        >
          {busy ? '正在保存…' : task ? '保存修改' : '创建'}
        </Button>
      </footer>
    </form>
  );
}
