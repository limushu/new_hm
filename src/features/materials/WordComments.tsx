import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import PaneResize from '../../components/PaneResize';
import type { DocxEditorRef } from '@docx-editor.dev/react';
import type { WordCommentAnchor } from '../../domain/types';
import { MessageSquareText, PanelRightClose } from 'lucide-react';

type Editor = NonNullable<ReturnType<DocxEditorRef['getEditor']>>;
type Mark = {
  blockId: string;
  start: number;
  length: number;
  expectedText: string;
  commentId: string;
};

export default function WordComments({
  editor,
  notes,
  open,
  setOpen,
  canvas,
}: {
  editor: Editor | null;
  notes: WordCommentAnchor[];
  open: boolean;
  setOpen: (v: boolean) => void;
  canvas: HTMLDivElement | null;
}) {
  const [active, setActive] = useState<string>();
  const [notice, setNotice] = useState('');
  const marks = useRef<Mark[]>([]);
  const list = useRef<HTMLElement>(null);
  // The list can render before the editor. Install anchors before enabling clicks.
  useLayoutEffect(() => {
    if (!editor) return;
    const all: Mark[] = [];
    for (const n of notes) {
      if (!n.quote || n.paragraph === null) continue;
      const parts = n.quote.split('\n');
      parts.forEach((part, i) => {
        if (!part) return;
        const matches = editor
          .findMatches(part, { matchCase: true })
          .filter((m) => !m.scope || m.scope.kind === 'body');
        const exact = matches.find(
          (m) => m.paragraphIndex === n.paragraph! + i && m.start === (i ? 0 : n.offset),
        );
        const found = exact ?? (matches.length === 1 ? matches[0] : undefined);
        if (found)
          all.push({
            blockId: found.blockId,
            start: found.start,
            length: found.length,
            expectedText: part,
            commentId: n.id,
          });
      });
    }
    marks.current = all;
    editor.setHighlights('case-word-comments', all, {
      color: 'rgba(230,185,69,.27)',
      activeColor: 'rgba(228,168,45,.55)',
      activeIndex: all.findIndex((m) => m.commentId === active),
    });
    return () => {
      editor.clearHighlights('case-word-comments');
    };
  }, [editor, notes, active]);
  useEffect(() => {
    if (!canvas || !editor) return;
    const pick = (e: MouseEvent) => {
      const hit = editor
        .getHighlightsAt<Mark>(e.clientX, e.clientY)
        .find((h) => h.name === 'case-word-comments');
      if (hit) {
        setActive(hit.range.commentId);
        setNotice('');
        setOpen(true);
        requestAnimationFrame(() =>
          list.current
            ?.querySelector('[aria-current="true"]')
            ?.scrollIntoView({ block: 'nearest' }),
        );
      }
    };
    canvas.addEventListener('click', pick);
    return () => canvas.removeEventListener('click', pick);
  }, [editor, canvas, setOpen]);
  if (!open) return null;
  return (
    <aside className="word-comments" aria-label="文档批注" ref={list}>
      <PaneResize pane="comments" />
      <header>
        <strong>
          <MessageSquareText size={16} />
          批注 <small>{notes.length}</small>
        </strong>
        <button
          type="button"
          className="icon-button"
          aria-label="收起文档批注"
          onClick={() => setOpen(false)}
        >
          <PanelRightClose size={16} />
        </button>
      </header>
      {notice && <p role="status">{notice}</p>}
      {!notes.length && <p>这份文档还没有批注。</p>}
      <ol>
        {notes.map((n, i) => (
          <li key={n.id}>
            <button
              type="button"
              disabled={!editor}
              title={editor ? undefined : '正文就绪后可定位批注'}
              aria-label={`查看第 ${i + 1} 条批注`}
              aria-current={active === n.id}
              onClick={() => {
                setActive(n.id);
                const mark = marks.current.find((m) => m.commentId === n.id);
                const located = mark && editor?.selectMatch(mark).ok;
                if (located) editor?.scrollToBlock(mark.blockId, { block: 'centerIfNeeded' });
                setNotice(located ? '' : '此条批注的原文位置暂时无法定位。');
              }}
            >
              <small>
                {n.author || '批注'}
                <span>{i + 1}</span>
              </small>
              {n.quote && <q>{n.quote}</q>}
              <span>{n.text}</span>
            </button>
          </li>
        ))}
      </ol>
    </aside>
  );
}
