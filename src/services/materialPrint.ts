import type { Material } from '../domain/types';
import { command } from './repository';
import { materialSource } from '../platform/documents';
import { renderPrintSheets, openPrintWindow } from '../platform/printSheets';
export { openPrintWindow };

export function materialPrintGroups(caseId: string, files: Material[]) {
  const seen = new Set<string>();
  const pages: Material[] = [],
    documents: Material[] = [];
  for (const file of files) {
    if (file.caseId !== caseId || file.deletedAt || file.kind !== 'file' || seen.has(file.id))
      return null;
    seen.add(file.id);
    if (/\.(pdf|png|jpg|jpeg|bmp|webp)$/i.test(file.name)) pages.push(file);
    else documents.push(file);
  }
  return { pages, documents };
}

// A print preview owns the rendered pages. The print action cannot pick up a
// replacement at the same path or any subsequent change to the case selection.
export async function prepareSheets(
  frame: HTMLIFrameElement,
  caseId: string,
  files: Material[],
  signal: AbortSignal,
) {
  const selection = materialPrintGroups(caseId, files);
  if (!selection || selection.documents.length || !files.length)
    throw Error('请选择本案中的 PDF 或图片。');
  return renderPrintSheets(
    frame,
    selection.pages,
    async (file) => materialSource(await command('material_preview', { caseId, id: file.id })),
    signal,
  );
}
