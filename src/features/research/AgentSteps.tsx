import { FileText, ArrowUpRight } from 'lucide-react';
import type { AgentStep } from '../../services/modelChat';

export default function AgentSteps({
  steps,
  openMaterial,
}: {
  steps?: AgentStep[];
  openMaterial?: (id: string) => void;
}) {
  if (!steps?.length) return null;
  return (
    <details className="ca-agent-steps">
      <summary>办理记录 · {steps.length} 步</summary>
      <ol>
        {steps.map((step, i) => (
          <li key={i}>
            <strong>{step.label}</strong>
            {step.source && !step.source.origin && openMaterial ? (
              <button type="button" onClick={() => openMaterial(step.source!.id)}>
                <FileText size={14} />
                {step.detail}
                <ArrowUpRight size={13} />
              </button>
            ) : (
              <span>{step.detail}</span>
            )}
            {step.source?.quote && <blockquote>{step.source.quote}</blockquote>}
          </li>
        ))}
      </ol>
    </details>
  );
}
