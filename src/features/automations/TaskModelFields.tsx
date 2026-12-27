import { useEffect, useState } from 'react';
import { Settings2 } from 'lucide-react';
import Select from '../../components/Select';
import Button from '../../components/Button';
import { modelChat, type ModelChoice } from '../../services/modelChat';
import { errorMessage } from '../../services/errors';
import { ConnectionDialog } from '../research/ResearchSettings';
import { primaryModels } from '../../services/research';
import { taskProviders } from './taskModels';
import type { DigestPlanner } from '../../platform/scheduledTasks';

export default function TaskModelFields({
  value,
  change,
  ready,
  digest = false,
}: {
  value: DigestPlanner;
  change: (v: DigestPlanner) => void;
  ready: (v: boolean) => void;
  digest?: boolean;
}) {
  const [services, setServices] = useState<Awaited<ReturnType<typeof taskProviders>>>([]);
  const [catalog, setCatalog] = useState<{
    service: (typeof services)[number];
    choices: ModelChoice[];
  }>();
  const [settings, setSettings] = useState(false);
  const [revision, setRevision] = useState(0);
  const [issue, setIssue] = useState('');
  const [loading, setLoading] = useState(true);
  const service = services.find((s) => s.provider === value.provider);
  const access = service?.access;
  const choices = catalog && catalog.service === service ? catalog.choices : [];
  useEffect(() => {
    let live = true;
    setLoading(true);
    setServices([]);
    setIssue('');
    void taskProviders(digest)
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
        } else if (!value.connection) {
          const status = rows.find((row) => row.provider === value.provider)?.access;
          if (status?.connection)
            change({
              provider: value.provider,
              connection: status.connection,
              model: status.model,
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
  }, [revision, digest]);
  useEffect(() => {
    let live = true;
    setCatalog(undefined);
    if (access?.status !== 'ready' || !access.connection || !service) return;
    const fallback = access.model
      ? [{ id: access.model, name: access.model, connection: access.connection }]
      : [];
    if (fallback.length) setCatalog({ service, choices: fallback });
    setIssue('');
    void modelChat
      .choices(service.provider, access.connection)
      .then((list) => {
        if (!live) return;
        setCatalog({
          service,
          choices: [
            ...list,
            ...fallback.filter((current) => !list.some((item) => item.id === current.id)),
          ],
        });
        const [only] = list;
        if (!value.model && list.length === 1 && only.connection === value.connection)
          change({ provider: service.provider, connection: only.connection, model: only.id });
      })
      .catch((e) => {
        if (live) setIssue(errorMessage(e));
      });
    return () => {
      live = false;
    };
  }, [service]);
  const selected = choices.find(
    (m) => m.connection === value.connection && m.id === (value.model || access?.model),
  );
  const valid = !loading && !!selected && access?.status === 'ready';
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
            disabled={loading}
            value={value.provider}
            onValueChange={(id) => {
              setIssue('');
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
            disabled={loading || !choices.length}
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
      {!issue && !loading && service && access?.status !== 'ready' && (
        <p className="field-hint">
          {access?.status === 'loading' ? '正在恢复连接。' : '请在“管理连接”中连接此供应商。'}{' '}
          <button type="button" className="inline-link" onClick={() => setRevision((n) => n + 1)}>
            刷新状态
          </button>
        </p>
      )}
      {!loading &&
        value.connection &&
        value.model &&
        access?.status === 'ready' &&
        catalog?.service === service &&
        choices.length > 0 &&
        !selected && (
          <p className="field-hint" role="status">
            原连接或模型已更改，请重新选择具体模型。
          </p>
        )}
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
          initialProvider={
            value.provider === 'zhihe-main'
              ? value.provider
              : primaryModels.find((id) => id === value.provider)
          }
          onClose={() => {
            setSettings(false);
            setRevision((n) => n + 1);
          }}
        />
      )}
    </div>
  );
}
