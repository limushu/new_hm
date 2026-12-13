import { useState } from 'react';
import Dialog from '../../components/Dialog';
import type { Material, SaveAction } from '../../domain/types';

export type MaterialEditAction = 'rename' | 'trash';
export default function MaterialActionDialog({
  item,
  action,
  save,
  onClose,
  onSaved,
}: {
  item: Material;
  action: MaterialEditAction;
  save: SaveAction;
  onClose: () => void;
  onSaved?: (name?: string) => void;
}) {
  const [name, setName] = useState(item.name);
  const deleting = action === 'trash';
  return (
    <Dialog
      title={deleting ? '移入回收站' : '重命名材料'}
      onClose={onClose}
      danger={deleting}
      submitLabel={deleting ? '移入回收站' : '保存'}
      submitDisabled={!deleting && !name.trim()}
      onSubmit={async () => {
        if (deleting) await save('trash_item', { kind: 'material', id: item.id });
        else await save('rename_material', { id: item.id, name: name.trim() });
        onSaved?.(deleting ? undefined : name.trim());
      }}
    >
      {deleting ? (
        <p className="feature-description">
          “{item.name}”将移入回收站，可以恢复。
          {item.kind === 'folder' && '文件夹内的材料也会一起移入。'}
        </p>
      ) : (
        <label>
          名称
          <input
            autoFocus
            required
            maxLength={180}
            aria-label="材料名称"
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
      )}
    </Dialog>
  );
}
