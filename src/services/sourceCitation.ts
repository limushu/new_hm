import type { AgentStep, Passage } from './modelChat';

// The local application verifies the bytes, ownership, position and text.
// Bind its reply to the receipt that was actually displayed on screen.
export function verifyPassage(source: AgentStep['source'], passage: Passage): Passage {
  if (
    !source ||
    (source.origin
      ? source.origin !== 'resource.read' || !passage.library || passage.textOnly
      : !!passage.library) ||
    !source.quote ||
    !source.version ||
    passage.file.id !== source.id ||
    passage.file.name !== source.name ||
    passage.quote !== source.quote ||
    passage.page !== source.page ||
    passage.offset !== source.offset ||
    (passage.textOnly
      ? source.page !== undefined || !/^[a-f0-9]{12}$/.test(source.version)
      : !/^[a-f0-9]{64}$/.test(source.version) || passage.file.digest !== source.version)
  )
    throw Error('办理记录已变化，请重新打开这段对话。');
  return passage;
}

export function passageLocation(passage: Passage) {
  return passage.page
    ? `PDF 第 ${passage.page} 页 · 文字层第 ${passage.line} 行`
    : `正文第 ${passage.line} 行 · 第 ${passage.offset + 1} 字`;
}

export function citePassage(passage: Passage) {
  const version = passage.textOnly
    ? '旧记录 · 仅正文摘要匹配'
    : (passage.library ? '资料库留存副本' : '原件') +
      ' SHA-256 前 12 位 ' +
      passage.file.digest.slice(0, 12);
  return `${passage.quote}\n《${passage.file.name}》 · ${passageLocation(passage)} · ${version}`;
}
