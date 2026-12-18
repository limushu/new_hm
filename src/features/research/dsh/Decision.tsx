import { useState, useCallback } from 'react';
import { Question } from '../../../../desktop/dsh/ui/Question';
import type { Decision } from '../../../services/dsh';

export function DecisionCard({
  item,
  send,
  append,
  model,
}: {
  item: Decision;
  send: (id: string, value: unknown) => Promise<void>;
  append: (text: string) => void;
  model: string;
}) {
  const { id, kind, detail: d } = item;
  const [selected, setSelected] = useState<string>();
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
  const note =
    kind === 'provide' ? '仅向 ' + model + ' 提供本次请求的内容。' : (d.note ?? d.reason);
  const button = {
    archive: '归入本案材料',
    material: '使用文件副本并继续',
    provide: '同意提供',
    approval: '仅允许这一次',
  }[kind];
  return (
    <section className="dsh-decision" role="group" aria-label={heading}>
      <h3>{heading}</h3>
      {note && <small>{note}</small>}
      {text && kind === 'provide' ? (
        <details className="dsh-review-detail">
          <summary>查看内容</summary>
          <div className="dsh-preview" tabIndex={0}>
            {text}
          </div>
        </details>
      ) : (
        text && (
          <div className="dsh-preview" tabIndex={0}>
            {text}
          </div>
        )
      )}
      {kind === 'material' && (
        <input
          type="search"
          aria-label="搜索本案材料"
          placeholder="搜索本案材料"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      )}
      {kind === 'material' && (
        <div className="dsh-files">
          {rows.map((r) => {
            const name = r.name.split(/[\\/]/).pop() ?? r.name;
            return (
              <div className="dsh-file" key={r.key}>
                <label title={r.name}>
                  <input
                    type="radio"
                    name="candidate"
                    checked={selected === r.key}
                    disabled={busy || r.available === false}
                    onChange={() => setSelected(r.key)}
                  />
                  <span>
                    {name}
                    {r.name !== name && <small>{r.name}</small>}
                  </span>
                </label>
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
          disabled={busy || (kind === 'material' && !selected)}
          onClick={() => submit({ allow: true, key: selected })}
        >
          {busy ? '正在提交…' : button}
        </button>
      </footer>
    </section>
  );
}
