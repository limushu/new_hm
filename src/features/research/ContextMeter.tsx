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

type Trace = { onNote?: (version: string) => void };

const noteReasons = {
  count: '已选满 6 条',
  size: '超过 4 KB 要点预算',
  changed: '授权或版本有变，已撤下本组',
  request: '本轮剩余空间不足',
};

function IncludedNotes({ notes, onNote }: { notes: ContextBudget['notes'] } & Trace) {
  if (!notes || (!notes.versions.length && !notes.omitted)) return null;
  const link = (version: string) =>
    onNote ? (
      <button
        type="button"
        onClick={() => onNote(version)}
        aria-label={'查看要点出处 ' + version.slice(0, 8)}
      >
        <code>{version.slice(0, 8)}</code>
      </button>
    ) : (
      <code>{version.slice(0, 8)}</code>
    );
  return (
    <div className="ca-meter-notes">
      <p>
        本案要点 {notes.versions.length} 条 · {number.format(notes.bytes)} 字节
      </p>
      {notes.versions.map((version) => (
        <span key={version}>{link(version)}</span>
      ))}
      {notes.omitted > 0 && (
        <details>
          <summary>未带入 {notes.omitted} 条</summary>
          {notes.exclusions?.map(({ version, reason }) => (
            <div key={version}>
              {link(version)} <small>{noteReasons[reason]}</small>
            </div>
          ))}
          {notes.omitted > (notes.exclusions?.length ?? 0) && (
            <small>另有 {notes.omitted - (notes.exclusions?.length ?? 0)} 条仅保留数量</small>
          )}
        </details>
      )}
    </div>
  );
}
function GuideReceipt({ guide }: Pick<ContextBudget, 'guide'>) {
  if (!guide) return null;
  return (
    <>
      {guide.mode === 'tools' && <p>已保留工具说明，省略产品帮助。</p>}
      {guide.mode === 'omitted' && (
        <p className="ca-meter-over">空间不足，未带入工具目录。需要申请新操作时，请减少引用。</p>
      )}
      {guide.statusOmitted && <p>空间不足，未带入办理计划或近期操作状态。</p>}
      {!!guide.statusBytes && (
        <p>
          办理计划和近期操作状态 {number.format(guide.statusBytes)} 字节，未带入审核框改写的正文。
        </p>
      )}
      {guide.transferOmitted && <p>空间不足，未带入切换模型前的问答摘录。</p>}
      {guide.transferBytes > 0 && (
        <p>切换模型前的问答摘录 {number.format(guide.transferBytes)} 字节</p>
      )}
    </>
  );
}
function StepReceipts({ steps, onNote }: { steps: ContextBudget['lastSteps'] } & Trace) {
  if (!steps?.length) return null;
  return (
    <details className="ca-meter-steps">
      <summary>上轮实际请求 · {steps.length} 步</summary>
      {steps.map((step, index) => (
        <section key={index}>
          <strong>
            第 {index + 1} 步 · {step.delegated ? '研究专家' : '主办模型'}
          </strong>
          <p>
            {step.providerSession
              ? '服务端维护历史'
              : `带入历史 ${step.includedTurns} 轮，省略 ${step.omittedTurns} 轮`}
          </p>
          <p>
            本机文字 {number.format(step.inputBytes + step.historyBytes)} 字节
            {step.toolTurns > 0 && `，含 ${step.toolTurns} 轮工具交互`}
          </p>
          {step.elapsedMs != null && (
            <p>
              模型耗时 {number.format(step.elapsedMs)} 毫秒
              {step.retries ? ' · 连接重试 ' + step.retries + ' 次' : ''}
            </p>
          )}
          {step.summary && (
            <p>
              {step.summary.manual ? '已按设定压缩' : '已自动压缩'} · 第{' '}
              {step.summary.turns.join('、')} 轮摘录 · {number.format(step.summary.bytes)} 字节
            </p>
          )}
          {step.reduction && (
            <p>
              已压缩第 {step.reduction.steps.join('、')} 步的工具记录，少带入{' '}
              {number.format(step.reduction.savedBytes)} 字节。原问题和当前结果保留。
            </p>
          )}
          {step.action && <span>调用工具 · {step.action}</span>}
          <GuideReceipt guide={step.guide} />
          <IncludedNotes notes={step.notes} onNote={onNote} />
          {step.files.map((file, i) => (
            <p key={i}>
              {file.name} <code>{file.version}</code>
            </p>
          ))}
          {step.usage && (
            <small>
              模型回执 · 输入 {number.format(step.usage.inputTokens)}
              {step.usage.outputTokens != null &&
                ' / 输出 ' + number.format(step.usage.outputTokens)}{' '}
              tokens
            </small>
          )}
        </section>
      ))}
    </details>
  );
}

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
  noteRevision = 0,
  planOnly = false,
  model?: string,
) {
  const draft = useMemo(
    () => ({
      caseId,
      provider: service.id,
      connection: service.profile,
      conversationId,
      ...(planOnly ? { planOnly: true } : {}),
      caseAgent,
      specialized,
      workspaceRead,
      wechat,
      skill: refs.find((r) => r.skill)?.skill,
      noteQuery: !specialized
        ? Array.from(question.trim().slice(0, 512)).slice(0, 256).join('')
        : undefined,
      textBytes: new TextEncoder().encode(composeAssistantText(question, refs)).length,
      localFiles: refs.flatMap((part) => (part.local ? [part.local] : [])),
      files: refs.flatMap((part) => (part.file ? [part.file] : [])),
    }),
    [
      caseId,
      service.id,
      service.profile,
      planOnly,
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
      void modelChat.contextBudget(draft, model).then(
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
  }, [draft, paused, turnCount, noteRevision, model]);
  const previous = result?.draft;
  if (
    !previous ||
    previous.caseId !== caseId ||
    previous.provider !== service.id ||
    previous.caseAgent !== caseAgent ||
    previous.specialized !== specialized ||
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
  onNote,
  pending,
  windowTokens,
  hasDraft,
}: Trace & {
  budget?: ContextBudget;
  pending: boolean;
  hasDraft: boolean;
  windowTokens?: number | null;
}) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const { anchor, popup } = usePopover(open, close, 310);
  const id = useId();
  const trace = onNote
    ? (version: string) => {
        close();
        onNote(version);
      }
    : undefined;
  const web = budget?.mode === 'providerSession';
  const model = budget?.lastModel;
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
  const over = !!budget && local > budget.limitBytes;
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
        data-over={over || undefined}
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
                <span>上轮最后一次模型回执</span>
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
              <p>窗口容量按模型回执或已知规格显示。草稿另计。</p>
            </>
          ) : (
            <p>
              {web
                ? '此连接由服务端维护历史，未返回模型用量。'
                : limit
                  ? '模型窗口 ' + number.format(limit) + ' tokens，等待首份用量回执。'
                  : '服务暂未返回模型用量。'}
            </p>
          )}
          {budget && <StepReceipts steps={budget.lastSteps} onNote={trace} />}
          {pending && <p>本轮处理中，完成后更新读数。</p>}
          {budget && (
            <section className="ca-meter-local">
              <strong>本机发送预算</strong>
              {budget.specialized && (
                <p>仅预估草稿。研究委托和原件审阅分步计算，完成后可查看实际请求。</p>
              )}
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
              <IncludedNotes notes={budget.notes} onNote={trace} />
              {budget.toolBytes > 0 && (
                <p>其中工具说明与台账 {number.format(budget.toolBytes)} 字节</p>
              )}
              {budget.fileTextBytes > 0 && (
                <p>其中文本附件 {number.format(budget.fileTextBytes)} 字节</p>
              )}
              <GuideReceipt guide={budget.guide} />
              {!budget.specialized && budget.guide?.mode !== 'omitted' && (
                <p>
                  {budget.directoryBytes > 0
                    ? (budget.guide?.mode === 'tools' ? '其中工具说明 ' : '其中功能索引 ') +
                      number.format(
                        budget.directoryBytes -
                          (budget.guide?.transferBytes ?? 0) -
                          (budget.guide?.statusBytes ?? 0),
                      ) +
                      ' 字节'
                    : '已优先保留问题和引用，省略功能索引。'}
                </p>
              )}
              {!web && (
                <p>
                  带入最近 {budget.includedTurns} 轮
                  {budget.omittedTurns > 0 && '，另有 ' + budget.omittedTurns + ' 轮保留在历史中'}。
                </p>
              )}
              {budget.summary && (
                <p>
                  {budget.summary.manual ? '手动压缩' : '自动压缩'} · 另带入{' '}
                  {budget.summary.turns.length} 轮摘录，共 {number.format(budget.summary.bytes)}{' '}
                  字节。
                  {budget.summary.missing > 0 && '还有 ' + budget.summary.missing + ' 轮未带入。'}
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
