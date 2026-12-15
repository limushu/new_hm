import type { CaseFile, SaveAction, Workspace } from '../../domain/types';
import { caseScope } from '../../domain/workspace';
import type {
  SkillBase,
  FileRef,
  PendingTurn,
  SessionSummary,
  SessionTurn,
} from '../../services/modelChat';
export type CaseWork = { item: CaseFile; data: Workspace; save: SaveAction };
// The read scope is a device preference and follows the case across its sessions.
export function canReadCaseFiles(caseId: string) {
  try {
    return localStorage.getItem('anjian-case-file-access/' + caseId) !== 'selected';
  } catch {
    return false;
  }
}
export function rememberCaseFileAccess(caseId: string, enabled: boolean) {
  try {
    localStorage.setItem('anjian-case-file-access/' + caseId, enabled ? 'case' : 'selected');
  } catch {
    // The current turn still uses the choice when device storage is unavailable.
  }
}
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
};
export type ComposerDraft = {
  question: string;
  refs: ContextPart[];
  reviewId?: string;
  editId?: string;
};
export type CaseChatEntry = Pick<SessionSummary, 'provider' | 'connection'> & {
  sessionId?: string;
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
export function composeAssistantText(question: string, parts: readonly ContextPart[]) {
  const excerpts = parts.filter((p) => !p.file && !p.skill);
  return [
    question.trim(),
    ...excerpts.map(
      (p) => '以下是我提供的材料摘录，请直接阅读正文。\n【' + p.label + '】\n' + p.text,
    ),
  ].join('\n\n');
}
export function messageForAssistant(question: string, parts: readonly ContextPart[]) {
  if (!question.trim()) throw Error('请先写下想讨论的问题。');
  if (parts.some((p) => !p.file && !p.skill && !p.text.trim()))
    throw Error('引用的摘录为空，请补充正文或移除。');
  return composeAssistantText(question, parts);
}
export type WorkDraft = {
  id: string;
  caseId: string;
  kind: 'record' | 'task';
  body: string;
  due: string;
};
export function proposeWork(caseId: string, kind: WorkDraft['kind'], answer: string): WorkDraft {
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
) {
  const body = draft.body.trim();
  if (item.deletedAt || item.id !== draft.caseId || !body)
    throw Error('请核对案件和待保存的内容。');
  if (draft.kind === 'record') {
    await save('save_work_record', {
      ...caseScope,
      input: { id: draft.id, caseId: item.id, body },
    });
  } else {
    if (body.length > 200) throw Error('待办名称请控制在 200 字以内。');
    await save('save_work_task', {
      input: {
        ...caseScope,
        task: {
          id: draft.id,
          caseId: item.id,
          title: body,
          dueDate: draft.due || null,
          completed: false,
        },
        waitingFor: '',
        outcome: '',
      },
    });
  }
}
