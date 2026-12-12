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
  return !paused && result?.draft === draft && result.turnCount === turnCount
    ? result.budget
    : undefined;
}

const number = new Intl.NumberFormat('zh-CN');
function share(used: number, limit: number) {
  if (!used) return '0%';
  if (used < limit / 100) return '<1%';
  if (used > limit) return '超额';
  return Math.floor((used / limit) * 100) + '%';
}
function ring(used: number, limit: number) {
  return { '--fill': Math.min(100, (used / limit) * 100) + '%' } as CSSProperties;
}
export default function ContextMeter({
  budget,
  editing,
  pending,
}: {
  budget?: ContextBudget;
  editing: boolean;
  pending: boolean;
}) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const { anchor, popup } = usePopover(open, close, 294);
  const id = useId();
  const web = budget?.mode === 'providerSession';
  const model = budget?.lastModel;
  const modelPrimary = !editing && model?.windowTokens;
  const local = (budget?.inputBytes ?? 0) + (budget?.historyBytes ?? 0);
  const used = modelPrimary ? model.inputTokens : local;
  const limit = (modelPrimary ? model.windowTokens : budget?.limitBytes) ?? 0;
  const title = modelPrimary ? '上次模型输入' : web ? '本轮文字' : '提交文字';
  const label = budget && limit ? share(used, limit) : '—';
  const over = !!budget && local > budget.limitBytes;
  return (
    <div className="ca-meter" ref={anchor}>
      <button
        type="button"
        className="ca-meter-toggle"
        aria-label={
          '上下文用量，' + (budget ? title + ' ' + label : pending ? '正在处理' : '暂无读数')
        }
        title="查看上下文用量"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        data-over={over || undefined}
        onClick={() => setOpen(!open)}
      >
        <span
          className="ca-meter-ring"
          style={limit ? ring(used, limit) : undefined}
          aria-hidden="true"
        />
        <span className="ca-meter-kind">{budget ? title : '用量'}</span>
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
          <strong>上下文用量</strong>
          {budget ? (
            <>
              <div className="ca-meter-stat">
                <span>{web ? '本轮提交文字' : '下一次提交文字'}</span>
                <b>{share(local, budget.limitBytes)}</b>
              </div>
              <small>
                {number.format(local)} / {number.format(budget.limitBytes)} 字节
              </small>
              {web ? (
                <p>计入问题、摘录和本轮指令。原文件单独上传，服务方未提供模型窗口用量。</p>
              ) : (
                <>
                  <p>
                    本轮 {number.format(budget.inputBytes)} 字节，带入最近 {budget.includedTurns}{' '}
                    轮，共 {number.format(budget.historyBytes)} 字节。
                  </p>
                  {budget.omittedTurns > 0 && (
                    <p>另有 {budget.omittedTurns} 轮超出本次预算，仍可在历史对话中查看。</p>
                  )}
                  <div className="ca-meter-stat">
                    <span>上次模型输入</span>
                    <b>
                      {model?.windowTokens ? share(model.inputTokens, model.windowTokens) : '—'}
                    </b>
                  </div>
                  <small>
                    {model
                      ? number.format(model.inputTokens) +
                        (model.windowTokens
                          ? ' / ' + number.format(model.windowTokens) + ' tokens'
                          : ' tokens · 窗口大小未知')
                      : '尚无服务方用量回执'}
                  </small>
                </>
              )}
              {over && (
                <p className="ca-meter-over">
                  超出 {number.format(local - budget.limitBytes)} 字节，请缩短问题或摘录。
                </p>
              )}
            </>
          ) : (
            <p>{pending ? '正在处理本轮请求，完成后更新用量。' : '当前用量暂不可用。'}</p>
          )}
        </div>
      )}
    </div>
  );
}
