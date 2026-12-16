import { nativeInvoke } from '../platform/ipc';
export type Change = {
  path: string;
  digest?: string | null;
  edit:
    | { kind: 'create' | 'replace'; text: string }
    | { kind: 'move'; destination: string }
    | { kind: 'delete' }
    | { kind: 'patch'; find: string; replace: string };
};
export type Review = { turn: number; step: number };
export type Command =
  | { kind: 'status' | 'close' | 'changes' }
  | { kind: 'choose'; writable: boolean; previous?: string }
  | { kind: 'list' | 'read'; path: string }
  | { kind: 'preview'; change: Change }
  | ({ kind: 'review' } & Review)
  | { kind: 'apply' | 'dismiss'; ticket: string }
  | { kind: 'inspect' | 'undo'; id: string };
export type Mount = { kind: 'ready'; mount: string; location: string; writable: boolean };
type File = { name: string; directory: boolean; bytes: number };
type Located = {
  path: string;
  destination: string | null;
  turn: number | null;
  reverses: string | null;
};
type Summary = Located & {
  id: string;
  kind: 'create' | 'replace' | 'delete' | 'move';
  created: number;
  state: 'pending' | 'applied' | 'failed';
};
export type Difference = Located & { before: string | null; after: string | null };
export type Page =
  | { kind: 'list'; listing: { entries: File[]; skipped: number; incomplete: boolean } }
  | { kind: 'file'; text: string; digest: string }
  | { kind: 'changes'; rows: Summary[] }
  | { kind: 'diff'; diff: Difference; ticket: string | null };
export const workspaceFiles = (
  caseId: string,
  session: string,
  revision: string | undefined,
  request: Command,
) =>
  nativeInvoke<
    Mount | Page | { kind: 'cancelled' } | { kind: 'closed' } | { kind: 'applied'; id: string }
  >('model_workspace', { caseId, session, revision: revision ?? null, request });
