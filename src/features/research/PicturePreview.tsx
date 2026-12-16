import { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, Maximize2, Minimize2 } from 'lucide-react';
import Dialog from '../../components/Dialog';
import { modelChat, type PictureList } from '../../services/modelChat';
import { errorMessage } from '../../services/errors';
import './picture-preview.css';

type ImageFile = { url: string; size: number; digest: string };
type Current = { size: string; same?: number };

function Photo({
  list,
  row,
  seen,
  name,
}: {
  list: PictureList;
  row: number;
  seen: Map<number, string>;
  name: string;
}) {
  const [image, setImage] = useState<ImageFile>();
  const [current, setCurrent] = useState<Current>();
  const [zoom, setZoom] = useState(false);
  const [error, setError] = useState('');
  const { caseId, session, choice } = list;
  useEffect(() => {
    let live = true,
      url = '';
    async function open() {
      const bytes = await modelChat.directoryPhoto({ caseId, session, choice }, row);
      if (!live) return;
      if (
        !(bytes instanceof ArrayBuffer) ||
        bytes.byteLength < 8 ||
        bytes.byteLength > 16 * 1024 * 1024
      )
        throw Error('无法读取完整图片。');
      const magic = new Uint8Array(bytes, 0, 3);
      const mime =
        magic[0] === 137 && magic[1] === 80 && magic[2] === 78
          ? 'image/png'
          : magic[0] === 255 && magic[1] === 216 && magic[2] === 255
            ? 'image/jpeg'
            : null;
      if (!mime) throw Error('图片格式无法识别。');
      const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (c) =>
        c.toString(16).padStart(2, '0'),
      ).join('');
      if (!live) return;
      url = URL.createObjectURL(new Blob([bytes], { type: mime }));
      setImage({ url, size: bytes.byteLength, digest });
    }
    void open().catch((e) => {
      if (live) setError(errorMessage(e));
    });
    return () => {
      live = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [caseId, session, choice, row]);
  if (error) return <p role="alert">{error}</p>;
  return (
    <>
      <div className={'photo-stage' + (zoom ? ' zoom' : '')}>
        {!current && <span role="status">正在本机读取…</span>}
        {image && (
          <img
            alt={name}
            src={image.url}
            draggable={false}
            onLoad={(e) => {
              const img = e.currentTarget;
              const same = [...seen].find(([n, d]) => n !== row && d === image.digest)?.[0];
              seen.set(row, image.digest);
              setCurrent({ size: img.naturalWidth + ' × ' + img.naturalHeight, same });
            }}
            onError={() => setError('不能解码这张图片，请核对原件。')}
          />
        )}
      </div>
      {current && image && (
        <div className="photo-info">
          <span>
            {current.size} · {image.size.toLocaleString('zh-CN')} 字节 · SHA-256 前 12 位{' '}
            {image.digest.slice(0, 12)}
          </span>
          <button type="button" aria-pressed={zoom} onClick={() => setZoom(!zoom)}>
            {zoom ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
            {zoom ? '适应窗口' : '原始大小'}
          </button>
          {current.same && (
            <p role="status">与刚看过的第 {current.same} 项字节相同。两份原件均保留。</p>
          )}
        </div>
      )}
    </>
  );
}

export default function PicturePreview({
  list,
  order,
  row,
  name,
  scope,
  select,
  close,
  seen,
  selected,
  disabled,
  warning,
  toggle,
}: {
  list: PictureList;
  order: number[];
  row: number;
  name: string;
  scope?: string;
  select: (n: number) => void;
  close: () => void;
  seen: Map<number, string>;
  selected: boolean;
  disabled: boolean;
  warning: string;
  toggle: () => void;
}) {
  const index = order.indexOf(row);
  const path = scope ? scope.replace(/[\\/]+$/, '') + '\\' + name : name;
  return (
    <Dialog title="本机看图" showFooter={false} onClose={close} className="photo-dialog">
      <section className="ca-picture">
        <div className="photo-nav">
          <button
            type="button"
            disabled={index <= 0}
            aria-label="上一张"
            onClick={() => select(order[index - 1])}
          >
            <ChevronLeft size={16} />
          </button>
          <span>
            {index + 1} / {order.length}
          </span>
          <button
            type="button"
            disabled={index >= order.length - 1}
            aria-label="下一张"
            onClick={() => select(order[index + 1])}
          >
            <ChevronRight size={16} />
          </button>
          <button
            type="button"
            className="photo-select"
            aria-pressed={selected}
            disabled={disabled}
            onClick={toggle}
          >
            {selected ? '取消勾选名称' : '勾选名称'}
          </button>
        </div>
        <strong>
          第 {row} 项 · {name}
        </strong>
        <Photo key={row} list={list} row={row} seen={seen} name={name} />
        {scope && (
          <details>
            <summary>查看完整位置</summary>
            <p className="photo-path">{path}</p>
          </details>
        )}
        {warning && <p role="alert">{warning}</p>}
        <small>图片只在本机显示。勾选后返回列表确认，模型只能收到所选的相对文件名。</small>
      </section>
    </Dialog>
  );
}
