import type { Entry } from '../../../services/dsh';
import { storedTurn, type AssistantTurn } from '../caseAssistant';
import type { useModelConversation } from '../useModelConversation';

export function providerTranscript(
  chat: ReturnType<typeof useModelConversation>,
  turns: AssistantTurn[] = chat.turns,
) {
  const rows: Entry[] = [];
  const push = (kind: Entry['kind'], text: string, fields?: Partial<Entry>) =>
    rows.push({ type: 'entry', time: 0, kind, text, ...fields });
  rows.push(...savedTranscript(chat.handle, turns));
  const pending = chat.pending || chat.waitingQuestion;
  if (pending) push('user', pending);
  if (chat.partial) push('assistant', chat.partial);
  if (chat.turnIssue) push('error', chat.turnIssue.detail);
  return rows;
}

export function savedTranscript(handle: string | null, turns: AssistantTurn[]) {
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
    if (!storedTurn(turn)) continue;
    for (const name of turn.documents ?? []) {
      const material = turn.fileIds?.[name];
      if (material) push('receipt', name, { material, archivedName: name });
      else if (handle)
        push('receipt', name, {
          providerFile: {
            session: handle,
            ordinal,
            name,
            verified: !!turn.verifiedOutputs,
            error: turn.fileErrors?.[name],
          },
        });
      else push('receipt', name);
    }
    ordinal++;
  }
  return rows;
}
