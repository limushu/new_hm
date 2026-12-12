import { useState } from 'react';
import type { Decision, Interaction } from '../../services/modelChat';

export default function TurnChoice({
  choice,
  busy,
  respond,
}: {
  choice: Interaction;
  busy: boolean;
  respond: (decision: Decision) => void;
}) {
  const [selected, setSelected] = useState<number[]>([]);
  const groups = choice.groups ?? [];
  if (groups.length)
    return (
      <fieldset className="ca-turn-choice" disabled={busy}>
        <legend>{choice.prompt || '请选择下一步'}</legend>
        {groups.map((g) => (
          <fieldset key={g.start} className="ca-choice-group">
            <legend>
              {g.prompt || '选择一项'}
              {g.multiple && <small>　可多选</small>}
            </legend>
            <div className="ca-choice-options">
              {choice.options.slice(g.start, g.start + g.count).map((label, index) => {
                const i = g.start + index;
                return (
                  <label key={i}>
                    <input
                      type={g.multiple ? 'checkbox' : 'radio'}
                      name={choice.id + '-' + g.start}
                      checked={selected.includes(i)}
                      onChange={(e) => {
                        const kept = selected.filter((n) =>
                          g.multiple ? n !== i : n < g.start || n >= g.start + g.count,
                        );
                        setSelected(e.target.checked ? [...kept, i] : kept);
                      }}
                    />
                    {label}
                  </label>
                );
              })}
            </div>
          </fieldset>
        ))}
        <button
          type="button"
          disabled={groups.some(
            (g) => !selected.some((i) => i >= g.start && i < g.start + g.count),
          )}
          onClick={() => respond({ id: choice.id, selected })}
        >
          确认选择
        </button>
      </fieldset>
    );
  return (
    <fieldset className="ca-turn-choice" disabled={busy}>
      <legend>{choice.prompt || '请选择下一步'}</legend>
      <div className="ca-choice-options">
        {choice.options.map((label, i) =>
          choice.multiple ? (
            <label key={i}>
              <input
                type="checkbox"
                checked={selected.includes(i)}
                onChange={(e) =>
                  setSelected(e.target.checked ? [...selected, i] : selected.filter((n) => n !== i))
                }
              />
              {label}
            </label>
          ) : (
            <button type="button" key={i} onClick={() => respond({ id: choice.id, selected: [i] })}>
              {label}
            </button>
          ),
        )}
      </div>
      {choice.multiple && (
        <button
          type="button"
          disabled={!selected.length}
          onClick={() => respond({ id: choice.id, selected })}
        >
          确认选择
        </button>
      )}
    </fieldset>
  );
}
