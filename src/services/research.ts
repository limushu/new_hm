import { nativeInvoke } from '../platform/ipc';
import { modelChat, chatGptPlan, type FileRef } from './modelChat';
export const primaryModels = ['deepseek', 'chatgpt', 'openai', 'compatible'] as const;
export type ModelProvider = (typeof primaryModels)[number];
export type Provider = 'zhihe' | ModelProvider;
export type ModelProfile = {
  model: string;
  endpoint: string;
  connection: string;
  windowTokens?: number | null;
  reasoningEfforts?: string[];
};
export type Schema = { type?: string; title?: string; description?: string; enum?: unknown[] };
export type Tool = {
  name: string;
  description: string;
  inputSchema: { type?: string; properties?: Record<string, Schema>; required?: string[] };
};
export type Catalog = { connection: string; tools: Tool[] };
export type Turn = { question: string; answer: string };
export type FilePreview = FileRef & { sample: string | null };

type ModelSettings = {
  provider: ModelProvider;
  token: string;
  model: string;
  endpoint?: string;
  expectedConnection?: string;
};

export const research = {
  configure: (endpoint: string, token: string) =>
    nativeInvoke<void>('research_configure', { endpoint, token }),
  disconnect: (provider: Provider) =>
    provider === 'zhihe'
      ? nativeInvoke<void>('research_disconnect', {})
      : nativeInvoke<void>('research_model_remove', { provider }),
  models: (provider: ModelProvider, token: string) =>
    nativeInvoke<string[]>('research_models', { provider, token }),
  saveModel: (settings: ModelSettings) => nativeInvoke<void>('research_model_save', settings),
  thread: (caseId: string) => nativeInvoke<string | null>('research_thread', { caseId }),
  pin: (caseId: string, url: string | null) => nativeInvoke<void>('research_pin', { caseId, url }),
  open: (caseId: string) => nativeInvoke<void>('research_open', { caseId }),
  draftFiles: (caseId: string, ids: string[]) =>
    nativeInvoke<FilePreview[]>('research_draft_files', { caseId, ids }),
  tools: () => nativeInvoke<Catalog>('research_tools'),
  ask: (connection: string, tool: Tool, extra: string, text: string, history: Turn[]) =>
    nativeInvoke<string>('research_call', {
      connection,
      name: tool.name,
      arguments: argsFor(tool, extra, text, history),
    }),
};
export const status = () =>
  nativeInvoke<{ installed: boolean; configured: boolean }>('research_status');
export const modelProfile = (provider: ModelProvider) =>
  provider === 'chatgpt'
    ? modelChat.status(provider).then((s) =>
        s.status === 'ready' && s.connection && s.model
          ? {
              connection: s.connection,
              model: s.model,
              endpoint: '',
              windowTokens: s.windowTokens,
              reasoningEfforts: s.reasoningEfforts,
            }
          : null,
      )
    : nativeInvoke<ModelProfile | null>('research_model_profile', { provider });
export async function selectDefaultModel(
  provider: ModelProvider,
  profile: ModelProfile,
  model: string,
) {
  if (provider === 'chatgpt') await chatGptPlan.select(profile.connection, model);
  else
    await research.saveModel({
      provider,
      token: '',
      endpoint: profile.endpoint,
      model,
      expectedConnection: profile.connection,
    });
}
export function promptKey(t: Tool) {
  const props = t.inputSchema.properties ?? {};
  const strings = Object.keys(props).filter((k) => props[k].type === 'string' && !props[k].enum);
  return (
    [
      'prompt',
      'question',
      'query',
      'instruction',
      'instructions',
      'message',
      'task',
      'task_description',
      'description',
      'content',
      'input',
      'text',
    ].find((k) => strings.includes(k)) ??
    (strings.length === 1 && !/(?:id|url|token|cursor)$/i.test(strings[0]) ? strings[0] : undefined)
  );
}
export function primaryTool(tools: Tool[]) {
  return (
    tools.find(
      (t) =>
        promptKey(t) &&
        /dispatch|delegate|ask|research|submit|run_task|create_task|send|派发|研究/i.test(t.name),
    ) ??
    tools.find((t) => promptKey(t)) ??
    tools[0]
  );
}
export function researchQuestion(question: string, excerpt: string) {
  return [question.trim(), excerpt.trim() ? '律师选定的材料摘录\n' + excerpt.trim() : '']
    .filter(Boolean)
    .join('\n\n');
}
export function argsFor(t: Tool, extra: string, prompt: string, history: Turn[]) {
  const a: unknown = JSON.parse(extra.trim() || '{}');
  if (!a || typeof a !== 'object' || Array.isArray(a))
    throw new Error('补充参数须为一个 JSON 对象');
  const args: Record<string, unknown> = { ...a };
  const key = promptKey(t);
  if (key) {
    if (!prompt.trim()) throw new Error('请填写研究问题');
    args[key] = [
      '请为经办律师研究以下问题。区分事实、争点、依据与待核实事项，给出可核验出处，无法核验时直接说明。',
      ...history.flatMap((v) => ['上轮提问\n' + v.question, '上轮回复\n' + v.answer]),
      prompt,
    ].join('\n\n');
  }
  for (const k of t.inputSchema.required ?? [])
    if (args[k] === undefined || args[k] === '') throw new Error('请补充工具参数 ' + k);
  return args;
}
