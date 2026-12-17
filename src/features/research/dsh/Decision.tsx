import { useState, useCallback } from 'react';
import { Question } from '../../../../desktop/dsh/ui/Question';
import { modelChat } from '../../../services/modelChat';
import type { Decision } from '../../../services/dsh';

export function DecisionCard({
  item,
  send,
  append,
  model,
  caseId,
}: {
  caseId: string;
  item: Decision;
  send: (id: string, value: unknown) => Promise<void>;
  append: (text: string) => void;
  model: string;
}) {
  const { id, kind, detail: d } = item;
  const [preview, setPreview] = useState<string>();
  const [selected, setSelected] = useState<string[]>([]);
  const [title, setTitle] = useState(d.library ?? '');
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submit = useCallback(
    (value: unknown) => {
      setBusy(true);
      setError('');
      void send(id, value).catch((e) => {
        setBusy(false);
        setError(String(e));
      });
    },
    [id, send],
  );
  const picking = kind === 'templates' || kind === 'material';
  const library = kind === 'templates';
  const rows = (d.rows ?? []).filter(
    (r) => !query || r.name.toLowerCase().includes(query.toLowerCase()),
  );
  if (kind === 'question')
    return (
      <>
        <Question
          sessionId={d.sessionId!}
          questions={d.questions!}
          answer={submit}
          append={append}
        />
        {error && <p role="alert">{error}</p>}
      </>
    );
  const heading = d.title ?? '允许执行 ' + d.toolName + ' 吗？';
  const text = d.text ?? (d.args ? JSON.stringify(d.args, null, 2) : d.reason);
  const note = library
    ? '只保存勾选文件的完整副本，向 ' + model + ' 提供勾选的名称。保存后继续当前任务。'
    : kind === 'provide'
      ? '以下正文将提供给 ' + model + '，请核对个人信息和旧案内容。'
      : (d.note ?? d.reason);
  const button = library
    ? '保存 ' + selected.length + ' 份并继续'
    : kind === 'material'
      ? '预览正文'
      : kind === 'provide'
        ? '提供正文并继续'
        : (d.confirm ?? '仅允许这一次');
  return (
    <section className="dsh-decision" role="group" aria-label={heading}>
      <h3>{heading}</h3>
      {note && <small>{note}</small>}
      {text && (
        <div className="dsh-preview" tabIndex={0}>
          {text}
        </div>
      )}
      {library && (
        <>
          <div className="dsh-options">
            <input
              aria-label="模板库名称"
              placeholder="模板库名称"
              value={title}
              disabled={d.existing}
              onChange={(e) => setTitle(e.target.value)}
            />
            <input
              type="search"
              aria-label="筛选候选模板"
              placeholder="搜索文件名或路径"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <small>
            {d.rows?.length} 份候选 · 已合并 {d.duplicates} 份重复文件 · 跳过 {d.skipped} 项
            {d.incomplete ? ' · 部分目录未扫描，可缩小范围重试' : ''}
          </small>
        </>
      )}
      {preview && (
        <>
          <button className="dsh-button" onClick={() => setPreview(undefined)}>
            返回选择文件
          </button>
          <div className="dsh-preview">{preview}</div>
        </>
      )}
      {picking && !preview && (
        <div className="dsh-files">
          {rows.map((r) => {
            const name = r.name.split(/[\\/]/).pop() ?? r.name;
            return (
              <div className="dsh-file" key={r.key}>
                <label title={r.name}>
                  <input
                    type={library ? 'checkbox' : 'radio'}
                    name="candidate"
                    checked={selected.includes(r.key)}
                    disabled={busy || r.available === false}
                    onChange={(e) =>
                      setSelected(
                        e.target.checked
                          ? library
                            ? [...selected, r.key]
                            : [r.key]
                          : selected.filter((k) => k !== r.key),
                      )
                    }
                  />
                  <span>
                    {name}
                    {r.name !== name && <small>{r.name}</small>}
                  </span>
                  {r.category && <small>{r.category}</small>}
                </label>
                {library && d.session && r.available && (
                  <button
                    className="dsh-button"
                    onClick={() => {
                      setError('');
                      void modelChat
                        .resources(caseId, { action: 'preview', session: d.session!, key: r.key })
                        .then((v) => {
                          if (v.kind === 'preview')
                            setPreview(
                              v.name +
                                '\n\n' +
                                (v.text || '当前格式仅可保存副本') +
                                (v.truncated ? '\n预览至此，保存时会保留原件全文。' : ''),
                            );
                        })
                        .catch((e) => setError(String(e)));
                    }}
                  >
                    预览
                  </button>
                )}
              </div>
            );
          })}
          {!rows.length && <p>没有匹配项</p>}
        </div>
      )}
      {error && <p role="alert">{error}</p>}
      <footer>
        <button className="dsh-button" disabled={busy} onClick={() => submit({ allow: false })}>
          {kind === 'provide' ? '不提供' : '取消'}
        </button>
        <button
          className="dsh-button dsh-primary"
          disabled={
            busy ||
            (picking && !selected.length) ||
            (library && (!title.trim() || selected.length > 200))
          }
          onClick={() => submit({ allow: true, keys: selected, title, key: selected[0] })}
        >
          {busy ? '正在提交…' : button}
        </button>
      </footer>
    </section>
  );
}
