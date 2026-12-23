import { expect, it } from 'vitest';
import { emptyWorkspace, type Material, type Workspace } from '../../domain/types';
import { materialView, appendMaterialTags, materialTagError } from './materialTags';

it('材料标签兼容粘贴、去重和已有大小写，超限不丢失原有标签', () => {
  expect(appendMaterialTags(['PDF'], '#pdf， #庭审 用,复印件，庭审 用').tags).toEqual([
    'PDF',
    '庭审 用',
    '复印件',
  ]);
  const tags = Array.from({ length: 19 }, (_, index) => String(index));
  expect(appendMaterialTags(tags, '甲，乙')).toEqual({ tags, error: '每份材料最多设置 20 个标签' });
  expect(materialTagError('📎'.repeat(40))).toBeUndefined();
  expect(materialTagError('甲，乙')).toBeTruthy();
});

const options = {
  caseId: 'case',
  scope: 'all',
  stageId: null,
  folder: null,
  recordId: null,
  tag: '签收',
  query: '',
};
function file(id: string, overrides: Partial<Material> = {}): Material {
  return {
    id,
    caseId: 'case',
    name: id + '.pdf',
    kind: 'file',
    parentId: null,
    proceedingId: null,
    recordId: null,
    size: 20,
    notes: '',
    createdAt: '2026-12-16',
    deletedAt: null,
    trashGroup: null,
    ...overrides,
  };
}
function sample(): Workspace {
  const materials = [
    file('证据', { kind: 'folder', name: '证据', proceedingId: 'one' }),
    file('签收单', { parentId: '证据', proceedingId: 'one' }),
    file('回单', { recordId: 'record' }),
    file('订单', { proceedingId: 'two' }),
    file('删除', { deletedAt: '2026-12-16' }),
    file('他案', { caseId: 'other' }),
  ];
  return {
    ...emptyWorkspace,
    materials,
    resourceMetadata: materials.map((m) => ({
      caseId: m.caseId,
      resource: { kind: 'material', id: m.id },
      importance: 'normal',
      tags: ['签收', m.id === '签收单' ? 'PDF' : 'pdf', m.id],
    })),
    workLinks: [
      {
        id: 'link',
        caseId: 'case',
        proceedingId: 'one',
        stageId: 'accept',
        kind: 'material',
        resourceId: '回单',
        label: '',
      },
      {
        id: 'unrelated',
        caseId: 'other',
        proceedingId: 'one',
        stageId: 'accept',
        kind: 'material',
        resourceId: '订单',
        label: '',
      },
    ],
  };
}

it('父标签匹配完整路径段，子标签继承当前筛选范围，不写回父标签', () => {
  const data = sample();
  data.resourceMetadata[1].tags = ['提交/法庭/证据'];
  data.resourceMetadata[2].tags = ['提交/法庭后'];
  expect(materialView(data, { ...options, tag: '提交/法庭' }).files.map((f) => f.id)).toEqual([
    '签收单',
  ]);
  expect(materialView(data, { ...options, tag: '提交' }).files.map((f) => f.id)).toEqual([
    '签收单',
    '回单',
  ]);
  expect(data.resourceMetadata[1].tags).toEqual(['提交/法庭/证据']);
});
it('跨目录标签与文件名取交集，列表和标签选项均排除目录、回收站和他案', () => {
  const data = sample();
  const { choices, files } = materialView(data, options);
  expect(files.map((m) => m.id)).toEqual(['签收单', '回单', '订单']);
  expect(choices.sort()).toEqual(['PDF', '签收', '签收单', '回单', '订单'].sort());
  expect(
    materialView(data, { ...options, tag: 'Pdf', query: ' 签收单.PDF ' }).files.map((m) => m.id),
  ).toEqual(['签收单']);
  expect(materialView(data, { ...options, tag: '已取消' }).files).toEqual([]);
  expect(
    materialView(data, { ...options, tag: '', folder: '证据' }).files.map((m) => m.id),
  ).toEqual(['签收单']);
});

it('全案、案件共用、程序、阶段与工作记录都保留原范围，跨程序关联可按阶段筛出', () => {
  const data = sample();
  const results = (extra: Partial<Parameters<typeof materialView>[1]>) =>
    materialView(data, { ...options, ...extra }).files.map((m) => m.id);
  expect(results({ scope: 'one' })).toEqual(['签收单', '回单']);
  expect(results({ scope: 'two' })).toEqual(['订单']);
  expect(results({ scope: 'shared' })).toEqual(['回单']);
  expect(results({ scope: 'one', stageId: 'accept' })).toEqual(['回单']);
  expect(results({ scope: 'two', stageId: 'accept' })).toEqual([]);
  expect(results({ recordId: 'record' })).toEqual(['回单']);
  expect(results({ scope: 'one', folder: '证据' })).toEqual(['签收单', '回单']);
});
