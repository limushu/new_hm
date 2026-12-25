import { useState, useCallback } from 'react';
import {
  ApprovalPanel,
  ApprovalCard,
  zh,
  type ApprovalKey,
} from '../../../../desktop/dsh/ui/Approval';
import { Question } from '../../../../desktop/dsh/ui/Question';
import type { Decision } from '../../../services/dsh';

export function DecisionCard({
  item,
  send,
  append,
  openRobot,
  model,
}: {
  item: Decision;
  send: (id: string, value: unknown) => Promise<void>;
  append: (text: string) => void;
  openRobot?: () => void;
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
      <Question
        sessionId={d.sessionId!}
        requestId={id}
        questions={d.questions!}
        send={send}
        append={append}
      />
    );
  if (kind === 'approval') {
    const t = (key: ApprovalKey, values?: Record<string, string>) =>
      zh[key].replace(/\{(\w+)\}/g, (_, k) => String(values?.[k] ?? ''));
    return (
      <>
        <ApprovalPanel
          t={t}
          matched={{
            key: id,
            callId: d.callId ?? id,
            reason: d.reason,
            displayReason: d.displayReason,
            toolName: d.toolName ?? '',
            answerable: true,
            answer: async (decision) => {
              setError('');
              try {
                await send(id, { allow: decision === 'allowed-once' });
              } catch (e) {
                setError(String(e));
                throw e;
              }
            },
          }}
          resolveReason={(reason) => reason['zh-CN'] ?? reason.zh ?? reason.en}
          renderFactorySlot={(_, props) => (
            <ApprovalCard
              {...props}
              t={t}
              renderSlot={() => (d.args ? <pre>{JSON.stringify(d.args, null, 2)}</pre> : null)}
            />
          )}
        />
        {error && <p role="alert">{error}</p>}
      </>
    );
  }
  const heading = d.title ?? '允许执行 ' + d.toolName + ' 吗？';
  const text = d.text ?? (d.args ? JSON.stringify(d.args, null, 2) : d.reason);
  const note =
    kind === 'provide' ? '仅向 ' + model + ' 提供本次请求的内容。' : (d.note ?? d.reason);
  const button = {
    delivery: '确认发送',
    archive: '归入本案材料',
    filing: d.action ?? '确认归档',
    material: '使用文件副本并继续',
    provide: '同意提供',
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
      {kind === 'delivery' && (
        <div className="dsh-delivery-actions">
          {openRobot && (
            <button className="dsh-button" type="button" disabled={busy} onClick={openRobot}>
              打开 IM 机器人
            </button>
          )}
          <button
            className="dsh-button"
            type="button"
            disabled={busy}
            onClick={() => submit({ allow: true, refresh: true })}
          >
            刷新收件人
          </button>
        </div>
      )}
      {(kind === 'material' || (kind === 'delivery' && (d.rows?.length ?? 0) > 5)) && (
        <input
          type="search"
          aria-label={kind === 'delivery' ? '搜索收件人' : '搜索本案材料'}
          placeholder={kind === 'delivery' ? '搜索收件人' : '搜索本案材料'}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            if (kind === 'delivery') setSelected(undefined);
          }}
        />
      )}
      {(kind === 'material' || (kind === 'delivery' && !!d.rows?.length)) && (
        <div className="dsh-files">
          {rows.map((r) => {
            const name = kind === 'delivery' ? r.name : (r.name.split(/[\\/]/).pop() ?? r.name);
            return (
              <div className="dsh-file" key={r.key}>
                <label title={r.name}>
                  <input
                    type="radio"
                    name={'candidate-' + id}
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
          disabled={busy || ((kind === 'material' || kind === 'delivery') && !selected)}
          onClick={() => submit({ allow: true, key: selected })}
        >
          {busy ? '正在提交…' : button}
        </button>
      </footer>
    </section>
  );
}
