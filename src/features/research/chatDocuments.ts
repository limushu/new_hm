import { useSyncExternalStore } from 'react';
import { errorMessage } from '../../services/errors';
import type { Commands } from '../../domain/types';

type Transfer =
  | { phase: 'retrieving' }
  | { phase: 'failed'; error: string }
  | { phase: 'filed'; id: string };
type DocumentRequest = Commands['archive_chat_document']['args'];
export type ArchiveDocument = (request: DocumentRequest) => Promise<string>;
const transfers = new Map<string, Transfer>();
const subscribers = new Set<() => void>();
const key = ({ caseId, id, turn, name }: DocumentRequest) =>
  JSON.stringify([caseId, id, turn, name]);
function publish(id: string, value: Transfer) {
  transfers.set(id, value);
  if (transfers.size > 128) {
    const oldest = [...transfers].find(
      ([entry, state]) => entry !== id && state.phase !== 'retrieving',
    );
    if (oldest) transfers.delete(oldest[0]);
  }
  subscribers.forEach((notify) => notify());
}
function subscribe(notify: () => void) {
  subscribers.add(notify);
  return () => {
    subscribers.delete(notify);
  };
}
// Resolve each receipt against the original case and turn even after changing models.
export function useChatDocument(request: DocumentRequest) {
  const id = key(request);
  return useSyncExternalStore(subscribe, () => transfers.get(id));
}
export async function archiveChatDocument(
  archive: ArchiveDocument,
  request: DocumentRequest,
  resume = false,
) {
  const id = key(request);
  const current = transfers.get(id);
  if (current && (resume || current.phase !== 'failed')) return;
  publish(id, { phase: 'retrieving' });
  try {
    const material = await archive(request);
    publish(id, { phase: 'filed', id: material });
  } catch (error) {
    publish(id, { phase: 'failed', error: errorMessage(error) });
  }
}
