import { useEffect, useState } from 'react';
import Dialog from '../../components/Dialog';
import Button from '../../components/Button';
import { errorMessage } from '../../services/errors';
import {
  modelChat,
  type AgentReport,
  type Connection,
  type WorkSettings,
} from '../../services/modelChat';
import './agent-settings.css';

const defaults: WorkSettings = {
  role: null,
  rule: '',
  steps: null,
  planned: null,
  retry: null,
  disabled: [],
};
export default function AgentSettings({
  caseId,
  session,
  service,
  caseTitle,
  close,
}: {
  caseId: string;
  session: string | null;
  service: Connection;
  caseTitle?: string;
  close: () => void;
}) {
  const [report, setReport] = useState<AgentReport>();
  const [target, setTarget] = useState<'workspace' | 'local'>(caseTitle ? 'local' : 'workspace');
  const [error, setError] = useState('');
  const [reload, refresh] = useState(0);
  const { id: provider, profile: connection } = service;
  const route = { caseId, provider, connection, session };
  useEffect(() => {
    let active = true;
    setError('');
    setReport(undefined);
    modelChat
      .settings({ caseId, provider, connection, session }, { action: 'inspect' })
      .then((s) => {
        if (active) setReport(s);
      })
      .catch((e) => {
        if (active) setError(errorMessage(e));
      });
    return () => {
      active = false;
    };
  }, [caseId, provider, connection, session, reload]);
  const current = report?.[target];
  function update(values: Partial<WorkSettings>) {
    if (report && current) setReport({ ...report, [target]: { ...current, ...values } });
  }
  const inherited = target === 'local' ? '沿用个人设置' : '使用默认值';
  const role = report?.roles.find(([id]) => id === current?.role);
  const invalid =
    !!report &&
    [report.workspace, report.local].some(
      (item) =>
        item.steps !== null &&
        (item.steps < 1 || item.planned === null || item.steps > item.planned || item.planned > 24),
    );
  return (
    <Dialog
      title="工作设置"
      className="ca-agent-settings"
      submitLabel="保存设置"
      submitDisabled={!report || invalid}
      onClose={close}
      onSubmit={async () => {
        if (!report) return false;
        const { workspace, local, version } = report;
        try {
          await modelChat.settings(route, { action: 'save', workspace, local, version });
        } catch (e) {
          throw errorMessage(e);
        }
      }}
    >
      {error ? (
        <p role="alert">
          {error} <Button onClick={() => refresh((n) => n + 1)}>重试</Button>
        </p>
      ) : !report || !current ? (
        <p role="status">读取模型和本机设置…</p>
      ) : (
        <section className="ca-agent-options">
          <div>
            <strong>{[service.label, report.model].filter(Boolean).join(' · ')}</strong>
            <p>
              当前生效 · {report.effective.label} · {report.effective.source}
              <br />
              普通 {report.effective.steps} 步，分步 {report.effective.planned} 步，已停用{' '}
              {report.effective.disabled.length} 项工具
            </p>
          </div>
          <div className="ca-agent-scopes">
            <Button
              variant="ghost"
              aria-pressed={target === 'workspace'}
              onClick={() => setTarget('workspace')}
            >
              个人设置
            </Button>
            {caseTitle && (
              <Button
                variant="ghost"
                aria-pressed={target === 'local'}
                onClick={() => setTarget('local')}
              >
                本案设置
              </Button>
            )}
            <Button variant="ghost" onClick={() => update(defaults)}>
              重置此页
            </Button>
          </div>
          <div>
            <strong>{target === 'workspace' ? '当前账号的全部案件及独立对话' : caseTitle}</strong>
            <p>
              仅用于此连接和模型的交互提问。规则随问题发送。先应用个人设置，再应用本案设置，当前明确指示优先。停用工具在两处都有效。
            </p>
          </div>
          <label>
            工作角色
            <select
              value={current.role ?? ''}
              onChange={(e) => update({ role: e.target.value || null })}
            >
              <option value="">{inherited}</option>
              {report.roles.map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
            {role && <small>{role[2]}</small>}
          </label>
          <label>
            工作规则
            <textarea
              rows={3}
              maxLength={1200}
              value={current.rule}
              placeholder="例如，先列出来源有冲突的事实。请勿填写密码或密钥。"
              onChange={(e) => update({ rule: e.target.value })}
            />
          </label>
          <div>
            <label className="ca-settings-check">
              <input
                type="checkbox"
                checked={current.steps !== null}
                onChange={(e) =>
                  update(
                    e.target.checked
                      ? { steps: report.effective.steps, planned: report.effective.planned }
                      : { steps: null, planned: null },
                  )
                }
              />
              自定义执行上限
            </label>
            {current.steps !== null && (
              <div className="ca-settings-limits">
                <label>
                  普通任务
                  <input
                    type="number"
                    min={1}
                    max={24}
                    required
                    value={current.steps || ''}
                    onChange={(e) => update({ steps: Number(e.target.value) })}
                  />
                </label>
                <label>
                  分步任务
                  <input
                    type="number"
                    min={1}
                    max={24}
                    required
                    value={current.planned || ''}
                    onChange={(e) => update({ planned: Number(e.target.value) })}
                  />
                </label>
              </div>
            )}
            {invalid && (
              <p role="alert">
                请检查两页的执行上限。普通任务至少 1 步，分步任务至少与普通任务相同，最多 24 步。
              </p>
            )}
            <p>每轮最多办理指定步数，达到上限后请模型汇总。进度更新另计。</p>
          </div>
          <label>
            发送前连接失败
            <select
              value={current.retry === null ? '' : String(current.retry)}
              onChange={(e) =>
                update({ retry: e.target.value === '' ? null : e.target.value === 'true' })
              }
            >
              <option value="">{inherited}</option>
              <option value="true">最多重试两次</option>
              <option value="false">停止，不重试</option>
            </select>
          </label>
          {report.tools.some((t) => t.publicSearch) && (
            <details>
              <summary>公开检索来源</summary>
              <p>
                勾选可供助手选择的检索服务。每次联网前先核对接收网站和检索词，预览后再选择发给模型的结果。
              </p>
              {report.tools
                .filter((t) => t.publicSearch)
                .map((tool) => {
                  const locked = target === 'local' && report.workspace.disabled.includes(tool.id);
                  return (
                    <label className="ca-settings-check" key={tool.id}>
                      <input
                        type="checkbox"
                        disabled={locked}
                        checked={!locked && !current.disabled.includes(tool.id)}
                        onChange={(e) =>
                          update({
                            disabled: e.target.checked
                              ? current.disabled.filter((id) => id !== tool.id)
                              : [...current.disabled, tool.id],
                          })
                        }
                      />
                      <span>
                        {tool.title}
                        <small>{locked ? '个人已停用' : tool.id}</small>
                      </span>
                    </label>
                  );
                })}
            </details>
          )}
          <details>
            <summary>
              模型能力与工具 · {report.tools.filter((t) => !t.publicSearch).length} 项
            </summary>
            <p>
              {[
                report.capabilities.history === 'messages' ? '本机组织上下文' : '服务端会话',
                report.capabilities.streaming ? '流式答复' : '整段答复',
                report.capabilities.originals ? '可接收原件' : '不接收原件',
                report.capabilities.collectReply ? '可取回答复' : '中断后无法续收',
              ].join(' · ')}
            </p>
            <p>
              勾选表示允许发现。能否使用还取决于当前任务、设备支持和你的授权。未选中的扩展将从本轮可用工具中移除。
            </p>
            {report.tools
              .filter((t) => !t.publicSearch)
              .map((t) => {
                const fixed = !report.adjustable.includes(t.id);
                const restricted = target === 'local' && report.workspace.disabled.includes(t.id);
                return (
                  <label className="ca-settings-check" key={t.id}>
                    <input
                      type="checkbox"
                      disabled={fixed || restricted}
                      checked={!restricted && !current.disabled.includes(t.id)}
                      onChange={(e) =>
                        update({
                          disabled: e.target.checked
                            ? current.disabled.filter((id) => id !== t.id)
                            : [...current.disabled, t.id],
                        })
                      }
                    />
                    <span>
                      {t.title}
                      <small>
                        {t.id} ·{' '}
                        {fixed
                          ? '内置'
                          : restricted
                            ? '个人已停用'
                            : t.requestable
                              ? '按需确认'
                              : t.available
                                ? '可用'
                                : '按条件启用'}
                      </small>
                    </span>
                  </label>
                );
              })}
          </details>
          <p>保存时两页一并生效。重置后也要保存。修改不会授予工具权限，也不会改写已提交的请求。</p>
        </section>
      )}
    </Dialog>
  );
}
