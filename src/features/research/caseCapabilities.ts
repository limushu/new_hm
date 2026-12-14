import directory from '../../../docs/assistant-capabilities.json';
import { asksForHelp } from './chatToolIntent';

function normalize(text: string) {
  return text.trim().toLowerCase().replaceAll('智和', '智合');
}

export function findCapabilities(query: string) {
  const key = normalize(query);
  return directory.filter(([, ...entry]) => normalize(entry.join(' ')).includes(key));
}

// Suggest local help only for explicit product questions. Never infer a grant here.
const terms = directory
  .flatMap(([, name, path]) =>
    [name, path]
      .join('、')
      .split(/[、与 /→]+/)
      .filter(
        (term) => term.length >= 2 && !['设置', '案件', '助手', '主导航', '侧栏'].includes(term),
      )
      .map((term) => ({ term: normalize(term), name, path })),
  )
  .sort((a, b) => b.term.length - a.term.length);

export function productHint(text: string) {
  if (text.length > 120 || !asksForHelp(text)) return;
  const question = normalize(text);
  return terms.find(({ term }) => question.includes(term));
}
