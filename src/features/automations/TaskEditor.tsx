import { useEffect, useState } from 'react';
import { SlidersHorizontal } from 'lucide-react';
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
import { ConnectionDialog } from '../research/ResearchSettings';
import { connectedTaskModels } from './taskModels';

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
  const [models, setModels] = useState<Awaited<ReturnType<typeof connectedTaskModels>>>([]);
  const [loading, setLoading] = useState(true),
    [settings, setSettings] = useState(false),
    [issue, setIssue] = useState(''),
    [busy, setBusy] = useState(false);
  useEffect(() => {
    if (settings) return;
    let live = true;
    setLoading(true);
    void connectedTaskModels()
      .then((rows) => {
        if (!live) return;
        setModels(rows);
        setDraft((d) =>
          !d.provider && rows.length
            ? { ...d, provider: rows[0].provider, connection: rows[0].connection }
            : d,
        );
      })
      .catch((e) => {
        if (live) setIssue(errorMessage(e));
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [settings]);
  const patch = (v: Partial<TaskDefinition>) => setDraft((d) => ({ ...d, ...v }));
  const calendar = (v: Partial<TaskCalendar>) =>
    setDraft((d) => ({ ...d, calendar: { ...d.calendar, ...v } }));
  const current = models.find(
    (m) => m.provider === draft.provider && m.connection === draft.connection,
  );
  return (
    <form
      className="task-form"
      onSubmit={async (e) => {
        e.preventDefault();
        if (busy || !current) return;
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
        <div className="task-field-group">
          <label>
            执行位置
            <select
              aria-label="执行位置"
              value={draft.reuse ? 'reuse' : 'fresh'}
              onChange={(e) => patch({ reuse: e.target.value === 'reuse' })}
            >
              <option value="reuse">新建会话并复用</option>
              <option value="fresh">每次新建会话</option>
            </select>
          </label>
          <label>
            关联工作区
            <select
              aria-label="关联工作区"
              value={draft.caseId}
              onChange={(e) => patch({ caseId: e.target.value })}
            >
              <option value={generalChatId}>独立工作区</option>
              {cases.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.title || '未命名案件'}
                </option>
              ))}
            </select>
          </label>
          <label>
            执行模型
            <select
              aria-label="执行模型"
              value={current?.provider ?? ''}
              disabled={!models.length}
              onChange={(e) => {
                const m = models.find((row) => row.provider === e.target.value);
                if (m) patch({ provider: m.provider, connection: m.connection });
              }}
            >
              {!current && (
                <option value="">{loading ? '读取连接中…' : '请选择已连接的模型'}</option>
              )}
              {models.map((m) => (
                <option key={m.provider} value={m.provider}>
                  {m.name}
                </option>
              ))}
            </select>
          </label>
        </div>
        {!loading && !current && (
          <Button variant="ghost" icon={SlidersHorizontal} onClick={() => setSettings(true)}>
            配置执行模型
          </Button>
        )}
        {draft.caseId !== generalChatId && (
          <p className="field-hint">执行时，助手可以查阅所选案件的材料。</p>
        )}
        <fieldset className="task-when">
          <legend>运行时间</legend>
          <div className="task-field-group">
            <label>
              重复
              <select
                aria-label="重复"
                value={draft.calendar.repeat}
                onChange={(e) => calendar({ repeat: e.target.value as Repeat })}
              >
                {Object.entries(repeatNames).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {draft.calendar.repeat === 'once' ? '日期' : '开始日期'}
              <input
                type="date"
                required
                value={draft.calendar.date}
                onChange={(e) => calendar({ date: e.target.value })}
              />
            </label>
            <label>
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
            <label>
              时区
              <select
                aria-label="时区"
                value={draft.calendar.zone}
                onChange={(e) => calendar({ zone: e.target.value })}
              >
                <option value="system">
                  系统时区 · {Intl.DateTimeFormat().resolvedOptions().timeZone}
                </option>
                {zones.map((z) => (
                  <option key={z} value={z}>
                    UTC{z}
                  </option>
                ))}
              </select>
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
          disabled={busy || !draft.name.trim() || !draft.prompt.trim() || !current}
        >
          {busy ? '正在保存…' : task ? '保存修改' : '创建'}
        </Button>
      </footer>
      {settings && (
        <ConnectionDialog initialProvider="compatible" onClose={() => setSettings(false)} />
      )}
    </form>
  );
}
