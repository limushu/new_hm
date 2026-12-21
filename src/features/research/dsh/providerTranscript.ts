import type { Entry } from '../../../services/dsh';
import type { AssistantTurn } from '../caseAssistant';
import type { useModelConversation } from '../useModelConversation';
import type { useChatDocuments } from '../chatDocuments';

export function providerTranscript(
  chat: ReturnType<typeof useModelConversation>,
  transfer: ReturnType<typeof useChatDocuments>,
  turns: AssistantTurn[] = chat.turns,
) {
  const rows: Entry[] = [];
  const push = (kind: Entry['kind'], text: string, fields?: Partial<Entry>) =>
    rows.push({ type: 'entry', time: 0, kind, text, ...fields });
  rows.push(...savedTranscript(chat.handle, transfer, turns));
  const pending = chat.pending || chat.waitingQuestion;
  if (pending) push('user', pending);
  if (chat.partial) push('assistant', chat.partial);
  if (chat.turnIssue) push('error', chat.turnIssue.detail);
  return rows;
}

export function savedTranscript(
  handle: string | null,
  transfer: ReturnType<typeof useChatDocuments>,
  turns: AssistantTurn[],
) {
  const rows: Entry[] = [];
  const push = (kind: Entry['kind'], text: string, fields?: Partial<Entry>) =>
    rows.push({ type: 'entry', time: 0, kind, text, ...fields });
  let ordinal = 0;
  for (const turn of turns) {
    push('user', turn.question, {
      attachments: turn.refs.map((name, i) => ({ name, key: String(i) })),
    });
    if (turn.answer) push('assistant', turn.answer);
    if (turn.state === 'length') push('error', '回复已到服务长度上限。');
    if (turn.state === 'interrupted' || turn.state === 'stopped') push('error', '此轮已中断。');
    if (turn.saved === false || turn.state === 'interrupted' || turn.state === 'stopped') continue;
    for (const name of turn.documents ?? []) {
      const state = handle && transfer(handle, ordinal, name);
      const id = state && state.phase === 'filed' ? state.id : turn.fileIds?.[name];
      const problem = state && state.phase === 'failed' ? state.error : turn.fileErrors?.[name];
      if (id) push('receipt', name, { material: id, archivedName: name });
      else if (problem) push('error', name + ' · ' + problem);
      else push('receipt', name + (state && state.phase === 'retrieving' ? ' · 归档中' : ''));
    }
    ordinal++;
  }
  return rows;
}
