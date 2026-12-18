import { Channel } from '@tauri-apps/api/core';
import { nativeInvoke } from '../platform/ipc';

// Platform boundary shared by the ordinary case chat and attachment review.
export type ModelStatus = 'closed' | 'login' | 'loading' | 'configure' | 'ready' | 'unsupported';
export type WechatIntent = 'describe' | 'draft';
export type ModelChoice = { id: string; name: string; connection: string };
export type Access = {
  status: ModelStatus;
  connection: string | null;
  model: string | null;
  windowTokens?: number | null;
  reasoningEfforts?: string[];
};
export type FileRef = { id: string; name: string; mime: string; size: number; digest: string };
type ReferencePlan =
  | { kind: 'original'; file: FileRef }
  | { kind: 'local'; file: FileRef; characters: number }
  | { kind: 'excerpt'; text: string }
  | { kind: 'paged'; file: FileRef; characters: number; pages: number; missing: number };
export type Input = { question: string; files: FileRef[] };
export type History = Input & { answer: string };
type ModelUsage = {
  inputTokens: number;
  outputTokens?: number | null;
  totalTokens?: number | null;
  windowTokens: number | null;
};
type NoteManifest = {
  versions: string[];
  bytes: number;
  omitted: number;
  exclusions?: { version: string; reason: 'size' | 'count' | 'changed' | 'request' }[];
};
type GuideSelection = {
  mode?: 'full' | 'tools' | 'omitted' | null;
  transferOmitted: boolean;
  transferBytes: number;
  statusBytes?: number;
  statusOmitted?: boolean;
};
export type SummaryCoverage = { turns: number[]; bytes: number; manual: boolean; missing: number };
export type CompactPreview = {
  revision: string;
  supported: boolean;
  active: boolean;
  text: string;
  through: number;
  remaining: number;
  bytes: number;
  originalBytes: number;
  coverage: SummaryCoverage;
};
export type CompactCommand =
  | { action: 'preview' }
  | { action: 'apply' | 'reset'; revision: string };

export type ContextBudget = {
  summary?: SummaryCoverage;
  guide?: GuideSelection;
  notes?: NoteManifest;
  mode: 'messages' | 'providerSession';
  limitBytes: number;
  inputBytes: number;
  historyBytes: number;
  includedTurns: number;
  omittedTurns: number;
  lastModel: ModelUsage | null;
  directoryBytes: number;
  toolBytes: number;
  fileTextBytes: number;
  specialized: boolean;
  lastSteps: {
    guide?: GuideSelection;
    action?: string;
    notes?: NoteManifest;
    delegated: boolean;
    providerSession: boolean;
    inputBytes: number;
    historyBytes: number;
    includedTurns: number;
    omittedTurns: number;
    summary?: SummaryCoverage;
    toolTurns: number;
    elapsedMs?: number;
    retries?: number;
    reduction?: { steps: number[]; savedBytes: number };
    files: { name: string; version: string }[];
    usage: ModelUsage | null;
  }[];
};
export type SkillDraft = {
  manualOnly?: boolean;
  name: string;
  description: string;
  instructions: string;
  inputs: string;
  outcome: string;
  dependencies: string[];
};
export type SkillBase = { id: string; revision: string };
export type ResourceIntent =
  | { action: 'collect'; location?: string | null; session?: string | null; inventory?: boolean }
  | { action: 'browse'; base: SkillBase; query?: string };
export type Candidate = {
  key: string;
  name: string;
  recommended: boolean;
  category: string;
  available: boolean;
};
export type StoredResource = {
  key: string;
  name: string;
  origin: string;
  category: string;
  creatable: boolean;
  enabled: boolean;
};
export type ResourceCollection = {
  base: SkillBase;
  title: string;
  count: number;
  personal: boolean;
  skills: string[];
};
export type LibraryCursor = { offset?: number; page?: number; find?: string };
export type LibraryView = {
  digest: string;
  coverage: string;
  pages: number;
  page: number | null;
  start: number;
  end: number;
  text: string;
  next: number | null;
  hit: number | null;
  findNext: number | null;
};
type ResourceRequest =
  | ({ action: 'passage'; base: SkillBase; key: string } & LibraryCursor)
  | { action: 'collections' }
  | { action: 'review'; request: string }
  | { action: 'bind'; skill: SkillBase; libraries: SkillBase[] }
  | { action: 'remove'; base: SkillBase }
  | ((
      | { action: 'scan'; location?: string }
      | { action: 'preview'; key: string }
      | {
          action: 'save';
          keys: string[];
          personal: boolean;
          request?: string;
          title: string;
          library?: SkillBase;
          draft?: SkillDraft;
        }
      | { action: 'list' | 'close' }
    ) & { session: string })
  | { action: 'browse'; base: SkillBase }
  | { action: 'activate'; base: SkillBase; key: string; enabled: boolean };
export type ResourceResult =
  | { kind: 'passage'; view: LibraryView }
  | { kind: 'list'; rows: Candidate[]; incomplete: boolean; skipped: number; duplicates: number }
  | { kind: 'preview'; name: string; text: string; truncated: boolean }
  | { kind: 'collections'; rows: ResourceCollection[] }
  | {
      kind: 'reviewed';
      digest: string;
      original: string;
      text: string;
      truncated: boolean;
      mixed: number[];
    }
  | { kind: 'bound'; base: SkillBase }
  | {
      kind: 'saved';
      skill?: SkillBase | null;
      base: SkillBase;
      count: number;
      personal: boolean;
      added: number;
    }
  | { kind: 'library'; base: SkillBase; rows: StoredResource[] }
  | { kind: 'closed' };
export type SkillChoice = SkillBase & { resources?: number } & Pick<
    SkillDraft,
    'name' | 'description' | 'manualOnly'
  > & {
    personal: boolean;
    version: number;
  };
export type SkillSource = { digest: string; license: string; compatibility: string };
export type SkillPreview = {
  draft: SkillDraft;
  source: SkillSource;
  declaredTools: string;
  originalName: string;
};
export type SkillEntry = SkillBase & {
  resources?: number;
  draft: SkillDraft;
  source?: SkillSource;
  personal: boolean;
  enabled: boolean;
  version: number;
  digest: string;
};
export type BundlePreview = {
  kind: 'preview';
  session: string;
  preview: SkillPreview;
  files: { path: string; bytes: number; sha256: string }[];
  version: number;
  declared: boolean;
  export: boolean;
  bytes: number;
};
export type BundleRequest =
  | { kind: 'select' }
  | { kind: 'prepare'; base: SkillBase }
  | { kind: 'dismiss' | 'export'; session: string }
  | { kind: 'install'; session: string; personal: boolean };
export type SkillRequest =
  | { action: 'list' }
  | {
      action: 'save';
      base?: SkillBase;
      personal: boolean;
      enabled: boolean;
      draft: SkillDraft;
      source?: SkillSource;
    }
  | { action: 'versions' | 'delete'; base: SkillBase }
  | { action: 'activate'; base: SkillBase; enabled: boolean };
export type ContextDraft = {
  localFiles?: FileRef[];
  skill?: SkillBase;
  caseId: string;
  provider: string;
  connection: string;
  conversationId: string | null;
  caseAgent: boolean;
  planOnly?: boolean;
  workspaceRead?: boolean;
  wechat?: WechatIntent;
  textBytes: number;
  noteQuery?: string;
  specialized?: boolean;
  files: FileRef[];
};
export type ReadLease = {
  id: string;
  session: string;
  title: string;
  operation: string;
  target: string;
  provider: string;
  model: string;
  expires: number;
};
export type ReadPermissions = { action: 'list' } | { action: 'revoke'; id: string };
export type Interaction = {
  clarification?: boolean;
  permission?: {
    purpose?: string;
    preview?: string[];
    selectedReads?: boolean;
    nameSelection?: {
      scope?: string;
      maxItems: number;
      maxBytes: number;
      readable: number[];
      photos?: number[];
    };
    disclosure?: 'names' | 'excerpts' | 'catalog';
    summary?: string;
    model?: string;
    rememberMinutes?: number;
    capability: string;
    version: number;
    operation: string;
    target: string;
    provider: string;
  };
  id: string;
  prompt: string;
  options: string[];
  multiple: boolean;
  groups?: { prompt: string; start: number; count: number; multiple: boolean }[];
};
export type Decision = {
  id: string;
  selected: number[];
  answer?: { note?: string; skip?: boolean };
};
export type RecallExcerpt = TurnAddress & {
  reference: string;
  role: 'user' | 'assistant';
  quote: string;
};
export type WorkPlan = {
  proposed?: boolean;
  items: {
    text: string;
    tool?: string;
    state: 'pending' | 'in_progress' | 'blocked' | 'completed';
  }[];
};
export type SkillUse = { base: SkillBase; version: number; via: 'selected' | 'approved' };
type EvidenceAmount = { reference: string; literal: string };
export type EvidenceComparison = {
  issue: string;
  gap: string;
  note: string;
  lines: { reference: string; relation: 'supports' | 'conflicts' | 'unclear'; reason: string }[];
  scope?: {
    total: EvidenceAmount;
    outside: EvidenceAmount;
    result: string;
    basis: string;
    reported: boolean;
  } | null;
};
export type RetainedResult =
  | { kind: 'text'; ticket: string; characters: number; bytes: number; digest: string }
  | { kind: 'image'; file: FileRef };
export type ResultSlice = { offset: number; end: number } & (
  | { kind: 'text'; text: string }
  | { kind: 'image'; content: string }
);
export type AgentStep = {
  workspace?: { mount: string; change: import('./workspaceFiles').Change };
  output?: RetainedResult;
  comparison?: EvidenceComparison;
  workflow?: import('./workBoard').Plan;
  connector?: import('./connectors').Proposed;
  selection?: { target: string; names: string[]; body: boolean };
  direction?: string;
  goal?: SessionGoal;
  receipt?: {
    tool: string;
    state: 'observed' | 'prepared' | 'review' | 'denied' | 'blocked';
    followUp?: string;
  };
  resource?: ResourceIntent;
  composition?: {
    base: SkillBase;
    key: string;
    digest: string;
    name: string;
    changes: { before: string; after: string }[];
  };
  skillUse?: SkillUse;
  plan?: WorkPlan;
  history?: RecallExcerpt[];
  work?: import('../domain/types').WorkProposal;
  skill?: SkillDraft;
  message?: { id: string; text: string };
  edit?: { material: string; digest: string; mixed?: number[] } & (
    | { changes: { before: string; after: string }[]; comments?: never }
    | { comments: { quote: string; comment: string }[]; changes?: never }
  );
  label: string;
  detail: string;
  source: {
    id: string;
    name: string;
    offset: number;
    page?: number;
    quote: string;
    version?: string;
    origin?: string;
  } | null;
};
export type PendingTurn = {
  plan?: WorkPlan;
  requestId: string;
  conversationId: string;
  text: string;
  labels: string[];
  interaction?: Interaction | null;
  choices?: { id: string; prompt: string; selected: string[] }[];
};
export type CaseTool = 'materialIndex' | 'timeline';
export function runCaseTool(caseId: string, tool: CaseTool) {
  return nativeInvoke<{ label: string; text: string; total: number; truncated: boolean }>(
    'case_assistant_tool',
    { caseId, tool },
  );
}
export type Reply = {
  steps?: AgentStep[];
  documents?: string[];
  historySaved?: boolean;
  state: 'complete' | 'length' | 'stopped' | 'waiting';
  interaction?: Interaction | null;
  suggestions?: string[];
  answer: string;
  conversationId: string | null;
};
export type Event =
  | { type: 'ready' }
  | { type: 'running'; text: string }
  | { type: 'retrying'; text: number }
  | { type: 'submitted'; text: string }
  | { type: 'step'; text: AgentStep }
  | { type: 'delta'; text: string };
export type GoalPhase = 'active' | 'paused' | 'complete';
export type SessionGoal = {
  text: string;
  revision: string;
  phase: GoalPhase;
  rounds?: { batch: string; used: number; limit: number; status: string; ticket?: string | null };
};
export type InboxMessage = {
  id: string;
  revision: string;
  request: string;
  text: string;
  mode: 'steer' | 'queue';
  held: boolean;
};
export type SessionControls = {
  goal?: SessionGoal | null;
  messages: InboxMessage[];
  advance?: InboxMessage | null;
};
export type ControlCommand =
  | { action: 'list' }
  | { action: 'add'; mode: InboxMessage['mode']; request: string; text: string }
  | { action: 'remove'; id: string; revision: string }
  | { action: 'edit'; id: string; revision: string; text: string }
  | { action: 'advance'; revision: string; limit: number }
  | { action: 'set_goal'; text: string; revision?: string }
  | { action: 'change'; revision: string; phase: GoalPhase };
export type Request = {
  goal?: string;
  queueRevision?: string;
  autoLocal?: boolean;
  localFiles?: FileRef[];
  skill?: SkillBase;
  researchProvider?: string;
  researchFirst?: boolean;
  annotateMaterial?: string;
  editMaterial?: string;
  caseAgent?: boolean;
  planOnly?: boolean;
  workspaceRead?: boolean;
  wechat?: WechatIntent;
  display?: { question: string; refs: string[] };
  provider: string;
  connection: string;
  requestId: string;
  collectRequestId?: string;
  decision?: Decision;
  caseId: string;
  conversationId: string | null;
  input: Input;
  history: History[];
};
export type FeedbackTopic =
  | 'accurate'
  | 'useful'
  | 'facts'
  | 'source'
  | 'scope'
  | 'clarity'
  | 'other';
export type TurnResponse = { helpful: boolean; topic: FeedbackTopic; detail: string };
export type TurnFeedback = {
  request: string;
  revision: string;
  updated: number;
  response: TurnResponse | null;
};
export type SessionInfo = {
  title?: string | null;
  revision?: string | null;
  pinned: boolean;
  archived: boolean;
  feedback: TurnFeedback[];
};
export type SessionAction =
  | { action: 'inspect' }
  | { action: 'rename'; title: string | null; revision?: string | null }
  | { action: 'pin' | 'archive'; enabled: boolean; revision?: string | null }
  | { action: 'feedback'; request: string; revision?: string; response: TurnResponse | null };
export type ImportRoute = { provider: string; connection: string };
type HistorySource = 'deepseek' | 'messages';
export type HistoryPreview = {
  ticket: string;
  file: string;
  digest: string;
  bytes: number;
  expanded: number;
  skipped: number;
  sessions: {
    kind: HistorySource;
    title: string;
    question: string;
    ending: string;
    turns: number;
    omitted: number;
    date: string | null;
  }[];
};
export type SessionSummary = {
  imported?: boolean;
  archived?: boolean;
  pinned?: boolean;
  revision?: string | null;
  customTitle?: boolean;
  id: string;
  caseId: string;
  provider: string;
  connection: string;
  title: string;
  updated: number;
};
export type SessionTurn = {
  imported?: { kind: HistorySource; at: string | null; digest: string };
  requestId?: string;
  steps?: AgentStep[];
  suggestions?: string[];
  documents?: string[];
  fileIds?: Record<string, string>;
  fileErrors?: Record<string, string>;
  verifiedOutputs?: boolean;
  transferTimes?: Record<string, TransferTimes>;
  question: string;
  answer: string;
  refs: string[];
  state?: 'complete' | 'length' | 'stopped' | 'interrupted';
  receipts?: Partial<
    Record<
      | 'task'
      | 'record'
      | 'event'
      | 'event_receipt'
      | 'record_receipt'
      | 'task_receipt'
      | 'library_receipt'
      | 'composition_receipt'
      | 'word_edit'
      | 'word_rejected'
      | 'word_selection'
      | 'word_author',
      string
    >
  >;
};
export type TransferTimes = {
  retrieveMs: number;
  validateMs: number | null;
  archiveMs: number | null;
};
export type TurnAddress = { session: string; turn: number };
export type CaseNote = TurnAddress & {
  title: string;
  question: string;
  answer: string;
  refs: string[];
  excerpts?: { name: string; version: string; quote: string }[];
  text: string | null;
  version: string | null;
  enabled: boolean;
};
export type NoteRequest =
  | { action: 'list' }
  | { action: 'search'; query: string }
  | { action: 'trace'; version: string }
  | ({ action: 'source' } & TurnAddress)
  | ({ action: 'save'; text: string; version: string | null } & TurnAddress)
  | { action: 'share'; version: string; enabled: boolean }
  | { action: 'forget'; version: string };
export type Measurement = {
  turn: number | null;
  kind: 'runtime' | 'tool' | 'model';
  label: string;
  status:
    | 'complete'
    | 'length'
    | 'waiting'
    | 'stopped'
    | 'failed'
    | 'blocked'
    | 'denied'
    | 'prepared'
    | 'review';
  elapsedMs: number;
  authorization:
    | 'once'
    | 'denied'
    | 'selected'
    | 'remembered'
    | 'local'
    | 'timed'
    | 'scope'
    | 'review'
    | null;
  retries: number | null;
  usage: ModelUsage | null;
};
export type ActivityReport = {
  enabled: boolean;
  digest: string;
  version: number;
  limit: number;
  entries: Measurement[];
};
export type ActivityCommand =
  | { action: 'inspect' }
  | { action: 'clear'; version: number }
  | { action: 'set'; version: number; enabled: boolean };
export const modelHistory = {
  previewImport: (caseId: string, route: ImportRoute) =>
    nativeInvoke<HistoryPreview | null>('preview_chat_import', { caseId, ...route }),
  cancelImport: (caseId: string, ticket: string) =>
    nativeInvoke<void>('cancel_chat_import', { caseId, ticket }),
  confirmImport: (caseId: string, route: ImportRoute, ticket: string, selected: number[]) =>
    nativeInvoke<{ added: number; duplicates: number }>('confirm_chat_import', {
      caseId,
      request: { ...route, ticket, selected },
    }),
  activity: (caseId: string, session: string, command: ActivityCommand) =>
    nativeInvoke<ActivityReport>('model_activity', { caseId, session, command }),
  exportActivity: (caseId: string, session: string, digest: string) =>
    nativeInvoke<boolean>('export_model_activity', { caseId, session, digest }),
  organize: (caseId: string, session: string, command: SessionAction) =>
    nativeInvoke<SessionInfo>('model_session_action', { caseId, session, command }),
  caseNotes: (caseId: string, service: Pick<Connection, 'id' | 'profile'>, request: NoteRequest) =>
    nativeInvoke<CaseNote[]>('case_chat_notes', {
      caseId,
      provider: service.id,
      connection: service.profile,
      request,
    }),
  rejectWord: (caseId: string, id: string, turn: number) =>
    nativeInvoke<void>('reject_chat_word_edit', { caseId, id, turn }),
  list: () => nativeInvoke<SessionSummary[]>('model_history_list'),
  open: (id: string) => nativeInvoke<SessionTurn[]>('model_history_open', { id }),
};
export type Capabilities = {
  researchExpert: string | null;
  installed: boolean;
  history: 'messages' | 'providerSession';
  streaming: boolean;
  backgroundTasks: boolean;
  textFiles: boolean;
  originals: boolean;
  originalExtensions: string[];
  collectReply: boolean;
};
export type SwitchModel = {
  session: string;
  caseId: string;
  provider: string;
  connection: string;
  targetProvider: string;
  targetConnection: string;
  model?: string;
  confirmTransfer: boolean;
};
export type ToolScope = {
  draft?: Omit<AgentRoute, 'caseId'> & { model: string; question: string; planOnly: boolean };
  caseId?: string;
  caseRead: boolean;
  register: boolean;
  wechat?: WechatIntent;
};
export type WorkSettings = {
  role: string | null;
  rule: string;
  steps: number | null;
  planned: number | null;
  retry: boolean | null;
  disabled: string[];
};
export type AgentReport = {
  model: string;
  version: string;
  workspace: WorkSettings;
  local: WorkSettings;
  roles: [string, string, string][];
  capabilities: Capabilities;
  tools: ToolInfo[];
  adjustable: string[];
  effective: {
    label: string;
    source: string;
    steps: number;
    planned: number;
    retry: boolean;
    disabled: string[];
  };
};
export type AgentRoute = {
  caseId: string;
  session: string | null;
  provider: string;
  connection: string;
};
export type ToolInfo = {
  blocked?: 'settings' | 'plan';
  publicSearch?: boolean;
  id: string;
  title: string;
  grant: string;
  proposal: boolean;
  question?: boolean;
  progress?: boolean;
  available: boolean;
  requestable?: boolean;
};
export type PassageAddress = TurnAddress & { caseId: string; step: number };
export type Passage = {
  file: FileRef;
  library?: boolean;
  textOnly: boolean;
  page?: number;
  line: number;
  offset: number;
  before: string;
  quote: string;
  after: string;
};
export type PictureList = { caseId: string; session: string; choice: string };
export const modelChat = {
  directoryPhoto: ({ caseId, ...address }: PictureList, row: number) =>
    nativeInvoke<ArrayBuffer>('model_directory_photo', { caseId, address: { ...address, row } }),
  maskCredentials: (text: string) =>
    nativeInvoke<string | null>('model_mask_credentials', { text }),
  control: (caseId: string, session: string, command: ControlCommand) =>
    nativeInvoke<SessionControls>('model_control', { caseId, session, command }),
  resultPage: ({ caseId, ...address }: PassageAddress, offset: number, digest: string) =>
    nativeInvoke<ResultSlice>('model_result_page', {
      caseId,
      address: { ...address, offset, digest },
    }),
  locate: ({ session, ...address }: PassageAddress) =>
    nativeInvoke<Passage>('model_locate_source', { id: session, ...address }),
  permissions: (request: ReadPermissions) =>
    nativeInvoke<ReadLease[]>('assistant_read_permissions', { request }),
  bundle: (caseId: string, action: BundleRequest) =>
    nativeInvoke<
      | BundlePreview
      | { kind: 'saved'; skill: SkillBase; count: number }
      | { kind: 'cancelled' | 'exported' }
    >('exchange_skill_bundle', { caseId, action }),
  pickSkillFile: (caseId: string) =>
    nativeInvoke<SkillPreview | null>('pick_skill_file', { caseId }),
  exportSkillFile: (caseId: string, base: SkillBase) =>
    nativeInvoke<boolean>('export_skill_file', { caseId, base }),
  resources: (caseId: string, request: ResourceRequest) =>
    nativeInvoke<ResourceResult>('assistant_resources', { caseId, request }),
  skillIndex: (caseId: string) => nativeInvoke<SkillChoice[]>('assistant_skill_index', { caseId }),
  skills: (caseId: string, request: SkillRequest) =>
    nativeInvoke<SkillEntry[]>('assistant_skills', { caseId, request }),
  compact: (caseId: string, session: string, command: CompactCommand) =>
    nativeInvoke<CompactPreview>('model_compact', { caseId, session, command }),
  switchModel: (edit: SwitchModel) => nativeInvoke<void>('model_switch', { edit }),
  settings: (
    scope: AgentRoute,
    command:
      | { action: 'inspect' }
      | ({ action: 'save' } & Pick<AgentReport, 'version' | 'workspace' | 'local'>),
  ) => nativeInvoke<AgentReport>('agent_settings', { ...scope, command }),
  tools: (scope: ToolScope) => nativeInvoke<ToolInfo[]>('model_tool_catalog', scope),
  contextBudget: (draft: ContextDraft, model?: string) =>
    nativeInvoke<ContextBudget>('model_context_budget', { draft, model }),
  recoverNext: (caseId: string, provider: string, connection: string, conversationId: string) =>
    nativeInvoke<PendingTurn | null>('model_recover_next', {
      caseId,
      provider,
      connection,
      conversationId,
    }),
  pending: (caseId: string, provider: string, connection: string, conversationId: string | null) =>
    nativeInvoke<PendingTurn | null>('model_pending_turn', {
      caseId,
      provider,
      connection,
      conversationId,
    }),
  prepareReference: (caseId: string, id: string, provider: string) =>
    nativeInvoke<ReferencePlan>('model_prepare_reference', { caseId, id, provider }),
  original: (caseId: string, id: string) =>
    nativeInvoke<FileRef>('model_original_file', { caseId, id }),
  catalog: () => nativeInvoke<[string, Capabilities][]>('model_catalog'),
  choices: (provider: string, connection: string) =>
    nativeInvoke<ModelChoice[]>('model_choices', { provider, connection }),
  status: (provider: string, session?: { caseId: string; connection: string; session: string }) =>
    nativeInvoke<Access>('model_status', { provider, ...session }),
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

export type ChatGptSettings = {
  account: string | null;
  connected: boolean;
  proxy: string | null;
  detectedProxy: string | null;
  catalogMetadataCurrent?: boolean;
  models: { slug: string; display_name: string }[];
  selected: string | null;
};
export const chatGptPlan = {
  settings: () => nativeInvoke<ChatGptSettings>('chatgpt_settings'),
  configure: (proxy: string | null, selected: string | null) =>
    nativeInvoke<void>('chatgpt_configure', { proxy, selected }),
  select: (connection: string, selected: string) =>
    nativeInvoke<void>('chatgpt_select_model', { connection, selected }),
  models: () => nativeInvoke<ChatGptSettings>('chatgpt_models'),
  usage: () => nativeInvoke<void>('chatgpt_usage'),
  otherAccount: () => nativeInvoke<void>('chatgpt_other_account'),
};
