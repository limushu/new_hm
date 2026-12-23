import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { CornerDownLeft, Plus, X } from 'lucide-react';
import { errorMessage } from '../services/errors';
import { usePopover } from './usePopover';
import './tag-editor.css';

interface TagEditorProps {
  label: string;
  listLabel: string;
  value: string[];
  catalog: string[];
  disabled?: boolean;
  partial?: Map<string, string>;
  onFilter?: (tag: string) => void;
  normalize?: (name: string) => string;
  validate: (name: string) => string | undefined;
  onEdit: (tag: string, remove: boolean) => void | Promise<void>;
  onDraftChange?: (text: string) => void;
  acceptList?: boolean;
}

function suggestions(catalog: string[], selected: Set<string>, key: string) {
  const matches: string[] = [];
  for (const tag of catalog) {
    const lower = tag.toLowerCase();
    if (selected.has(lower)) continue;
    if (lower === key) matches.unshift(tag);
    else if (matches.length < 8 && lower.includes(key)) matches.push(tag);
  }
  return matches.slice(0, 8);
}

export default function TagEditor({
  label,
  listLabel,
  value,
  catalog,
  disabled,
  partial,
  onFilter,
  normalize,
  validate,
  onEdit,
  onDraftChange,
  acceptList,
}: TagEditorProps) {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [error, setError] = useState('');
  const [active, setActive] = useState(-1);
  const [saving, setSaving] = useState(false);
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const close = useCallback(() => {
    setOpen(false);
    setActive(-1);
  }, []);
  const visible = open && !disabled && !saving;
  const cancel = useCallback(() => {
    close();
    setQuery('');
    onDraftChange?.('');
    setError('');
  }, [close, onDraftChange]);
  const { anchor, popup } = usePopover(visible, close, 250, 'start', cancel);
  const raw = query.trim().replace(/^#+/, '').trim();
  const name = normalize ? normalize(raw) : raw;
  const key = name.toLowerCase();
  const selected = new Set(
    value.filter((tag) => !partial?.has(tag)).map((tag) => tag.toLowerCase()),
  );
  const invalid = name && !selected.has(key) ? validate(name) : undefined;
  const options = visible && !invalid ? suggestions(catalog, selected, key) : [];
  const create = name && !invalid && !selected.has(key) && options[0]?.toLowerCase() !== key;
  const choices = create ? [...options, name] : options;
  const activeId = visible && choices[active] ? `${id}-${active}` : undefined;
  useEffect(() => {
    if (activeId) document.getElementById(activeId)?.scrollIntoView({ block: 'nearest' });
  }, [activeId]);

  function updateQuery(text: string) {
    setQuery(text);
    onDraftChange?.(text);
    setActive(-1);
    setError('');
  }

  async function edit(tag: string, remove = false) {
    if (saving || disabled || !tag) return;
    if (!remove) {
      if (selected.has(tag.toLowerCase())) return;
      const reason = validate(tag);
      if (reason) {
        if (!visible || !invalid) {
          close();
          setError(reason);
        }
        return;
      }
    }
    setError('');
    close();
    try {
      const pending = onEdit(tag, remove);
      if (pending) {
        setSaving(true);
        await pending;
      }
      if (!remove) {
        updateQuery('');
        if (matchMedia('(pointer: coarse)').matches) input.current?.blur();
      }
    } catch (cause) {
      if (!remove && !query) updateQuery(tag);
      setError(errorMessage(cause));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="tag-editor" aria-busy={saving}>
      <div className="tag-chips">
        {value.map((tag) => (
          <span className="tag-token" key={tag}>
            {onFilter ? (
              <button
                className="tag-link"
                type="button"
                aria-label={`筛选标签${tag}`}
                title="按此标签筛选，再次点击清除"
                onClick={() => onFilter(tag)}
              >
                {tag.startsWith('#') ? tag : '#' + tag}
              </button>
            ) : (
              <span className="tag-label">{tag.startsWith('#') ? tag : '#' + tag}</span>
            )}
            {partial?.has(tag) && <small>{partial.get(tag)}</small>}
            <button
              type="button"
              className="tag-remove"
              disabled={disabled || saving}
              aria-label={`移除标签${tag}`}
              onClick={() => void edit(tag, true)}
            >
              <X />
            </button>
          </span>
        ))}
        <div className="tag-query" ref={anchor}>
          <input
            ref={input}
            autoComplete="off"
            aria-label={label}
            role="combobox"
            aria-expanded={visible}
            aria-controls={visible ? id : undefined}
            aria-autocomplete="list"
            aria-activedescendant={activeId}
            aria-invalid={!!invalid || !!error}
            disabled={disabled}
            readOnly={saving}
            placeholder={value.length ? '+ 标签' : '# 添加标签'}
            value={query}
            size={value.length ? 6 : 10}
            onFocus={() => setOpen(true)}
            onClick={() => setOpen(true)}
            onBlur={close}
            onChange={(e) => {
              const text = e.target.value;
              if (
                acceptList &&
                /[,，]/.test(text) &&
                !(e.nativeEvent as InputEvent).isComposing &&
                !validate(text)
              ) {
                void edit(text);
                return;
              }
              updateQuery(text);
              setOpen(true);
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault();
                setOpen(true);
                const step = e.key === 'ArrowDown' ? 1 : -1;
                setActive((index) =>
                  !choices.length
                    ? -1
                    : index < 0
                      ? step > 0
                        ? 0
                        : choices.length - 1
                      : (index + step + choices.length) % choices.length,
                );
              }
              if (e.key === 'Enter') {
                e.preventDefault();
                e.stopPropagation();
                if (choices[active]) void edit(choices[active]);
                else if (name && !selected.has(key)) void edit(options[0] ?? name);
              }
              if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                cancel();
              }
            }}
          />
        </div>
      </div>
      {visible && (
        <div
          ref={popup}
          popover="manual"
          className="tag-suggestions field-popover"
          id={id}
          role="listbox"
          aria-label={listLabel}
        >
          {invalid ? (
            <p className="tag-error" role="alert">
              {invalid}
            </p>
          ) : (
            <p className="picker-caption">
              {choices.length ? '标签' : name ? '已添加此标签' : '输入名称创建标签'}
            </p>
          )}
          {choices.map((tag, index) => (
            <button
              type="button"
              role="option"
              tabIndex={-1}
              id={`${id}-${index}`}
              aria-selected={active === index}
              key={tag}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => void edit(tag)}
            >
              <span className="tag-result">
                {index === options.length && (
                  <>
                    <Plus size={14} aria-hidden="true" />
                    创建{' '}
                  </>
                )}
                <span>{tag.startsWith('#') ? tag : '#' + tag}</span>
              </span>
              {(active === index || (active < 0 && index === 0 && name)) && (
                <CornerDownLeft size={13} aria-hidden="true" />
              )}
            </button>
          ))}
        </div>
      )}
      {error && (
        <span className="tag-error" role="alert">
          {error}
        </span>
      )}
    </div>
  );
}
