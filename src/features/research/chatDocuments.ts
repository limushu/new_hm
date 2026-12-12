import { useSyncExternalStore } from 'react';
import { errorMessage } from '../../services/errors';

type Transfer =
  | { phase: 'retrieving' }
  | { phase: 'failed'; error: string }
  | { phase: 'filed'; id: string };
type Archive = (session: string, turn: number, name: string) => Promise<string>;
const transfers = new Map<string, Transfer>();
const subscribers = new Set<() => void>();
let revision = 0;
const key = (session: string, turn: number, name: string) => JSON.stringify([session, turn, name]);
function publish(id: string, value: Transfer) {
  transfers.set(id, value);
  if (transfers.size > 128) {
    const oldest = [...transfers].find(
      ([entry, state]) => entry !== id && state.phase !== 'retrieving',
    );
    if (oldest) transfers.delete(oldest[0]);
  }
  revision++;
  subscribers.forEach((notify) => notify());
}
function subscribe(notify: () => void) {
  subscribers.add(notify);
  return () => {
    subscribers.delete(notify);
  };
}
export function useChatDocuments() {
  useSyncExternalStore(subscribe, () => revision);
  return (session: string, turn: number, name: string) => transfers.get(key(session, turn, name));
}
export async function archiveChatDocument(
  archive: Archive,
  session: string,
  turn: number,
  name: string,
) {
  const id = key(session, turn, name);
  if (transfers.get(id)?.phase === 'retrieving') return;
  publish(id, { phase: 'retrieving' });
  try {
    const material = await archive(session, turn, name);
    publish(id, { phase: 'filed', id: material });
  } catch (error) {
    publish(id, { phase: 'failed', error: errorMessage(error) });
  }
}
