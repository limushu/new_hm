import { useEffect, useState, useRef } from 'react';
import { ArrowLeft, Search } from 'lucide-react';
import Button from '../../components/Button';
import {
  modelChat,
  type SkillBase,
  type StoredResource,
  type LibraryCursor,
  type LibraryView,
} from '../../services/modelChat';
import { errorMessage } from '../../services/errors';

type Props = { caseId: string; base: SkillBase; row: StoredResource; close: () => void };
function highlight(v: LibraryView) {
  if (v.hit === null || v.findNext === null) return v.text;
  const points = Array.from(v.text);
  const a = v.hit - v.start,
    b = v.findNext - v.start;
  return (
    <>
      {points.slice(0, a).join('')}
      <mark>{points.slice(a, b).join('')}</mark>
      {points.slice(b).join('')}
    </>
  );
}

export default function LibraryReader({ caseId, base, row, close }: Props) {
  const [data, setData] = useState<LibraryView>();
  const [error, fail] = useState('');
  const [query, write] = useState('');
  const [page, jump] = useState('');
  const [cursor, move] = useState<LibraryCursor>({});
  const [previous, remember] = useState<LibraryCursor[]>([]);
  const [busy, wait] = useState(true);
  const text = useRef<HTMLPreElement>(null);
  useEffect(() => {
    let current = true;
    wait(true);
    fail('');
    setData(undefined);
    void modelChat
      .resources(caseId, { action: 'passage', base, key: row.key, ...cursor })
      .then((result) => {
        if (!current) return;
        if (result.kind !== 'passage') throw Error('无法核对所选版本。');
        setData(result.view);
        jump(result.view.page?.toString() ?? '');
      })
      .catch((e) => {
        if (current) fail(errorMessage(e));
      })
      .finally(() => {
        if (current) wait(false);
      });
    return () => {
      current = false;
    };
  }, [caseId, base, row.key, cursor]);
  useEffect(() => {
    if (!data || !text.current) return;
    const p = text.current;
    const hit = p.querySelector('mark');
    p.scrollTop = hit
      ? hit.getBoundingClientRect().top - p.getBoundingClientRect().top - p.clientHeight / 3
      : 0;
  }, [data]);
  function go(next: LibraryCursor) {
    remember((v) => [...v.slice(-39), cursor]);
    move(next);
  }
  const term = query.trim();
  const valid = !!term && Array.from(term).length <= 160;
  const selectedPage = Number(page);
  const validPage =
    !!data && Number.isInteger(selectedPage) && selectedPage >= 1 && selectedPage <= data.pages;
  function enter(
    e: React.KeyboardEvent<HTMLInputElement>,
    allowed: boolean,
    target: LibraryCursor,
  ) {
    if (e.key !== 'Enter' || e.nativeEvent.isComposing || e.keyCode === 229) return;
    e.preventDefault();
    e.stopPropagation();
    if (!busy && allowed) go(target);
  }
  return (
    <div className="ca-resource-stack ca-library-reader">
      <div className="ca-reader-row">
        <Button icon={ArrowLeft} variant="ghost" onClick={close}>
          资料列表
        </Button>
        <strong>{row.name}</strong>
      </div>
      <small>仅核对本机留存副本，不访问原目录或发送给模型。</small>
      <div className="ca-reader-row" role="search">
        <input
          type="search"
          aria-label="查找资料正文"
          placeholder="查找原词"
          value={query}
          onKeyDown={(e) => enter(e, valid, { find: term })}
          onChange={(e) => write(e.target.value)}
        />
        <Button onClick={() => go({ find: term })} disabled={busy || !valid} icon={Search}>
          查找
        </Button>
        {data?.findNext != null && cursor.find === term && (
          <Button disabled={busy} onClick={() => go({ find: term, offset: data.findNext! })}>
            下一处
          </Button>
        )}
      </div>
      {!!term && !valid && <small>一次最多查找 160 字。</small>}
      {busy && <small role="status">正在核对副本和正文…</small>}
      {error && <p role="alert">{error}</p>}
      {data && (
        <>
          {data.coverage && <small>{data.coverage}</small>}
          {data.pages > 0 && (
            <div className="ca-reader-row ca-reader-page">
              <input
                type="number"
                min="1"
                max={data.pages}
                step="1"
                onKeyDown={(e) => enter(e, validPage, { page: selectedPage })}
                value={page}
                aria-label="PDF 物理页码"
                onChange={(e) => jump(e.target.value)}
              />
              <Button onClick={() => go({ page: selectedPage })} disabled={busy || !validPage}>
                跳到该页
              </Button>
              {data.page != null && data.page < data.pages && (
                <Button onClick={() => go({ page: data.page! + 1 })}>下一页</Button>
              )}
            </div>
          )}
          {data.text ? (
            <>
              <small>
                {data.page ? '第 ' + data.page + ' 页 · ' : ''}全文第 {data.start + 1}–{data.end} 字
                {data.next == null ? ' · 文字层末尾' : ''}
              </small>
              <pre ref={text} tabIndex={0} aria-label="留存正文">
                {highlight(data)}
              </pre>
            </>
          ) : (
            <p role="status">
              {cursor.find
                ? '从第 ' + ((cursor.offset ?? 0) + 1) + ' 字至末尾未找到「' + cursor.find + '」。'
                : data.page
                  ? '第 ' + data.page + ' 页没有提取到可读文字。'
                  : '该位置没有可读文字。'}
            </p>
          )}
          <small>留存副本 SHA-256 前 12 位　{data.digest.slice(0, 12)}</small>
        </>
      )}
      <div className="ca-reader-row">
        {previous.length > 0 && (
          <Button
            disabled={busy}
            onClick={() => {
              move(previous[previous.length - 1]);
              remember((v) => v.slice(0, -1));
            }}
          >
            返回上处
          </Button>
        )}
        {data?.next != null && <Button onClick={() => go({ offset: data.next! })}>继续阅读</Button>}
        {Object.keys(cursor).length > 0 && (
          <Button disabled={busy} onClick={() => go({})}>
            回到开头
          </Button>
        )}
      </div>
    </div>
  );
}
