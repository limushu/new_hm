import stats from '@deepseek-ai/dsh-client-ui-chat/src/client/chat/StatsPills.module.css';
import { contextOccupancy } from '@deepseek-ai/dsh-client-ui-conversation/src/client/context-occupancy.ts';
import { useState } from 'react';
import { ChartNoAxesColumn, Database, CircleGauge } from 'lucide-react';
import Dialog from '../../../components/Dialog';
import { chatGptPlan } from '../../../services/modelChat';
import type { Usage, Totals } from '../../../services/dsh';
import './usage.css';

function number(n?: number) {
  return n == null ? '暂无' : n.toLocaleString('zh-CN');
}
function input(t: Totals) {
  return t.uncachedInputTokens + t.cacheReadTokens + t.cacheWriteTokens;
}
function reasoning(t: Totals) {
  if (!t.reasoningCalls) return '未提供';
  const n = number(t.reasoningTokens);
  return t.reasoningCalls === t.calls ? n : n + '（部分）';
}
function hit(t?: Totals) {
  return t && input(t) ? ((100 * t.cacheReadTokens) / input(t)).toFixed(2) + '%' : '暂无';
}
type Props = {
  data?: Usage | null;
  open?: 'usage' | 'context';
  show: (mode?: 'usage' | 'context') => void;
  account: boolean;
  limit?: number | null;
};
export function UsageBar({ data, open, show, account, limit }: Props) {
  const [issue, report] = useState('');
  const current = data?.turn;
  const context = data?.context;
  const occupied = context?.projectedTokens ?? context?.pressureTokens;
  // The SDK uses a fallback window when a provider reports no limit.
  // Do not present a guessed capacity as a measured provider limit.
  const windowTokens = limit;
  const occupancy = windowTokens
    ? contextOccupancy({ ...context, contextWindow: windowTokens })
    : null;
  const percent = occupancy ? occupancy.percent + '%' : undefined;
  return (
    <>
      <div className="assistant-usage">
        <div className={stats.anchor}>
          <button
            className={stats.pill}
            aria-haspopup="dialog"
            aria-expanded={open === 'usage'}
            type="button"
            title="本次提问含子任务，点击查看明细"
            onClick={() => show('usage')}
          >
            <ChartNoAxesColumn size={14} />
            {current?.calls ? (
              <>
                {current.calls} 次调用
                <span>未缓存 {number(current.uncachedInputTokens)}</span>
                <Database size={14} />
                缓存命中 {hit(current)}
              </>
            ) : (
              '用量明细'
            )}
            {data?.partial ? ' *' : ''}
          </button>
        </div>
        <div className={stats.anchor}>
          <button
            className={stats.pill}
            aria-haspopup="dialog"
            aria-expanded={open === 'context'}
            type="button"
            title="查看当前主会话的上下文"
            onClick={() => show('context')}
          >
            <CircleGauge size={14} />
            上下文{occupied == null ? '' : ' ' + number(occupied)}
            {percent ? ' · ' + percent : ''}
          </button>
        </div>
      </div>
      {open && (
        <Dialog
          title={open === 'usage' ? '模型用量' : '主会话上下文'}
          className="assistant-usage-detail"
          onClose={() => show()}
          showFooter={false}
        >
          {open === 'usage' ? (
            <>
              {data?.session.calls ? (
                <>
                  <table>
                    <thead>
                      <tr>
                        <th>用量明细</th>
                        <th>最近一次提问</th>
                        <th>整个会话</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(
                        [
                          ['模型调用', (t) => number(t.calls)],
                          ['其中子任务调用', (t) => number(t.childCalls)],
                          ['其中上下文压缩调用', (t) => number(t.compactionCalls)],
                          ['工具调用 / 失败', (t) => number(t.tools) + ' / ' + number(t.failures)],
                          ['重试事件', (t) => number(t.retries)],
                          ['缓存命中率', hit],
                          ['输入合计', (t) => number(input(t))],
                          ['未缓存输入', (t) => number(t.uncachedInputTokens)],
                          ['缓存读取', (t) => number(t.cacheReadTokens)],
                          ['缓存写入', (t) => number(t.cacheWriteTokens)],
                          ['输出', (t) => number(t.outputTokens)],
                          ['其中推理', reasoning],
                          ['合计 Token', (t) => number(input(t) + t.outputTokens)],
                        ] as [string, (t: Totals) => string][]
                      ).map(([label, value]) => (
                        <tr key={label}>
                          <th>{label}</th>
                          <td>{value(data.turn)}</td>
                          <td>{value(data.session)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <p>
                    模型调用和 Token
                    只统计有用量回执的请求。子任务和上下文压缩均已计入总数，子任务也可能触发压缩。
                    推理已计入输出。“部分”表示只有部分请求提供了推理明细。缓存命中率按缓存读取量占总输入的比例计算。
                  </p>
                </>
              ) : (
                <p>还没有收到模型用量数据。</p>
              )}
              <p>套餐扣额以服务商记录为准。</p>
              {account && (
                <button
                  className="account-usage"
                  onClick={() => void chatGptPlan.usage().catch((e) => report(String(e)))}
                >
                  查看 ChatGPT 套餐用量 ↗
                </button>
              )}
              {issue && <p role="alert">{issue}</p>}
            </>
          ) : (
            <>
              <p>
                当前预计占用 {number(occupied)}
                {percent ? '（' + percent + '）' : ''}
              </p>
              <p>模型窗口 {number(windowTokens ?? undefined)} Token</p>
              <p>
                上次请求占用 {number(context?.pressureTokens)}
                。上下文随对话和工具结果变化，子任务各自使用独立窗口。
              </p>
            </>
          )}
          {data?.partial && <p role="status">部分用量记录无法读取，以上仅汇总可用记录。</p>}
        </Dialog>
      )}
    </>
  );
}
