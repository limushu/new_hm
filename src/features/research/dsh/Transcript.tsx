import {
  Check,
  Copy,
  BookOpenCheck,
  FileText,
  Circle,
  LoaderCircle,
  ListChecks,
  ChevronDown,
  ChevronUp,
  Terminal,
  Search,
  Globe2,
  FilePenLine,
  BookOpen,
  Wrench,
} from 'lucide-react';
import { useId, useState } from 'react';
import css from './TodoPanel.module.css';
import type { Entry } from '../../../services/dsh';
import { MarkdownText } from '../../../../desktop/dsh/ui/primitives';
import { OutputCard, outputPath, outputMarkdown, type OutputContext } from './Outputs';
export const labels: Record<string, string> = {
  case_context: '查阅案件摘要',
  case_material: '查阅本案材料',
  archive_material: '归入本案材料',
  load_workspace_dependencies: '加载工作区依赖',
  present: '交付文件',
  template_library: '查询模板库',
  read_template: '读取底本',
  draft_document: '按模板起草新文件',
  select_templates: '查找并选择模板',
  save_skill: '保存技能',
  features: '核对案笺功能',
  skill: '加载技能',
  web_fetch: '读取网页',
  read: '读取文件',
  write: '写入文件',
  edit: '编辑文件',
  ls: '列出目录',
  grep: '搜索内容',
  glob: '搜索文件',
  workspace: '查询工作区',
  job_output: '读取任务输出',
  job_stop: '停止后台任务',
  office_render: '渲染文档',
  document_render: '渲染文档',
  document_convert: '转换文档',
  subagent: '启动子任务',
  wait_agent: '等待子任务',
  web_search: '搜索网页',
  powershell: '运行命令',
  pwsh: '执行命令',
  bash: '执行命令',
};

const exitCode = /^(?:退出码|exit code)\s*[:：]?\s*-?\d+$/i;

function failureHint(detail: string) {
  if (!detail) return '工具没有返回具体原因。';
  if (exitCode.test(detail)) return '这条命令没有成功执行。仅凭退出码无法判断具体原因。';
  if (/超时|timed? out|timeout/i.test(detail)) return '工具未在限定时间内完成操作。';
  if (/permission denied|access denied|eacces/i.test(detail)) return '这一步需要的访问权限不足。';
  if (/sheet applies only to spreadsheets/i.test(detail))
    return '助手为当前文档指定了工作表。这个选项仅适用于电子表格。';
  if (/sheet applies only to CSV conversion/i.test(detail)) return '指定工作表只适用于转换为 CSV。';
  if (/enoent|no such file|file not found/i.test(detail)) return '工具找不到指定的文件或目录。';
  return '工具执行这一步时遇到了错误。';
}

function ToolFailure({ detail }: { detail: string }) {
  const [expanded, setExpanded] = useState(false);
  const id = useId();
  return (
    <>
      <button
        type="button"
        className="dsh-failure-toggle"
        aria-expanded={expanded}
        aria-controls={expanded ? id : undefined}
        onClick={() => setExpanded((value) => !value)}
      >
        未成功{expanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
      </button>
      {expanded && (
        <div id={id} className="dsh-failure-detail">
          {failureHint(detail)}
          {detail && <div>{detail}</div>}
        </div>
      )}
    </>
  );
}

// Projection of the SDK todo stream. Layout follows ui-conversation/TodoPanel (MIT).
export function TodoPanel({
  items,
  running,
  waiting,
  defaultCollapsed = false,
}: {
  items: NonNullable<Entry['items']>;
  running: boolean;
  waiting: boolean;
  defaultCollapsed?: boolean;
}) {
  const [collapsed, setCollapsed] = useState(defaultCollapsed);
  const done = items.filter((i) => i.status === 'completed').length;
  const active = items.filter((i) => i.status === 'in_progress').length;
  const pending = items.length - done - active;
  if (!items.length) return null;
  const activeLabel = waiting ? '等待' : running ? '进行中' : '未完成';
  const summary = [
    done && done + ' 已完成',
    (running || waiting) && active && active + ' ' + activeLabel,
    (running || waiting) && pending && pending + ' 待处理',
    !running && !waiting && pending + active && pending + active + ' 未完成',
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <section className={css.root + ' dsh-task-dock'} aria-label="任务">
      <div className={css.body}>
        <button
          type="button"
          className={css.header}
          aria-expanded={!collapsed}
          onClick={() => setCollapsed((v) => !v)}
        >
          <span className={css.lead}>
            <ListChecks size={16} />
          </span>
          <span className={css.title}>任务</span>
          <span className={css.progress}>{summary}</span>
          <span className={css.chevron}>
            {collapsed ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
          </span>
        </button>
        {!collapsed && (
          <ul className={css.list}>
            {items.map((x, i) => (
              <li
                key={i}
                className={css.item}
                data-status={
                  x.status === 'in_progress' && (!running || waiting) ? 'pending' : x.status
                }
              >
                <span
                  className={css.glyph}
                  aria-label={
                    x.status === 'completed'
                      ? '已完成'
                      : x.status === 'in_progress'
                        ? activeLabel
                        : running || waiting
                          ? '待处理'
                          : '未完成'
                  }
                >
                  {x.status === 'completed' ? (
                    <Circle fill="currentColor" size={8} />
                  ) : x.status === 'in_progress' && running && !waiting ? (
                    <LoaderCircle className="dsh-loading" size={13} />
                  ) : (
                    <Circle size={9} />
                  )}
                </span>
                <span className={css.content} title={x.content}>
                  {x.content}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
export function Transcript({
  rows,
  open,
  running,
  ctx,
}: {
  rows: Entry[];
  open?: (id: string) => void;
  running: boolean;
  ctx: OutputContext;
}) {
  const [copied, setCopied] = useState<number>();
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
        if (e.kind === 'title' || e.kind === 'result' || e.kind === 'plan') return null;
        if (e.kind === 'tasks')
          return e.todos?.length ? (
            <TodoPanel key={i} items={e.todos} running={false} waiting={false} defaultCollapsed />
          ) : null;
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
          const active = !result && running && i > lastUser;
          const name = e.name?.replace(/^mcp__anjian__/, '') ?? '';
          const label = labels[name] ?? name;
          const Icon =
            name === 'skill'
              ? BookOpen
              : /pwsh|shell|command|exec/.test(name)
                ? Terminal
                : /read/.test(name)
                  ? FileText
                  : /write|edit/.test(name)
                    ? FilePenLine
                    : /web/.test(name)
                      ? Globe2
                      : /grep|glob|search/.test(name)
                        ? Search
                        : Wrench;
          const detail = result?.text?.trim() ?? '';
          const status = !result
            ? active
              ? '执行中'
              : '已中断'
            : result.failed
              ? ''
              : !detail || exitCode.test(detail)
                ? '已完成'
                : detail;
          const content = e.text?.trim();
          return (
            <div className="dsh-tool" key={i}>
              {active ? <LoaderCircle className="dsh-loading" size={16} /> : <Icon size={16} />}
              <span>
                {label}
                {status && status !== label && ' · ' + status}
              </span>
              {result?.failed && <ToolFailure key={e.call} detail={detail} />}
              {content && content !== label && content !== detail && content !== status && (
                <span className="dsh-tool-summary" title={content}>
                  · {content}
                </span>
              )}
            </div>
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
              <span>{e.text}</span>
            </div>
          );
        if (e.kind === 'error')
          return (
            <p key={i} role="alert">
              {e.text}
            </p>
          );
        if (e.kind === 'user')
          return (
            <div key={i} className="dsh-user">
              {e.text?.replace(/^\/dsh-doc(?=\s|$)/, '/助手使用说明')}
              {e.attachments?.map((attachment) => (
                <span key={attachment.key} className="dsh-mention-chip">
                  <FileText size={14} />
                  {attachment.name}
                </span>
              ))}
            </div>
          );
        return (
          <div key={i} className="dsh-answer">
            <MarkdownText
              text={ctx.route.kind ? (e.text ?? '') : outputMarkdown(e.text ?? '')}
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
            <button
              title="复制回答"
              aria-label="复制回答"
              onClick={() =>
                void navigator.clipboard.writeText(e.text ?? '').then(() => setCopied(i))
              }
            >
              {copied === i ? <Check size={16} /> : <Copy size={16} />}
            </button>
          </div>
        );
      })}
    </>
  );
}
