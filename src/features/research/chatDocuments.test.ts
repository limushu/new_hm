import { expect, it, vi } from 'vitest';
import { archiveChatDocument, type ArchiveDocument } from './chatDocuments';
import { savedTranscript } from './dsh/providerTranscript';

const request = { caseId: 'case-a', id: 'session-a', turn: 2, name: '核对.docx' };

it('取回中重复点击、重开会话以及文件已归档后都不重复取回', async () => {
  let finish!: (id: string) => void;
  const archive = vi.fn<ArchiveDocument>(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const pending = archiveChatDocument(archive, request);
  await archiveChatDocument(archive, { ...request });
  await archiveChatDocument(archive, request, true);
  expect(archive).toHaveBeenCalledTimes(1);
  finish('filed');
  await pending;
  await archiveChatDocument(archive, request);
  expect(archive).toHaveBeenCalledTimes(1);
});

it('失败后仅手动取回，案件、会话、轮次和文件名都参与文件识别', async () => {
  const original = { ...request, id: 'session-b' };
  const archive = vi
    .fn<ArchiveDocument>()
    .mockRejectedValueOnce(new Error('断开'))
    .mockResolvedValue('material');
  await archiveChatDocument(archive, original);
  await archiveChatDocument(archive, original, true);
  expect(archive).toHaveBeenCalledTimes(1);
  await archiveChatDocument(archive, original);
  const others = [
    { caseId: 'case-b' },
    { id: 'session-c' },
    { turn: 3 },
    { name: '补充.docx' },
  ].map((change) => ({ ...original, ...change }));
  for (const other of others) await archiveChatDocument(archive, other);
  expect(archive.mock.calls.map(([args]) => args)).toEqual([original, original, ...others]);
});

it('重建历史按已保存的轮次取文件，中断、停止和未写入的轮次不占用序号', () => {
  const row = { question: '整理', answer: '答复', refs: [], documents: ['文件.docx'] };
  const rows = savedTranscript('session-d', [
    { ...row, fileIds: { '文件.docx': 'material-a' } },
    { ...row, saved: false },
    { ...row, state: 'interrupted' },
    { ...row, state: 'stopped' },
    { ...row, verifiedOutputs: true, fileErrors: { '文件.docx': 'model_document_missing' } },
    row,
  ]).filter((entry) => entry.kind === 'receipt');
  expect(rows).toHaveLength(3);
  expect(rows[0]).toMatchObject({ material: 'material-a', archivedName: '文件.docx' });
  expect(rows[0].providerFile).toBeUndefined();
  expect(rows[1].providerFile).toEqual({
    session: 'session-d',
    ordinal: 1,
    name: '文件.docx',
    verified: true,
    error: 'model_document_missing',
  });
  expect(rows[2].providerFile).toMatchObject({ session: 'session-d', ordinal: 2, verified: false });
});
