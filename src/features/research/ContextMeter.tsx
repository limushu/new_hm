import { useCallback, useEffect, useId, useMemo, useState, type CSSProperties } from 'react';
import { usePopover } from '../../components/usePopover';
import { modelChat, type Connection, type ContextBudget } from '../../services/modelChat';
import { composeAssistantText, type ContextPart } from './caseAssistant';
import './context-meter.css';

export function useContextBudget(
  caseId: string,
  service: Connection,
  conversationId: string | null,
  caseAgent: boolean,
  question: string,
  refs: ContextPart[],
  turnCount: number,
  paused: boolean,
) {
  const draft = useMemo(
    () => ({
      caseId,
      provider: service.id,
      connection: service.profile,
      conversationId,
      caseAgent,
      textBytes: new TextEncoder().encode(composeAssistantText(question, refs)).length,
      files: refs.flatMap((part) => (part.file ? [part.file] : [])),
    }),
    [caseId, service.id, service.profile, conversationId, caseAgent, question, refs],
  );
  const [result, setResult] = useState<{
    draft: typeof draft;
    turnCount: number;
    budget?: ContextBudget;
  }>();
  useEffect(() => {
    if (paused) return;
    let live = true;
    const timer = setTimeout(() => {
      void modelChat.contextBudget(draft).then(
        (budget) => {
          if (live) setResult({ draft, turnCount, budget });
        },
        () => {
          if (live) setResult({ draft, turnCount });
        },
      );
    }, 100);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [draft, paused, turnCount]);
  const previous = result?.draft;
  if (
    !previous ||
    previous.caseId !== caseId ||
    previous.provider !== service.id ||
    previous.connection !== service.profile ||
    previous.conversationId !== conversationId
  )
    return undefined;
  return result?.budget;
}

const number = new Intl.NumberFormat('zh-CN');
function share(used: number, limit: number) {
  if (used > 0 && used < limit / 100) return '<1%';
  return Math.round((used / limit) * 100) + '%';
}
export default function ContextMeter({
  budget,
  pending,
}: {
  budget?: ContextBudget;
  pending: boolean;
}) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const { anchor, popup } = usePopover(open, close, 310);
  const id = useId();
  const web = budget?.mode === 'providerSession';
  const model = web ? null : budget?.lastModel;
  const used = model?.totalTokens;
  const limit = model?.windowTokens;
  const measured = used != null && !!limit && limit > 0;
  const label = measured
    ? share(used, limit)
    : model
      ? number.format(used ?? model.inputTokens) + ' tokens'
      : web
        ? '未提供'
        : '待回执';
  const local = (budget?.inputBytes ?? 0) + (budget?.historyBytes ?? 0);
  return (
    <div className="ca-meter" ref={anchor}>
      <button
        type="button"
        className="ca-meter-toggle"
        aria-label={'模型上下文，' + label}
        title="查看模型上下文"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => setOpen(!open)}
      >
        <span
          className="ca-meter-ring"
          data-unknown={!measured || undefined}
          style={
            measured
              ? ({ '--fill': Math.min(100, (used / limit) * 100) + '%' } as CSSProperties)
              : undefined
          }
          aria-hidden="true"
        />
        <span className="ca-meter-kind">上下文</span>
        <span>{label}</span>
      </button>
      {open && (
        <div
          id={id}
          ref={popup}
          popover="manual"
          className="ca-meter-panel"
          role="region"
          aria-label="上下文用量明细"
        >
          <strong>模型上下文</strong>
          {model ? (
            <>
              <div className="ca-meter-stat">
                <span>最近一次模型调用</span>
                <b>{label}</b>
              </div>
              <small>
                {number.format(model.inputTokens)} 输入
                {model.outputTokens != null &&
                  ' + ' + number.format(model.outputTokens) + ' 输出'}{' '}
                tokens
              </small>
              <p>
                {limit ? '窗口容量 ' + number.format(limit) + ' tokens' : '窗口容量未知'}
                {measured && ' · 当时剩余 ' + number.format(Math.max(0, limit - used)) + ' tokens'}
              </p>
              <p>来自服务方回执。当前草稿和下一次调用将带入的材料尚未计入。</p>
            </>
          ) : (
            <p>
              {web
                ? '智合网页连接未提供模型 token 用量或窗口容量。'
                : '收到服务方的用量回执后显示。'}
            </p>
          )}
          {pending && <p>本轮处理中，完成后更新读数。</p>}
          {budget && (
            <details className="ca-meter-local">
              <summary>本机发送预算</summary>
              <p>
                {number.format(local)} / {number.format(budget.limitBytes)} 字节
              </p>
              {!web && (
                <p>
                  带入最近 {budget.includedTurns} 轮
                  {budget.omittedTurns > 0 && '，另有 ' + budget.omittedTurns + ' 轮保留在历史中'}。
                </p>
              )}
              {local > budget.limitBytes && (
                <p className="ca-meter-over">
                  超出 {number.format(local - budget.limitBytes)} 字节，请缩短问题或摘录。
                </p>
              )}
            </details>
          )}
        </div>
      )}
    </div>
  );
}
