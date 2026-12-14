import { useEffect, useState } from 'react';
import { Settings2 } from 'lucide-react';
import Select from '../../components/Select';
import Button from '../../components/Button';
import { modelChat, type ModelChoice } from '../../services/modelChat';
import { errorMessage } from '../../services/errors';
import { ConnectionDialog } from '../research/ResearchSettings';
import { primaryModels } from '../research/research';
import { taskProviders } from './taskModels';
import type { DigestPlanner } from '../../platform/scheduledTasks';

export default function TaskModelFields({
  value,
  change,
  ready,
}: {
  value: DigestPlanner;
  change: (v: DigestPlanner) => void;
  ready: (v: boolean) => void;
}) {
  const [services, setServices] = useState<Awaited<ReturnType<typeof taskProviders>>>([]);
  const [choices, setChoices] = useState<ModelChoice[]>([]);
  const [settings, setSettings] = useState(false);
  const [revision, setRevision] = useState(0);
  const [issue, setIssue] = useState('');
  const [loading, setLoading] = useState(true);
  const service = services.find((s) => s.provider === value.provider);
  const access = service?.access;
  useEffect(() => {
    let live = true;
    setLoading(true);
    setIssue('');
    void taskProviders()
      .then((rows) => {
        if (!live) return;
        setServices(rows);
        if (!value.provider) {
          const first = rows.find((s) => s.access?.status === 'ready') ?? rows[0];
          if (first)
            change({
              provider: first.provider,
              connection: first.access?.connection ?? '',
              model: first.access?.model,
            });
        }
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
  }, [revision]);
  useEffect(() => {
    let live = true;
    setChoices([]);
    if (access?.status !== 'ready' || !access.connection || !service) return;
    const fallback = access.model
      ? [{ id: access.model, name: access.model, connection: access.connection }]
      : [];
    setChoices(fallback);
    setIssue('');
    void modelChat
      .choices(service.provider, access.connection)
      .then((list) => {
        if (live)
          setChoices([
            ...list,
            ...fallback.filter((current) => !list.some((item) => item.id === current.id)),
          ]);
      })
      .catch((e) => {
        if (live) setIssue(errorMessage(e));
      });
    return () => {
      live = false;
    };
  }, [service]);
  const selected = choices.find(
    (m) => m.connection === value.connection && (!value.model || m.id === value.model),
  );
  const valid = !!selected && access?.status === 'ready';
  useEffect(() => {
    ready(valid);
    return () => ready(false);
  }, [valid, ready]);
  return (
    <div className="task-model-fields">
      <div className="task-section-heading">
        <h3>执行模型</h3>
        <Button variant="ghost" icon={Settings2} onClick={() => setSettings(true)}>
          管理连接
        </Button>
      </div>
      <div className="task-grid">
        <label className="task-field">
          模型供应商
          <Select
            aria-label="模型供应商"
            value={value.provider}
            onValueChange={(id) => {
              const a = services.find((s) => s.provider === id)?.access;
              change({ provider: id, connection: a?.connection ?? '', model: a?.model });
            }}
          >
            {!services.length && <option value="">{loading ? '读取中…' : '暂无可用供应商'}</option>}
            {services.map((s) => (
              <option key={s.provider} value={s.provider}>
                {s.name}
                {s.issue ? ' · 状态未知' : s.access?.status !== 'ready' ? ' · 待连接' : ''}
              </option>
            ))}
          </Select>
        </label>
        <label className="task-field">
          具体模型
          <Select
            aria-label="具体模型"
            value={selected?.id ?? ''}
            disabled={!choices.length}
            onValueChange={(id) => {
              const m = choices.find((m) => m.id === id);
              if (m) change({ provider: value.provider, connection: m.connection, model: m.id });
            }}
          >
            {!selected && (
              <option value="" disabled>
                {!service || loading
                  ? '请选择供应商'
                  : access?.status !== 'ready'
                    ? '请先连接供应商'
                    : value.model
                      ? '重新选择模型'
                      : '请选择模型'}
              </option>
            )}
            {choices.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </Select>
        </label>
      </div>
      {issue && (
        <p className="field-hint" role="status">
          读取模型目录失败。{issue}{' '}
          <button type="button" className="inline-link" onClick={() => setRevision((n) => n + 1)}>
            重试
          </button>
        </p>
      )}
      {settings && (
        <ConnectionDialog
          initialProvider={primaryModels.find((id) => id === value.provider)}
          onClose={() => {
            setSettings(false);
            setRevision((n) => n + 1);
          }}
        />
      )}
    </div>
  );
}
