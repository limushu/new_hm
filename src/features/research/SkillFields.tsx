import type { SkillDraft } from '../../services/modelChat';

export function parseDependencies(value: string) {
  return [...new Set(value.split(/[,，\s]+/).filter(Boolean))];
}

export function SkillFields({
  draft,
  dependencies,
  change,
}: {
  draft: SkillDraft;
  dependencies: string;
  change: (draft: SkillDraft, dependencies: string) => void;
}) {
  function field(
    key: Exclude<keyof SkillDraft, 'dependencies' | 'manualOnly'>,
    label: string,
    placeholder: string,
    max: number,
    rows?: number,
  ) {
    const props = {
      value: draft[key],
      placeholder,
      maxLength: max,
      required: ['name', 'instructions', 'description'].includes(key),
      onChange: (event: React.ChangeEvent<HTMLTextAreaElement | HTMLInputElement>) => {
        change({ ...draft, [key]: event.target.value }, dependencies);
      },
    };
    return (
      <label>
        {label}
        {rows ? <textarea {...props} rows={rows} /> : <input {...props} />}
      </label>
    );
  }

  return (
    <>
      {field('name', '名称', '例如，核对两份材料', 48)}
      {field('description', '适用场景', '什么情况下应当使用这个技能？', 160)}
      {field('inputs', '所需信息', '每次使用时重新询问的参数', 512)}
      {field('instructions', '操作步骤', '写明核对顺序、缺少信息时如何处理以及注意事项', 4000, 6)}
      {field('outcome', '交付标准', '例如，逐项列出差异、出处和未核实事项', 512)}
      <label>
        依赖工具（选填）
        <input
          placeholder="例如 case.materials, case.read"
          value={dependencies}
          onChange={(e) => {
            change(draft, e.target.value);
          }}
        />
      </label>
    </>
  );
}
