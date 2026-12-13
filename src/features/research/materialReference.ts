import type { Material } from '../../domain/types';
import { readCaseMaterialExcerpt, supportsExcerpt } from '../../services/caseMaterialExcerpt';
import { modelChat } from '../../services/modelChat';
import type { ContextPart } from './caseAssistant';

export function sendsOriginal(name: string, originals: readonly string[]) {
  return originals.includes(name.split('.').pop()?.toLowerCase() ?? '');
}
export function canCiteMaterial(name: string, originals: readonly string[]) {
  return sendsOriginal(name, originals) || supportsExcerpt(name);
}
export async function materialReference(
  caseId: string,
  m: Pick<Material, 'id' | 'name'>,
  originals: readonly string[],
): Promise<ContextPart> {
  const key = 'file:' + m.id;
  if (sendsOriginal(m.name, originals)) {
    const file = await modelChat.original(caseId, m.id);
    return { key, label: file.name, text: '', file };
  }
  const excerpt = await readCaseMaterialExcerpt(caseId, m.id);
  return { key, label: m.name, ...excerpt };
}
