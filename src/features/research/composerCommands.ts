import { useEffect, useState } from 'react';
import type { ComponentEntry } from '../../services/localPanels';
import { modelChat, type SkillChoice } from '../../services/modelChat';
import { errorMessage } from '../../services/errors';

const pages = [
  ['tools', '工具', '内置工具', '能力 申请 工具目录'],
  ['permissions', '授权', '管理授权', '许可 权限'],
  ['settings', '设置', '工作设置', '角色 规则 模型 偏好'],
  ['evidence', '证据', '本案证据摘录', '争点 时间线 原句'],
  ['notes', '要点', '本案要点', '历史 原话'],
  ['tasks', '任务', '任务与分支', '分工 成员 编排'],
  ['files', '工作区', '会话工作区', '文件 文件夹'],
  ['skills', '技能', '管理技能', '技能库 方法 导入 扩展 MCP'],
  ['panels', '组件', '本机组件', '安装 插件 处理文字'],
  ['help', '帮助', '功能地图与使用指南', '指南 索引'],
] as const;

export type LocalPage = (typeof pages)[number][0];
export type PageCommands = Partial<Record<LocalPage, () => void>>;

export function localCommand(text: string) {
  const token = /^[／/]([\p{L}]+)(?:\s+|$)/u.exec(text);
  if (!token) return;
  const key = token[1].toLowerCase();
  const entry = pages.find(([id, alias]) => key === id || key === alias);
  if (!entry) return;
  return { page: entry[0], label: entry[2], rest: text.slice(token[0].length) };
}
export const compactCommand = /^[／/]compact(?:\s+|$)/iu;
export type CommandMatch = { kind: 'command'; end: number; filter: string };
export type Command = { key: string; label: string; description: string } & (
  | { action: 'skill'; entry: SkillChoice }
  | { action: 'panel'; entry: ComponentEntry }
  | { action: 'open'; page: LocalPage }
  | { action: 'plan' | 'goal' | 'compact' }
);

// Only offer a menu for a leading token. File paths, citations, URLs, and
// text pasted from a document never select a skill or confer a permission.
export function matchCommand(text: string, caret: number): CommandMatch | null {
  const found = /^[\/／]([\p{L}\p{N}._-]{0,48})(?=\s|$)/u.exec(text);
  if (!found || caret < 1 || caret > found[0].length) return null;
  return { kind: 'command', end: found[0].length, filter: found[1] };
}

type Catalog = { scope: string; rows: SkillChoice[]; error?: string };
export function useComposerCommands(
  caseId: string,
  session: string | null,
  query: string | undefined,
  available: PageCommands,
  panels: ComponentEntry[] = [],
) {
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
  for (const entry of panels) {
    const { id, name, description, version } = entry.info;
    if (normalized([id, name, description].join(' ')).includes(filter)) {
      commands.push({
        key: 'panel:' + id,
        label: name,
        description: '本机 · v' + version,
        action: 'panel',
        entry,
      });
    }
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
  for (const [page, alias, label, words] of pages) {
    if (!available[page] || !normalized([page, alias, label, words].join(' ')).includes(filter))
      continue;
    const item: Command = {
      key: 'open:' + page,
      action: 'open',
      page,
      label,
      description: '/' + page,
    };
    if (filter === page || filter === alias) commands.unshift(item);
    else commands.push(item);
  }
  return { commands, loading: !catalog, error: catalog?.error };
}
