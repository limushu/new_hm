import { useState } from 'react';
import versions from '../../../docs/design/case-agent-version-map.md?raw';
import Dialog from '../../components/Dialog';
import AssistantAnswer from './AssistantAnswer';
import guide from '../../../docs/case-assistant-guide.md?raw';
import { findCapabilities } from './caseCapabilities';

import type { ToolScope } from '../../services/modelChat';
import ToolDirectory from './ToolDirectory';

export default function AssistantGuide({
  scope,
  close,
  initialQuery = '',
  initialTools = false,
  settings,
  permissions,
}: {
  scope?: ToolScope;
  close: () => void;
  initialQuery?: string;
  initialTools?: boolean;
  settings?: () => void;
  permissions?: () => void;
}) {
  const [page, setPage] = useState<'guide' | 'versions' | 'directory' | 'tools'>(
    initialTools ? 'tools' : initialQuery ? 'directory' : 'guide',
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
        <ToolDirectory scope={scope} settings={settings} permissions={permissions} />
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
