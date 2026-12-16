import { nativeInvoke } from '../platform/ipc';

export type Manifest = {
  id: string;
  name: string;
  description: string;
  version: number;
  endpoint: string;
};
export type Base = { id: string; version: string };
export type Tool = {
  name: string;
  description: string | null;
  inputSchema: Record<string, unknown>;
};
export type Catalog = {
  server: string;
  version: string;
  protocol: string;
  resources: { name: string; uri: string; mimeType: string | null }[];
  tools: Tool[];
};
export type Binding = { base: Base; permit: string };
export type Grant = { resource: number[]; tool: number[] };
export type Operation =
  | { kind: 'read'; uri: string }
  | { kind: 'call'; name: string; arguments: Record<string, unknown> };
export type Proposed = { binding: Binding; op: Operation; token: string };
export type Review = { request: Proposed; digest: string; endpoint: string; title: string };
export type Candidate = {
  manifest: Manifest;
  digest: string;
  previous: Base | null;
  oldVersion: number | null;
  oldEndpoint: string | null;
  available: boolean;
};
export type Extension = {
  base: Base;
  manifest: Manifest;
  enabled: boolean;
  catalog: Catalog | null;
  grant: Grant | null;
  permit: string | null;
  grants: number;
};
export type Panel = {
  supported: boolean;
  installed: Extension[];
  candidates: Candidate[];
  review: Review | null;
  result: string | null;
  recent: {
    name: string;
    service: string;
    at: number;
    state: 'unknown' | 'complete' | 'blocked' | 'error';
  }[];
};
export type Action =
  | { type: 'list' }
  | { type: 'discover'; bundle: string }
  | ({ type: 'install' } & Pick<Candidate, 'manifest' | 'digest' | 'previous'>)
  | { type: 'connect' | 'disable' | 'remove'; base: Base }
  | { type: 'permit'; base: Base; grant: Grant; previous: string | null }
  | { type: 'revoke'; binding: Binding }
  | { type: 'preview'; binding: Binding; op: Operation }
  | { type: 'review'; request: Proposed }
  | { type: 'execute'; review: Review };
export function connectors(caseId: string, action: Action) {
  return nativeInvoke<Panel>('model_connectors', { caseId, action });
}
export async function readManifest(file: File) {
  if (!file.name.toLowerCase().endsWith('.json') || file.size > 128 * 1024)
    throw Error('请选择不超过 128 KiB 的 JSON 清单。');
  return new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
}
