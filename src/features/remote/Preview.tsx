import { useEffect, useState, useRef, lazy, Suspense } from 'react';
import { ChevronLeft, ChevronRight, X } from 'lucide-react';
import { base64url } from 'jose';
import type { DocumentData, RPC, Room, Target } from '../../services/remote/contracts';
import { generalChatId } from '../../services/assistantTopics';
import { digest } from '../../services/remote/files';
import { createPdfLoadingTask } from '../../services/pdfDocument';
import '../materials/word-workspace.css';

const Word = lazy(() => import('../materials/WordEngine'));
type Bytes = Uint8Array<ArrayBuffer>;
function Pdf({ bytes }: { bytes: Bytes }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [page, select] = useState(1),
    [count, countPages] = useState(0);
  const [error, report] = useState('');
  useEffect(() => {
    let active = true;
    const loading = createPdfLoadingTask(bytes.slice());
    void loading
      .then((t) => t.promise)
      .then(async (pdf) => {
        if (!active) return;
        countPages(pdf.numPages);
        const sheet = await pdf.getPage(page);
        if (!active || !canvas.current) return;
        const first = sheet.getViewport({ scale: 1 });
        const viewport = sheet.getViewport({
          scale: Math.min(2, 1600 / Math.max(first.width, first.height)),
        });
        const el = canvas.current;
        el.width = viewport.width;
        el.height = viewport.height;
        await sheet.render({ canvas: el, canvasContext: el.getContext('2d')!, viewport }).promise;
      })
      .catch(() => {
        if (active) report('无法打开这个 PDF 文件');
      });
    return () => {
      active = false;
      void loading.then((t) => t.destroy()).catch(() => {});
    };
  }, [bytes, page]);
  return (
    <div className="remote-pdf">
      {error || (
        <>
          <div>
            <button
              type="button"
              aria-label="上一页"
              disabled={page <= 1}
              onClick={() => select(page - 1)}
            >
              <ChevronLeft />
            </button>
            {page} / {count}
            <button
              type="button"
              aria-label="下一页"
              disabled={page >= count}
              onClick={() => select(page + 1)}
            >
              <ChevronRight />
            </button>
          </div>
          <canvas ref={canvas} />
        </>
      )}
    </div>
  );
}

export default function Preview({
  room,
  item,
  target,
  call,
  close,
}: {
  room: Room;
  item: string;
  target: Target;
  call: RPC;
  close: () => void;
}) {
  const [file, set] = useState<DocumentData & { bytes: Bytes }>();
  const [error, report] = useState('');
  const [confirm, ask] = useState(false),
    [busy, wait] = useState(false);
  const [done, receipt] = useState('');
  const [zoomed, setZoomed] = useState(false);
  useEffect(() => {
    let live = true;
    void call('preview', { ...target, item })
      .then(async (result) => {
        const bytes = new Uint8Array(base64url.decode(result.content));
        if (
          result.legacyText === undefined &&
          (bytes.length !== result.size || (await digest(bytes)) !== result.sha256)
        )
          throw Error('文件校验未通过，请重新打开');
        if (live) set({ ...result, bytes });
      })
      .catch((e) => {
        if (live) report(String(e));
      });
    return () => {
      live = false;
    };
  }, [call, item, target]);
  async function archive() {
    if (!file || busy) return;
    wait(true);
    report('');
    try {
      const result = await call('archive', {
        ...target,
        item,
        caseTitle: room.title,
        sha256: file.sha256,
      });
      receipt('已归入「' + room.title + '」的材料 · ' + result.name);
    } catch (e) {
      report(String(e));
    } finally {
      wait(false);
      ask(false);
    }
  }
  return (
    <section className="remote-preview" aria-label="文件预览">
      <div className="remote-tools">
        <strong>{file?.name || item.split('/').at(-1)}</strong>
        {file &&
          file.legacyText === undefined &&
          /\.(docx?|pdf|png|jpe?g|webp)$/i.test(file.name) && (
            <button type="button" aria-pressed={zoomed} onClick={() => setZoomed(!zoomed)}>
              {zoomed ? '适合页宽' : '放大'}
            </button>
          )}
        <button type="button" aria-label="关闭文件" onClick={close}>
          <X />
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      {!file && !error && <p role="status">正在从电脑读取并校验文件…</p>}
      {file && (
        <>
          <div className="remote-document" data-zoomed={zoomed}>
            {file.legacyText !== undefined ? (
              <pre>{file.legacyText}</pre>
            ) : /\.docx?$/i.test(file.name) ? (
              <div className="word-canvas">
                <Suspense fallback="正在排版…">
                  <Word
                    bytes={file.bytes}
                    paper
                    editing={false}
                    zoom={zoomed ? '1' : 'fit'}
                    onReady={() => {}}
                    save={() => {}}
                    onEdit={() => {}}
                  />
                </Suspense>
              </div>
            ) : /\.pdf$/i.test(file.name) ? (
              <Pdf bytes={file.bytes} />
            ) : /\.(txt|md)$/i.test(file.name) ? (
              <pre>{new TextDecoder().decode(file.bytes)}</pre>
            ) : /\.(png|jpe?g|webp)$/i.test(file.name) ? (
              <img
                alt={file.name}
                src={
                  'data:image/' +
                  file.name.split('.').at(-1)?.toLowerCase().replace(/^jpg$/, 'jpeg') +
                  ';base64,' +
                  file.content.replaceAll('-', '+').replaceAll('_', '/')
                }
              />
            ) : (
              <p>此格式请在电脑上预览</p>
            )}
          </div>
          {done ? (
            <p role="status">{done}</p>
          ) : (
            room.id !== generalChatId && (
              <div className="remote-file-actions">
                {confirm ? (
                  <>
                    <span>将此版本归入「{room.title}」的材料？</span>
                    <button type="button" disabled={busy} onClick={() => ask(false)}>
                      取消
                    </button>
                    <button
                      type="button"
                      className="remote-main"
                      disabled={busy}
                      onClick={() => void archive()}
                    >
                      确认归档
                    </button>
                  </>
                ) : (
                  <button type="button" onClick={() => ask(true)}>
                    归入本案材料
                  </button>
                )}
              </div>
            )
          )}
        </>
      )}
    </section>
  );
}
