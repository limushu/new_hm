import { useEffect, useRef, useState } from 'react';
import { BookMarked, Search } from 'lucide-react';
import Dialog from '../../components/Dialog';
import {
  type Action,
  type Address,
  type Annotation,
  type Review,
  type Entry,
  type Panel,
  type Search as Filter,
  changes,
  confirmed,
  evidence,
} from '../../services/evidence';
import { errorMessage } from '../../services/errors';
import { PassageLink } from './AgentSteps';
import './evidence-book.css';

const reviews = { pending: '待核查', checked: '已对照原文', disputed: '有异议' };
const relations = { supports: '支持', conflicts: '相反', unclear: '待定' };
const proofs = {
  original: '已匹配案卷原件',
  library: '已匹配资料库留存副本',
  changed: '原文有变或无法访问',
  historical: '历史摘录 · 需要重新提供原件',
  unchecked: '未重新核对版本',
};
const all: Filter = { query: '', review: null, timeline: false, offset: 0 };
const empty: Panel = { rows: [], more: false, excerpt: null };

function historicalSource({ source }: Entry) {
  return (!!source.origin && source.origin !== 'resource.read') || source.version?.length !== 64;
}
function Receipt({
  entry,
  caseId,
  verify,
}: {
  entry: Entry;
  caseId: string;
  verify: (entry: Entry, ok: boolean) => void;
}) {
  const { source, target, proof } = entry;
  const historical = historicalSource(entry);
  return (
    <div className="eb-receipt">
      <span>
        {source.name}
        {source.page ? ' · 第 ' + source.page + ' 页' : ''} · 第 {source.offset + 1} 字
        {source.version && ' · ' + source.version.slice(0, 12)}
      </span>
      <span data-proof={proof}>{proofs[historical ? 'historical' : proof]}</span>
      {historical ? (
        <blockquote>{source.quote}</blockquote>
      ) : (
        <PassageLink
          verified={(ok) => verify(entry, ok)}
          address={{ caseId, ...target.at }}
          step={{ source, label: '出处', detail: '核对上下文' }}
        />
      )}
    </div>
  );
}

function Editor({
  entry,
  change,
}: {
  entry: Entry;
  change: (fields: Partial<Annotation>) => void;
}) {
  const { form } = entry;
  const required = form.review !== 'pending';
  return (
    <div className="eb-editor">
      <label>
        争点
        <input
          value={form.issue}
          placeholder="这段原文说明什么"
          maxLength={96}
          required
          onChange={(e) => change({ issue: e.target.value })}
        />
      </label>
      <div className="eb-fields">
        <label>
          事实日期（可留空）
          <input
            type="date"
            value={form.date ?? ''}
            min="0001-01-01"
            max="9999-12-31"
            onChange={(e) => change({ date: e.target.value || null })}
          />
        </label>
        <label>
          与争点的关系
          <select
            value={form.relation}
            onChange={(e) => change({ relation: e.target.value as Annotation['relation'] })}
          >
            {Object.entries(relations).map(([value, text]) => (
              <option key={value} value={value}>
                {text}
              </option>
            ))}
          </select>
        </label>
        <label>
          核查意见
          <select
            value={form.review}
            onChange={(e) => change({ review: e.target.value as Review })}
          >
            {Object.entries(reviews).map(([value, text]) => (
              <option key={value} disabled={value === 'checked' && !confirmed(entry)} value={value}>
                {text}
              </option>
            ))}
          </select>
        </label>
      </div>
      <label>
        理由{required ? '（必填）' : ''}
        <input
          value={form.reason}
          maxLength={240}
          required={required}
          placeholder="记录依据或分歧"
          onChange={(e) => change({ reason: e.target.value })}
        />
      </label>
      <label>
        待补事项
        <input
          value={form.gap}
          maxLength={180}
          placeholder="尚缺的材料或待问的问题"
          onChange={(e) => change({ gap: e.target.value })}
        />
      </label>
    </div>
  );
}

type Editing = { items: Entry[]; picked: Set<string> };
export default function EvidenceBook({
  caseId,
  start,
  fill,
  close,
}: {
  caseId: string;
  start?: Address;
  fill: (text: string) => void;
  close: () => void;
}) {
  const [panel, setPanel] = useState(empty);
  const [editing, setEditing] = useState<Editing>();
  const [filter, setFilter] = useState(all);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [removing, setRemoving] = useState('');
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [checkRevision, setCheckRevision] = useState(0);
  const [notice, setNotice] = useState('');
  const [discard, setDiscard] = useState(false);
  const [dirty, setDirty] = useState(false);
  const top = useRef<HTMLDivElement>(null);
  function edit({ rows }: Panel) {
    setEditing({ items: rows, picked: new Set(rows.map((e) => e.target.seal)) });
    setDiscard(false);
    setDirty(false);
    setRemoving('');
    requestAnimationFrame(() => top.current?.scrollIntoView({ block: 'start' }));
  }
  useEffect(() => {
    let mounted = true;
    const action: Action = start ? { type: 'prepare', at: start } : { type: 'list', search: all };
    evidence(caseId, action)
      .then((data) => {
        if (!mounted) return;
        if (start) edit(data);
        else setPanel(data);
      })
      .catch((e) => {
        if (mounted) setError(errorMessage(e));
      })
      .finally(() => {
        if (mounted) setBusy(false);
      });
    return () => {
      mounted = false;
    };
  }, [caseId, start]);
  async function run(action: Action, success: (data: Panel) => void | Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError('');
    setNotice('');
    setRemoving('');
    try {
      await success(await evidence(caseId, action));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  function show(data: Panel, search: Filter) {
    setCheckRevision((n) => n + 1);
    setFilter(search);
    setPanel(data);
    setQuery(search.query);
    setSelected([]);
    setEditing(undefined);
    setDirty(false);
    setDiscard(false);
    requestAnimationFrame(() => top.current?.scrollIntoView({ block: 'start' }));
  }
  function refresh(fields: Partial<Filter> = {}) {
    const search = { ...filter, query: query.trim(), offset: 0, ...fields };
    void run({ type: 'list', search }, (data) => show(data, search));
  }
  function cancel() {
    if (dirty && !discard) {
      setDiscard(true);
      return;
    }
    if (start) {
      close();
      return;
    }
    setEditing(undefined);
    setDirty(false);
    setDiscard(false);
    setError('');
  }
  function quit() {
    if (busy) return;
    if (dirty) {
      setDiscard(true);
      return;
    }
    close();
  }
  const items = editing ? changes(editing.items, editing.picked) : [];
  const keys = panel.rows
    .filter((e) => selected.includes(e.target.key!.id))
    .map((e) => e.target.key!);
  function verify(entry: Entry, ok: boolean) {
    const update = (row: Entry): Entry =>
      row.target.seal === entry.target.seal
        ? {
            ...row,
            proof: ok ? (entry.source.origin ? 'library' : 'original') : 'changed',
          }
        : row;
    setPanel((state) => ({ ...state, rows: state.rows.map(update) }));
    setEditing((state) => state && { ...state, items: state.items.map(update) });
    setNotice('');
  }
  function check() {
    void run({ type: 'check', keys }, (data) => {
      setCheckRevision((n) => n + 1);
      const byId = new Map(data.rows.map((e) => [e.target.key!.id, e]));
      setPanel({ ...panel, rows: panel.rows.map((row) => byId.get(row.target.key!.id) ?? row) });
      setNotice(
        '匹配原文 ' +
          data.rows.filter(confirmed).length +
          ' / ' +
          keys.length +
          ' 条。核查意见保持不变。',
      );
    });
  }
  function save() {
    void run({ type: 'save', items }, async (data) => {
      show(empty, all);
      setNotice('已在本机保存 ' + data.rows.length + ' 条摘录。');
      show(await evidence(caseId, { type: 'list', search: all }), all);
    });
  }
  const blocked = panel.rows.some(
    (e) => selected.includes(e.target.key!.id) && (historicalSource(e) || e.proof === 'changed'),
  );
  return (
    <Dialog title="证据摘录" showFooter={false} className="eb-dialog" onClose={quit}>
      <div className="eb" ref={top} aria-busy={busy}>
        <div className="eb-bar">
          {editing ? (
            <>
              <span>
                已选 {items.length} / {editing.items.length}
              </span>
              {discard ? (
                <>
                  <button type="button" onClick={() => setDiscard(false)}>
                    继续编辑
                  </button>
                  <button type="button" onClick={cancel}>
                    放弃修改
                  </button>
                </>
              ) : (
                <>
                  <button type="button" onClick={cancel} disabled={busy}>
                    取消
                  </button>
                  <button
                    type="button"
                    className="eb-primary"
                    disabled={busy || !items.length}
                    onClick={save}
                  >
                    保存摘录
                  </button>
                </>
              )}
            </>
          ) : (
            <>
              <span>已选 {keys.length} / 8</span>
              <button type="button" disabled={busy || !keys.length} onClick={check}>
                核对版本
              </button>
              <button
                type="button"
                disabled={busy || !keys.length || blocked}
                className="eb-primary"
                onClick={() =>
                  void run({ type: 'excerpt', keys }, (data) => {
                    if (data.excerpt) fill(data.excerpt);
                  })
                }
              >
                加入草稿
              </button>
            </>
          )}
          {busy ? (
            <p role="status">正在读取记录…</p>
          ) : (
            <>
              {notice && <p role="status">{notice}</p>}
              {error && <p role="alert">{error}</p>}
              {discard && <p role="alert">还有修改没有保存。</p>}
            </>
          )}
        </div>
        {editing ? (
          <>
            <p>先核对引文，再确认关系与理由。预填分析可改，事实日期由你填写。仅保存勾选项。</p>
            {editing.items.map((entry, i) => {
              const id = entry.target.seal;
              const active = editing.picked.has(id);
              return (
                <article key={id} aria-label={entry.source.name}>
                  <label className="eb-select">
                    <input
                      type="checkbox"
                      checked={active}
                      disabled={busy}
                      onChange={() => {
                        const picked = new Set(editing.picked);
                        if (active) picked.delete(id);
                        else picked.add(id);
                        setEditing({ ...editing, picked });
                        setDiscard(false);
                      }}
                    />
                    {entry.target.key ? '更新标注' : '收录原句'} · {i + 1}
                  </label>
                  <Receipt key={checkRevision} entry={entry} caseId={caseId} verify={verify} />
                  {active && (
                    <fieldset disabled={busy}>
                      <Editor
                        entry={entry}
                        change={(patch) => {
                          setDirty(true);
                          setDiscard(false);
                          setEditing({
                            ...editing,
                            items: editing.items.map((e) =>
                              e === entry ? { ...e, form: { ...e.form, ...patch } } : e,
                            ),
                          });
                        }}
                      />
                    </fieldset>
                  )}
                </article>
              );
            })}
          </>
        ) : (
          <>
            <div className="eb-filters">
              <label className="eb-query">
                <input
                  type="search"
                  aria-label="搜索本案摘录"
                  value={query}
                  placeholder="争点、文件名、原句或日期"
                  maxLength={120}
                  disabled={busy}
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                      e.preventDefault();
                      refresh();
                    }
                  }}
                />
                <button
                  type="button"
                  aria-label="搜索摘录"
                  onClick={() => refresh()}
                  disabled={busy}
                >
                  <Search size={16} />
                </button>
              </label>
              <select
                aria-label="筛选核查意见"
                disabled={busy}
                value={filter.review ?? ''}
                onChange={(e) => refresh({ review: (e.target.value || null) as Review | null })}
              >
                <option value="">全部意见</option>
                {Object.entries(reviews).map(([v, label]) => (
                  <option value={v} key={v}>
                    {label}
                  </option>
                ))}
              </select>
              <select
                aria-label="摘录排序"
                disabled={busy}
                value={filter.timeline ? 'time' : 'recent'}
                onChange={(e) => refresh({ timeline: e.target.value === 'time' })}
              >
                <option value="recent">最近修改</option>
                <option value="time">事实时间线</option>
              </select>
            </div>
            <p>
              仅保存在本机，随来源会话删除。加入草稿前重新核对版本。历史线索可留存，无法核实的原句不能复用。
            </p>
            {!busy && !error && !panel.rows.length && (
              <div className="eb-empty">
                <BookMarked size={19} />
                <strong>
                  {filter.query || filter.review ? '未找到匹配的摘录' : '本案还没有摘录'}
                </strong>
                <p>
                  {filter.query || filter.review
                    ? '可以换一个词，或查看全部意见。'
                    : '展开回答里的「办理记录」，在原文旁选择「整理摘录」。也可以从证据对照一次保存多条。'}
                </p>
                {(filter.review || filter.query) && (
                  <button type="button" onClick={() => refresh(all)}>
                    查看全部
                  </button>
                )}
              </div>
            )}
            {panel.rows.map((entry) => {
              const { target, source, form } = entry;
              const key = target.key!;
              const active = selected.includes(key.id);
              return (
                <article key={key.id + key.version} aria-label={source.name}>
                  <label className="eb-select">
                    <input
                      type="checkbox"
                      checked={active}
                      disabled={busy || (!active && keys.length >= 8)}
                      onChange={() =>
                        setSelected(
                          active ? selected.filter((s) => s !== key.id) : [...selected, key.id],
                        )
                      }
                    />
                    {form.issue}
                  </label>
                  <span className="eb-line">
                    <time>{form.date || '日期待核'}</time> · {relations[form.relation]} ·{' '}
                    {form.review === 'checked' ? '当时已对照原文' : reviews[form.review]}
                  </span>
                  <Receipt key={checkRevision} entry={entry} caseId={caseId} verify={verify} />
                  {form.reason && <div>理由　{form.reason}</div>}
                  {form.gap && <div>待补　{form.gap}</div>}
                  <div className="eb-actions">
                    {removing === key.id ? (
                      <>
                        <span>只移除这条标注，原件和会话保留。</span>
                        <button type="button" onClick={() => setRemoving('')}>
                          取消
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            void run({ type: 'remove', key }, async () => {
                              const search = {
                                ...filter,
                                offset:
                                  panel.rows.length === 1
                                    ? Math.max(0, filter.offset - 24)
                                    : filter.offset,
                              };
                              show(empty, search);
                              setNotice('已移除标注。');
                              show(await evidence(caseId, { type: 'list', search }), search);
                            })
                          }
                        >
                          确认移除
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void run({ type: 'check', keys: [key] }, edit)}
                        >
                          编辑标注
                        </button>
                        <button type="button" disabled={busy} onClick={() => setRemoving(key.id)}>
                          移除
                        </button>
                      </>
                    )}
                  </div>
                </article>
              );
            })}
            {(panel.more || filter.offset > 0) && (
              <div className="eb-actions">
                <button
                  type="button"
                  disabled={busy || filter.offset === 0}
                  onClick={() => refresh({ ...filter, offset: filter.offset - 24 })}
                >
                  上一页
                </button>
                <span>第 {1 + Math.floor(filter.offset / 24)} 页</span>
                <button
                  type="button"
                  disabled={busy || !panel.more}
                  onClick={() => refresh({ ...filter, offset: filter.offset + 24 })}
                >
                  下一页
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </Dialog>
  );
}
