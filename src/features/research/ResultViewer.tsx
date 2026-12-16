import { useEffect, useRef, useState } from 'react';
import {
  modelChat,
  type PassageAddress,
  type RetainedResult,
  type ResultSlice,
} from '../../services/modelChat';
import { errorMessage } from '../../services/errors';
import './result-viewer.css';

export default function ResultViewer({
  item,
  address,
}: {
  item: RetainedResult;
  address: PassageAddress;
}) {
  const [page, setPage] = useState<ResultSlice>();
  const [working, setWorking] = useState(false);
  const [image, setImage] = useState('');
  const [error, setError] = useState('');
  const [at, setAt] = useState('');
  const rev = useRef(0);
  const url = useRef('');
  function release() {
    rev.current++;
    if (url.current) URL.revokeObjectURL(url.current);
    url.current = '';
  }
  useEffect(() => release, []);
  const showing = !!(working || image || page || error);
  function close() {
    release();
    setImage('');
    setError('');
    setPage(undefined);
    setWorking(false);
  }
  async function read(offset = 0) {
    release();
    const id = rev.current;
    setWorking(true);
    setError('');
    setImage('');
    setPage(undefined);
    try {
      if (item.kind === 'text') {
        const response = await modelChat.resultPage(address, offset, item.digest);
        if (id !== rev.current) return;
        if (
          response.kind !== 'text' ||
          offset !== response.offset ||
          response.end - offset !== Array.from(response.text).length ||
          response.end > item.characters
        )
          throw Error('正文位置不匹配。');
        setPage(response);
        setAt(String(response.offset + 1));
        return;
      }
      const { size, digest, mime } = item.file;
      if (
        !Number.isSafeInteger(size) ||
        size <= 0 ||
        size > 16 * 1024 * 1024 ||
        !['image/png', 'image/jpeg'].includes(mime)
      )
        throw Error('图片格式或大小不支持。');
      const bytes = new Uint8Array(size);
      while (offset < size) {
        const response = await modelChat.resultPage(address, offset, digest);
        if (id !== rev.current) return;
        if (
          response.kind !== 'image' ||
          response.offset !== offset ||
          response.end <= offset ||
          response.end > size
        )
          throw Error('图片位置不匹配。');
        const chunk = Uint8Array.from(atob(response.content), (c) => c.charCodeAt(0));
        if (offset + chunk.byteLength !== response.end) throw Error('图片分段长度不匹配。');
        bytes.set(chunk, offset);
        offset = response.end;
      }
      const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (x) =>
        x.toString(16).padStart(2, '0'),
      ).join('');
      if (id !== rev.current) return;
      if (hash !== digest) throw Error('图片摘要不匹配。');
      url.current = URL.createObjectURL(new Blob([bytes], { type: mime }));
      setImage(url.current);
    } catch (e) {
      if (id === rev.current) setError(errorMessage(e));
    } finally {
      if (id === rev.current) setWorking(false);
    }
  }
  const index = Number(at);
  return (
    <div className="ca-result">
      <button
        type="button"
        aria-expanded={showing}
        onClick={() => (showing ? close() : void read())}
      >
        {showing
          ? '收起结果'
          : item.kind === 'image'
            ? '查看本机图片'
            : '展开完整结果 · ' + item.characters + ' 字'}
      </button>
      {working && <small role="status">核对本机版本…</small>}
      {error && <p role="alert">{error}</p>}
      {image && item.kind === 'image' && (
        <>
          <img
            src={image}
            alt={item.file.name}
            onError={() => {
              close();
              setError('无法解码这张图片。');
            }}
          />
          <small>
            {item.file.size.toLocaleString()} 字节 · 已核对版本 {item.file.digest.slice(0, 12)} ·
            仅在本机查看
          </small>
        </>
      )}
      {item.kind === 'text' && page?.kind === 'text' && (
        <>
          <small>
            第 {page.offset + 1}–{page.end} 字，共 {item.characters} 字 · 完整结果{' '}
            {item.bytes.toLocaleString()} 字节
          </small>
          <pre>{page.text}</pre>
          <div className="ca-result-actions">
            <button
              type="button"
              disabled={!page.offset}
              onClick={() => void read(Math.max(0, page.offset - 1200))}
            >
              上一段
            </button>
            <button
              type="button"
              disabled={page.end === item.characters}
              onClick={() => void read(page.end)}
            >
              下一段
            </button>
            <button
              type="button"
              disabled={page.end === item.characters}
              onClick={() => void read(Math.max(0, item.characters - 1200))}
            >
              末段
            </button>
            <input
              type="text"
              inputMode="numeric"
              aria-label="起始字"
              value={at}
              onChange={(e) => setAt(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  if (Number.isInteger(index) && index >= 1 && index <= item.characters)
                    void read(index - 1);
                }
              }}
            />
            <button
              type="button"
              disabled={!Number.isInteger(index) || index < 1 || index > item.characters}
              onClick={() => void read(index - 1)}
            >
              定位
            </button>
          </div>
        </>
      )}
    </div>
  );
}
