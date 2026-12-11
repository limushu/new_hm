import {
  modelChat,
  type Event as StreamEvent,
  type FileRef,
  type Input,
} from '../../services/modelChat';
import { nativeInvoke } from '../../platform/ipc';
import type { ModelProvider } from './research';

export type Attachment = FileRef;
export type FilePreview = Attachment & { sample: string | null };
export type ChatInput = Input;
export type ChatTurn = ChatInput & {
  id: string;
  answer: string;
  state: 'pending' | 'complete' | 'length' | 'stopped' | 'interrupted';
  error?: string;
};
export type End = { state: 'complete' | 'length' | 'stopped'; answer: string };
export const chatDriver = {
  files: (caseId: string, ids: string[], provider: ModelProvider) =>
    nativeInvoke<FilePreview[]>('research_files', { caseId, ids, provider }),
  stream(
    args: {
      requestId: string;
      caseId: string;
      provider: ModelProvider;
      connection: string;
      input: ChatInput;
      history: ReturnType<typeof priorContext>;
    },
    receive: (event: StreamEvent) => void,
  ) {
    return modelChat.send({ ...args, conversationId: null }, receive);
  },
  stop: modelChat.stop,
};
export function priorContext(turns: ChatTurn[]) {
  return turns
    .filter((t) => t.state === 'complete' || t.state === 'length')
    .map(({ question, answer, files }) => ({ question, answer, files }));
}
export function attachmentMode(name: string, provider: ModelProvider | 'local') {
  if (/\.(?:txt|md|docx)$/i.test(name)) return '正文';
  if ((provider === 'openai' || provider === 'local') && /\.(?:pdf|png|jpe?g|webp)$/i.test(name))
    return '原件';
  return null;
}
export function resumeTurns(turns: ChatTurn[]): ChatTurn[] {
  return turns.map((t) =>
    t.state === 'pending'
      ? { ...t, state: 'interrupted', error: '上次会话已中断，未自动重新发送。' }
      : t,
  );
}
export function threadKey(caseId: string, provider: ModelProvider, connection: string) {
  return JSON.stringify([caseId, provider, connection]);
}
const running = new Map<string, Promise<void>>();
export function settleThread(key: string) {
  return running.get(key) ?? Promise.resolve();
}
export function startThread(key: string) {
  if (running.has(key)) throw Error('本案的这条连接正在处理上一条提问');
  let finish!: () => void;
  running.set(
    key,
    new Promise<void>((ok) => {
      finish = ok;
    }),
  );
  return () => {
    running.delete(key);
    finish();
  };
}
let database: Promise<IDBDatabase> | undefined;
function openDb() {
  if (!database) {
    database = new Promise<IDBDatabase>((ok, no) => {
      const req = indexedDB.open('anjian-device-research-drafts', 1);
      req.onupgradeneeded = () => req.result.createObjectStore('threads');
      req.onsuccess = () => {
        req.result.onversionchange = () => {
          req.result.close();
          database = undefined;
        };
        ok(req.result);
      };
      req.onerror = () => no(req.error);
    }).catch((e) => {
      database = undefined;
      throw e;
    });
  }
  return database;
}
// Only unarchived device drafts live here. Files are immutable references, never blobs or keys.
export async function readDraft(key: string): Promise<ChatTurn[]> {
  const db = await openDb();
  return new Promise((ok, no) => {
    const q = db.transaction('threads', 'readonly').objectStore('threads').get(key);
    q.onsuccess = () => {
      try {
        ok(resumeTurns(q.result ?? []));
      } catch (e) {
        no(e);
      }
    };
    q.onerror = () => no(q.error);
  });
}
export async function writeDraft(key: string, turns: ChatTurn[]): Promise<void> {
  const db = await openDb();
  return new Promise((ok, no) => {
    const tx = db.transaction('threads', 'readwrite'),
      store = tx.objectStore('threads');
    if (turns.length) store.put(turns, key);
    else store.delete(key);
    tx.oncomplete = () => ok();
    tx.onabort = () => no(tx.error);
    tx.onerror = () => no(tx.error);
  });
}
