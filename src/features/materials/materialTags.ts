import type { Material, Workspace } from '../../domain/types';
import { matchesScope } from '../../domain/workspace';

export function materialTags(data: Workspace, caseId: string) {
  return new Map(
    data.resourceMetadata
      .filter((m) => m.caseId === caseId && m.resource.kind === 'material')
      .map((m) => [m.resource.id, m.tags]),
  );
}

export function materialTagError(tag: string) {
  if (Array.from(tag).length > 40 || /[,，\p{Cc}]/u.test(tag))
    return '每次输入一个标签，限 40 字，不能含逗号或控制字符。';
}

// Keep supporting pasted lists and the last uncommitted input in the metadata form.
export function appendMaterialTags(tags: string[], draft: string) {
  const next = [...tags];
  const keys = new Set(tags.map((tag) => tag.toLowerCase()));
  for (const part of draft.split(/[,，]/)) {
    const tag = part.trim().replace(/^#+/, '').trim();
    if (!tag || keys.has(tag.toLowerCase())) continue;
    const error = materialTagError(tag);
    if (error) return { tags, error };
    if (next.length >= 20) return { tags, error: '每份材料最多设置 20 个标签' };
    next.push(tag);
    keys.add(tag.toLowerCase());
  }
  return { tags: next, error: undefined };
}

export function tagChoices(files: Material[], tags: Map<string, string[]>) {
  const names = new Map<string, string>();
  for (const file of files) {
    if (file.kind !== 'file') continue;
    for (const tag of tags.get(file.id) ?? []) {
      const key = tag.toLowerCase();
      if (!names.has(key)) names.set(key, tag);
    }
  }
  return [...names.values()].sort((a, b) => a.localeCompare(b, 'zh-CN'));
}

export function matchesMaterial(
  item: Material,
  tags: Map<string, string[]>,
  tag: string,
  query: string,
) {
  const key = tag.toLowerCase();
  return (
    item.name.toLowerCase().includes(query.trim().toLowerCase()) &&
    (!tag ||
      (item.kind === 'file' &&
        tags
          .get(item.id)
          ?.some((t) => t.toLowerCase() === key || t.toLowerCase().startsWith(key + '/'))))
  );
}

interface MaterialFilter {
  caseId: string;
  scope: string;
  stageId: string | null;
  recordId: string | null;
  folder: string | null;
  query: string;
  tag: string;
}

export function materialView(data: Workspace, filter: MaterialFilter) {
  const { caseId, scope, stageId, recordId, folder, query, tag } = filter;
  const materials = data.materials.filter((m) => m.caseId === caseId && !m.deletedAt);
  const tags = materialTags(data, caseId);
  const proceedingId = scope === 'all' ? null : scope;
  const linked = new Set(
    data.workLinks
      .filter(
        (link) =>
          link.caseId === caseId &&
          link.kind === 'material' &&
          matchesScope(link, { proceedingId, stageId }),
      )
      .map((link) => link.resourceId),
  );
  const scoped = materials.filter((item) => {
    if (recordId) return item.recordId === recordId;
    if (stageId) return linked.has(item.id);
    return scope === 'all' || (item.proceedingId ?? 'shared') === scope || linked.has(item.id);
  });
  // A label or filename searches all folders, within the same matter and work scope.
  const rows = scoped.filter((item) => {
    if (tag || query.trim() || stageId) return matchesMaterial(item, tags, tag, query);
    return (
      item.parentId === folder ||
      (!folder &&
        scope !== 'all' &&
        scope !== 'shared' &&
        item.proceedingId !== scope &&
        linked.has(item.id))
    );
  });
  return {
    materials,
    tags,
    choices: tagChoices(scoped, tags),
    rows,
    files: rows.filter((m) => m.kind === 'file'),
  };
}
