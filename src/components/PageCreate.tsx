import { ChevronDown, Plus, type LucideIcon } from 'lucide-react';
import { useCallback, useId, useLayoutEffect, useState, type Ref } from 'react';
import Button from './Button';
import { usePopover } from './usePopover';
import './fields.css';

type Choice = {
  id?: string;
  label: string;
  icon?: LucideIcon;
  onSelect: () => void;
};

type Props = {
  label: string;
  onCreate: () => void;
  optionsLabel: string;
  options: Choice[];
  disabled?: boolean;
  groupRef?: Ref<HTMLDivElement>;
};

/** The primary action is always one click. Only the arrow opens alternate creation paths. */
export default function PageCreate({
  label,
  onCreate,
  optionsLabel,
  options,
  disabled,
  groupRef,
}: Props) {
  const id = useId();
  const [expanded, setExpanded] = useState(false);
  const close = useCallback(() => setExpanded(false), []);
  const open = expanded && !disabled && options.length > 0;
  const { anchor, popup } = usePopover(open, close, 172, 'end');

  useLayoutEffect(() => {
    if (open) popup.current?.querySelector('button')?.focus({ preventScroll: true });
    else close();
  }, [open, close, popup]);

  return (
    <div className="page-create" ref={groupRef}>
      <Button icon={Plus} onClick={onCreate} disabled={disabled}>
        {label}
      </Button>
      {options.length > 0 && (
        <div
          ref={anchor}
          className="page-create-more"
          onBlur={(event) => {
            if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) close();
          }}
        >
          <Button
            className="create-options"
            icon={ChevronDown}
            disabled={disabled}
            aria-label={optionsLabel}
            title={optionsLabel}
            aria-expanded={open}
            aria-controls={open ? id : undefined}
            onClick={() => setExpanded(!open)}
            onKeyDown={(event) => {
              if (event.key === 'ArrowDown') {
                event.preventDefault();
                setExpanded(true);
              }
            }}
          />
          {open && (
            <div
              ref={popup}
              id={id}
              popover="manual"
              className="field-popover page-create-list"
              role="group"
              aria-label={optionsLabel}
              onKeyDown={(event) => {
                if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
                event.preventDefault();
                const items = Array.from(event.currentTarget.querySelectorAll('button'));
                const index = items.findIndex((item) => item === document.activeElement);
                const next =
                  event.key === 'Home'
                    ? 0
                    : event.key === 'End'
                      ? items.length - 1
                      : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) %
                        items.length;
                items[next]?.focus();
              }}
            >
              {options.map(({ id: key, label: text, icon: Icon, onSelect }) => (
                <button
                  type="button"
                  key={key ?? text}
                  onClick={() => {
                    close();
                    anchor.current?.querySelector('button')?.focus({ preventScroll: true });
                    onSelect();
                  }}
                >
                  {Icon && <Icon aria-hidden="true" />}
                  {text}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
