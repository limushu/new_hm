import { useCallback, useEffect, useId, useMemo, useState, type CSSProperties } from 'react';
import { usePopover } from '../../components/usePopover';
import {
  modelChat,
  type Connection,
  type ContextBudget,
  type WechatIntent,
} from '../../services/modelChat';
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
  workspaceRead = false,
  wechat?: WechatIntent,
  specialized = false,
) {
  const draft = useMemo(
    () => ({
      caseId,
      provider: service.id,
      connection: service.profile,
      conversationId,
      caseAgent,
      specialized,
      workspaceRead,
      wechat,
      textBytes: new TextEncoder().encode(composeAssistantText(question, refs)).length,
      files: refs.flatMap((part) => (part.file ? [part.file] : [])),
    }),
    [
      caseId,
      service.id,
      service.profile,
      conversationId,
      caseAgent,
      specialized,
      workspaceRead,
      wechat,
      question,
      refs,
    ],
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
  windowTokens,
  hasDraft,
}: {
  budget?: ContextBudget;
  pending: boolean;
  hasDraft: boolean;
  windowTokens?: number | null;
}) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const { anchor, popup } = usePopover(open, close, 310);
  const id = useId();
  const web = budget?.mode === 'providerSession';
  const model = web ? null : budget?.lastModel;
  const total =
    model?.totalTokens ??
    (model?.outputTokens != null ? model.inputTokens + model.outputTokens : undefined);
  const limit = model?.windowTokens || windowTokens;
  const measured = total != null && limit != null && limit > 0;
  const modelLabel = measured
    ? share(total, limit)
    : total != null
      ? number.format(total) + ' tokens'
      : model
        ? number.format(model.inputTokens) + ' 输入 tokens'
        : undefined;
  const local = (budget?.inputBytes ?? 0) + (budget?.historyBytes ?? 0);
  const showLocal = !!budget && (!model || hasDraft);
  const label = showLocal ? '本机 ' + share(local, budget.limitBytes) : (modelLabel ?? '读取中');
  const fill = showLocal
    ? (100 * local) / budget.limitBytes
    : measured
      ? (100 * total) / limit
      : undefined;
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
          data-unknown={fill == null || undefined}
          data-local={showLocal || undefined}
          style={
            fill != null ? ({ '--fill': Math.min(100, fill) + '%' } as CSSProperties) : undefined
          }
          aria-hidden="true"
        />
        <span className="ca-sr">上下文</span>
        <span className="ca-meter-reading">{label}</span>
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
          <strong>上下文用量</strong>
          {model ? (
            <>
              <div className="ca-meter-stat">
                <span>上一轮模型实测</span>
                <b>{modelLabel}</b>
              </div>
              <small>
                {number.format(model.inputTokens)} 输入
                {model.outputTokens != null &&
                  ' + ' + number.format(model.outputTokens) + ' 输出'}{' '}
                tokens
              </small>
              <p>
                {limit ? '窗口容量 ' + number.format(limit) + ' tokens' : '服务未提供窗口容量'}
                {measured && ' · 当时剩余 ' + number.format(Math.max(0, limit - total)) + ' tokens'}
              </p>
              <p>
                用量来自上一轮回执，窗口容量来自对应模型的回执、目录或已知规格。当前草稿计入下方本机预算。
              </p>
            </>
          ) : (
            <p>
              {web
                ? '智合网页连接未提供模型 token 用量或窗口容量。'
                : limit
                  ? '模型窗口 ' + number.format(limit) + ' tokens，等待首份用量回执。'
                  : '服务暂未返回模型用量；下方为本机当前准备发送的内容。'}
            </p>
          )}
          {pending && <p>本轮处理中，完成后更新读数。</p>}
          {budget && (
            <section className="ca-meter-local">
              <strong>本机发送预算</strong>
              <progress
                aria-label="本机发送预算"
                value={Math.min(local, budget.limitBytes)}
                max={budget.limitBytes}
              />
              <p>
                {number.format(local)} / {number.format(budget.limitBytes)} 字节
              </p>
              <p>
                本轮输入 {number.format(budget.inputBytes)} 字节 · 带入历史{' '}
                {number.format(budget.historyBytes)} 字节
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
            </section>
          )}
        </div>
      )}
    </div>
  );
}
