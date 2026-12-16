import { copyPlainText } from '../../platform/clipboard';
import { citePassage, passageLocation, verifyPassage } from '../../services/sourceCitation';
import type { PdfLocation } from '../../services/pdfDocument';
import { useRef, useState } from 'react';
import { FileText, ArrowUpRight, ChevronDown, Copy, Check } from 'lucide-react';
import {
  modelChat,
  type AgentStep,
  type SkillUse,
  type SkillChoice,
  type RecallExcerpt,
  type Passage,
  type PassageAddress,
} from '../../services/modelChat';
import { errorMessage } from '../../services/errors';
import ResultViewer from './ResultViewer';

export function PassageLink({
  address,
  step,
  openMaterial,
  verified,
}: {
  verified?: (ok: boolean) => void;
  address: PassageAddress;
  step: AgentStep;
  openMaterial?: (id: string, location?: PdfLocation) => void;
}) {
  const [reading, setReading] = useState(false);
  const [current, setCurrent] = useState<Passage>();
  const [error, setError] = useState('');
  const [copyState, setCopyState] = useState<'ready' | 'pending' | 'done' | 'failed'>('ready');
  const copyButton = useRef<HTMLButtonElement>(null);
  const open = !!current || !!error;
  const busy = reading || copyState === 'pending';
  async function locate() {
    return verifyPassage(step.source, await modelChat.locate(address));
  }
  async function copyCitation() {
    if (!current || busy) return;
    setCopyState('pending');
    let checked: Passage;
    try {
      checked = await locate();
      if (checked.file.digest !== current.file.digest || checked.line !== current.line)
        throw Error('材料已变化，请重新核对原文。');
    } catch (e) {
      setCurrent(undefined);
      verified?.(false);
      setError(errorMessage(e));
      setCopyState('ready');
      return;
    }
    try {
      if (!copyButton.current?.getClientRects().length) {
        setCopyState('ready');
        return;
      }
      await copyPlainText(citePassage(checked));
      setCopyState('done');
    } catch {
      setCopyState('failed');
    }
  }
  async function toggle() {
    setError('');
    setCurrent(undefined);
    setCopyState('ready');
    if (open || busy) return;
    setReading(true);
    try {
      setCurrent(await locate());
      verified?.(true);
    } catch (e) {
      verified?.(false);
      setError(errorMessage(e));
    } finally {
      setReading(false);
    }
  }
  return (
    <>
      <button type="button" disabled={busy} aria-expanded={open} onClick={() => void toggle()}>
        <FileText size={14} />
        <span>{reading ? '正在核对原件…' : step.detail}</span>
        <ChevronDown size={14} />
      </button>
      {error && (
        <p className="ca-passage-error" role="alert">
          无法定位原文。{error} 下方保留当时的摘录。
        </p>
      )}
      {current && (
        <div className="ca-passage" role="region" aria-label="核对原文">
          <div>
            {current.library
              ? '已核对资料库留存副本'
              : current.textOnly
                ? '旧记录 · 仅正文摘要匹配'
                : '已核对原件版本'}{' '}
            · {passageLocation(current)}
          </div>
          <p>
            {current.before}
            <mark>{current.quote}</mark>
            {current.after}
          </p>
          <div className="ca-passage-actions">
            {!current.library && openMaterial && (
              <button
                type="button"
                onClick={() =>
                  openMaterial(
                    current.file.id,
                    current.page ? { page: current.page, digest: current.file.digest } : undefined,
                  )
                }
              >
                {current.page ? `打开第 ${current.page} 页` : '打开材料'}
                <ArrowUpRight size={13} />
              </button>
            )}
            <button
              type="button"
              ref={copyButton}
              disabled={busy}
              onClick={() => void copyCitation()}
            >
              {copyState === 'done' ? <Check size={13} /> : <Copy size={13} />}
              <span aria-live="polite">
                {copyState === 'pending'
                  ? '正在核对…'
                  : copyState === 'done'
                    ? '已复制引文'
                    : '复制引文'}
              </span>
            </button>
          </div>
          {copyState === 'failed' && <p role="alert">未能写入剪贴板，请选中原文复制。</p>}
        </div>
      )}
      {!current && <blockquote>{step.source?.quote}</blockquote>}
    </>
  );
}

type MethodPicker = { caseId: string; select: (skill: SkillChoice) => boolean; disabled: boolean };

function RepeatMethod({ use, picker }: { use: SkillUse; picker: MethodPicker }) {
  const [reading, setReading] = useState(false);
  const [error, setError] = useState('');
  const current = useRef(picker);
  current.current = picker;
  const button = useRef<HTMLButtonElement>(null);
  async function choose() {
    setReading(true);
    setError('');
    try {
      const matches = await modelChat.skillIndex(picker.caseId);
      if (!button.current || current.current.caseId !== picker.caseId || current.current.disabled)
        return;
      const match = matches.find(
        (skill) =>
          skill.id === use.base.id &&
          skill.revision === use.base.revision &&
          skill.version === use.version,
      );
      if (!match) {
        setError('该版技能已更改或不可用。请到技能库核对后重新选择。');
        return;
      }
      current.current.select(match);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setReading(false);
    }
  }
  return (
    <>
      <span> · {use.via === 'selected' ? '手动选用' : '申请后获准'}</span>
      <button
        ref={button}
        type="button"
        onClick={() => void choose()}
        disabled={picker.disabled || reading}
      >
        {reading ? '正在核对版本…' : '再次选用'} <ArrowUpRight size={13} />
      </button>
      {error && (
        <p role="alert" className="ca-passage-error">
          {error}
        </p>
      )}
    </>
  );
}

const receiptLabels = {
  observed: '已取得结果',
  prepared: '已准备',
  review: '待确认',
  denied: '已拒绝',
  blocked: '受阻',
};

export default function AgentSteps({
  steps,
  address,
  openMaterial,
  openHistory,
  organize,
  methods,
}: {
  methods?: MethodPicker;
  organize?: (address: Omit<PassageAddress, 'caseId'>) => void;
  openHistory?: (hit: RecallExcerpt) => void;
  steps?: AgentStep[];
  address?: Omit<PassageAddress, 'step'>;
  openMaterial?: (id: string, location?: PdfLocation) => void;
}) {
  if (!steps?.length) return null;
  return (
    <details className="ca-agent-steps">
      <summary>办理记录 · {steps.length} 步</summary>
      <ol>
        {steps.map((step, i) => (
          <li key={i}>
            <strong>{step.label}</strong>
            {step.receipt && (
              <span
                className="ca-step-outcome"
                title={step.receipt.tool}
                data-state={step.receipt.state}
              >
                {receiptLabels[step.receipt.state]}
              </span>
            )}
            {step.source &&
            ((!step.source.origin && openMaterial) || step.source.origin === 'resource.read') &&
            step.source.quote &&
            address ? (
              <PassageLink
                key={JSON.stringify([
                  address.caseId,
                  address.session,
                  address.turn,
                  step.source.id,
                  step.source.version,
                  step.source.offset,
                ])}
                address={{ ...address, step: i }}
                step={
                  step.source.origin === 'resource.read'
                    ? { ...step, detail: '核对资料库原文 · ' + step.source.name }
                    : step
                }
                openMaterial={openMaterial}
              />
            ) : step.source && !step.source.origin && openMaterial ? (
              <button type="button" onClick={() => openMaterial(step.source!.id)}>
                <FileText size={14} />
                <span>{step.detail}</span>
                <ArrowUpRight size={14} />
              </button>
            ) : (
              <>
                <span>{step.detail}</span>
                {step.source?.quote && <blockquote>{step.source.quote}</blockquote>}
              </>
            )}
            {address && step.source?.quote && organize && (
              <button
                type="button"
                onClick={() => organize({ session: address.session, turn: address.turn, step: i })}
              >
                整理摘录
              </button>
            )}
            {step.output && address && (
              <ResultViewer
                key={address.session + '-' + address.turn + '-' + i}
                item={step.output}
                address={{ ...address, step: i }}
              />
            )}
            {step.selection && (
              <details className="ca-selection-record">
                <summary>
                  检索范围 ·{' '}
                  {step.selection.names.length
                    ? '已提供 ' +
                      step.selection.names.length +
                      ' 项' +
                      (step.selection.body ? '，可按需阅读' : '，仅名称')
                    : '未提供名称'}
                </summary>
                <span>{step.selection.target}</span>
                {step.selection.names.map((name, n) => (
                  <div key={n}>{name.replace(/^R[0-9a-f]{12} · /i, '')}</div>
                ))}
              </details>
            )}
            {step.source?.origin && (
              <div className="ca-source-line">
                {step.source.origin === 'resource.read' ? '资料库 · ' : ''}
                {step.source.name} ·{' '}
                {step.source.page ? 'PDF 第 ' + step.source.page + ' 页 · ' : ''}第{' '}
                {step.source.offset + 1} 字起
                {step.source.version && ' · ' + step.source.version.slice(0, 12)}
              </div>
            )}
            {step.skillUse && methods && <RepeatMethod use={step.skillUse} picker={methods} />}
            {step.plan && (
              <blockquote>{step.plan.items.map((item) => item.text).join(' → ')}</blockquote>
            )}
            {step.history?.map((hit) => (
              <blockquote key={hit.reference}>
                {openHistory ? (
                  <button type="button" onClick={() => openHistory(hit)}>
                    {hit.reference} · {hit.role === 'user' ? '用户陈述' : '助手答复，待核实'} ·
                    查看原话 <ArrowUpRight size={14} />
                  </button>
                ) : (
                  <span>
                    {hit.reference} · {hit.role === 'user' ? '用户陈述' : '助手答复，待核实'}
                  </span>
                )}
                <div>{hit.quote}</div>
              </blockquote>
            ))}
          </li>
        ))}
      </ol>
    </details>
  );
}
