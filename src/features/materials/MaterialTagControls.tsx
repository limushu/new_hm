import { useId, useState } from 'react';
import Button from '../../components/Button';
import Dialog from '../../components/Dialog';
import Select from '../../components/Select';
import type { Material, SaveAction } from '../../domain/types';
import { errorMessage } from '../../services/errors';
import { tagChoices } from './materialTags';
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
  activeTag,
  save,
  changed,
}: {
  files: Material[];
  caseId: string;
  choices: string[];
  tags: Map<string, string[]>;
  activeTag: string;
  save: SaveAction;
  changed: (message: string) => void;
}) {
  const [action, setAction] = useState<'添加标签' | '移除标签'>();
  const [value, setValue] = useState('');
  const list = useId();
  const existing = tagChoices(files, tags);
  const remove = action === '移除标签';
  const tag = value.trim();
  const tooMany = files.length > 500;
  const invalid = !remove && (Array.from(tag).length > 40 || /[,，\p{Cc}]/u.test(tag));
  const blocked = tooMany || !tag || invalid || (remove && !existing.includes(tag));
  return (
    <>
      <Button
        variant="ghost"
        disabled={tooMany}
        onClick={() => {
          setValue('');
          setAction('添加标签');
        }}
      >
        添加标签
      </Button>
      {!!existing.length && (
        <Button
          variant="ghost"
          disabled={tooMany}
          onClick={() => {
            setValue(
              existing.find((t) => t.toLowerCase() === activeTag.toLowerCase()) ??
                (existing.length === 1 ? existing[0] : ''),
            );
            setAction('移除标签');
          }}
        >
          移除标签
        </Button>
      )}
      {tooMany && <span className="field-hint">一次最多为 500 份材料修改标签</span>}
      {action && (
        <Dialog
          title={action}
          submitLabel={action}
          onClose={() => setAction(undefined)}
          submitDisabled={blocked}
          onSubmit={async () => {
            if (blocked) return false;
            try {
              await save('change_material_tags', {
                caseId,
                ids: files.map((f) => f.id),
                tag,
                remove,
              });
              changed(`已为 ${files.length} 份材料${action}“${tag}”`);
            } catch (e) {
              throw errorMessage(e);
            }
          }}
        >
          <p className="field-hint">已选 {files.length} 份材料，保留其他标签和重要标记。</p>
          <label>
            材料标签
            {remove ? (
              <Select
                aria-label="材料标签"
                className="material-tag-filter"
                value={value}
                onValueChange={setValue}
              >
                <option value="" disabled>
                  请选择要移除的标签
                </option>
                {existing.map((item) => (
                  <option key={item} value={item}>
                    {item}
                  </option>
                ))}
              </Select>
            ) : (
              <input
                aria-label="材料标签"
                required
                value={value}
                list={list}
                placeholder="输入或选择一个标签"
                onChange={(event) => setValue(event.target.value)}
              />
            )}
          </label>
          {!remove && (
            <datalist id={list}>
              {choices.map((item) => (
                <option key={item} value={item} />
              ))}
            </datalist>
          )}
          {invalid && (
            <p role="alert" className="error-message">
              每次输入一个标签，限 40 字，不能含逗号或控制字符。
            </p>
          )}
        </Dialog>
      )}
    </>
  );
}
