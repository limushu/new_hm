import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { DocxEditor, type DocxEditorRef } from '@docx-editor.dev/react';
import zhCN from '@docx-editor.dev/i18n/zh-CN';
import { Download, FileText, Pencil, Save, X } from 'lucide-react';
import { useBackNavigation } from '../../components/useBackNavigation';
import type { SaveAction, WordSource } from '../../domain/types';
import { errorMessage } from '../../services/errors';
import { command } from '../../services/repository';
import '@docx-editor.dev/react/styles.css';
import './word-workspace.css';

export type OpenWord = { name: string; source: WordSource };
const browserFonts = [] as const;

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
}: {
  file: OpenWord;
  save?: SaveAction;
  onClose: () => void;
  modal?: boolean;
}) {
  const host = useRef<HTMLDialogElement>(null);
  const editor = useRef<DocxEditorRef>(null);
  const writing = useRef(false);
  const revision = useRef(0);
  const [snapshot, setSnapshot] = useState<{ bytes: Uint8Array<ArrayBuffer>; digest: string }>();
  const [editing, setEditing] = useState(false);
  const [ready, setReady] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirmClose, setConfirmClose] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    command('open_word_document', { source: file.source })
      .then((result) => {
        if (live)
          setSnapshot({
            bytes: Uint8Array.from(atob(result.content), (ch) => ch.charCodeAt(0)),
            digest: result.digest,
          });
      })
      .catch((e) => {
        if (live) setError(errorMessage(e));
      });
    return () => {
      live = false;
    };
  }, [
    file.source.kind,
    file.source.id,
    file.source.caseId,
    file.source.kind === 'chatOutput' ? file.source.turn : null,
    file.name,
  ]);
  useLayoutEffect(() => {
    const dialog = host.current!;
    if (modal || editing) dialog.showModal();
    else dialog.show();
    return () => dialog.close();
  }, [modal, editing]);
  useEffect(() => {
    if (!dirty) return;
    const guard = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', guard);
    return () => window.removeEventListener('beforeunload', guard);
  }, [dirty]);
  function close() {
    if (writing.current) return;
    if (dirty) setConfirmClose(true);
    else onClose();
  }
  useBackNavigation(close, 110);
  const persist = useCallback(async () => {
    if (!snapshot || !dirty || writing.current) return;
    writing.current = true;
    setBusy(true);
    setError('');
    const started = revision.current;
    try {
      const buffer = await editor.current?.save();
      if (!buffer) throw Error('编辑器还未准备好。');
      const digest = await save('save_word_document', {
        source: file.source,
        expected: snapshot.digest,
        content: encode(buffer),
      });
      setSnapshot((previous) => previous && { ...previous, digest });
      if (started === revision.current) {
        setDirty(false);
        setConfirmClose(false);
        setEditing(false);
      }
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      writing.current = false;
      setBusy(false);
    }
  }, [snapshot, dirty, save, file.source]);
  useEffect(() => {
    if (!editing) return;
    const shortcut = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
        event.preventDefault();
        event.stopPropagation();
        void persist();
      }
    };
    window.addEventListener('keydown', shortcut, true);
    return () => window.removeEventListener('keydown', shortcut, true);
  }, [editing, persist]);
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
        <FileText size={18} aria-hidden="true" />
        <strong title={file.name}>{file.name}</strong>
        {dirty && <small>未保存</small>}
        {file.source.kind === 'chatOutput' && (
          <button
            type="button"
            disabled={!ready || dirty || busy}
            aria-label="另存 Word 到本机"
            onClick={async () => {
              if (file.source.kind !== 'chatOutput') return;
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
        {editing ? (
          <button type="button" disabled={!dirty || busy} onClick={() => void persist()}>
            <Save size={15} />
            {busy ? '保存中' : '保存'}
          </button>
        ) : (
          <button type="button" disabled={!ready} onClick={() => setEditing(true)}>
            <Pencil size={15} />
            编辑
          </button>
        )}
        <button type="button" aria-label="关闭 Word 文档" disabled={busy} onClick={close}>
          <X size={17} />
        </button>
      </div>
      {error && (
        <p className="word-message" role="alert">
          {error}
        </p>
      )}
      {confirmClose && (
        <div className="word-confirm" role="alert">
          <span>文档中有未保存的修改。</span>
          <button type="button" onClick={() => setConfirmClose(false)}>
            继续编辑
          </button>
          <button type="button" onClick={onClose}>
            放弃修改并关闭
          </button>
        </div>
      )}
      {snapshot ? (
        <div className="word-canvas">
          <DocxEditor
            ref={editor}
            document={snapshot.bytes}
            title={file.name}
            mode={editing ? 'edit' : 'view'}
            fonts={browserFonts}
            localFonts="detect"
            locale="zh-CN"
            i18n={zhCN}
            rulers={false}
            fontNotice={false}
            menu={false}
            navigation={false}
            zoomMode="auto"
            chrome={editing}
            onReady={() => setReady(true)}
            onSave={() => void persist()}
            onChange={(change) => {
              if (editing && !change.source) {
                revision.current++;
                setDirty(true);
              }
            }}
          />
        </div>
      ) : (
        !error && (
          <p className="word-message" role="status">
            正在读取 Word 文档…
          </p>
        )
      )}
    </dialog>
  );
  return modal ? createPortal(panel, document.body) : panel;
}
