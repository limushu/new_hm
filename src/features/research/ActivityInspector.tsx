import { useEffect, useRef, useState } from 'react';
import {
  modelHistory,
  type ActivityCommand,
  type ActivityReport,
  type Measurement,
} from '../../services/modelChat';
import { errorMessage } from '../../services/errors';
import './activity-inspector.css';

const kinds = { runtime: '会话执行', model: '模型尝试', tool: '工具处理' };
const states = {
  complete: '完成',
  length: '截断',
  waiting: '等待',
  stopped: '停止',
  failed: '失败',
  blocked: '受阻',
  denied: '已拒绝',
  prepared: '已准备',
  review: '待确认',
};
const access = {
  once: '仅一次',
  denied: '拒绝',
  selected: '本轮选定',
  remembered: '沿用授权',
  local: '本机预览',
  timed: '30 分钟',
  scope: '当前范围',
  review: '需确认',
};
const labels: Record<string, string> = {
  turn: '新请求',
  resume: '恢复原请求',
  compatible: '自定义模型',
  other: '其他',
  'zhihe-main': '智合',
  'case.parties': '当事人',
  'case.materials': '材料列表',
  'case.read': '阅读材料',
  'case.tasks': '待办',
  'case.find': '检索材料',
  'case.history.search': '历史问答',
  'case.evidence.compare': '证据对照',
  'case.evidence.search': '证据摘录',
  'case.overview': '案件概览',
  'case.timeline': '案情时间线',
  'plan.update': '办理计划',
  'resource.read': '资料库摘录',
  'resource.collect': '整理资料',
  'resource.inventory': '盘点',
  'resource.compose': '文书草稿',
  'skill.load': '选用技能',
};
const integer = new Intl.NumberFormat('zh-CN');
function total(rows: Measurement[], get: (r: Measurement) => number) {
  return rows.reduce((sum, r) => sum + get(r), 0);
}
function Summary({ kind, entries }: { kind: Measurement['kind']; entries: Measurement[] }) {
  const rows = entries.filter((e) => e.kind === kind);
  const failed = rows.filter((v) => v.status === 'failed').length;
  const done = rows.filter((r) =>
    ['failed', 'complete', 'length', 'prepared', 'review'].includes(r.status),
  ).length;
  return (
    <div>
      <span>{kinds[kind]}</span>
      <span>{rows.length} 次</span>
      <span>{integer.format(total(rows, (e) => e.elapsedMs))} ms</span>
      <span>
        {failed} 失败 · {done ? ((100 * failed) / done).toFixed(1) + '%' : '—'}
      </span>
    </div>
  );
}
type Props = { caseId: string; session: string; count: number; go: (n: number) => void };
export default function ActivityInspector({ caseId, session, count, go }: Props) {
  const [report, setReport] = useState<ActivityReport>();
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [message, setMessage] = useState('');
  const [issue, setIssue] = useState('');
  const [size, setSize] = useState(40);
  const version = useRef(0);
  async function run(command: ActivityCommand | 'export') {
    const seq = ++version.current;
    setBusy(true);
    setMessage('');
    setIssue('');
    setConfirm(false);
    try {
      if (command === 'export') {
        if (!report) return;
        const saved = await modelHistory.exportActivity(caseId, session, report.digest);
        if (seq === version.current) setMessage(saved ? '已导出脱敏记录' : '已取消导出');
      } else {
        const data = await modelHistory.activity(caseId, session, command);
        if (!data) throw Error('无法读取本机记录');
        if (seq === version.current) setReport(data);
      }
    } catch (e) {
      if (seq === version.current) setIssue(errorMessage(e));
    } finally {
      if (seq === version.current) setBusy(false);
    }
  }
  useEffect(() => {
    void run({ action: 'inspect' });
    return () => {
      version.current++;
    };
  }, [caseId, session, count]);
  const rows = report?.entries ?? [];
  const calls = rows.filter((r) => r.kind === 'model');
  const measured = calls.filter((r) => r.usage);
  const known = measured.filter(
    (r) => r.usage?.totalTokens != null || r.usage?.outputTokens != null,
  );
  return (
    <div className="ca-activity" role="region" aria-label="本机会话运行记录">
      {!!issue && <p role="alert">{issue}</p>}
      {!!message && <p role="status">{message}</p>}
      <div className="ca-activity-buttons">
        <button type="button" disabled={busy} onClick={() => void run({ action: 'inspect' })}>
          刷新
        </button>
        {report && (
          <>
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void run({ action: 'set', enabled: !report.enabled, version: report.version })
              }
            >
              {report.enabled ? '暂停记录' : '恢复记录'}
            </button>
            <button
              type="button"
              disabled={busy || !rows.length}
              onClick={() => void run('export')}
            >
              导出脱敏记录
            </button>
            <button type="button" disabled={busy || !rows.length} onClick={() => setConfirm(true)}>
              清空记录
            </button>
          </>
        )}
      </div>
      {confirm && report && (
        <div className="ca-activity-buttons">
          <p>清空本次会话的运行统计，保留问答和原办理记录。此操作无法撤销。</p>
          <button type="button" onClick={() => setConfirm(false)}>
            取消
          </button>
          <button
            type="button"
            onClick={() => void run({ action: 'clear', version: report.version })}
          >
            确认清空
          </button>
        </div>
      )}
      {report && (
        <>
          <div className="ca-metric-summaries">
            {(['runtime', 'model', 'tool'] as const).map((kind) => (
              <Summary key={kind} kind={kind} entries={rows} />
            ))}
          </div>
          {!!calls.length && (
            <p>
              模型用量 ·{' '}
              {known.length
                ? integer.format(
                    total(
                      known,
                      (e) => e.usage!.totalTokens ?? e.usage!.inputTokens + e.usage!.outputTokens!,
                    ),
                  ) + ' tokens'
                : '未提供总量'}
              （{known.length}/{calls.length} 次可核）
            </p>
          )}
          <details>
            <summary>记录范围与统计口径</summary>
            <p>
              本机保留最近 {report.limit}{' '}
              条。导出当前列表的全部记录，包含轮次、服务或工具类别、状态、权限、耗时和回报用量。无原文、路径、设备凭据及会话标识。
            </p>
            <p>
              执行耗时包含模型和工具耗时，每次恢复单列。失败率按失败次数除以已返回结果和失败次数计算，等待、拒绝、受阻和停止单列。未产生回执的用量不估算。
            </p>
          </details>
          {!rows.length && <p>暂无运行记录</p>}
          {rows
            .slice(-size)
            .reverse()
            .map((r, i) => (
              <button
                key={i}
                type="button"
                disabled={!r.turn}
                className="ca-measure"
                onClick={() => {
                  if (r.turn) go(r.turn);
                }}
              >
                <span>
                  {r.turn ? '第 ' + r.turn + ' 轮' : '未入历史'} · {labels[r.label] ?? r.label} ·{' '}
                  {states[r.status]}
                </span>
                <small>
                  {integer.format(r.elapsedMs)} ms
                  {r.authorization ? ' · ' + access[r.authorization] : ''}
                  {r.retries ? ' · 重试 ' + r.retries : ''}
                  {r.usage
                    ? ' · 输入 ' +
                      r.usage.inputTokens +
                      (r.usage.outputTokens != null ? ' · 输出 ' + r.usage.outputTokens : '')
                    : ''}
                </small>
              </button>
            ))}
          {size < rows.length && (
            <button type="button" onClick={() => setSize(size + 40)}>
              更多记录
            </button>
          )}
        </>
      )}
    </div>
  );
}
