import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type RefObject,
} from 'react';

type Menu = {
  index: number;
  question: boolean;
  selection: string;
  x: number;
  y: number;
  anchor: HTMLElement;
};
export function useTurnNavigation(
  stream: RefObject<HTMLDivElement | null>,
  session: string | null,
  count: number,
  visible: boolean,
) {
  const [outline, setOutline] = useState(false);
  const [menu, setMenu] = useState<Menu>();
  const [away, setAway] = useState(false);
  const following = useRef(true);
  const opener = useRef<HTMLElement | null>(null);
  function latest() {
    following.current = true;
    setAway(false);
    const el = stream.current;
    if (el) el.scrollTop = el.scrollHeight;
  }
  useLayoutEffect(() => {
    following.current = true;
    setAway(false);
    setOutline(false);
    setMenu(undefined);
  }, [session]);
  useLayoutEffect(() => {
    const el = stream.current;
    if (!visible || !el || !count) return;
    function follow() {
      if (following.current) latest();
    }
    const observer = new ResizeObserver(follow);
    observer.observe(el);
    if (el.firstElementChild) observer.observe(el.firstElementChild);
    const scroll = () => {
      if (!el.clientHeight) return;
      following.current = el.scrollHeight - el.clientHeight - el.scrollTop <= 40;
      setAway(!following.current);
    };
    el.addEventListener('scroll', scroll, { passive: true });
    follow();
    return () => {
      observer.disconnect();
      el.removeEventListener('scroll', scroll);
    };
  }, [stream, visible, !!count]);
  useEffect(() => {
    if (!visible) {
      setOutline(false);
      setMenu(undefined);
    }
  }, [visible]);
  function reveal(index: number, step?: number) {
    const el = stream.current;
    const row = el?.querySelector<HTMLElement>('[data-turn="' + index + '"]');
    if (!row || !el) return;
    setOutline(false);
    following.current = false;
    let target = row;
    if (step !== undefined) {
      const details = row.querySelector<HTMLDetailsElement>('.ca-agent-steps');
      if (details) {
        details.open = true;
        target = details.querySelectorAll<HTMLElement>(':scope > ol > li')[step] ?? row;
      }
    }
    el.scrollTop += target.getBoundingClientRect().top - el.getBoundingClientRect().top - 18;
    following.current = el.scrollHeight - el.clientHeight - el.scrollTop <= 40;
    setAway(!following.current);
    target.tabIndex = -1;
    target.focus({ preventScroll: true });
  }
  function show() {
    opener.current = document.activeElement as HTMLElement;
    setOutline(true);
  }
  const close = useCallback(() => {
    setOutline(false);
    if (opener.current?.isConnected) opener.current.focus({ preventScroll: true });
    else stream.current?.focus({ preventScroll: true });
  }, [stream]);
  function key(e: KeyboardEvent<HTMLElement>) {
    if (
      !visible ||
      !count ||
      e.nativeEvent.isComposing ||
      e.defaultPrevented ||
      menu ||
      (e.target instanceof Element &&
        e.target.closest('dialog') !== e.currentTarget.closest('dialog'))
    )
      return;
    if (
      (e.ctrlKey || e.metaKey) &&
      !e.shiftKey &&
      !e.altKey &&
      ['f', '/'].includes(e.key.toLowerCase())
    ) {
      e.preventDefault();
      e.stopPropagation();
      if (outline) close();
      else show();
    } else if (outline && e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
    } else if (e.altKey && !e.ctrlKey && !e.metaKey && ['ArrowUp', 'ArrowDown'].includes(e.key)) {
      const el = stream.current;
      if (!el) return;
      const rows = Array.from(el.querySelectorAll<HTMLElement>('[data-turn]'));
      if (!rows.length) return;
      const first = rows.findIndex(
        (row) => row.getBoundingClientRect().bottom > el.getBoundingClientRect().top + 20,
      );
      const index =
        e.target instanceof Element
          ? e.target.closest<HTMLElement>('[data-turn]')?.dataset.turn
          : undefined;
      const from = index !== undefined ? Number(index) : first === -1 ? rows.length : first;
      e.preventDefault();
      e.stopPropagation();
      reveal(Math.max(0, Math.min(rows.length - 1, from + (e.key === 'ArrowUp' ? -1 : 1))));
    }
  }
  function context(e: MouseEvent<HTMLElement>, index: number) {
    if (
      !(e.target instanceof Element) ||
      e.target.closest('textarea,input,button,select,a,img,[contenteditable=true]')
    )
      return;
    const area = e.target.closest<HTMLElement>('.ca-question,.ca-answer-bubble');
    if (!area && e.target !== e.currentTarget) return;
    const selection = window.getSelection();
    const selected =
      area &&
      selection &&
      !selection.isCollapsed &&
      area.contains(selection.anchorNode) &&
      area.contains(selection.focusNode)
        ? selection.toString()
        : '';
    e.preventDefault();
    e.stopPropagation();
    const box = (area ?? e.currentTarget).getBoundingClientRect();
    const pointer = e.clientX !== 0 || e.clientY !== 0;
    setMenu({
      index,
      selection: selected,
      question: !!area?.matches('.ca-question'),
      x: pointer ? e.clientX : box.left + 24,
      y: pointer ? e.clientY : Math.max(box.top, 0) + 30,
      anchor: e.currentTarget,
    });
  }
  return {
    outline,
    menu,
    away,
    reveal,
    show,
    close,
    latest,
    key,
    context,
    hideMenu: () => setMenu(undefined),
  };
}
export type TurnNavigation = ReturnType<typeof useTurnNavigation>;
