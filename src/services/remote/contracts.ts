import type { Decision, Entry, GoalSnapshot, Usage } from '../dsh';

export type Room = { id: string; title: string };
export type Header = {
  id: string;
  caseId: string;
  title: string;
  time: number;
  running: boolean;
  waiting: boolean;
  provider: string;
  model: string;
};
export type Index = {
  cases: Room[];
  topics: Header[];
  models: { id: string; name: string; model: string }[];
  partial: boolean;
};
export type Target = { caseId: string; session: string };
export type Thread = {
  header: Header;
  entries: Entry[];
  offset: number;
  cursor: string;
  pending: Decision[];
  goal?: GoalSnapshot;
  usage?: Usage;
  phase?: string;
  queued: string[];
};
export type DocumentData = {
  name: string;
  size: number;
  sha256: string;
  content: string;
  legacyText?: string;
};
export type Upload = { name: string; data: string };
export type Operations = {
  index: [{}, Index];
  read: [Target & { cursor?: string; before?: number }, Thread];
  send: [Target & { text: string; provider: string; model: string; file?: Upload }, Target];
  decide: [Target & { id: string; value: unknown }, void];
  stop: [Target, void];
  choices: [{ caseId: string; provider: string }, string[]];
  preview: [Target & { item: string }, DocumentData];
  archive: [
    Target & { item: string; sha256: string; caseTitle: string },
    { name: string; material: string },
  ];
};
export type Command = keyof Operations;
export type Request = { [K in Command]: { op: K; args: Operations[K][0] } }[Command];
export type RPC = <K extends Command>(op: K, args: Operations[K][0]) => Promise<Operations[K][1]>;
export type Host = {
  run: (request: Request, id: string) => Promise<unknown>;
  subscribe: (changed: () => void) => () => void;
  close: () => void;
};
