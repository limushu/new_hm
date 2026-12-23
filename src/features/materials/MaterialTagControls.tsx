import TagEditor from '../../components/TagEditor';
import Select from '../../components/Select';
import type { Material, SaveAction } from '../../domain/types';
import { materialTagError, tagChoices } from './materialTags';
import './material-tags.css';

export function MaterialTagFilter({
  choices,
  value,
  onChange,
}: {
  choices: string[];
  value: string;
  onChange: (tag: string) => void;
}) {
  if (!value && !choices.length) return null;
  // Keep an emptied filter selected until the user clears it.
  const current = choices.find((name) => name.toLowerCase() === value.toLowerCase()) ?? value;
  return (
    <Select
      aria-label="材料标签筛选"
      className="material-tag-filter"
      value={current}
      onValueChange={onChange}
    >
      <option value="">全部标签</option>
      {current && !choices.includes(current) && <option value={current}>{current}</option>}
      {choices.map((tag) => (
        <option key={tag} value={tag}>
          {tag}
        </option>
      ))}
    </Select>
  );
}

export function MaterialTagActions({
  files,
  caseId,
  choices,
  tags,
  single,
  save,
  changed,
}: {
  files: Material[];
  caseId: string;
  choices: string[];
  tags: Map<string, string[]>;
  single?: boolean;
  save: SaveAction;
  changed: (message: string) => void;
}) {
  if (files.length > 500) return <span className="field-hint">一次最多为 500 份材料修改标签</span>;
  const existing = single ? (tags.get(files[0].id) ?? []) : tagChoices(files, tags);
  const partial = new Map<string, string>();
  if (files.length > 1) {
    const counts = new Map<string, number>();
    for (const file of files) {
      for (const tag of tags.get(file.id) ?? []) {
        const key = tag.toLowerCase();
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
    }
    for (const tag of existing) {
      const count = counts.get(tag.toLowerCase());
      if (count !== files.length) partial.set(tag, `${count}/${files.length}`);
    }
  }
  const label = single ? files[0].name + '的材料标签' : '材料标签';
  return (
    <div
      className={
        single
          ? 'material-file-tags' + (existing.length ? ' material-labels' : '')
          : 'material-batch-tags'
      }
      role="group"
      aria-label={single ? files[0].name + '的标签操作' : '批量标签操作'}
    >
      <TagEditor
        label={label}
        listLabel="已有材料标签"
        value={existing}
        catalog={choices}
        partial={partial}
        validate={materialTagError}
        onEdit={async (tag, remove) => {
          await save('change_material_tags', {
            caseId,
            ids: files.map((file) => file.id),
            tag,
            remove,
          });
          changed(`已为 ${files.length} 份材料${remove ? '移除' : '添加'}标签“${tag}”`);
        }}
      />
    </div>
  );
}
