import { useState, type Dispatch, type SetStateAction } from 'react';
import { Paperclip } from 'lucide-react';
import type { Material } from '../../domain/types';

// Local draft only. A model connection never determines this preview.
function attachmentMode(name: string) {
  if (/\.(?:txt|md|docx)$/i.test(name)) return '正文';
  if (/\.(?:pdf|png|jpe?g|webp)$/i.test(name)) return '原件';
  return null;
}

export default function AttachmentPicker({
  materials: all,
  caseId,
  busy,
  ids,
  setIds,
  edit,
}: {
  materials: Material[];
  caseId: string;
  busy: boolean;
  ids: string[];
  setIds: Dispatch<SetStateAction<string[]>>;
  edit: () => void;
}) {
  const [filter, setFilter] = useState('');
  const materials = all.filter((m) => m.caseId === caseId && m.kind === 'file' && !m.deletedAt);
  return (
    <details className="research-attachments">
      <summary>
        <Paperclip size={16} /> 附加本案材料{ids.length ? ' · ' + ids.length + ' 份' : ''}
      </summary>
      <label>
        查找材料
        <input
          type="search"
          value={filter}
          disabled={busy}
          placeholder="按文件名查找"
          onChange={(e) => setFilter(e.target.value)}
        />
      </label>
      <div className="research-file-list">
        {materials
          .filter((m) => m.name.toLocaleLowerCase().includes(filter.toLocaleLowerCase()))
          .map((m) => {
            const mode = attachmentMode(m.name);
            return (
              <label key={m.id} className="research-file-line">
                <input
                  type="checkbox"
                  checked={ids.includes(m.id)}
                  disabled={busy || !mode || (!ids.includes(m.id) && ids.length >= 8)}
                  onChange={(e) => {
                    setIds((old) =>
                      e.target.checked ? [...old, m.id] : old.filter((id) => id !== m.id),
                    );
                    edit();
                  }}
                />
                <span>{m.name}</span>
                <small>{mode ?? '此服务不支持'}</small>
              </label>
            );
          })}
      </div>
      {!materials.length && <p className="field-hint">本案还没有材料，可以粘贴需要研究的段落。</p>}
    </details>
  );
}
