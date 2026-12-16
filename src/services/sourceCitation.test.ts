import { it, expect } from 'vitest';
import { verifyPassage, citePassage } from './sourceCitation';
import type { Passage } from './modelChat';

const source = {
  id: 'private-id',
  name: '收货记录.pdf',
  offset: 80,
  page: 5,
  quote: '买方未签收。',
  version: 'a'.repeat(64),
};
const passage: Passage = {
  file: {
    id: source.id,
    digest: source.version,
    name: source.name,
    mime: 'application/pdf',
    size: 950,
  },
  textOnly: false,
  page: 5,
  line: 4,
  offset: source.offset,
  quote: source.quote,
  before: '不应复制的上文',
  after: '不应复制的下文',
};

it('引文只取已核验版本的选中片段和可公开定位信息', () => {
  expect(citePassage(verifyPassage(source, passage))).toBe(
    '买方未签收。\n《收货记录.pdf》 · PDF 第 5 页 · 文字层第 4 行 · 原件 SHA-256 前 12 位 aaaaaaaaaaaa',
  );
  for (const changed of [
    { id: 'another' },
    { page: 2 },
    { name: '同一案件.pdf' },
    { offset: 79 },
    { quote: '买方签收。' },
    { version: 'b'.repeat(64) },
    { origin: 'external' },
  ])
    expect(() => verifyPassage({ ...source, ...changed }, passage)).toThrow();
  expect(() =>
    verifyPassage(
      { ...source, page: undefined, version: 'b'.repeat(64) },
      { ...passage, page: undefined },
    ),
  ).toThrow();
});

it('旧引文只能标注正文校验，不能推断 PDF 页码或升级为原件匹配', () => {
  const old = { ...source, page: undefined, name: '说明.md', version: 'c'.repeat(12) };
  const prior = {
    ...passage,
    file: { ...passage.file, name: old.name },
    page: undefined,
    textOnly: true,
  };
  expect(citePassage(verifyPassage(old, prior))).toBe(
    '买方未签收。\n《说明.md》 · 正文第 4 行 · 第 81 字 · 旧记录 · 仅正文摘要匹配',
  );
  expect(() => verifyPassage(old, { ...prior, textOnly: false })).toThrow();
  expect(() => verifyPassage({ ...old, page: 5 }, { ...prior, page: 5 })).toThrow();
});

it('资料库引文必须匹配实际留存版本，不能伪装成案卷原件或携带内部定位信息', () => {
  const library = { ...source, origin: 'resource.read' };
  const copy = { ...passage, library: true };
  expect(citePassage(verifyPassage(library, copy))).toBe(
    '买方未签收。\n《收货记录.pdf》 · PDF 第 5 页 · 文字层第 4 行 · 资料库留存副本 SHA-256 前 12 位 aaaaaaaaaaaa',
  );
  expect(() => verifyPassage(source, copy)).toThrow();
  expect(() => verifyPassage(library, passage)).toThrow();
  expect(() =>
    verifyPassage(library, { ...copy, file: { ...copy.file, digest: '0'.repeat(64) } }),
  ).toThrow();
  expect(() => verifyPassage({ ...library, origin: 'source.directory' }, copy)).toThrow();
});
