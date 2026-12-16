import { useEffect, useState } from 'react';
import { modelChat, type ToolInfo, type ToolScope } from '../../services/modelChat';
import { errorMessage } from '../../services/errors';
import './tool-directory.css';

const labels = { ready: '可用', ask: '可申请', closed: '未开放' };
function state(tool: ToolInfo) {
  return tool.available ? 'ready' : tool.requestable ? 'ask' : 'closed';
}
function conditions(tool: ToolInfo) {
  if (tool.blocked === 'plan') return '仅拟计划，执行工具已关闭';
  if (tool.blocked === 'settings') return '已在工作设置中停用';
  if (tool.available)
    return tool.question
      ? '需本人作答'
      : tool.progress
        ? '只记录进度'
        : tool.proposal
          ? '可以拟稿，执行另行确认'
          : '当前已允许';
  if (tool.requestable) return '使用前询问';
  if (tool.id.startsWith('workspace.')) return '在本会话的文件工作区选择文件夹并核对权限';
  if (tool.id.startsWith('mcp.')) return '在技能库的扩展页检查当前连接与授权';
  if (tool.id === 'work.results') return '当前会话需要已有分支结果';
  if (tool.id === 'case.evidence.search') return '在案件中先从办理记录整理摘录';
  if (tool.id === 'case.evidence.compare') return '进入案件后才能对照本案证据';
  if (tool.id.startsWith('resource.')) return '请检查资料库和关联的可用底本';
  if (tool.id === 'skill.load') return '请在技能库检查启用状态和适用范围';
  if (tool.id.startsWith('case.')) return '请检查当前所处案件与查阅范围';
  return '本轮未开放';
}
function kind(tool: ToolInfo) {
  return tool.progress
    ? '进度'
    : tool.question
      ? '询问用户'
      : tool.proposal
        ? '仅拟稿'
        : tool.publicSearch
          ? '公开检索'
          : '只读';
}

export default function ToolDirectory({
  scope,
  settings,
  permissions,
}: {
  scope?: ToolScope;
  settings?: () => void;
  permissions?: () => void;
}) {
  const [tools, setTools] = useState<ToolInfo[]>();
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
  const [error, setError] = useState('');
  const { caseId, caseRead = false, register = false, wechat } = scope ?? {};
  const {
    provider,
    model = '',
    connection,
    question = '',
    session = null,
    planOnly = false,
  } = scope?.draft ?? {};
  useEffect(() => {
    let live = true;
    setError('');
    setTools(undefined);
    const draft =
      provider && connection !== undefined
        ? { provider, model, connection, question, session, planOnly }
        : undefined;
    void modelChat.tools({ caseId, caseRead, register, wechat, draft }).then(
      (rows) => {
        if (live) setTools(rows);
      },
      (e) => {
        if (live) setError(errorMessage(e));
      },
    );
    return () => {
      live = false;
    };
  }, [
    caseId,
    caseRead,
    register,
    wechat,
    provider,
    model,
    connection,
    question,
    session,
    planOnly,
  ]);
  if (error) return <p role="alert">{error}</p>;
  if (!tools) return <p role="status">正在读取工具…</p>;
  const q = query.trim().toLowerCase().split(/\s+/u);
  const rows = tools.filter((t) => {
    if (filter !== 'all' && filter !== state(t)) return false;
    const value = [t.id, t.title, t.grant, kind(t), conditions(t)].join(' ').toLowerCase();
    return q.every((key) => value.includes(key));
  });
  return (
    <>
      <div className="ca-tool-filter">
        <input
          type="search"
          aria-label="搜索内置工具"
          placeholder="工具名、用途或编号"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <select
          aria-label="工具可用范围"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        >
          <option value="all">全部 {tools.length}</option>
          {Object.entries(labels).map(([value, label]) => (
            <option key={value} value={value}>
              {label} {tools.filter((t) => state(t) === value).length}
            </option>
          ))}
        </select>
      </div>
      <article className="privacy-policy capability-directory ca-tool-directory" tabIndex={0}>
        <div className="ca-tool-links">
          <strong>内置工具 · {rows.length} 项</strong>
          {permissions && (
            <button type="button" onClick={permissions}>
              管理授权
            </button>
          )}
          {settings && (
            <button type="button" onClick={settings}>
              工作设置
            </button>
          )}
        </div>
        <p>
          {scope?.draft
            ? (model || '当前连接') +
              ' · 按草稿和工作设置预览。临时授权与自动查阅可能省去重复询问。'
            : '显示已安装工具。连接模型后可在会话中核对本轮范围。'}{' '}
          查看清单不会授予权限。
        </p>
        {!rows.length && <p role="status">没有匹配项，请调整关键词或可用范围。</p>}
        {rows.map((t) => (
          <section key={t.id}>
            <h3>{t.title}</h3>
            <code>{t.id}</code>
            <span>
              {t.grant} · {kind(t)}
            </span>
            {scope && <span data-state={state(t)}>{conditions(t)}</span>}
          </section>
        ))}
        <p>
          交互对话中的微信发送、原件修订和外部服务调用需另行确认。功能索引还包含需你亲自操作的功能。
        </p>
      </article>
    </>
  );
}
