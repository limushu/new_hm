import { X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { Material } from '../../domain/types';
import { readCaseMaterialExcerpt, supportsExcerpt } from '../../services/caseMaterialExcerpt';
import { errorMessage } from '../../services/errors';
import type { ContextPart } from './caseAssistant';
export default function ContextPicker({
  options,
  caseId,
  materials,
  refs,
  recipient,
  close,
  pickPart,
  edit,
}: {
  options: ContextPart[];
  caseId: string;
  materials: Material[];
  refs: ContextPart[];
  recipient: string;
  close: () => void;
  pickPart: (part: ContextPart) => void;
  edit: (key: string, text: string) => void;
}) {
  const [reading, setReading] = useState('');
  const [issue, setIssue] = useState('');
  const readingId = useRef('');
  useEffect(
    () => () => {
      readingId.current = '';
    },
    [caseId],
  );
  const files = materials.filter((m) => m.caseId === caseId && m.kind === 'file' && !m.deletedAt);
  async function chooseFile(m: Material) {
    const key = 'file:' + m.id;
    const current = refs.find((r) => r.key === key);
    if (current) {
      pickPart(current);
      return;
    }
    if (readingId.current) return;
    readingId.current = m.id;
    setReading(m.id);
    setIssue('');
    try {
      const excerpt = await readCaseMaterialExcerpt(caseId, m.id);
      if (readingId.current === m.id)
        pickPart({ key, label: m.name, text: excerpt.text, truncated: excerpt.truncated });
    } catch (e) {
      if (readingId.current === m.id) setIssue(errorMessage(e));
    } finally {
      if (readingId.current === m.id) {
        readingId.current = '';
        setReading('');
      }
    }
  }
  return (
    <div className="ca-context">
      <div>
        <strong>选择本轮引用</strong>
        <button className="ca-icon" type="button" aria-label="收起引用预览" onClick={() => close()}>
          <X size={16} />
        </button>
      </div>
      <small>勾选的原文会随下一条问题发给{recipient}。可以先核对或删改。</small>
      {options.map((p) => {
        const selected = refs.find((x) => x.key === p.key);
        return (
          <div key={p.key} className="ca-part">
            <label>
              <input type="checkbox" checked={!!selected} onChange={() => pickPart(p)} />
              {p.label}
            </label>
            {selected ? (
              <textarea
                aria-label={p.label + '发送预览'}
                value={selected.text}
                onChange={(e) => edit(p.key, e.target.value)}
              />
            ) : (
              <p>{p.text}</p>
            )}
          </div>
        );
      })}
      <details className="ca-file-refs">
        <summary>引用本案文件{files.length ? ' · ' + files.length : ''}</summary>
        <small>
          {files.length
            ? '可引用 DOCX、TXT、Markdown 和文字 PDF，每份最多预览 3000 字。'
            : '先将文件添加到本案材料，再来这里选择。'}
        </small>
        {files.map((m) => {
          const part = refs.find((r) => r.key === 'file:' + m.id);
          return (
            <div key={m.id} className="ca-part">
              <label>
                <input
                  type="checkbox"
                  checked={!!part}
                  disabled={!!reading || !supportsExcerpt(m.name)}
                  onChange={() => void chooseFile(m)}
                />
                {m.name}
                {!supportsExcerpt(m.name) && <small>此格式暂不支持正文引用</small>}
              </label>
              {reading === m.id && <small role="status">正在读取正文…</small>}
              {part && (
                <>
                  {part.truncated && <small>已截取开头 3000 字，可编辑要发送的段落。</small>}
                  <textarea
                    aria-label={m.name + '发送预览'}
                    value={part.text}
                    onChange={(e) => edit(part.key, e.target.value)}
                  />
                </>
              )}
            </div>
          );
        })}
        {issue && (
          <p role="alert" className="ca-error">
            {issue}
          </p>
        )}
      </details>
    </div>
  );
}
