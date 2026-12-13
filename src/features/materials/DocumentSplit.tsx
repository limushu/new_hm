import { useLayoutEffect, useState } from 'react';

const preference = 'anjian.documentChatPercent';
const minimum = 28;
const maximum = 65;
function bounded(value: number) {
  return Math.max(minimum, Math.min(maximum, Math.round(value)));
}

export default function DocumentSplit() {
  const [handle, setHandle] = useState<HTMLDivElement | null>(null);
  const [percent, setPercent] = useState(() => {
    try {
      const saved = Number(localStorage.getItem(preference));
      if (saved >= minimum && saved <= maximum) return saved;
    } catch {
      /* The current split works without local storage. */
    }
    return 43;
  });
  useLayoutEffect(() => {
    const desk = handle?.parentElement;
    if (!desk) return;
    desk.style.setProperty('--chat-share', percent + '%');
    return () => {
      desk.style.removeProperty('--chat-share');
    };
  }, [handle, percent]);
  function remember(value: number) {
    const width = bounded(value);
    setPercent(width);
    try {
      localStorage.setItem(preference, String(width));
    } catch {
      /* Session only. */
    }
  }
  return (
    <div
      ref={setHandle}
      className="word-split"
      role="separator"
      tabIndex={0}
      aria-label="调整对话与文档宽度"
      aria-orientation="vertical"
      aria-valuenow={percent}
      aria-valuemin={minimum}
      aria-valuemax={maximum}
      aria-valuetext={`对话占 ${percent}%`}
      onPointerDown={(e) => {
        if (e.button === 0) e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
        const desk = e.currentTarget.parentElement!.getBoundingClientRect();
        setPercent(bounded(((e.clientX - desk.left) / desk.width) * 100));
      }}
      onPointerUp={(e) => {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) remember(percent);
      }}
      onKeyDown={(e) => {
        const widths: Record<string, number> = {
          ArrowLeft: percent - 3,
          ArrowRight: percent + 3,
          Home: minimum,
          End: maximum,
        };
        if (e.key in widths) {
          e.preventDefault();
          remember(widths[e.key]);
        }
      }}
    />
  );
}
