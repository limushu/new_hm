import { useState, useEffect } from 'react';
import versions from '../../../docs/design/case-agent-version-map.md?raw';
import Dialog from '../../components/Dialog';
import AssistantAnswer from './AssistantAnswer';
import guide from '../../../docs/case-assistant-guide.md?raw';
import { findCapabilities } from './caseCapabilities';

import { modelChat, type ToolInfo, type ToolScope } from '../../services/modelChat';
import { errorMessage } from '../../services/errors';

function ToolDirectory({ scope }: { scope?: ToolScope }) {
  const [tools, setTools] = useState<ToolInfo[]>();
  const [error, setError] = useState('');
  const { caseId, caseRead = false, register = false, wechat } = scope ?? {};
  useEffect(() => {
    let live = true;
    setError('');
    setTools(undefined);
    void modelChat.tools({ caseId, caseRead, register, wechat }).then(
      (entries) => {
        if (live) setTools(entries);
      },
      (reason) => {
        if (live) setError(errorMessage(reason));
      },
    );
    return () => {
      live = false;
    };
  }, [caseId, caseRead, register, wechat]);
  if (error) return <p role="alert">{error}</p>;
  if (!tools) return <p role="status">正在读取工具…</p>;
  return (
    <article className="privacy-policy capability-directory" tabIndex={0}>
      <h3>内置工具 · {tools.length} 项</h3>
      <p>
        {scope
          ? '按当前会话预览工具。需授权时会先显示读取范围和数据去向。'
          : '在对话中打开此页，可以查看当前草稿允许申请的工具。'}
      </p>
      {tools.map((tool) => (
        <section key={tool.id}>
          <h3>{tool.title}</h3>
          <code>{tool.id}</code>
          <span>
            {tool.grant} ·{' '}
            {tool.progress
              ? '仅记录会话进度'
              : tool.question
                ? '询问用户'
                : tool.proposal
                  ? '仅拟稿'
                  : '只读'}
            {scope &&
              (tool.available
                ? tool.question
                  ? ' · 需本人作答'
                  : ' · 当前已允许'
                : tool.requestable
                  ? ' · 使用前询问'
                  : ' · 本轮未开放')}
          </span>
        </section>
      ))}
      <p>
        输入框点「按需询问」可查阅和撤销临时授权，或仅为下一次提问开放本案或在办台账。明确要求发给本人微信时可拟稿。
      </p>
      <p>
        交互对话中的微信发送、Word
        原件批注和修订需另行确认。智合研究通过专家委托执行。功能索引还包含需你亲自操作的功能。
      </p>
    </article>
  );
}

export default function AssistantGuide({
  scope,
  close,
  initialQuery = '',
}: {
  scope?: ToolScope;
  close: () => void;
  initialQuery?: string;
}) {
  const [page, setPage] = useState<'guide' | 'versions' | 'directory' | 'tools'>(
    initialQuery ? 'directory' : 'guide',
  );
  const [query, setQuery] = useState(initialQuery);
  const matches = findCapabilities(query);
  const body = page === 'guide' ? guide : versions;
  return (
    <Dialog title="功能地图与使用指南" onClose={close} className="privacy-dialog">
      <div className="guide-page-switch" role="group" aria-label="指南内容">
        <button
          type="button"
          aria-pressed={page === 'directory'}
          onClick={() => setPage('directory')}
        >
          功能索引
        </button>
        <button type="button" aria-pressed={page === 'tools'} onClick={() => setPage('tools')}>
          内置工具
        </button>
        <button type="button" aria-pressed={page === 'guide'} onClick={() => setPage('guide')}>
          使用指南
        </button>
        <button
          type="button"
          aria-pressed={page === 'versions'}
          onClick={() => setPage('versions')}
        >
          版本与计划
        </button>
      </div>
      {page === 'tools' ? (
        <ToolDirectory scope={scope} />
      ) : page === 'directory' ? (
        <>
          <input
            type="search"
            aria-label="搜索案笺功能"
            placeholder="搜索功能或操作入口"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <article className="privacy-policy capability-directory" tabIndex={0}>
            {matches.map(([id, name, path, note]) => (
              <section key={id}>
                <h3>{name}</h3>
                <span>{path}</span>
                <p>{note}</p>
              </section>
            ))}
            {!matches.length && <p role="status">没有匹配的功能，请换个关键词试试。</p>}
          </article>
        </>
      ) : (
        <article key={page} className="privacy-policy" tabIndex={0}>
          <AssistantAnswer text={body.slice(body.indexOf('\n') + 1)} />
        </article>
      )}
    </Dialog>
  );
}
