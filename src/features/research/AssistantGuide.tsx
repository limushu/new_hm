import { useState } from 'react';
import versions from '../../../docs/design/case-agent-version-map.md?raw';
import Dialog from '../../components/Dialog';
import AssistantAnswer from './AssistantAnswer';
import guide from '../../../docs/case-assistant-guide.md?raw';

export default function AssistantGuide({ close }: { close: () => void }) {
  const [page, setPage] = useState<'guide' | 'versions'>('guide');
  const body = page === 'guide' ? guide : versions;
  return (
    <Dialog title="功能地图与使用指南" onClose={close} className="privacy-dialog">
      <div className="guide-page-switch" role="group" aria-label="指南内容">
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
      <article key={page} className="privacy-policy" tabIndex={0}>
        <AssistantAnswer text={body.slice(body.indexOf('\n') + 1)} />
      </article>
    </Dialog>
  );
}
