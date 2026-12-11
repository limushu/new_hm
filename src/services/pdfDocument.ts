import worker from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

export async function createPdfLoadingTask(url: string) {
  const lib = await import('pdfjs-dist');
  lib.GlobalWorkerOptions.workerSrc = worker;
  return lib.getDocument({
    url,
    cMapUrl: '/pdfjs/cmaps/',
    cMapPacked: true,
    standardFontDataUrl: '/pdfjs/standard_fonts/',
    wasmUrl: '/pdfjs/wasm/',
  });
}
