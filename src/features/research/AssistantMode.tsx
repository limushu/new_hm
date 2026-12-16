import { useCallback, useState } from 'react';
import { Check, ChevronDown, ListChecks, ShieldCheck, Zap, SlidersHorizontal } from 'lucide-react';
import { usePopover } from '../../components/usePopover';

export type Mode = 'ask' | 'auto' | 'plan';
export default function AssistantMode({
  mode,
  change,
  inCase,
  disabled,
  settings,
}: {
  mode: Mode;
  change: (v: Mode) => void;
  inCase: boolean;
  disabled: boolean;
  settings?: () => void;
}) {
  const [open, set] = useState(false);
  const close = useCallback(() => set(false), []);
  const { anchor, popup } = usePopover(open, close, 308);
  const modes = [
    { id: 'ask', label: '逐项确认', icon: ShieldCheck, detail: '先询问，再查阅新的资料。' },
    {
      id: 'auto',
      label: '自动查阅',
      icon: Zap,
      detail: inCase
        ? '模型可查阅本案，指定的文件夹在本机盘点。写入或外发仍需确认。'
        : '询问在办案件时可查台账，指定的文件夹在本机盘点。写入或外发仍需确认。',
    },
    {
      id: 'plan',
      label: '计划',
      icon: ListChecks,
      detail: '下一条消息只列步骤，由你决定何时开始。',
    },
  ] as const;
  const active = modes.find((v) => v.id === mode)!;
  return (
    <div ref={anchor} className="ca-mode-select">
      <button
        type="button"
        className="ca-mode-toggle"
        aria-label={'工作模式 · ' + active.label}
        aria-expanded={open}
        title={active.detail}
        disabled={disabled}
        onClick={() => set(!open)}
      >
        <active.icon size={15} />
        <span>{active.label}</span>
        <ChevronDown size={12} />
      </button>
      {open && (
        <div
          ref={popup}
          popover="manual"
          className="ca-mode-options"
          role="group"
          aria-label="工作模式"
        >
          {modes.map((m) => (
            <button
              type="button"
              key={m.id}
              aria-pressed={mode === m.id}
              onClick={() => {
                change(m.id);
                close();
                anchor.current?.querySelector('button')?.focus();
              }}
            >
              <m.icon size={16} />
              <span>
                {m.label}
                <small>{m.detail}</small>
              </span>
              {mode === m.id && <Check size={15} />}
            </button>
          ))}
          {settings && (
            <button
              type="button"
              aria-haspopup="dialog"
              onClick={() => {
                close();
                settings();
              }}
            >
              <SlidersHorizontal size={16} />
              <span>
                工作设置<small>角色、工作规则、工具和执行上限</small>
              </span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}
