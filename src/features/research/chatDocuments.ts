import { useSyncExternalStore } from 'react';
import { errorMessage } from '../../services/errors';
import { modelHistory, type TransferTimes } from '../../services/modelChat';

type Transfer =
  | { phase: 'retrieving' }
  | { phase: 'failed'; error: string; timing?: TransferTimes }
  | { phase: 'filed'; id: string; timing?: TransferTimes };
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
const lookup = (session: string, turn: number, name: string) =>
  transfers.get(key(session, turn, name));
export function useChatDocuments() {
  useSyncExternalStore(subscribe, () => revision);
  return lookup;
}
export async function archiveChatDocument(
  archive: Archive,
  session: string,
  turn: number,
  name: string,
  resume = false,
) {
  const id = key(session, turn, name);
  if (transfers.get(id)?.phase === 'retrieving' || (resume && transfers.has(id))) return;
  publish(id, { phase: 'retrieving' });
  let result: Exclude<Transfer, { phase: 'retrieving' }>;
  try {
    const material = await archive(session, turn, name);
    result = { phase: 'filed', id: material };
  } catch (error) {
    result = { phase: 'failed', error: errorMessage(error) };
  }
  const timing = (await modelHistory.open(session).catch(() => []))[turn]?.transferTimes?.[name];
  publish(id, { ...result, timing });
}
export function describeTransfer(t?: TransferTimes) {
  if (!t) return;
  const seconds = (n: number) => (n < 100 ? '不足 0.1 秒' : (n / 1000).toFixed(1) + ' 秒');
  return [
    `取回 ${seconds(t.retrieveMs)}`,
    t.validateMs === null ? '' : `校验 ${seconds(t.validateMs)}`,
    t.archiveMs === null ? '' : `归档 ${seconds(t.archiveMs)}`,
  ]
    .filter(Boolean)
    .join(' · ');
}
