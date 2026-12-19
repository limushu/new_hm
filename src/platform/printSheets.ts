import type { Material } from '../domain/types';
import { createPdfLoadingTask } from '../services/pdfDocument';

export function openPrintWindow(frame: HTMLIFrameElement) {
  const target = frame.contentWindow;
  if (!target?.print || !target.document.images.length)
    throw Error('无法打开打印窗口，请用本机应用打印。');
  target.print();
}

// Only paint local pixels. No markup, filename, PDF action, or other part of
// the surrounding case UI enters the document handed to the system dialog.
export async function renderPrintSheets(
  frame: HTMLIFrameElement,
  files: Material[],
  resolve: (file: Material) => Promise<string>,
  signal: AbortSignal,
) {
  const doc = frame.contentDocument;
  if (!doc) throw Error('当前设备不支持打印预览。');
  const style = doc.createElement('style');
  style.textContent = [
    '@page{size:A4;margin:10mm}',
    'body{margin:0;background:#ddd}section{aspect-ratio:210/297;padding:4.76%;box-sizing:border-box;background:white;break-inside:avoid}section+section{margin-top:8px;break-before:page}',
    'img{display:block;width:100%;height:100%;object-fit:contain}',
    '@media print{body{background:white}section, section+section{height:276mm;width:190mm;margin:0;padding:0;aspect-ratio:auto}}',
  ].join('');
  doc.head.replaceChildren(style);
  doc.body.replaceChildren();
  const urls: string[] = [];
  const dispose = () => {
    for (const url of urls) URL.revokeObjectURL(url);
  };
  signal.addEventListener('abort', dispose, { once: true });
  const canvas = doc.createElement('canvas');
  const context = canvas.getContext('2d', { alpha: false });
  if (!context) throw Error('当前设备无法生成打印页面。');
  const addSheet = async (blob: Blob) => {
    signal.throwIfAborted();
    const section = doc.createElement('section');
    const img = doc.createElement('img');
    const url = URL.createObjectURL(blob);
    urls.push(url);
    img.src = url;
    await img.decode();
    signal.throwIfAborted();
    section.append(img);
    doc.body.append(section);
  };
  for (const file of files) {
    signal.throwIfAborted();
    try {
      const path = await resolve(file);
      signal.throwIfAborted();
      if (!/\.pdf$/i.test(file.name)) {
        const response = await fetch(path, { signal });
        if (!response.ok) throw Error('读取失败');
        const bytes = await response.blob();
        const type = file.name.split('.').pop()!.toLowerCase();
        await addSheet(bytes.slice(0, bytes.size, 'image/' + (type === 'jpg' ? 'jpeg' : type)));
        continue;
      }
      const task = await createPdfLoadingTask(path);
      const stop = () => {
        void task.destroy().catch(() => {});
      };
      signal.addEventListener('abort', stop, { once: true });
      try {
        signal.throwIfAborted();
        const pdf = await task.promise;
        for (let n = 1; n <= pdf.numPages; n++) {
          signal.throwIfAborted();
          const page = await pdf.getPage(n);
          const original = page.getViewport({ scale: 1 });
          // 200 dpi for A4. Cap the raster size for oversized scans.
          const scale = Math.min(200 / 72, 3400 / Math.max(original.width, original.height));
          const viewport = page.getViewport({ scale });
          canvas.width = Math.ceil(viewport.width);
          canvas.height = Math.ceil(viewport.height);
          await page.render({ canvas, canvasContext: context, viewport, intent: 'print' }).promise;
          const blob = await new Promise<Blob>((ok, fail) =>
            canvas.toBlob((b) => (b ? ok(b) : fail(Error('无法编码页面')))),
          );
          canvas.width = canvas.height = 0;
          page.cleanup();
          await addSheet(blob);
        }
      } finally {
        signal.removeEventListener('abort', stop);
        if (!signal.aborted) await task.destroy();
      }
    } catch {
      dispose();
      throw Error(
        '无法生成「' + file.name + '」的打印页，请检查文件是否可读、是否加密，或改用本机应用打印。',
      );
    }
  }
  if (!doc.images.length) throw Error('没有可打印的页面。');
  return doc.images.length;
}
