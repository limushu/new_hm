import { createRoot } from 'react-dom/client';
import ThemeProvider from '../../../src/components/ThemeProvider';
import '../../../src/styles.css';
import '../../../src/themes.css';
import '../../../src/components/workspace.css';
import '../../../src/components/buttons.css';
import type { Relay } from '../../../src/services/remote/transport';
import RemoteAccess from '../../../src/features/remote/RemoteAccess';
import type { Entry, EventData } from '../../../src/services/dsh';
import { digest } from '../../../src/services/remote/files';
import { base64url } from 'jose';
const role = location.search.includes('phone') ? 'phone' : 'desktop';
const sample = '隔离样案';
const stored = new Map<string, Entry[]>();
const folder = 'sample-case';
const lines: Entry[] = [
  { kind: 'user', type: 'entry', time: 1, text: '初次提问' },
  { kind: 'assistant', type: 'entry', time: 2, text: '已有答复' },
];
stored.set('original', lines);
const packets: string[] = [];
const writes: string[] = [];
const bytes = new TextEncoder().encode('文件原始字节' + '甲'.repeat(60000) + '最后一段');
const filename = '成品.txt';
const documents = new Map([[filename, bytes]]);
let scope = 'sample-owner';
let changed = false;
let count = 0;
const listeners = new Map<string, (v: EventData) => void>();
Object.assign(window, {
  packets,
  provide: (name: string, blob: string) => {
    documents.set(name, new Uint8Array(base64url.decode(blob)));
    lines.push({ kind: 'artifacts', type: 'entry', paths: [name], time: Date.now() });
  },
  writes,
  getCount: () => count,
  changeOwner: () => {
    scope = 'changed';
  },
  replace: () => {
    changed = true;
  },
});
Object.assign(window, {
  __TAURI_INTERNALS__: {
    transformCallback: () => 1,
    unregisterCallback: () => {},
    async invoke(name: string, a: Record<string, any>) {
      if (name === 'remote_owner') return scope;
      if (name === 'model_catalog')
        return [
          ['chatgpt', { installed: true }],
          ['zhihe-main', { installed: true }],
        ];
      if (name === 'model_status')
        return { status: 'ready', model: 'test', connection: 'personal' };
      if (name === 'model_choices')
        return ['test', 'alternate'].map((id) => ({ id, name: id, connection: 'personal' }));
      if (name === 'model_history_list') return [];
      if (name === 'dsh_history') {
        if (a.scopeOnly) return { scope: 'fixture' };
        if (a.session) return { rows: stored.get(a.session) ?? [], view: [] };
        return {
          rows:
            a.caseId === folder
              ? [...stored.keys()].map((session) => ({
                  session,
                  time: Date.now(),
                  title: session === 'original' ? '桌面上的会话' : '新增会话',
                }))
              : [],
        };
      }
      if (name === 'dsh_open') {
        const session = a.session ?? 'new';
        if (!stored.has(session)) stored.set(session, []);
        listeners.set(session, a.onEvent.onmessage);
        a.onEvent.onmessage({ type: 'ready' });
        return { session, id: session, workspace: 'dir', deviceScope: scope };
      }
      if (name === 'stage_remote_attachment') {
        writes.push('attachment:' + new TextDecoder().decode(a as unknown as Uint8Array).slice(-6));
        return 'C:/tmp/phone.txt';
      }
      if (name === 'dsh_dispatch') {
        const m = a.message,
          emit = listeners.get(a.id)!;
        if (m.type === 'control') {
          emit({ type: 'controlled', id: m.id });
          emit({ type: 'cancel', id: 'archive-1' });
          emit({ type: 'status', status: 'idle' });
        }
        if (m.type === 'query') {
          count++;
          writes.push('query:' + m.text + ' ' + m.paths.join(''));
          const question: Entry = { type: 'entry', kind: 'user', time: Date.now(), text: m.text };
          stored.get(a.id)!.push(question);
          emit({ type: 'status', status: 'running' });
          emit(question);
          emit({ type: 'accepted', id: m.id });
          if (m.text === '手机问询') {
            emit({
              type: 'ask',
              id: 'ask-method',
              kind: 'question',
              detail: {
                sessionId: a.id,
                questions: [
                  {
                    id: 'method',
                    question: '按什么方式整理？',
                    options: [{ label: '按文种' }, { label: '按年度' }],
                  },
                ],
              },
            });
            return;
          }
          emit({
            type: 'ask',
            id: 'archive-1',
            kind: 'archive',
            detail: { title: '授权归档', action: '确认保存', text: '待确认的操作' },
          });
        }
        if (m.type === 'answer') {
          if (m.id === 'ask-method') {
            writes.push('answer:' + m.value.answers[0].selected.join(','));
            emit({ type: 'settled', id: m.id });
            emit({ type: 'status', status: 'idle' });
            return;
          }
          writes.push('decision:' + m.value.allow);
          emit({ type: 'settled', id: m.id });
          const entries: Entry[] = [
            {
              type: 'entry',
              kind: 'assistant',
              text: m.value.allow ? '批准成功' : '已拒绝',
              time: Date.now(),
            },
            { type: 'entry', kind: 'artifacts', paths: [filename], time: Date.now() },
          ];
          stored.get(a.id)!.push(...entries);
          entries.forEach(emit);
          emit({ type: 'status', status: 'idle' });
        }
        return;
      }
      if (name === 'dsh_output') {
        const filename = a.path ?? a.file.path;
        const bytes = documents.get(filename)!;
        if (a.action === 'inspect')
          return {
            name: filename,
            path: filename,
            size: bytes.length,
            sha256: changed ? '0'.repeat(64) : await digest(bytes),
          };
        if (a.action === 'remotePreview') return base64url.encode(bytes);
      }
      if (name === 'archive_assistant_output') {
        writes.push('archive:' + a.caseId + '/' + a.session);
        return { type: 'entry', kind: 'receipt', material: 'file-in-case', archivedName: filename };
      }
      return null;
    },
  },
});
const relay: Relay = (room, events) => {
  const channel = new BroadcastChannel(room);
  channel.onmessage = (e) => events.packet(e.data);
  let closed = false;
  queueMicrotask(() => {
    if (!closed) events.connection(true);
  });
  return {
    async publish(value) {
      packets.push(value);
      channel.postMessage(value);
    },
    close() {
      closed = true;
      channel.close();
    },
  };
};
createRoot(document.getElementById('root')!).render(
  <ThemeProvider>
    <RemoteAccess
      visible
      role={role}
      cases={[{ id: folder, title: sample }]}
      relay={location.search.includes('qa-relay') ? undefined : relay}
      dismiss={() => {}}
    />
  </ThemeProvider>,
);
