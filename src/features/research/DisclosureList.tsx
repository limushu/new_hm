import { useId, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import PicturePreview from './PicturePreview';
import type { Interaction, PictureList } from '../../services/modelChat';

type Permission = NonNullable<Interaction['permission']>;
const size = 12;
const encoder = new TextEncoder();

export default function DisclosureList({
  permission,
  pictures,
  disabled,
  selected,
  onChange,
  label,
}: {
  permission: Permission;
  pictures?: PictureList;
  disabled: boolean;
  selected: number[];
  onChange: (next: number[]) => void;
  label: (text: string) => string;
}) {
  const id = useId();
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('all');
  const [index, setIndex] = useState(0);
  const [warning, setWarning] = useState('');
  const [view, setView] = useState<{ order: number[]; row: number }>();
  const seen = useRef(new Map<number, string>());
  const limits = permission.nameSelection;
  const preview = permission.preview!;
  const paged = permission.disclosure === 'names' && preview.length > size;
  const rows = useMemo(() => {
    const readable = new Set(limits?.readable ?? []);
    const photos = new Set(limits?.photos ?? []);
    return preview.map((text, i) => ({
      n: i + 1,
      text,
      name: text.replace(/^R[0-9a-f]{12} · /i, '').toLowerCase(),
      readable: readable.has(i + 1),
      photo: !!pictures && photos.has(i + 1),
    }));
  }, [preview, limits, pictures]);
  const term = search.trim().toLowerCase();
  const visible = rows.filter(
    (row) =>
      (filter === 'all' ||
        (filter === 'selected'
          ? selected.includes(row.n)
          : filter === 'photo'
            ? row.photo
            : filter === 'readable'
              ? row.readable
              : !row.readable)) &&
      (!term || row.name.includes(term)),
  );
  const pages = paged ? Math.max(1, Math.ceil(visible.length / size)) : 1;
  const page = Math.min(index, pages - 1);
  const current = paged ? visible.slice(page * size, (page + 1) * size) : visible;
  const full = current.length > 0 && current.every((row) => selected.includes(row.n));
  function change(next: number[]) {
    if (
      limits &&
      (next.length > limits.maxItems ||
        encoder.encode(next.map((n) => preview[n - 1]).join('\n')).length > limits.maxBytes)
    ) {
      setWarning(
        '本次最多选择 ' + limits.maxItems + ' 项，共 ' + limits.maxBytes + ' 字节。请减少选择。',
      );
      return;
    }
    setWarning('');
    onChange(next);
  }
  return (
    <>
      {paged && (
        <div className="ca-share-filter">
          <input
            type="search"
            value={search}
            disabled={disabled}
            aria-label="筛选本机结果"
            placeholder="筛选本机结果"
            onChange={(e) => {
              setSearch(e.target.value);
              setIndex(0);
            }}
          />
          <select
            aria-label="筛选范围"
            value={filter}
            disabled={disabled}
            onChange={(e) => {
              setFilter(e.target.value);
              setIndex(0);
            }}
          >
            <option value="all">全部 {rows.length}</option>
            {limits && (
              <>
                <option value="readable">可读正文 {limits.readable.length}</option>
                {!!pictures && !!limits.photos?.length && (
                  <option value="photo">可看图片 {limits.photos.length}</option>
                )}
                <option value="names">仅名称 {rows.length - limits.readable.length}</option>
              </>
            )}
            <option value="selected">已选 {selected.length}</option>
          </select>
        </div>
      )}
      {preview.length > 1 && (
        <div className="ca-share-toolbar">
          <span aria-live="polite">
            已选 {selected.length} / {paged && limits ? limits.maxItems : preview.length} 项
          </span>
          {paged && (
            <div className="ca-share-pages">
              <button
                type="button"
                aria-label="上一页"
                disabled={disabled || page === 0}
                onClick={() => setIndex(page - 1)}
              >
                <ChevronLeft size={16} />
              </button>
              <span aria-live="polite">
                {page + 1} / {pages}
              </span>
              <button
                type="button"
                aria-label="下一页"
                disabled={disabled || page === pages - 1}
                onClick={() => setIndex(page + 1)}
              >
                <ChevronRight size={16} />
              </button>
            </div>
          )}
          <button
            type="button"
            disabled={disabled || !current.length}
            onClick={() => {
              const ids = current.map((row) => row.n);
              change(
                full
                  ? selected.filter((n) => !ids.includes(n))
                  : Array.from(new Set([...selected, ...ids])),
              );
            }}
          >
            {full ? (paged ? '取消本页' : '清空选择') : '全选本页'}
          </button>
        </div>
      )}
      {warning && (
        <span role="alert" className="ca-share-warning">
          {warning}
        </span>
      )}
      <div className="ca-read-preview">
        {!current.length && <small>当前筛选范围内没有结果</small>}
        {current.map(({ text, n, photo }) => (
          <div key={n} className={photo ? 'ca-photo-entry' : 'ca-name-entry'}>
            <label className="ca-share-row">
              <input
                type="checkbox"
                aria-label={'提供第 ' + n + ' 项'}
                aria-describedby={id + '-' + n}
                checked={selected.includes(n)}
                disabled={disabled}
                onChange={() =>
                  change(selected.includes(n) ? selected.filter((i) => i !== n) : [...selected, n])
                }
              />
              <span id={id + '-' + n}>{label(text)}</span>
            </label>
            {photo && (
              <button
                type="button"
                aria-label={'本机看图 · 第 ' + n + ' 项'}
                disabled={disabled}
                onClick={() =>
                  setView({ order: visible.filter((r) => r.photo).map((r) => r.n), row: n })
                }
              >
                看图
              </button>
            )}
          </div>
        ))}
      </div>
      {pictures && view && (
        <PicturePreview
          list={pictures}
          order={view.order}
          row={view.row}
          name={label(preview[view.row - 1]).replace(/ · 仅名称$/, '')}
          scope={limits?.scope}
          select={(row) => setView({ ...view, row })}
          close={() => setView(undefined)}
          seen={seen.current}
          disabled={disabled}
          selected={selected.includes(view.row)}
          warning={warning}
          toggle={() =>
            change(
              selected.includes(view.row)
                ? selected.filter((n) => n !== view.row)
                : [...selected, view.row],
            )
          }
        />
      )}
    </>
  );
}
