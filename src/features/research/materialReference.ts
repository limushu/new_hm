import type { Material } from '../../domain/types';
import { readCaseMaterialExcerpt, supportsExcerpt } from '../../services/caseMaterialExcerpt';
import { modelChat } from '../../services/modelChat';
import type { ContextPart } from './caseAssistant';

export function canCiteMaterial(name: string, website: boolean) {
  return website
    ? /\.(md|markdown|txt|docx|pdf|xlsx|csv|png|jpe?g)$/i.test(name)
    : supportsExcerpt(name);
}
export async function materialReference(
  caseId: string,
  m: Pick<Material, 'id' | 'name'>,
  website: boolean,
): Promise<ContextPart> {
  const key = 'file:' + m.id;
  if (website) {
    const file = await modelChat.original(caseId, m.id);
    return { key, label: file.name, text: '', file };
  }
  const excerpt = await readCaseMaterialExcerpt(caseId, m.id);
  return { key, label: m.name, ...excerpt };
}
