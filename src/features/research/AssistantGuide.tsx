import Dialog from '../../components/Dialog';
import AssistantAnswer from './AssistantAnswer';
import guide from '../../../docs/case-assistant-guide.md?raw';

export default function AssistantGuide({ close }: { close: () => void }) {
  return (
    <Dialog title="功能地图与使用指南" onClose={close} className="privacy-dialog">
      <article className="privacy-policy" tabIndex={0}>
        <AssistantAnswer text={guide.slice(guide.indexOf('\n') + 1)} />
      </article>
    </Dialog>
  );
}
