import { Check, Copy, BookOpenCheck, FileText, Circle, CircleDot, AlertCircle } from 'lucide-react';
import { useState } from 'react';
import type { Entry } from '../../../services/dsh';
import { MarkdownText } from '../../../../desktop/dsh/ui/primitives';
const labels: Record<string, string> = {
  case_context: '查阅案件摘要',
  case_material: '查阅本案材料',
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
  pwsh: '执行命令',
};
export function Transcript({
  rows,
  open,
  running,
}: {
  rows: Entry[];
  open?: (id: string) => void;
  running: boolean;
}) {
  const [copied, setCopied] = useState<number>();
  const results = new Map(rows.filter((e) => e.kind === 'result').map((e) => [e.call, e]));
  const plan = rows.filter((e) => e.kind === 'plan').at(-1);
  return (
    <>
      {rows.map((e, i) => {
        if (e.kind === 'title' || e.kind === 'result') return null;
        if (e.kind === 'tool') {
          const result = results.get(e.call);
          const name = e.name?.replace(/^mcp__anjian__/, '') ?? '';
          const label = labels[name] ?? name;
          return (
            <div className="dsh-tool" key={i}>
              {result?.failed ? (
                <AlertCircle size={15} />
              ) : result ? (
                <Check size={15} />
              ) : (
                <CircleDot size={15} />
              )}
              <span>
                {label}
                {!result && (running ? '…' : ' · 已中断')}
                {result?.failed && <small>{result.text || '操作未完成'}</small>}
              </span>
            </div>
          );
        }
        if (e.kind === 'receipt')
          return (
            <div key={i} className="dsh-receipt">
              {e.material ? <FileText size={18} /> : <BookOpenCheck size={18} />}
              <span>{e.text}</span>
              {e.material && open && <button onClick={() => open(e.material!)}>查看文件</button>}
            </div>
          );
        if (e.kind === 'plan') {
          if (e !== plan || !Array.isArray(e.items) || !e.items.length) return null;
          return (
            <details key={i} className="dsh-plan" open={running}>
              <summary>
                计划 · {e.items.filter((x) => x.status === 'completed').length} / {e.items.length}
              </summary>
              {e.items.map((x, index) => (
                <div key={index}>
                  {x.status === 'completed' ? (
                    <Check size={16} />
                  ) : x.status === 'in_progress' ? (
                    <CircleDot size={16} />
                  ) : (
                    <Circle size={16} />
                  )}{' '}
                  {x.content}
                </div>
              ))}
            </details>
          );
        }
        if (e.kind === 'error')
          return (
            <p key={i} role="alert">
              {e.text}
            </p>
          );
        if (e.kind === 'user')
          return (
            <div key={i} className="dsh-user">
              {e.text}
            </div>
          );
        return (
          <div key={i} className="dsh-answer">
            <MarkdownText text={e.text ?? ''} />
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
