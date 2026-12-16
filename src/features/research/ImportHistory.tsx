import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, FileUp } from 'lucide-react';
import { modelHistory, type HistoryPreview, type ImportRoute } from '../../services/modelChat';
import { errorMessage } from '../../services/errors';
import './import-history.css';

export default function ImportHistory({
  caseId,
  route,
  target,
  done,
}: {
  caseId: string;
  route: ImportRoute;
  target: string;
  done: (status?: string) => void;
}) {
  const [preview, setPreview] = useState<HistoryPreview>();
  const [selected, setSelected] = useState<number[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const active = useRef(false);
  const ticket = useRef('');
  function release(value: string) {
    if (value) void modelHistory.cancelImport(caseId, value).catch(() => {});
  }
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      release(ticket.current);
    };
  }, [caseId]);
  async function pick() {
    if (busy) return;
    setError('');
    setBusy(true);
    try {
      const result = await modelHistory.previewImport(caseId, route);
      if (!result) return;
      if (!active.current) {
        release(result.ticket);
        return;
      }
      const previous = ticket.current;
      ticket.current = result.ticket;
      release(previous);
      setPreview(result);
      setSelected([]);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  async function submit() {
    if (!selected.length || busy || !preview) return;
    setError('');
    setBusy(true);
    try {
      const { added, duplicates } = await modelHistory.confirmImport(
        caseId,
        route,
        preview.ticket,
        selected,
      );
      ticket.current = '';
      done(
        '已导入 ' +
          added +
          ' 个会话' +
          (duplicates ? '，跳过 ' + duplicates + ' 个重复会话' : '') +
          '。',
      );
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="ca-history ca-import" aria-label="导入历史对话">
      <header>
        <button disabled={busy} type="button" onClick={() => done()} aria-label="返回历史对话">
          <ChevronLeft size={17} />
        </button>
        <h2>导入会话</h2>
      </header>
      <p>
        保存位置 · <strong>{target}</strong>
      </p>
      <p>
        仅在本机保存完整问答。不会导入附件、操作权限和思考过程。继续提问时，请主动引用需要的旧内容。
      </p>
      <p>
        支持 DeepSeek 第 3 版 ZIP 或含 messages 的 JSON，每次最多预览 100 个会话。原文件上限 32
        MiB，读取正文总计上限 16 MiB。
      </p>
      <button type="button" className="ca-import-pick" disabled={busy} onClick={() => void pick()}>
        <FileUp size={16} />
        {preview ? '重新选择文件' : '选择导出文件'}
      </button>
      {error && <p role="alert">{error}</p>}
      {preview && (
        <>
          <p>
            <strong>{preview.file}</strong> · 原件 {preview.bytes.toLocaleString()} 字节 · 读取{' '}
            {preview.expanded.toLocaleString()} 字节
            <br />
            SHA-256 {preview.digest.slice(0, 12)}… · 可导入 {preview.sessions.length} 个 · 跳过{' '}
            {preview.skipped} 个
          </p>
          <div className="ca-import-options">
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                setSelected(
                  selected.length === preview.sessions.length
                    ? []
                    : preview.sessions.map((_, i) => i),
                )
              }
            >
              {selected.length === preview.sessions.length ? '取消全选' : '全选'}
            </button>
            <button type="button" disabled={busy} onClick={() => done()}>
              取消
            </button>
            <button
              type="button"
              className="ca-import-confirm"
              disabled={busy || !selected.length}
              onClick={() => void submit()}
            >
              导入所选（{selected.length}）
            </button>
          </div>
          {preview.sessions.map((item, i) => (
            <label className="ca-import-item" key={i}>
              <input
                type="checkbox"
                disabled={busy}
                checked={selected.includes(i)}
                onChange={(e) =>
                  setSelected(e.target.checked ? [...selected, i] : selected.filter((j) => i !== j))
                }
              />
              <span>
                <strong>{item.title}</strong>
                <small>
                  {item.kind === 'deepseek' ? 'DeepSeek' : '消息 JSON'} · {item.turns} 轮 · 略过{' '}
                  {item.omitted} 条消息或片段{item.date ? ' · ' + item.date : ''}
                </small>
                <span>首问　{item.question}</span>
                <span>答复末段　{item.ending}</span>
              </span>
            </label>
          ))}
        </>
      )}
    </section>
  );
}
