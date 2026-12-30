import { base64url } from 'jose';
import { nativeInvoke } from '../../platform/ipc';
import { harness, type Entry, type Route } from '../dsh';
import { outputPath } from '../outputPath';
import type { DocumentData, Upload } from './contracts';

export const limit = 8 * 1024 * 1024;
export function owner(caseId: string) {
  return nativeInvoke<string>('remote_owner', { caseId });
}
export async function stage(caseId: string, scope: string, file: Upload) {
  if (
    typeof file.name !== 'string' ||
    typeof file.data !== 'string' ||
    file.data.length > limit * 1.34
  )
    throw Error('附件不能超过 8 MB');
  const bytes = base64url.decode(file.data);
  if (!bytes.length || bytes.length > limit) throw Error('请选择 8 MB 以内的非空文件');
  return nativeInvoke<string>('stage_remote_attachment', bytes, {
    headers: {
      'x-anjian-case': caseId,
      'x-anjian-owner': scope,
      'x-anjian-name': base64url.encode(file.name),
    },
  });
}

// Only paths actually delivered in this specific transcript qualify. The
// native artifact service additionally pins the workspace and checks bytes.
export function delivered(rows: Entry[], item: string) {
  if (typeof item !== 'string' || !item || item !== outputPath(item, false)) return false;
  return rows.some((row) => {
    if (row.kind === 'artifacts') return row.paths?.some((raw) => outputPath(raw, false) === item);
    if (row.kind === 'receipt') return row.file?.path === item;
    if (row.kind === 'assistant' && row.text) {
      for (const m of row.text.matchAll(/\[[^\]\n]{1,300}\]\(<?([^()\r\n<>]{1,2048})>?\)/g))
        if (outputPath(m[1]) === item) return true;
    }
    return false;
  });
}
export async function preview(caseId: string, route: Route, item: string): Promise<DocumentData> {
  const file = await harness.inspectOutput({ caseId, route }, item);
  if (file.size > limit) throw Error('手机预览支持最大 8 MB 的文件');
  const { size, name, sha256 } = file;
  if (/\.doc$/i.test(name)) {
    const data = await harness.previewWord({ caseId, route }, file);
    if ('legacyText' in data)
      return { name, size, sha256, content: '', legacyText: data.legacyText };
  }
  const content = await nativeInvoke<string>('dsh_output', {
    action: 'remotePreview',
    file,
    caseId,
    route,
  });
  return { name, size, sha256, content };
}
export async function digest(bytes: Uint8Array<ArrayBuffer>) {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(hash, (b) => b.toString(16).padStart(2, '0')).join('');
}
