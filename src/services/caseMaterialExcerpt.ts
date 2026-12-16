import { materialSource } from '../platform/documents';
import { nativeInvoke } from '../platform/ipc';

export type Excerpt = { text: string; truncated: boolean };
const maxCharacters = 3000;
export function supportsExcerpt(name: string) {
  return /\.(?:docx?|txt|md|markdown|csv|pdf)$/i.test(name);
}
export async function readCaseMaterialExcerpt(caseId: string, id: string): Promise<Excerpt> {
  const source = await nativeInvoke<({ kind: 'text' } & Excerpt) | { kind: 'pdf'; path: string }>(
    'model_material_excerpt',
    { caseId, id },
  );
  if (source.kind === 'text') return source;
  const { createPdfLoadingTask } = await import('./pdfDocument');
  const loading = await createPdfLoadingTask(materialSource(source.path));
  try {
    const document = await loading.promise;
    let text = '';
    for (let index = 1; index <= document.numPages; index++) {
      const page = await document.getPage(index);
      try {
        const content = await page.getTextContent();
        const part = content.items
          .map((item) => ('str' in item ? item.str + (item.hasEOL ? '\n' : ' ') : ''))
          .join('')
          .trim();
        if (part) text += (text ? '\n\n' : '') + part;
        if (text.length >= maxCharacters) {
          const chars = Array.from(text);
          if (chars.length >= maxCharacters) {
            return {
              text: chars.slice(0, maxCharacters).join(''),
              truncated: chars.length > maxCharacters || index < document.numPages,
            };
          }
        }
      } finally {
        page.cleanup();
      }
    }
    if (!text) throw Error('这份 PDF 没有可提取的文字。扫描件请先识别文字。');
    return { text, truncated: false };
  } finally {
    await loading.destroy();
  }
}
