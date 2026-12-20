import type {
  CaseFile,
  TaskChange,
  SaveAction,
  Workspace,
  WorkKind,
  WorkSchedule,
} from '../../domain/types';

import type {
  SkillBase,
  FileRef,
  PendingTurn,
  SessionSummary,
  SessionTurn,
} from '../../services/modelChat';
export type CaseWork = { item: CaseFile; data: Workspace; save: SaveAction };
export type AssistantTurn = SessionTurn & { saved?: boolean };
export function storedTurn(t: AssistantTurn) {
  return t.saved !== false && t.state !== 'stopped' && t.state !== 'interrupted';
}
// Cache open views and outstanding requests. Completed sessions also live in the device history store.
export type PendingReply = Omit<PendingTurn, 'conversationId'> & { conversationId?: string };
const recent = new Map<
  string,
  { handle: string | null; turns: AssistantTurn[]; pending?: PendingReply }
>();
export function recentChat(caseId: string) {
  return recent.get(caseId);
}
export function rememberChat(
  caseId: string,
  handle: string | null,
  turns: AssistantTurn[],
  pending?: PendingReply,
) {
  recent.delete(caseId);
  recent.set(caseId, { handle, turns, pending });
  if (recent.size > 8) {
    const first = recent.keys().next().value;
    if (first) recent.delete(first);
  }
}
export function forgetRecentSession(id: string) {
  for (const [scope, chat] of recent) if (chat.handle === id) recent.delete(scope);
}
export function forgetChat(caseId?: string) {
  if (caseId) recent.delete(caseId);
  else recent.clear();
}
export type ContextPart = {
  skill?: SkillBase;
  key: string;
  label: string;
  text: string;
  truncated?: boolean;
  file?: FileRef;
  local?: FileRef;
  characters?: number;
  pages?: number;
  missing?: number;
};
export type ComposerDraft = {
  localPaths?: string[];
  question: string;
  refs: ContextPart[];
  reviewId?: string;
  editId?: string;
};
export type CaseChatEntry = Pick<SessionSummary, 'provider' | 'connection'> & {
  sessionId?: string;
  harnessSession?: string;
  historyScope?: string;
  browse?: boolean;
};
export type AssistantNavigation = {
  cases: { id: string; title: string; detail: string }[];
  drafts: Map<string, ComposerDraft>;
  enter: (id: string | null, browse: boolean) => void;
  browse: boolean;
  openSession: (session: SessionSummary) => void;
  continueSession?: (session: string, provider: string, connection: string) => void;
  newSession: () => void;
  fresh?: boolean;
  openCase?: (id: string, tab?: 'overview' | 'materials', materialId?: string) => void;
  sessionId?: string;
};
export const generalChatId = '00000000-0000-0000-0000-000000000000';
export const starters = [
  {
    id: 'issues',
    title: '梳理案件争点',
    description: '分清已有依据和待核实的事实',
    question: '请按争议焦点、已有依据和待核实事实梳理这件案子。信息不足时，先问我需要补充什么。',
  },
  {
    id: 'evidence',
    title: '核对证据缺口',
    description: '把缺少的材料变成核查清单',
    question:
      '请帮我核对证据缺口。逐项列出待证明的事实、现有线索和建议补充的材料，不要假设我已经有某份证据。',
  },
  {
    id: 'plan',
    title: '安排下一步',
    description: '整理近期可以着手的具体事项',
    question:
      '请根据我提供的信息，按优先顺序列出下一步可以办理的事项。每项只写一个可执行的动作，不推算法定期限。',
  },
] as const;
export function caseContext({ item, data }: Pick<CaseWork, 'item' | 'data'>): ContextPart[] {
  const id = item.id,
    facts = data.caseDetails.find((x) => x.caseId === id)?.notes.trim();
  const flow = data.proceedings.find((p) => p.caseId === id && p.id === item.currentProceedingId);
  const parts: ContextPart[] = [
    {
      key: 'summary',
      label: '案件概况',
      text: [
        item.title,
        data.statuses.find((s) => s.id === item.statusId)?.name,
        flow && [flow.name, flow.stage].filter(Boolean).join(' · '),
        flow?.caseNumber && '案号　' + flow.caseNumber,
        flow?.court && '法院　' + flow.court,
        facts,
      ]
        .filter(Boolean)
        .join('\n')
        .slice(0, 3000),
    },
    {
      key: 'events',
      label: '近期节点',
      text: data.caseEvents
        .filter((e) => e.caseId === id)
        .sort((a, b) => b.eventDate.localeCompare(a.eventDate))
        .slice(0, 5)
        .map((e) => e.eventDate + ' ' + e.title)
        .join('\n')
        .slice(0, 1800),
    },
    {
      key: 'tasks',
      label: '未完成待办',
      text: data.tasks
        .filter((t) => t.caseId === id && !t.completed)
        .slice(0, 6)
        .map((t) => t.title + (t.dueDate ? '（' + t.dueDate + '）' : ''))
        .join('\n')
        .slice(0, 1800),
    },
  ];
  return parts.filter((p) => p.text.trim());
}
// The mode travels with editable drafts and re-asks across provider switches.
// The native runtime pins the explicit flag before any operation can start.
export const planning = (text: string) => /^\/plan(?:\s|$)/i.test(text.trimStart());
export const planGoal = (text: string) => text.trimStart().replace(/^\/plan(?:\s+|$)/i, '');

export function composeAssistantText(question: string, parts: readonly ContextPart[]) {
  const excerpts = parts.filter((p) => !p.file && !p.local && !p.skill);
  return [
    question.trim(),
    ...excerpts.map(
      (p) => '以下是我提供的材料摘录，请直接阅读正文。\n【' + p.label + '】\n' + p.text,
    ),
  ].join('\n\n');
}
export function messageForAssistant(question: string, parts: readonly ContextPart[]) {
  if (!question.trim()) throw Error('请先写下想讨论的问题。');
  if (parts.some((p) => !p.file && !p.local && !p.skill && !p.text.trim()))
    throw Error('引用的摘录为空，请补充正文或移除。');
  return composeAssistantText(question, parts);
}
export type WorkDraft = {
  change?: TaskChange;
  proposalId?: string;
  id: string;
  caseId: string;
  kind: WorkKind;
  schedule?: WorkSchedule | null;
  body: string;
  due: string;
};
export function proposeWork(
  caseId: string,
  kind: Exclude<WorkKind, 'event'>,
  answer: string,
): WorkDraft {
  const lines = answer
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  const line =
    lines.find((s) => /^(?:[-*•]|\d+[.、)])\s*\S/.test(s)) ??
    lines.find((s) =>
      /^(?:请|建议)?(?:核对|核实|准备|整理|补充|收集|联系|跟进|查阅|确认)/.test(s),
    ) ??
    '';
  return {
    id: crypto.randomUUID(),
    caseId,
    kind,
    body: kind === 'record' ? answer : line.replace(/^(?:[-*•]|\d+[.、)])\s*/, '').slice(0, 160),
    due: '',
  };
}
export async function confirmWork(
  { item, save }: Pick<CaseWork, 'item' | 'save'>,
  draft: WorkDraft,
  id: string,
  turn: number,
  requestId: string,
  decision: 'confirm' | 'reject',
) {
  const body = draft.body.trim();
  if (item.deletedAt || item.id !== draft.caseId || !requestId || (decision === 'confirm' && !body))
    throw Error('请核对案件和待保存的内容。');
  return save('save_chat_work', {
    caseId: item.id,
    id,
    turn,
    review: {
      requestId,
      kind: draft.kind,
      proposalId: draft.proposalId ?? null,
      decision,
      ...(draft.kind === 'event' && decision === 'confirm' ? { schedule: draft.schedule } : {}),
      body: decision === 'reject' ? '' : body,
      due: decision === 'reject' ? null : draft.due || null,
    },
  });
}
