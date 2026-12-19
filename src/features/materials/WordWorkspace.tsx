import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { WordInstance } from './WordEngine';
import {
  Download,
  FileText,
  Pencil,
  Save,
  X,
  Maximize2,
  Minimize2,
  Ellipsis,
  MessageSquareText,
  ChevronLeft,
  ChevronRight,
} from 'lucide-react';
import { useBackNavigation } from '../../components/useBackNavigation';
import Dialog from '../../components/Dialog';
import { CaseEditorLeave, type LeaveCase } from '../cases/caseLeave';
import type { SaveAction, WordPreview, WordSource, WordCommentAnchor } from '../../domain/types';
import WordComments from './WordComments';
import FileActions from './FileActions';
import { useSubsystems } from '../../platform/SubsystemProvider';
import { supports } from '../../platform/subsystems';
import { errorMessage } from '../../services/errors';
import { command } from '../../services/repository';
import './word-workspace.css';

export type OpenWord =
  | { name: string; source: WordSource; load?: never }
  | { name: string; source?: never; load: () => Promise<WordPreview> };
function encode(buffer: ArrayBuffer) {
  const bytes = new Uint8Array(buffer);
  const chunks: string[] = [];
  // Each non-final chunk ends on a three-byte base64 boundary.
  for (let i = 0; i < bytes.length; i += 0x6000)
    chunks.push(btoa(String.fromCharCode(...bytes.subarray(i, i + 0x6000))));
  return chunks.join('');
}
export default function WordWorkspace({
  file,
  save = command,
  onClose,
  modal = false,
  active = true,
  onGuard,
}: {
  file: OpenWord;
  save?: SaveAction;
  onClose: () => void;
  modal?: boolean;
  active?: boolean;
  onGuard?: (guard: LeaveCase | null) => void;
}) {
  const host = useRef<HTMLDialogElement>(null);
  const [Engine, setEngine] = useState<typeof import('./WordEngine').default>();
  const [engineFailed, setEngineFailed] = useState(false);
  useEffect(() => {
    let active = true;
    void import('./WordEngine').then(
      ({ default: editor }) => {
        if (active) setEngine(() => editor);
      },
      () => {
        if (active) setEngineFailed(true);
      },
    );
    return () => {
      active = false;
    };
  }, []);
  const writing = useRef(false);
  const revision = useRef(0);
  const [legacy, setLegacy] = useState<string>();
  const [snapshot, setSnapshot] = useState<{
    bytes: Uint8Array<ArrayBuffer>;
    digest: string;
    comments: WordCommentAnchor[] | null;
  }>();
  const [commentsOpen, setCommentsOpen] = useState(false);
  const [expanded, setExpanded] = useState(modal);
  const [filesOpen, setFilesOpen] = useState(false);
  const fileMenu = useRef<HTMLDivElement>(null);
  const [canvas, setCanvas] = useState<HTMLDivElement | null>(null);
  const [instance, setInstance] = useState<WordInstance | null>(null);
  const [zoom, setZoom] = useState('fit');
  const [page, setPage] = useState(1);
  const [pages, setPages] = useState(1);
  useEffect(() => {
    if (!canvas || !instance) return;
    let frame = 0;
    function measure() {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        setPage(instance!.getCurrentPage('viewport'));
        setPages(Math.max(1, instance!.getTotalPages()));
      });
    }
    const observer = new ResizeObserver(measure);
    observer.observe(canvas);
    const changed = instance.on('change', measure);
    canvas.addEventListener('scroll', measure, true);
    measure();
    return () => {
      changed();
      observer.disconnect();
      cancelAnimationFrame(frame);
      canvas.removeEventListener('scroll', measure, true);
    };
  }, [canvas, instance]);
  const { manifest } = useSubsystems();
  const canOpenFile = file.source?.kind === 'caseMaterial' && supports(manifest, 'external-open');
  const [editing, setEditing] = useState(false);
  const ready = !!instance;
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [leave, setLeave] = useState<(() => void) | null>(null);
  const caseLeave = useContext(CaseEditorLeave);
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    (file.load ? file.load() : command('open_word_document', { source: file.source }))
      .then((result) => {
        if (live) {
          if ('legacyText' in result) {
            setLegacy(result.legacyText);
            return;
          }
          setCommentsOpen(!!result.comments?.length && (host.current?.clientWidth ?? 0) > 760);
          setSnapshot({
            bytes: Uint8Array.from(atob(result.content), (ch) => ch.charCodeAt(0)),
            digest: result.digest,
            comments: result.comments === undefined ? [] : result.comments,
          });
        }
      })
      .catch((e) => {
        if (live) setError(errorMessage(e));
      });
    return () => {
      live = false;
    };
  }, [
    file.source?.kind,
    file.source?.id,
    file.source?.caseId,
    file.load,
    file.source?.kind === 'chatOutput' ? file.source.turn : null,
    file.name,
  ]);
  useLayoutEffect(() => {
    const dialog = host.current!;
    if (expanded) dialog.showModal();
    else dialog.show();
    return () => dialog.close();
  }, [expanded]);
  useEffect(() => {
    if (!filesOpen) return;
    const dismiss = (e: PointerEvent) => {
      if (!fileMenu.current?.contains(e.target as Node)) setFilesOpen(false);
    };
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, [filesOpen]);
  useEffect(() => {
    if (!dirty) return;
    const guard = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', guard);
    return () => window.removeEventListener('beforeunload', guard);
  }, [dirty]);
  const requestLeave = useCallback(
    (destination: () => void) => {
      if (writing.current) return;
      if (dirty) setLeave(() => destination);
      else destination();
    },
    [dirty],
  );
  useLayoutEffect(() => {
    if (!caseLeave || (!dirty && !busy)) return;
    caseLeave.current = requestLeave;
    return () => {
      if (caseLeave.current === requestLeave) caseLeave.current = null;
    };
  }, [caseLeave, dirty, busy, requestLeave]);
  useLayoutEffect(() => {
    if (!onGuard || (!dirty && !busy)) return;
    onGuard(requestLeave);
    return () => onGuard(null);
  }, [onGuard, dirty, busy, requestLeave]);
  const close = () => requestLeave(onClose);
  useBackNavigation(close, 110, active && !leave);
  const persist = useCallback(async () => {
    if (!file.source || !snapshot || !dirty || writing.current) return;
    writing.current = true;
    setBusy(true);
    setError('');
    const started = revision.current;
    try {
      const buffer = await instance?.save();
      if (!buffer) throw Error('编辑器还未准备好。');
      const digest = await save('save_word_document', {
        source: file.source,
        expected: snapshot.digest,
        content: encode(buffer),
      });
      setSnapshot((previous) => previous && { ...previous, digest });
      if (started === revision.current) {
        setDirty(false);
        setEditing(false);
      }
      const saved = await command('open_word_document', { source: file.source });
      if ('legacyText' in saved || saved.digest !== digest)
        throw Error('文件有更新，请重新打开查看当前版本。');
      setSnapshot(
        (previous) =>
          previous && { ...previous, comments: saved.comments === undefined ? [] : saved.comments },
      );
      return started === revision.current;
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      writing.current = false;
      setBusy(false);
    }
  }, [snapshot, dirty, save, file.source, instance]);
  useEffect(() => {
    if (!editing || !active) return;
    const shortcut = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
        event.preventDefault();
        event.stopPropagation();
        void persist();
      }
    };
    window.addEventListener('keydown', shortcut, true);
    return () => window.removeEventListener('keydown', shortcut, true);
  }, [active, editing, persist]);
  const panel = (
    <dialog
      ref={host}
      className={'word-workspace' + (modal ? ' word-modal' : ' word-pane')}
      aria-label={'Word 文档 · ' + file.name}
      onCancel={(event) => {
        event.preventDefault();
        event.stopPropagation();
        close();
      }}
    >
      <div className="word-heading">
        <span className="word-file-icon">
          <FileText size={18} aria-hidden="true" />
        </span>
        <strong title={file.name}>{file.name}</strong>
        {dirty && <small>未保存</small>}
        {(!file.source || legacy !== undefined) && <small>只读</small>}
        {snapshot && (
          <button
            type="button"
            className="word-comments-toggle"
            aria-label={'文档批注（' + (snapshot?.comments?.length ?? 0) + '）'}
            aria-expanded={commentsOpen}
            onClick={() => setCommentsOpen((v) => !v)}
          >
            <MessageSquareText size={16} />
            <span>批注</span>
            {snapshot?.comments?.length || ''}
          </button>
        )}
        {!modal && (
          <button
            type="button"
            className="word-icon"
            aria-label={expanded ? '恢复并排阅读' : '专注文档，隐藏其他面板'}
            title={expanded ? '恢复并排阅读' : '专注文档'}
            onClick={() => setExpanded((v) => !v)}
          >
            {expanded ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
          </button>
        )}
        {canOpenFile && file.source?.kind === 'caseMaterial' && (
          <div className="word-file-menu" ref={fileMenu}>
            <button
              type="button"
              className="word-icon"
              aria-label="文件操作"
              aria-haspopup="menu"
              aria-expanded={filesOpen}
              disabled={dirty || busy}
              onClick={() => setFilesOpen((v) => !v)}
            >
              <Ellipsis size={18} />
            </button>
            {filesOpen && (
              <div role="menu" aria-label="文件操作">
                <FileActions
                  id={file.source.id}
                  onSelect={() => setFilesOpen(false)}
                  onError={setError}
                />
              </div>
            )}
          </div>
        )}
        {file.source?.kind === 'chatOutput' && (
          <button
            type="button"
            disabled={!ready || dirty || busy}
            aria-label="另存 Word 到本机"
            onClick={async () => {
              if (file.source?.kind !== 'chatOutput') return;
              const { caseId, id, turn, name } = file.source;
              try {
                await command('export_chat_document', { caseId, id, turn, name });
              } catch (e) {
                setError(errorMessage(e));
              }
            }}
          >
            <Download size={15} />
          </button>
        )}
        {file.source &&
          snapshot &&
          (editing ? (
            <button
              type="button"
              className="word-primary"
              disabled={!dirty || busy}
              onClick={() => void persist()}
            >
              <Save size={15} />
              {busy ? '保存中' : '保存'}
            </button>
          ) : (
            <button
              type="button"
              className="word-primary"
              disabled={!ready}
              onClick={() => {
                setEditing(true);
              }}
            >
              <Pencil size={15} />
              编辑
            </button>
          ))}
        <button type="button" aria-label="关闭 Word 文档" disabled={busy} onClick={close}>
          <X size={17} />
        </button>
      </div>
      {error && (
        <p className="word-message" role="alert">
          {error}
        </p>
      )}
      {leave && (
        <Dialog
          title="文档中有未保存的修改"
          showFooter={false}
          onClose={() => {
            if (!writing.current) setLeave(null);
          }}
        >
          <p>{file.name}</p>
          <div className="word-confirm">
            <button type="button" disabled={busy} onClick={() => setLeave(null)}>
              继续编辑
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setLeave(null);
                leave();
              }}
            >
              放弃修改并关闭
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={async () => {
                if (await persist()) {
                  setLeave(null);
                  leave();
                }
              }}
            >
              保存并继续
            </button>
          </div>
          {error && <p role="alert">{error}</p>}
        </Dialog>
      )}
      {snapshot?.comments === null && (
        <p className="word-message" role="alert">
          部分批注格式无法读取，可从文件操作选择 Word 或 WPS 查看原件。
        </p>
      )}
      {legacy !== undefined ? (
        <>
          <p className="word-message">旧版 DOC 仅预览正文，原版式可用 Word 或 WPS 查看。</p>
          <article className="word-legacy">{legacy}</article>
        </>
      ) : snapshot ? (
        <div className={'word-desk' + (commentsOpen ? ' has-comments' : '')}>
          <div className="word-canvas" ref={setCanvas}>
            {Engine ? (
              <Engine
                bytes={snapshot.bytes}
                paper={!modal}
                editing={editing}
                zoom={zoom}
                onReady={setInstance}
                onEdit={() => {
                  revision.current++;
                  setDirty(true);
                }}
                save={() => void persist()}
              />
            ) : engineFailed ? (
              <p className="word-message" role="alert">
                Word 编辑器加载失败。请关闭后重新打开文档。
              </p>
            ) : (
              <p className="word-message" role="status">
                正在加载 Word 编辑器…
              </p>
            )}
          </div>
          {snapshot.comments && (
            <WordComments
              editor={instance}
              notes={snapshot.comments}
              open={commentsOpen}
              setOpen={setCommentsOpen}
              canvas={canvas}
            />
          )}
        </div>
      ) : (
        !error && (
          <p className="word-message" role="status">
            正在读取 Word 文档…
          </p>
        )
      )}
      {snapshot && ready && (
        <footer className="word-status">
          <div className="word-pages" aria-label="文档翻页">
            <button
              aria-label="上一页"
              disabled={!ready || page <= 1}
              onClick={() => instance?.scrollToPage(page - 1)}
            >
              <ChevronLeft size={15} />
            </button>
            <span>
              第 {page} / {pages} 页
            </span>
            <button
              aria-label="下一页"
              disabled={!ready || page >= pages}
              onClick={() => instance?.scrollToPage(page + 1)}
            >
              <ChevronRight size={15} />
            </button>
          </div>
          <select aria-label="文档缩放" value={zoom} onChange={(e) => setZoom(e.target.value)}>
            <option value="fit">适合页宽</option>
            {[0.75, 1, 1.25, 1.5, 2].map((n) => (
              <option key={n} value={n}>
                {n * 100}%
              </option>
            ))}
          </select>
        </footer>
      )}
    </dialog>
  );
  return modal ? createPortal(panel, document.body) : panel;
}
