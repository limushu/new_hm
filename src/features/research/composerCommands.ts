import { useEffect, useState } from 'react';
import { modelChat, type SkillChoice } from '../../services/modelChat';
import { errorMessage } from '../../services/errors';

export const compactCommand = /^[／/]compact(?:\s+|$)/iu;
export type CommandMatch = { kind: 'command'; end: number; filter: string };
export type Command = { key: string; label: string; description: string } & (
  | { action: 'skill'; entry: SkillChoice }
  | { action: 'plan' | 'library' | 'goal' | 'compact' }
);

// Only offer a menu for a leading token. File paths, citations, URLs, and
// text pasted from a document never select a skill or confer a permission.
export function matchCommand(text: string, caret: number): CommandMatch | null {
  const found = /^[\/／]([\p{L}\p{N}._-]{0,48})(?=\s|$)/u.exec(text);
  if (!found || caret < 1 || caret > found[0].length) return null;
  return { kind: 'command', end: found[0].length, filter: found[1] };
}

type Catalog = { scope: string; rows: SkillChoice[]; error?: string };
export function useComposerCommands(caseId: string, session: string | null, query?: string) {
  const scope = query === undefined ? '' : JSON.stringify([caseId, session]);
  const [loaded, setLoaded] = useState<Catalog>();
  useEffect(() => {
    setLoaded(undefined);
    if (!scope) return;
    let live = true;
    void modelChat.skillIndex(caseId).then(
      (rows) => {
        if (live) setLoaded({ scope, rows });
      },
      (error) => {
        if (live) setLoaded({ scope, rows: [], error: errorMessage(error) });
      },
    );
    return () => {
      live = false;
    };
  }, [caseId, scope]);
  const commands: Command[] = [];
  if (!scope) return { commands };
  const normalized = (value: string) => value.toLocaleLowerCase().replace(/\s+/g, '');
  const filter = normalized(query ?? '');
  const catalog = loaded?.scope === scope ? loaded : undefined;
  const rank = (entry: SkillChoice) => {
    const name = normalized(entry.name);
    if (name === filter) return 0;
    if (name.startsWith(filter)) return 1;
    if (name.includes(filter)) return 2;
    return normalized(entry.description).includes(filter) ? 3 : 4;
  };
  const methods = (catalog?.rows ?? [])
    .map((entry) => ({ entry, rank: rank(entry) }))
    .filter((it) => it.rank < 4)
    .sort((a, b) => a.rank - b.rank || Number(a.entry.personal) - Number(b.entry.personal));
  for (const { entry } of methods) {
    commands.push({
      key: 'skill:' + entry.id,
      action: 'skill',
      entry,
      label: entry.name,
      description:
        (entry.personal ? '个人' : '本案') +
        ' · v' +
        entry.version +
        (entry.manualOnly ? ' · 手动' : ''),
    });
  }
  if ('plan仅拟计划'.includes(filter))
    commands.push({
      key: 'plan',
      action: 'plan',
      label: '仅拟计划',
      description: '/plan',
    });
  if ('goal会话目标'.includes(filter))
    commands.push({ key: 'goal', action: 'goal', label: '设定会话目标', description: '/goal' });
  if (session && 'compact压缩会话'.includes(filter))
    commands.push({
      key: 'compact',
      action: 'compact',
      label: '压缩会话',
      description: '/compact',
    });
  if ('skills技能库'.includes(filter))
    commands.push({
      key: 'library',
      action: 'library',
      label: '管理技能',
      description: '新建、导入或编辑',
    });
  return { commands, loading: !catalog, error: catalog?.error };
}
