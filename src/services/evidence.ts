import { nativeInvoke } from '../platform/ipc';
import type { AgentStep, EvidenceComparison, PassageAddress } from './modelChat';

export type Address = Omit<PassageAddress, 'caseId'>;
export type Key = { id: string; version: string };
export type Review = 'pending' | 'disputed' | 'checked';
export type Annotation = {
  issue: string;
  date: string | null;
  relation: EvidenceComparison['lines'][number]['relation'];
  reason: string;
  gap: string;
  review: Review;
};
export type Change = {
  target: { at: Address; key: Key | null; seal: string };
  form: Annotation;
};
export type Entry = Change & {
  source: NonNullable<AgentStep['source']>;
  proof: 'unchecked' | 'original' | 'library' | 'historical' | 'changed';
  updated: number;
};
export type Search = { query: string; review: Review | null; timeline: boolean; offset: number };
export type Action =
  | { type: 'list'; search: Search }
  | { type: 'prepare'; at: Address }
  | { type: 'save'; items: Change[] }
  | { type: 'remove'; key: Key }
  | { type: 'check' | 'excerpt'; keys: Key[] };
export type Panel = { rows: Entry[]; more: boolean; excerpt: string | null };
export const evidence = (caseId: string, action: Action) =>
  nativeInvoke<Panel>('model_evidence', { caseId, action });
export const confirmed = (item: Entry) => item.proof === 'original' || item.proof === 'library';
export function changes(entries: Entry[], picked: Set<string>): Change[] {
  return entries
    .filter((e) => picked.has(e.target.seal))
    .map(({ target, form }) => ({
      target,
      form: { ...form, issue: form.issue.trim(), gap: form.gap.trim(), reason: form.reason.trim() },
    }));
}
