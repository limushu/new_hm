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
  provider: string,
): Promise<ContextPart> {
  const key = 'file:' + m.id;
  const plan = await modelChat.prepareReference(caseId, m.id, provider);
  if (plan.kind === 'original') return { key, label: plan.file.name, text: '', file: plan.file };
  if (plan.kind === 'local')
    return { key, label: plan.file.name, text: '', local: plan.file, characters: plan.characters };
  if (plan.kind === 'excerpt') return { key, label: m.name, text: plan.text };
  const excerpt = await readCaseMaterialExcerpt(caseId, m.id);
  return { key, label: m.name, ...excerpt };
}
