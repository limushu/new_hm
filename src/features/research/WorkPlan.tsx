import { useState } from 'react';
import { Check, Circle, CircleDashed, CirclePause, ListChecks, ChevronDown } from 'lucide-react';
import type { WorkPlan as Plan } from '../../services/modelChat';
import './work-plan.css';

const states = {
  pending: [Circle, '待办'],
  in_progress: [CircleDashed, '当前步骤'],
  blocked: [CirclePause, '待补充'],
  completed: [Check, '已处理'],
} as const;

type Props = {
  plan?: Plan;
  phase?: '等待确认' | '已暂停' | '办理中';
  fill?: (text: string) => void;
  disabled?: boolean;
};

export default function WorkPlan({ plan, ...props }: Props) {
  if (!plan?.items.length) return null;
  return <Checklist key={JSON.stringify(plan)} {...props} plan={plan} />;
}

function Checklist({ plan, phase, disabled, fill }: Props & { plan: Plan }) {
  const { items, proposed } = plan;
  const [selected, setSelected] = useState(() => items.map((i) => i.state !== 'completed'));
  const incomplete = items.filter((i) => i.state !== 'completed').length;
  const picked = items.filter((_, index) => selected[index]);
  const allowPick = fill && incomplete > 0;
  const label = proposed ? '计划草案' : '办理计划';
  const current = items.find((i) => i.state === 'in_progress');
  return (
    <details className="ca-plan" aria-label={label} open={proposed || !!phase || undefined}>
      <summary>
        <ListChecks size={16} />
        <strong>{label}</strong>
        <span>
          {proposed ? items.length + ' 步' : items.length - incomplete + '/' + items.length}
          {phase ? ' · ' + phase : incomplete && !proposed ? ' · 待继续' : ''}
        </span>
        {phase && current && <span className="ca-plan-current">{current.text}</span>}
        <ChevronDown size={14} />
      </summary>
      <div>
        {items.map(({ text, state }, index) => {
          const [Icon, status] = states[state];
          const row = (
            <>
              <span>{text}</span>
              {!proposed && <small>{status}</small>}
            </>
          );
          return allowPick && state !== 'completed' ? (
            <label key={index} data-state={state}>
              <input
                type="checkbox"
                checked={selected[index]}
                onChange={() =>
                  setSelected((prev) =>
                    prev.map((checked, n) => (n === index ? !checked : checked)),
                  )
                }
              />
              {row}
            </label>
          ) : (
            <div key={index} data-state={state}>
              <Icon size={14} />
              {row}
            </div>
          );
        })}
        <footer>
          <small>
            {proposed ? '仅拟计划，尚未执行' : '助手记录的进度。保存、写入和发送请核对实际回执。'}
          </small>
          {allowPick && (
            <button
              type="button"
              disabled={disabled || !picked.length}
              onClick={() =>
                fill(
                  [
                    '本轮仅办理以下步骤，未选择的内容不执行。需要读取、写入或外发时先征求同意。',
                    ...picked.map((item, i) => i + 1 + '. ' + item.text),
                  ].join('\n'),
                )
              }
            >
              填入输入框 · {picked.length} 项
            </button>
          )}
        </footer>
      </div>
    </details>
  );
}
