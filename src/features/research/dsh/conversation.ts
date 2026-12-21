// The SDK and the Web client share a Session event protocol. Rehydrate only
// the public fields stored by the desktop bridge. Never re-submit these rows.
import { ConversationNodeAssembler } from '@deepseek-ai/dsh-client-ui-conversation/src/client/conversation/assembler.ts';
import { toolDefinition } from '@deepseek-ai/dsh-client-ui-chat/src/client/conversation-nodes/tool.ts';
import { assistantDefinition } from '@deepseek-ai/dsh-client-ui-chat/src/client/conversation-nodes/assistant.ts';
import { messageDefinition } from '@deepseek-ai/dsh-client-ui-chat/src/client/conversation-nodes/message.ts';
import { chatViewDefinition } from '@deepseek-ai/dsh-client-ui-chat/src/client/conversation-nodes/chat-snapshot-builder.ts';
import { processActivity } from '@deepseek-ai/dsh-client-ui-chat/src/client/conversation-nodes/process-activity.ts';
import { thinkingTitle } from '@deepseek-ai/dsh-client-ui-chat/src/client/chat/step-process.ts';
import { zh } from '@deepseek-ai/dsh-client-ui-chat/src/client/locale.ts';
import type { ChatSnapshot } from '@deepseek-ai/dsh-client-ui-chat/src/client/contract/snapshot.ts';
import type { ChatNode } from '@deepseek-ai/dsh-client-ui-chat/src/client/contract/chat-nodes.ts';
import type { ToolCallBlock } from '@deepseek-ai/dsh-client-ui-tool/src/client/tool/models/tool-call-model.ts';
import type { Entry } from '../../../services/dsh';

const dictionary: Record<string, string> = zh;
export const translateChat = (key: string, values?: Record<string, unknown>) =>
  (dictionary[key] ?? key).replace(/\{(\w+)\}/g, (_, name) => String(values?.[name] ?? ''));
function frame(row: Entry, seq: number) {
  const pos = { turn: row.turn, step: row.step };
  const content = row.text ? [{ type: 'text', text: row.text }] : [];
  const append = { seq, time: row.time, surfaceOp: 'append' };
  switch (row.kind) {
    case 'boundary':
      if (row.boundary)
        return {
          seq,
          time: row.time,
          type: row.boundary,
          data: { ...pos, ...(row.finish ? { reason: { kind: row.finish } } : {}) },
        };
      break;
    case 'user':
      if (row.message && !row.answer)
        return {
          ...append,
          type: 'user/message',
          data: { id: row.message, content, source: { kind: 'user' } },
        };
      break;
    case 'assistant':
      if (row.turn != null && row.step != null)
        return {
          ...append,
          type: 'assistant/message',
          data: { ...pos, message: { id: row.message, content } },
        };
      break;
    case 'tool':
      if (row.call)
        return {
          seq,
          time: row.time,
          type: 'tool/call',
          data: {
            ...pos,
            name: row.name ?? '',
            callId: row.call,
            arguments: JSON.stringify(row.text ? { description: row.text } : {}),
          },
        };
      break;
    case 'result':
      if (row.call)
        return {
          ...append,
          type: 'tool/result',
          data: {
            ...pos,
            message: {
              source: { callId: row.call },
              toolCallId: row.call,
              content,
              isError: !!row.failed,
            },
          },
        };
  }
}
// Every row keeps its original seq for receipts and history repair. The view
// uses a contiguous index because old logs and provider receipts have no seq.
export function createConversationView() {
  const assembler = new ConversationNodeAssembler(
    {
      entries: () => [messageDefinition, assistantDefinition, toolDefinition],
      fallbackEntry: () => undefined,
    },
    { entries: () => [chatViewDefinition] },
  );
  type RecordEntry = Parameters<typeof assembler.append>[0];
  function record(row: Entry, index: number) {
    const event = frame(row, index + 1);
    return event ? ({ type: 'event', event } as RecordEntry) : undefined;
  }
  assembler.activateTarget('chat');
  let previous: Entry[] = [];
  // The chat appends immutable rows. Only a history replacement needs a replay.
  // Return separate index maps so React can still render the preceding snapshot.
  return (rows: Entry[]) => {
    if (previous.length <= rows.length && previous.every((row, i) => rows[i] === row)) {
      for (let i = previous.length; i < rows.length; i++) {
        const item = record(rows[i], i);
        if (item) assembler.append(item);
      }
    } else {
      assembler.replaceWindow(
        rows.flatMap((row, i) => record(row, i) ?? []),
        false,
      );
    }
    assembler.flush();
    previous = rows;
    const snapshot = assembler.snapshot('chat') as ChatSnapshot;
    const tools = new Map<Entry, ToolCallBlock>();
    const mapped = new Map<Entry, ChatNode>();
    for (const key of snapshot.order) {
      const node = snapshot.nodes.get(key) as ChatNode | undefined;
      if (!node) continue;
      const row = rows[node.anchorSeq - 1];
      if (!row) continue;
      mapped.set(row, node);
      if (node.kind === 'tool-call') tools.set(row, node.data.root);
    }
    return { tools, mapped };
  };
}
export type ChatView = ReturnType<ReturnType<typeof createConversationView>>;
// An inactive driver's frame is immutable. Build its SDK view once, even if
// the active composer keeps changing or the frame spans several visits.
const historyViews = new WeakMap<Entry[], ChatView>();
export function historyView(rows: Entry[]) {
  const existing = historyViews.get(rows);
  if (existing) return existing;
  const view = createConversationView()(rows);
  historyViews.set(rows, view);
  return view;
}
export function messageText(view: ChatView, row: Entry) {
  const node = view.mapped.get(row);
  if (node?.kind === 'assistant-step') {
    return node.data.blocks
      .flatMap((block) => (block.kind === 'text' ? [block.text] : []))
      .join('\n');
  }
  if (node?.kind === 'user' || node?.kind === 'steering') {
    return node.data.content
      .flatMap((block) => (block.type === 'text' ? [block.text] : []))
      .join('\n');
  }
  // Website conversations and older saved rows predate SDK event coordinates.
  return row.text ?? '';
}
export function stepActivity(view: ChatView, rows: Entry[]) {
  const nodes = rows.flatMap((row) => view.mapped.get(row) ?? []);
  const summary = processActivity(nodes);
  if (summary.running) return translateChat('message.stepProcess.' + summary.running);
  return thinkingTitle(summary, translateChat);
}
