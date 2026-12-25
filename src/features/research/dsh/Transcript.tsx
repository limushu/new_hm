import flow from '@deepseek-ai/dsh-client-ui-chat/src/client/chat/ChatView.module.css';
import { zh as skillWords } from '@deepseek-ai/dsh-client-ui-skill/src/client/locales.ts';
import { messageText } from './conversation';
import { ToolRow } from '../../../../desktop/dsh/ui/ToolRow';
import { useClipboardCopy } from '../../../../desktop/dsh/ui/use-clipboard-copy';
import {
  classifyTool,
  toolRowModel,
} from '@deepseek-ai/dsh-client-ui-tool/src/client/tool/models/tool-call-model.ts';
import { terminalExitLabel } from '@deepseek-ai/dsh-client-ui-tool/src/client/tool/models/terminal-card-model.ts';
import type { ChatView } from './conversation';
import {
  Check,
  Copy,
  BookOpenCheck,
  FileText,
  Terminal,
  Search,
  Globe2,
  FilePenLine,
  BookOpen,
  Wrench,
} from 'lucide-react';
import { toolTitleKey } from '@deepseek-ai/dsh-client-ui-tool/src/client/tool/models/tool-call-model.ts';
import { zh } from '@deepseek-ai/dsh-client-ui-conversation/src/client/locales.ts';
import {
  TodoPanel as NativeTodoPanel,
  type TodoPanelProps,
} from '../../../../desktop/dsh/ui/TodoPanel';
import type { Entry } from '../../../services/dsh';
import { QuestionReplyBubble } from '../../../../desktop/dsh/ui/QuestionReplyView';
import { questionText } from '../../../../desktop/dsh/ui/Question';
import { UserMessageBubble } from '../../../../desktop/dsh/ui/UserMessageBubble';
import reply from '@deepseek-ai/dsh-client-ui-chat/src/client/chat/AssistantMarkdown.module.css';
import { MarkdownText } from '../../../../desktop/dsh/ui/primitives';
import { OutputCard, outputPath, outputMarkdown, type OutputContext } from './Outputs';
export const labels: Record<string, string> = {
  skill: skillWords['row.title'],
  case_context: '查阅案件摘要',
  case_material: '查阅本案材料',
  create_case: '新建案件',
  archive_material: '归入案件材料',
  load_workspace_dependencies: '加载工作区依赖',
  present: '交付文件',
  template_library: '查询模板库',
  read_template: '读取底本',
  draft_document: '按模板起草新文件',
  select_templates: '查找并选择模板',
  save_skill: '保存技能',
  features: '核对案笺功能',
  workspace: '查询工作区',
  im_send: '通过 IM 机器人发消息',
  office_render: '渲染文档',
  document_render: '渲染文档',
  document_convert: '转换文档',
};

const dictionary: Record<string, string> = zh;
export function toolName(name: string) {
  const key = toolTitleKey(name);
  return labels[name] ?? (key === 'tool.title.generic' ? name : dictionary[key]) ?? name;
}

function CopyAnswer({ text }: { text: string }) {
  const { copied, onCopy } = useClipboardCopy(text);
  return (
    <button type="button" title="复制回答" aria-label="复制回答" onClick={onCopy}>
      {copied ? <Check size={16} /> : <Copy size={16} />}
    </button>
  );
}

const translateTodo: TodoPanelProps['t'] = (key, values) =>
  (dictionary[key] ?? key).replace(/\{(\w+)\}/g, (_, k) => String(values?.[k] ?? ''));

export function TodoPanel({ items }: { items: NonNullable<Entry['items']> }) {
  const todos = items.flatMap(({ content, status }) =>
    status === 'completed' || status === 'in_progress' || status === 'pending'
      ? [{ content, status } as const]
      : [],
  );
  return <NativeTodoPanel todos={todos} t={translateTodo} />;
}

export function Transcript({
  rows,
  view,
  open,
  openFiling,
  running,
  ctx,
}: {
  rows: Entry[];
  view: ChatView;
  open?: (id: string) => void;
  openFiling?: (caseId: string) => void;
  running: boolean;
  ctx: OutputContext;
}) {
  const results = new Map(rows.filter((e) => e.kind === 'result').map((e) => [e.call, e]));
  const receipts = rows.filter((e) => e.kind === 'receipt' && e.file && e.material).reverse();
  // Retain the SDK's delivery once, even if the final reply also links to it.
  const delivered = new Map<number, string[]>();
  let turnPaths: string[] = [];
  let lastUser = -1;
  rows.forEach((row, index) => {
    if (row.kind === 'user' && !row.answer) {
      turnPaths = [];
      lastUser = index;
    }
    if (row.kind === 'artifacts') turnPaths.push(...(row.paths ?? []));
    if (row.kind === 'assistant') delivered.set(index, turnPaths);
  });
  const output = (path: string, label?: React.ReactNode, compact = false) => (
    <OutputCard
      key={JSON.stringify([ctx.caseId, ctx.route.connection, ctx.session, path])}
      ctx={ctx}
      path={path}
      open={open}
      receipts={receipts}
      compact={compact}
      label={label}
    />
  );
  return (
    <>
      {rows.map((e, i) => {
        if (e.kind === 'boundary' || e.kind === 'title' || e.kind === 'result' || e.kind === 'plan')
          return null;
        if (e.kind === 'tasks')
          return e.todos?.length ? <TodoPanel key={i} items={e.todos} /> : null;
        if (e.kind === 'artifacts') {
          const paths = (e.paths ?? [])
            .map((p) => outputPath(p, false))
            .filter((p): p is string => !!p);
          return paths.length ? (
            <div key={i} className="dsh-outputs">
              {[...new Set(paths)].map((path) => output(path))}
            </div>
          ) : null;
        }
        if (e.kind === 'tool') {
          const result = results.get(e.call);
          const block = view.tools.get(e);
          const name = e.name?.replace(/^mcp__anjian__/, '') ?? '';
          const model = block ? toolRowModel(name, block) : undefined;
          const variant = model?.variant ?? classifyTool(name);
          const Icon =
            name === 'skill'
              ? BookOpen
              : variant === 'bash'
                ? Terminal
                : variant === 'read'
                  ? FileText
                  : variant === 'write' || variant === 'edit'
                    ? FilePenLine
                    : name === 'web_search' || name === 'web_fetch'
                      ? Globe2
                      : variant === 'search'
                        ? Search
                        : Wrench;
          const code =
            result?.code ??
            Number(/^(?:退出码|exit code)\s*[:：]?\s*(-?\d+)$/i.exec(result?.text ?? '')?.[1]);
          const terminal = Number.isInteger(code)
            ? ({ card: { exitCode: code } } as Parameters<typeof terminalExitLabel>[0])
            : undefined;
          const exitLabel = terminalExitLabel(terminal, translateTodo);
          const state =
            !result && (!running || i <= lastUser)
              ? 'stopped'
              : exitLabel
                ? 'error'
                : (model?.state ?? (result?.failed ? 'error' : result ? 'ok' : 'running'));
          const output = model?.output ?? result?.text ?? null;
          const summary = e.text || (code === 0 ? '' : !result?.failed ? output : null) || '';
          return (
            <ToolRow
              key={e.call ?? i}
              state={state}
              variant={variant}
              icon={<Icon size={14} />}
              toolName={name}
              title={toolName(name)}
              summaryText={summary}
              exitLabel={exitLabel}
              outputText={exitLabel || code === 0 ? null : output}
            />
          );
        }
        if (
          e.kind === 'receipt' &&
          e.material &&
          !e.failed &&
          (!e.caseId || e.caseId === ctx.caseId)
        ) {
          const archived = ctx.materials.get(e.material);
          return (
            <div key={i} className="dsh-receipt">
              <FileText size={18} />
              <span>
                {archived
                  ? '已归入「' + ctx.caseTitle + '」材料 · ' + archived
                  : '归档回执 · ' +
                    (e.archivedName || e.file?.name || e.text) +
                    ' · 当前材料列表中未找到'}
                {e.historyWarning && '（会话记录未保存）'}
              </span>
              {archived && open && <button onClick={() => open(e.material!)}>查看归档件</button>}
            </div>
          );
        }
        if (e.kind === 'receipt')
          return (
            <div key={i} className="dsh-receipt">
              {e.material ? <FileText size={18} /> : <BookOpenCheck size={18} />}
              <span>
                {e.text}
                {e.historyWarning && '（会话记录未保存）'}
              </span>
              {e.filing && e.caseId && openFiling && (
                <button type="button" disabled={running} onClick={() => openFiling(e.caseId!)}>
                  查看案件材料
                </button>
              )}
            </div>
          );
        if (e.kind === 'error')
          return (
            <p key={i} role="alert">
              {e.text}
            </p>
          );
        if (e.kind === 'user' && e.answer && e.reply)
          return <QuestionReplyBubble key={i} data={e.reply} t={questionText} />;
        const body = messageText(view, e);
        if (e.kind === 'user')
          return (
            <UserMessageBubble
              key={i}
              className={`dsh-user ${flow.flowItem}`}
              data-chat-flow-kind="user"
            >
              {body.replace(/^\/dsh-doc(?=\s|$)/, '/助手使用说明')}
              {e.attachments?.map((attachment) => (
                <span key={attachment.key} className="dsh-mention-chip">
                  <FileText size={14} />
                  {attachment.name}
                </span>
              ))}
            </UserMessageBubble>
          );
        return (
          <div
            key={i}
            data-chat-group-part="response"
            className={`dsh-answer ${reply.root} ${flow.flowItem}`}
          >
            <div className={reply.body}>
              <MarkdownText
                text={ctx.route.kind ? body : outputMarkdown(body)}
                fileLink={
                  ctx.route.kind
                    ? undefined
                    : {
                        path: outputPath,
                        render: (path, label) =>
                          output(
                            path,
                            label,
                            delivered.get(i)?.some((raw) => {
                              const target = outputPath(raw, false)?.toLowerCase();
                              return (
                                target === path.toLowerCase() ||
                                target?.endsWith('/' + path.toLowerCase())
                              );
                            }),
                          ),
                      }
                }
              />
            </div>
            <div className={reply.actions}>
              <CopyAnswer text={body} />
            </div>
          </div>
        );
      })}
    </>
  );
}
