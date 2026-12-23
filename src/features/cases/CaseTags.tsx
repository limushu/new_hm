import TagEditor from '../../components/TagEditor';

export default function CaseTags({
  value,
  catalog,
  onChange,
  disabled,
}: {
  value: string[];
  catalog: string[];
  onChange: (tags: string[]) => void;
  disabled?: boolean;
}) {
  return (
    <TagEditor
      label="案件标签"
      listLabel="已有案件标签"
      value={value}
      catalog={catalog}
      disabled={disabled}
      normalize={(tag) => tag.toLowerCase()}
      validate={(tag) =>
        tag.length > 30 || /[\s#]/.test(tag) || value.length >= 12
          ? '标签限 1–30 字、不含空格，每案最多 12 个'
          : undefined
      }
      onEdit={(tag, remove) =>
        onChange(remove ? value.filter((t) => t !== tag) : [...value, tag].sort())
      }
    />
  );
}
