import { expect, it, vi } from 'vitest';

async function fixture() {
  vi.resetModules();
  const { previewCommand: run } = await import('./preview');
  const target = { caseId: 'demo', proceedingId: null, parentId: null };
  const file = (name: string, caseId = target.caseId) =>
    run('create_text_document', { target: { ...target, caseId }, name, body: '模拟材料' });
  const first = await file('甲.txt');
  const second = await file('乙.txt');
  const change = (ids: string[], tag: string, remove = false) =>
    run('change_material_tags', { caseId: target.caseId, ids, tag, remove });
  const metadata = async () => (await run('load_workspace', {})).resourceMetadata;
  return { run, target, file, first, second, change, metadata };
}

it('批量增删一个材料标签，保留顺序、大小写、重要程度和自定义属性', async () => {
  const { run, first, second, change, metadata } = await fixture();
  const ref = { caseId: 'demo', resource: { kind: 'material', id: first } };
  const original = { ...ref, tags: ['签收', 'PDF'], importance: 'important' as const };
  await run('save_resource_metadata', { input: original });
  const property = { id: 'note', name: '页码', kind: 'number' as const, value: 12, options: [] };
  await run('save_object_property', { input: { ...ref, property } });
  await change([second], '待核对', true);
  expect(await metadata()).toEqual([{ ...original, properties: [property] }]);
  await expect(change([first, second, second], '  pdf  ')).resolves.toBeNull();
  const tag = '📄'.repeat(40);
  await change([first, second], tag);
  expect(await metadata()).toMatchObject([
    { ...original, properties: [property], tags: ['签收', 'PDF', tag] },
    { resource: { id: second }, importance: 'normal', tags: ['pdf', tag] },
  ]);
  await change([first, second], 'Pdf', true);
  expect(await metadata()).toMatchObject([
    { ...original, properties: [property], tags: ['签收', tag] },
    { resource: { id: second }, tags: [tag] },
  ]);
});

it('重复标签在满额时仍可添加，新增超限则整批不变', async () => {
  const { run, first, second, change, metadata } = await fixture();
  await change([first], '已核验');
  const tags = Array.from({ length: 20 }, (_, i) => 'Tag' + i);
  await run('save_resource_metadata', {
    input: {
      caseId: 'demo',
      resource: { kind: 'material', id: second },
      importance: 'normal',
      tags,
    },
  });
  const before = await metadata();
  await change([second], 'tag19');
  await expect(change([first, second], '新标签')).rejects.toThrow();
  expect(await metadata()).toEqual(before);
});

it('批量标签拒绝无效输入、跨案文件、已删除文件和文件夹', async () => {
  const { run, target, file, first, second, change, metadata } = await fixture();
  const folder = await run('create_material_folder', { target, name: '目录' });
  await run('trash_item', { kind: 'material', id: second });
  await run('create_case', {
    input: { id: 'other', title: '另一模拟案件', caseType: 'civil', statusId: 'in_progress' },
  });
  const other = await file('丙.txt', 'other');
  for (const ids of [[], Array(501).fill(first), [first, folder], [first, other], [first, second]])
    await expect(change(ids, '需打印')).rejects.toThrow();
  for (const tag of [' ', '📄'.repeat(41), '甲\u007f乙', '甲\n乙'])
    await expect(change([first], tag)).rejects.toThrow();
  expect(await metadata()).toEqual([]);
});
