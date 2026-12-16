import { nativeInvoke } from '../platform/ipc';
export type Place = 'answer' | 'composer';
export type Mode = 'disabled' | 'manual' | 'assistant';
export type ComponentKey = { id: string; revision: string };
type Info = {
  id: string;
  name: string;
  description: string;
  version: number;
  places: Place[];
  layout: 'text' | 'lines';
  digest: string;
  bytes: number;
};
export type ComponentEntry = { key: ComponentKey; mode: Mode; info: Info };
export type ComponentPreview = {
  ticket: string;
  file: string;
  info: Info;
  previous: ComponentEntry | null;
};
export type ResultView = { key: ComponentKey; text: string; receipt: string };
export type Example = 'amounts' | 'lines';
export type ComponentAction =
  | { type: 'list' }
  | { type: 'stage'; example?: Example }
  | { type: 'discard' | 'install'; ticket: string }
  | { type: 'change'; key: ComponentKey; mode: Mode }
  | { type: 'remove'; key: ComponentKey }
  | { type: 'run'; key: ComponentKey; place: Place; input: string; receipt?: string };
export type Panel = {
  rows: ComponentEntry[];
  preview?: ComponentPreview | null;
  output?: ResultView | null;
};
export const callPanel = (caseId: string, action: ComponentAction) =>
  nativeInvoke<Panel>('model_panels', { caseId, action });
export function slots(rows: ComponentEntry[]) {
  const result: Record<Place, ComponentEntry[]> = { composer: [], answer: [] };
  for (const row of rows) {
    if (row.mode === 'disabled') continue;
    for (const place of row.info.places) result[place].push(row);
  }
  return result;
}
