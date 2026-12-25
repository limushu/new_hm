import { useLayoutEffect, useRef, useState } from 'react';

// All widths are local presentation preferences. Window constraints may
// temporarily shrink a pane without replacing the user's chosen width.
const panes = {
  navigation: { label: '主导航', min: 196, max: 380, reserve: 590, right: false },
  history: { label: '会话列表', min: 206, max: 460, reserve: 428, right: false },
  inspector: { label: '案卷', min: 224, max: 580, reserve: 428, right: true },
  comments: { label: '文档批注', min: 205, max: 490, reserve: 400, right: true },
  task: { label: '任务详情', min: 340, max: 760, reserve: 358, right: true },
} as const;

export default function PaneResize({ pane }: { pane: keyof typeof panes }) {
  const { label, min, max, reserve, right } = panes[pane];
  const key = 'anjian.pane.' + pane;
  const property = '--' + pane + '-size';
  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; width: number; before?: number } | undefined>(undefined);
  const wanted = useRef<number | undefined>(undefined);
  const [range, setRange] = useState<{ now: number; end: number }>({ now: min, end: max });
  const refresh = useRef<() => void>(() => {});
  useLayoutEffect(() => {
    const handle = ref.current!;
    const panel = handle.parentElement!;
    const desk = panel.parentElement!;
    try {
      const saved = Number(localStorage.getItem(key));
      wanted.current = Number.isFinite(saved) && saved >= min && saved <= max ? saved : undefined;
    } catch {
      wanted.current = undefined;
    }
    const sibling =
      pane === 'history'
        ? '.ca-inspector:not(.is-overlay)'
        : pane === 'inspector'
          ? '.assistant-workspaces:not(.as-drawer)'
          : undefined;
    let frame = 0;
    const measure = () => {
      const other = sibling
        ? (desk.querySelector(':scope > ' + sibling)?.getBoundingClientRect().width ?? 0)
        : 0;
      const end = Math.max(min, Math.min(max, Math.floor(desk.clientWidth - reserve - other)));
      const value = wanted.current;
      if (value === undefined) desk.style.removeProperty(property);
      else desk.style.setProperty(property, Math.max(min, Math.min(end, value)) + 'px');
      const now = Math.round(panel.getBoundingClientRect().width);
      setRange((previous) =>
        previous.now === now && previous.end === end ? previous : { now, end },
      );
    };
    refresh.current = measure;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    });
    observer.observe(desk);
    observer.observe(panel);
    if (sibling) {
      // The center is stable across drawer, document and inspector transitions.
      const middle = desk.querySelector(':scope > .dsh');
      if (middle) observer.observe(middle);
    }
    measure();
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      desk.style.removeProperty(property);
    };
  }, [key, max, min, pane, property, reserve]);

  function set(value?: number, save = true) {
    const next =
      value === undefined ? undefined : Math.max(min, Math.min(range.end, Math.round(value)));
    wanted.current = next;
    refresh.current();
    if (!save) return;
    try {
      if (next === undefined) localStorage.removeItem(key);
      else localStorage.setItem(key, String(next));
    } catch {
      /* Still adjustable during this session. */
    }
  }
  const sign = right ? -1 : 1;
  return (
    <div
      className="pane-resize"
      data-edge={right ? 'left' : 'right'}
      ref={ref}
      role="separator"
      tabIndex={0}
      aria-label={'调整' + label + '宽度'}
      aria-orientation="vertical"
      aria-valuemin={min}
      aria-valuemax={range.end}
      aria-valuenow={range.now}
      aria-valuetext={range.now + ' 像素'}
      title="拖动调整宽度，双击恢复默认"
      onDoubleClick={() => set()}
      onPointerDown={(e) => {
        if (e.button !== 0 || !e.isPrimary) return;
        e.preventDefault();
        drag.current = {
          x: e.clientX,
          width: e.currentTarget.parentElement!.getBoundingClientRect().width,
          before: wanted.current,
        };
        e.currentTarget.setPointerCapture(e.pointerId);
        e.currentTarget.dataset.drag = 'true';
      }}
      onPointerMove={(e) => {
        if (drag.current && e.currentTarget.hasPointerCapture(e.pointerId))
          set(drag.current.width + sign * (e.clientX - drag.current.x), false);
      }}
      onPointerUp={(e) => {
        if (drag.current && e.currentTarget.hasPointerCapture(e.pointerId)) {
          if (e.clientX !== drag.current.x)
            set(drag.current.width + sign * (e.clientX - drag.current.x));
          else set(drag.current.before, false);
          drag.current = undefined;
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
      }}
      onLostPointerCapture={(e) => {
        delete e.currentTarget.dataset.drag;
        if (drag.current) set(drag.current.before, false);
        drag.current = undefined;
      }}
      onKeyDown={(e) => {
        const step = e.shiftKey ? 32 : 10;
        switch (e.key) {
          case 'Home':
            set(min);
            break;
          case 'End':
            set(range.end);
            break;
          case 'ArrowLeft':
            set(range.now - sign * step);
            break;
          case 'ArrowRight':
            set(range.now + sign * step);
            break;
          case 'Enter':
            set();
            break;
          default:
            return;
        }
        e.preventDefault();
      }}
    />
  );
}
