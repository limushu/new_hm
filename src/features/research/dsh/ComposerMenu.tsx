import { zh as words } from '@deepseek-ai/dsh-client-ui-commands/src/client/locales.ts';
import {
  ArrowDownToLine,
  ChartNoAxesColumn,
  CircleGauge,
  ClipboardPenLine,
  CircleDashed,
  Send,
  Paperclip,
  Settings2,
  ShieldCheck,
  Target,
  type LucideIcon,
} from 'lucide-react';
import { strToU8, zipSync } from 'fflate';
import type { Entry, History } from '../../../services/dsh';

export type MenuItem = {
  name: string;
  label: string;
  section: string;
  description: string;
  icon?: LucideIcon;
  disabled?: boolean;
};
export const actions: MenuItem[] = [
  { name: 'file', label: '文件', section: '添加', description: '', icon: Paperclip },
  {
    name: 'goal',
    label: words['label.goal'],
    section: '添加',
    description: words['description.goal'],
    icon: Target,
  },
  {
    name: 'plan',
    label: words['label.plan'],
    section: '添加',
    description: words['description.plan'],
    icon: ClipboardPenLine,
  },
  {
    name: 'feedback',
    label: '反馈',
    section: '添加',
    description: '向当前对话补充反馈',
    icon: Send,
  },
  {
    name: 'compact',
    label: words['label.compact'],
    section: '指令',
    description: words['description.compact'],
    icon: CircleDashed,
  },
  {
    name: 'permission',
    label: words['label.permission'],
    section: '指令',
    description: words['description.permission'],
    icon: ShieldCheck,
  },
  {
    name: 'model',
    label: '模型',
    section: '指令',
    description: '选择本会话使用的模型',
    icon: Settings2,
  },
  {
    name: 'usage',
    label: '用量',
    section: '指令',
    description: '查看调用次数、缓存命中和 Token',
    icon: ChartNoAxesColumn,
  },
  {
    name: 'context',
    label: '上下文',
    section: '指令',
    description: '查看当前上下文占用',
    icon: CircleGauge,
  },
  {
    name: 'export',
    label: words['label.export'],
    section: '指令',
    description: words['description.export'],
    icon: ArrowDownToLine,
  },
];

export function skillItems(catalog: History['skills']) {
  const options: MenuItem[] = [];
  const names = new Set(actions.map((a) => a.name));
  for (const s of catalog) {
    if (names.has(s.name)) continue;
    names.add(s.name);
    const manual = s.name === 'dsh-doc';
    options.push({
      name: s.name,
      label: manual ? '助手使用说明' : s.name,
      section: '技能',
      description: manual
        ? '查阅会话、命令、工具和技能使用说明'
        : (s.description || '').replace(/DeepSeek Harness|\bDSH\b/gi, '助手'),
    });
  }
  return options;
}

// Only the conversation view is included, never SDK internals or credentials.
export function downloadConversation(rows: Entry[]) {
  const events = rows.map(({ time, kind, text, name, items, failed }) => ({
    time,
    kind,
    text,
    name,
    items,
    failed,
  }));
  const bytes = zipSync({ 'conversation.json': strToU8(JSON.stringify(events, null, 2)) });
  const href = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: 'application/zip' }));
  const link = document.createElement('a');
  link.href = href;
  link.download = '案笺-对话-' + new Date().toISOString().slice(0, 10) + '.zip';
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(href), 30000);
}
