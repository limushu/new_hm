import { Fragment, useEffect, useId, useLayoutEffect, useRef, type RefObject } from 'react';
import {
  ArrowDownToLine,
  ChartNoAxesColumn,
  CircleGauge,
  Check,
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
  active?: boolean;
  disabled?: boolean;
};
export const actions: MenuItem[] = [
  { name: 'file', label: '文件', section: '添加', description: '', icon: Paperclip },
  {
    name: 'goal',
    label: '目标',
    section: '添加',
    description: '设置或查看长期任务目标',
    icon: Target,
  },
  {
    name: 'plan',
    label: '计划',
    section: '添加',
    description: '进入或退出计划模式',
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
    label: '压缩',
    section: '指令',
    description: '压缩以上对话内容',
    icon: CircleDashed,
  },
  {
    name: 'permission',
    label: '权限',
    section: '指令',
    description: '切换权限预设（沙箱模式与审批策略）',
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
    label: '下载日志',
    section: '指令',
    description: '将当前会话内容导出为 ZIP',
    icon: ArrowDownToLine,
  },
];

export function menuItems(catalog: History['skills'], onlySkills: boolean, filter: string) {
  const options = onlySkills ? [] : [...actions];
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
  const q = filter.toLowerCase();
  const matches = options.filter(
    (o) => !q || [o.label, o.name, o.description].join(' ').toLowerCase().includes(q),
  );
  return matches.sort(
    (a, b) => Number(b.name.toLowerCase() === q) - Number(a.name.toLowerCase() === q),
  );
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

export function ComposerMenu({
  items,
  index,
  hover,
  pick,
  kind,
  loading,
  anchor,
  dismiss,
}: {
  items: MenuItem[];
  index: number;
  hover: (i: number) => void;
  pick: (item: MenuItem) => void;
  kind: string;
  dismiss?: () => void;
  loading?: boolean;
  anchor: RefObject<HTMLDivElement | null>;
}) {
  const uuid = useId();
  const scroller = useRef<HTMLDivElement>(null);
  const compact = kind === 'permission' || kind === 'models';
  useLayoutEffect(() => {
    const menu = scroller.current;
    const card = anchor.current;
    const host = card?.closest('.dsh');
    if (!card || !menu || !host) return;
    const trigger =
      kind === 'permission'
        ? card.querySelector('.dsh-mode:not(.dsh-planning)')
        : kind === 'models'
          ? card.querySelector('[title="切换模型"]')
          : null;
    const fit = () => {
      const box = card.getBoundingClientRect();
      const control = trigger?.getBoundingClientRect() ?? box;
      const top =
        host.querySelector(':scope > header')?.getBoundingClientRect().bottom ??
        host.getBoundingClientRect().top;
      menu.style.setProperty('--dsh-picker-room', Math.max(34, control.top - top - 12) + 'px');
      // Native preset menus sit immediately above their button. The command
      // palette and references use the full card as their anchor.
      if (trigger) {
        const start =
          kind === 'models' ? control.right - box.left - menu.offsetWidth : control.left - box.left;
        menu.style.left = Math.max(0, Math.min(start, box.width - menu.offsetWidth)) + 'px';
        menu.style.bottom = box.bottom - control.top + 4 + 'px';
      } else {
        menu.style.removeProperty('left');
        menu.style.removeProperty('bottom');
      }
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(card);
    observer.observe(host);
    if (trigger) observer.observe(trigger);
    // The task list may change height independently of the card.
    const dock = card.closest('.dsh-bottom');
    if (dock) observer.observe(dock);
    return () => observer.disconnect();
  }, [anchor, kind]);
  useEffect(() => {
    if (!dismiss) return;
    const outside = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Element) || scroller.current?.contains(target)) return;
      if (anchor.current?.contains(target) && target.closest('button')) return;
      dismiss();
    };
    document.addEventListener('pointerdown', outside, true);
    return () => document.removeEventListener('pointerdown', outside, true);
  }, [anchor, dismiss]);
  useLayoutEffect(() => {
    const menu = scroller.current;
    const item = menu?.querySelector<HTMLElement>('[aria-selected=true]');
    if (!item || !menu) return;
    if (index === 0) menu.scrollTop = 0;
    else if (item.offsetTop < menu.scrollTop) menu.scrollTop = item.offsetTop;
    else if (item.offsetTop + item.offsetHeight > menu.scrollTop + menu.clientHeight)
      menu.scrollTop = item.offsetTop + item.offsetHeight - menu.clientHeight;
  }, [index, items.length, kind]);
  return (
    <div
      role="listbox"
      ref={scroller}
      className={'dsh-picker dsh-picker-' + kind}
      aria-label={kind === 'permission' ? '权限' : kind === 'models' ? '模型' : '会话选项'}
      aria-activedescendant={items[index] ? uuid + index : undefined}
    >
      {items.map((item, i) => (
        <Fragment key={item.section + ':' + item.name}>
          {(!compact || (kind === 'models' && items[0]?.section === '思考强度')) &&
            items[i - 1]?.section !== item.section && (
              <div className="dsh-menu-section" role="presentation">
                {item.section}
              </div>
            )}
          <button
            type="button"
            role="option"
            id={uuid + i}
            aria-selected={index === i}
            onMouseMove={i === index ? undefined : () => hover(i)}
            tabIndex={-1}
            disabled={item.disabled}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => pick(item)}
            title={item.description || item.label}
          >
            {item.icon && <item.icon size={14} aria-hidden />}
            <span className="dsh-menu-label">{item.label}</span>
            {(item.section === '添加' ||
              item.section === '指令' ||
              item.section === '思考强度') && <span className="dsh-menu-alias">{item.name}</span>}
            {!compact && item.description && (
              <span className="dsh-menu-description">{item.description}</span>
            )}
            {item.active && <Check size={14} className="dsh-menu-check" aria-label="已选择" />}
          </button>
        </Fragment>
      ))}
      {loading && <div className="dsh-menu-section">正在读取…</div>}
      {!loading && !items.length && <div className="dsh-menu-section">没有匹配的项目</div>}
    </div>
  );
}
