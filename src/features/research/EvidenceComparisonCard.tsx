import type { ComponentProps } from 'react';
import { Bookmark, Scale } from 'lucide-react';
import type { AgentStep, EvidenceComparison, PassageAddress } from '../../services/modelChat';
import { PassageLink } from './AgentSteps';
import './evidence-comparison.css';

const relations = { supports: '支持', conflicts: '相反', unclear: '待核' };
export default function EvidenceComparisonCard({
  comparison,
  superseded,
  steps,
  address,
  openMaterial,
  note,
  organize,
  disabled,
}: {
  comparison: EvidenceComparison;
  superseded: boolean;
  steps: AgentStep[];
  address: Omit<PassageAddress, 'step'>;
  openMaterial: ComponentProps<typeof PassageLink>['openMaterial'];
  organize: () => void;
  note: (suggestion: string) => void;
  disabled: boolean;
}) {
  const { issue, lines, scope, gap } = comparison;
  return (
    <section className="ca-evidence" aria-label="证据对照">
      <div className="ca-evidence-title">
        <Scale size={16} />
        <strong>{issue}</strong>
      </div>
      {superseded && <p role="status">后续已有补充或新的对照，本次结果仅作历史记录。</p>}
      <small>助手分析 · 按当时获准查阅的版本列示，关系及理由待核实</small>
      {lines.map(({ reference, relation, reason }) => {
        const i = Number(reference.slice(1)) - 1;
        const step = steps[i],
          source = step?.source;
        if (!source)
          return (
            <p key={reference} role="alert">
              {reference} 的原文记录缺失
            </p>
          );
        return (
          <div key={reference} className="ca-evidence-item">
            <strong data-relation={relation}>
              {relations[relation]} · {reference}
            </strong>
            <span>{reason}</span>
            <blockquote>{source.quote}</blockquote>
            <small>
              {source.name} · {source.page ? '第 ' + source.page + ' 页 · ' : ''}第{' '}
              {source.offset + 1} 字 · 版本 {source.version?.slice(0, 12)}
            </small>
            {source.origin && source.origin !== 'resource.read' ? (
              <small>外部摘录 · 尚未重新核对原件</small>
            ) : (
              <PassageLink
                address={{ ...address, step: i }}
                step={{
                  ...step,
                  detail: source.origin === 'resource.read' ? '核对资料库原文' : '核对本案原件',
                }}
                openMaterial={openMaterial}
              />
            )}
          </div>
        );
      })}
      {scope && (
        <div className="ca-evidence-amount">
          <small>本案范围试算 · {scope.reported ? '按用户陈述，需补证' : '按摘录，需核实'}</small>
          <strong>
            {scope.total.literal} − {scope.outside.literal} = {scope.result}
          </strong>
          <span>另案归属依据　{scope.basis}</span>
          <small>仅调整本案计算范围，不能据此认定已还款或欠款余额。</small>
        </div>
      )}
      <div className="ca-evidence-tail">
        <span>待核　{gap}</span>
        <button type="button" disabled={disabled || superseded} onClick={organize}>
          存入证据摘录
        </button>
        <button
          type="button"
          disabled={disabled || superseded}
          onClick={() => note(comparison.note)}
        >
          <Bookmark size={15} />
          整理为本案要点
        </button>
      </div>
    </section>
  );
}
