import { Channel } from '@tauri-apps/api/core';
import { nativeInvoke } from '../platform/ipc';

// Platform boundary shared by the ordinary case chat and attachment review.
export type ModelStatus = 'closed' | 'login' | 'loading' | 'configure' | 'ready' | 'unsupported';
export type Access = { status: ModelStatus; connection: string | null; model: string | null };
export type FileRef = { id: string; name: string; mime: string; size: number; digest: string };
export type Input = { question: string; files: FileRef[] };
export type History = Input & { answer: string };
export type Reply = {
  state: 'complete' | 'length' | 'stopped';
  answer: string;
  conversationId: string | null;
};
export type Event = { type: 'ready' } | { type: 'delta'; text: string };
export type Request = {
  provider: string;
  connection: string;
  requestId: string;
  collectRequestId?: string;
  caseId: string;
  conversationId: string | null;
  input: Input;
  history: History[];
};
export type Capabilities = {
  installed: boolean;
  history: 'messages' | 'providerSession';
  streaming: boolean;
  textFiles: boolean;
  originals: boolean;
  collectReply: boolean;
};
export const modelChat = {
  original: (caseId: string, id: string) =>
    nativeInvoke<FileRef>('model_original_file', { caseId, id }),
  catalog: () => nativeInvoke<[string, Capabilities][]>('model_catalog'),
  status: (provider: string) => nativeInvoke<Access>('model_status', { provider }),
  connect: (provider: string) => nativeInvoke<void>('model_connect', { provider }),
  disconnect: (provider: string) => nativeInvoke<void>('model_disconnect', { provider }),
  reset: (caseId: string, provider: string, connection: string) =>
    nativeInvoke<void>('model_reset', { caseId, provider, connection }),
  send: (request: Request, receive: (event: Event) => void) => {
    const channel = new Channel<Event>();
    channel.onmessage = receive;
    return nativeInvoke<Reply>('model_send', { request, onText: channel });
  },
  stop: (requestId: string) => nativeInvoke<boolean>('model_stop', { requestId }),
};
export type Connection = {
  id: string;
  label: string;
  profile: string;
  login: 'website' | 'settings';
};
export const officialChat: Connection = {
  id: 'zhihe-main',
  label: '智合',
  profile: 'official-web',
  login: 'website',
};
