import { useEffect, useRef, useState } from 'react';
import type { Material, PrintSelection, Commands } from '../../domain/types';
import Dialog from '../../components/Dialog';
import Button from '../../components/Button';
import { errorMessage } from '../../services/errors';
import { command } from '../../services/repository';
import { useSubsystems } from '../../platform/SubsystemProvider';
import { supports } from '../../platform/subsystems';
import { materialPrintGroups, prepareSheets, openPrintWindow } from '../../services/materialPrint';
import './material-print.css';

function PagePrint({ caseId, files }: { caseId: string; files: Material[] }) {
  const paper = useRef<HTMLIFrameElement>(null);
  const [pages, setPages] = useState(0);
  const [error, fail] = useState('');
  const [opened, mark] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    const frame = paper.current!;
    void prepareSheets(frame, caseId, files, controller.signal)
      .then((n) => {
        if (!controller.signal.aborted) setPages(n);
      })
      .catch((e) => {
        if (!controller.signal.aborted) fail(errorMessage(e));
      });
    return () => controller.abort();
  }, [caseId, files]);
  return (
    <section>
      <h3>
        PDF 和图片 · {files.length} 份{pages > 0 && ' · ' + pages + ' 页'}
      </h3>
      <p>{files.map((f) => f.name).join('、')}</p>
      <iframe className="paper-preview" title="打印页面预览" ref={paper} hidden={!pages} />
      {error ? (
        <p role="alert">{error}</p>
      ) : pages ? (
        <>
          <Button
            variant="primary"
            onClick={() => {
              try {
                openPrintWindow(paper.current!);
                mark(true);
              } catch (e) {
                fail(errorMessage(e));
              }
            }}
          >
            {opened ? '重新打开打印窗口' : '打开打印窗口'}
          </Button>
          <small>按列表顺序合并，在系统窗口选择打印机并确认。</small>
        </>
      ) : (
        <p role="status">正在生成打印预览…</p>
      )}
    </section>
  );
}

function DocumentPrint({ caseId, files }: { caseId: string; files: Material[] }) {
  const { manifest } = useSubsystems();
  const native = supports(manifest, 'material-print');
  const [job, setJob] = useState<PrintSelection>();
  const [result, setResult] = useState<Commands['print_materials']['result']>();
  const [error, fail] = useState('');
  const [sending, setSending] = useState(false);
  const accepted = useRef(false);
  useEffect(() => {
    if (!native) return;
    let live = true;
    queueMicrotask(() => {
      if (!live) return;
      void command('prepare_material_print', { caseId, ids: files.map((f) => f.id) })
        .then((value) => {
          if (!live) return;
          if (
            value.files.length !== files.length ||
            files.some((f) => !value.files.some((item) => item.id === f.id && item.name === f.name))
          )
            throw Error('材料已变化，请重新选择。');
          setJob(value);
        })
        .catch((e) => {
          if (live) fail(errorMessage(e));
        });
    });
    return () => {
      live = false;
    };
  }, [native, caseId, files]);
  const available = job?.files.filter((f) => f.available) ?? [];
  async function submit() {
    if (!job || !available.length || accepted.current) return;
    accepted.current = true;
    setSending(true);
    try {
      setResult(
        await command('print_materials', { caseId, printer: job.printer, files: available }),
      );
    } catch (e) {
      fail(errorMessage(e));
    } finally {
      setSending(false);
    }
  }
  return (
    <section>
      <h3>通过本机应用打印 · {files.length} 份</h3>
      <ul>
        {files.map((f) => (
          <li key={f.id}>
            <span>{f.name}</span>
            {job?.files.find((a) => a.id === f.id)?.available === false ? (
              <small>未找到打印操作，请用默认应用打开后打印</small>
            ) : (
              result && (
                <small>
                  {result.find((r) => r.id === f.id)?.submitted ? '已交给应用' : '未提交'}
                </small>
              )
            )}
          </li>
        ))}
      </ul>
      {!native ? (
        <p>当前设备不支持通过本机应用提交打印。</p>
      ) : error ? (
        <p role="alert">{error}</p>
      ) : !job ? (
        <p role="status">正在检查默认打印机和文件关联…</p>
      ) : result ? (
        <p role="status">
          已向本机应用提交 {result.filter((r) => r.submitted).length}{' '}
          份。实际打印情况请查看系统打印队列。
        </p>
      ) : (
        available.length > 0 && (
          <>
            <p>
              默认打印机 <strong>{job.printer}</strong>
            </p>
            <small>确认后应用可能直接打印，不再弹出设置窗口。仅提交上面支持打印的文件。</small>
            <Button variant="primary" disabled={sending} onClick={() => void submit()}>
              {sending ? '正在提交…' : '确认打印 ' + available.length + ' 份'}
            </Button>
          </>
        )
      )}
    </section>
  );
}

export default function PrintDialog({
  caseId,
  files,
  onClose,
}: {
  caseId: string;
  files: Material[];
  onClose: () => void;
}) {
  const [groups] = useState(() => materialPrintGroups(caseId, files));
  return (
    <Dialog
      title={'打印材料 · ' + files.length + ' 份'}
      className="material-print"
      onClose={onClose}
    >
      {!groups ? (
        <p role="alert">材料选择已变化，请关闭后重新选择。</p>
      ) : (
        <>
          {!!groups.pages.length && <PagePrint files={groups.pages} caseId={caseId} />}
          {!!groups.documents.length && <DocumentPrint files={groups.documents} caseId={caseId} />}
        </>
      )}
    </Dialog>
  );
}
