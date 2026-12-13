import { ExternalLink, FolderOpen, AppWindow } from 'lucide-react';
import { useSubsystems } from '../../platform/SubsystemProvider';
import { supports } from '../../platform/subsystems';
import { command } from '../../services/repository';
import { errorMessage } from '../../services/errors';

export default function FileActions({
  id,
  onSelect,
  onError,
}: {
  id: string;
  onSelect: () => void;
  onError: (text: string) => void;
}) {
  const { manifest } = useSubsystems();
  const options = [
    { cap: 'external-open', action: 'open', label: '用默认应用打开', Icon: ExternalLink },
    { cap: 'choose-application', action: 'chooseApplication', label: '打开方式…', Icon: AppWindow },
    { cap: 'reveal-file', action: 'reveal', label: '打开所在目录', Icon: FolderOpen },
  ] as const;
  return (
    <>
      {options
        .filter((o) => supports(manifest, o.cap))
        .map(({ action, label, Icon }) => (
          <button
            type="button"
            role="menuitem"
            key={action}
            onClick={() => {
              onSelect();
              void command('open_material', { id, action }).catch((e) => onError(errorMessage(e)));
            }}
          >
            <Icon size={15} />
            {label}
          </button>
        ))}
    </>
  );
}
