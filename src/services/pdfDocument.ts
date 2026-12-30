import type { PDFDocumentProxy } from 'pdfjs-dist';
import worker from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

export async function createPdfLoadingTask(url: string | Uint8Array<ArrayBuffer>) {
  const lib = await import('pdfjs-dist');
  lib.GlobalWorkerOptions.workerSrc = worker;
  return lib.getDocument({
    ...(typeof url === 'string' ? { url } : { data: url }),
    cMapUrl: new URL(import.meta.env.BASE_URL + 'pdfjs/cmaps/', document.baseURI).href,
    cMapPacked: true,
    standardFontDataUrl: new URL(
      import.meta.env.BASE_URL + 'pdfjs/standard_fonts/',
      document.baseURI,
    ).href,
    wasmUrl: new URL(import.meta.env.BASE_URL + 'pdfjs/wasm/', document.baseURI).href,
  });
}

export type PdfLocation = { page: number; digest: string };

// Check the actual bytes about to be rendered, even if the file was replaced
// after the user verified a citation in the chat window.
export async function verifyPdfLocation(document: PDFDocumentProxy, target: PdfLocation) {
  if (!Number.isSafeInteger(target.page) || target.page < 1 || target.page > document.numPages)
    throw Error('原件中没有引用的页码，请重新核对。');
  const data = await document.getData();
  const bytes =
    data.buffer instanceof ArrayBuffer
      ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
      : data.slice();
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  if (Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('') !== target.digest)
    throw Error('原件已变化，不能定位到当时引用的页面。请重新查阅材料。');
}
