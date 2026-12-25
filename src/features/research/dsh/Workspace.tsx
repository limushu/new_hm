import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import PaneResize from '../../../components/PaneResize';
import {
  ChevronDown,
  ChevronRight,
  MessageCirclePlus,
  MessagesSquare,
  PanelsTopLeft,
  Store,
  PanelLeftClose,
  Search,
  X,
} from 'lucide-react';
import { modelHistory } from '../../../services/modelChat';
import {
  listTopics,
  sameAddress,
  type Address,
  type Channel,
  type TopicRow,
} from '../../../services/assistantTopics';
import {
  caseContext,
  generalChatId,
  type AssistantNavigation,
  type CaseWork,
} from '../caseAssistant';
import type { LeaveCase } from '../../cases/caseLeave';
import DocumentSplit from '../../materials/DocumentSplit';
import { isWordFile } from '../../materials/materialPresentation';
import type { OpenWord } from '../../materials/WordWorkspace';
import CaseInspector from '../CaseInspector';
import './workspace.css';

const WordWorkspace = lazy(() => import('../../materials/WordWorkspace'));
const MaterialPreview = lazy(() => import('../../materials/Preview'));

type Pane = 'workspaces' | 'files';
const keys = { workspaces: 'anjian.assistant.workspaces.open', files: 'anjian.caseInspector.open' };
function initial(pane: Pane, preference = keys[pane]) {
  try {
    return localStorage.getItem(preference) !== 'false';
  } catch {
    return true;
  }
}
export function usePanes(hasWork: boolean, caseOnly: boolean) {
  const layout = useRef<HTMLDivElement>(null);
  const [width, resize] = useState(0);
  const casePane = 'anjian.assistant.case.overview.open';
  const [open, setOpen] = useState(() => ({
    workspaces: !caseOnly && initial('workspaces'),
    files: initial('files', caseOnly ? casePane : undefined),
  }));
  const [drawer, overlay] = useState<Pane>();
  useLayoutEffect(() => {
    const node = layout.current!;
    const read = () => {
      if (node.clientWidth) resize(node.clientWidth);
    };
    const observer = new ResizeObserver(read);
    observer.observe(node);
    read();
    return () => observer.disconnect();
  }, []);
  const dock = (pane: Pane) =>
    width >= (pane === 'files' && hasWork && open.workspaces ? 1060 : 800);
  const left = dock('workspaces') ? open.workspaces : drawer === 'workspaces';
  const right = hasWork && (dock('files') ? open.files : drawer === 'files');
  const modal = drawer && !dock(drawer) ? drawer : undefined;
  function set(pane: Pane, value: boolean) {
    if (!dock(pane)) {
      overlay(value ? pane : undefined);
      return;
    }
    overlay(undefined);
    setOpen((prev) => ({ ...prev, [pane]: value }));
    // The case history drawer does not change the global workspace preference.
    if (caseOnly && pane === 'workspaces') return;
    try {
      localStorage.setItem(caseOnly ? casePane : keys[pane], String(value));
    } catch {
      /* View state is optional. */
    }
  }
  return { layout, left, right, modal, set, dock, collapse: () => overlay(undefined) };
}

function elapsed(timestamp: number) {
  if (!timestamp) return '';
  const mins = Math.floor((Date.now() - timestamp) / 60000);
  if (mins < 1) return '刚刚';
  if (mins < 60) return mins + '分钟前';
  if (mins < 1440) return Math.floor(mins / 60) + '小时前';
  return new Date(timestamp).toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' });
}

type Group = AssistantNavigation['cases'][number];
type ListProps = {
  cases: Group[];
  caseOnly: boolean;
  caseId: string;
  channels: Channel[];
  active?: Address;
  title?: string;
  locked: boolean;
  plugin?: (page: 'robot' | 'market') => void;
  pages: ReturnType<typeof import('./PluginPages').usePluginPages>;
  openPage: (name: string) => void;
  modal: boolean;
  close: () => void;
  open: (id: string, topic?: TopicRow) => void;
};
export function Workspaces({
  cases,
  caseOnly,
  caseId,
  channels,
  active,
  title,
  locked,
  plugin,
  pages,
  openPage,
  modal,
  close,
  open,
}: ListProps) {
  const [query, search] = useState('');
  const [expanded, toggle] = useState(() => new Set([caseId]));
  const [history, save] = useState<Record<string, TopicRow[]>>({});
  const [issue, report] = useState(false);
  const [loading, setLoading] = useState(false);
  const searchBox = useRef<HTMLInputElement>(null);
  const keyword = query.trim().toLocaleLowerCase();
  const groups = caseOnly
    ? cases.filter((g) => g.id === caseId)
    : [{ id: generalChatId, title: '独立对话', detail: '' }, ...cases].sort(
        (a, b) => Number(b.id === caseId) - Number(a.id === caseId),
      );
  const searchLabel = caseOnly ? '搜索本案会话' : '搜索案件或会话';
  const closeLabel = caseOnly ? '收起本案会话' : '收起工作区';
  const ids = groups
    .filter((g) => expanded.has(g.id) || keyword)
    .map((g) => g.id)
    .join(',');
  function toggleGroup(id: string, unfolded: boolean) {
    search('');
    toggle((previous) => {
      const next = new Set(previous);
      if (unfolded) next.delete(id);
      else next.add(id);
      return next;
    });
  }
  useEffect(() => {
    if (!ids) {
      setLoading(false);
      report(false);
      return;
    }
    let current = true;
    const timer = setTimeout(
      async () => {
        setLoading(true);
        report(false);
        // Read local titles only, and only for expanded workspaces unless searching.
        let batch: Record<string, TopicRow[]> = {};
        const saved = channels.some((c) => c.route.kind)
          ? modelHistory.list()
          : Promise.resolve([]);
        // No model calls, SDK starts, or transcript reads when browsing a list.
        let partial = false;
        for (const id of ids.split(',').filter(Boolean)) {
          if (!current) return;
          const result = await listTopics(id, channels, saved);
          batch[id] = result.rows;
          partial ||= result.partial;
          if (current && (id === caseId || Object.keys(batch).length === 25)) {
            const next = batch;
            save((previous) => ({ ...previous, ...next }));
            batch = {};
          }
        }
        if (current) {
          if (Object.keys(batch).length) save((previous) => ({ ...previous, ...batch }));
          report(partial);
          setLoading(false);
        }
      },
      keyword ? 200 : 0,
    );
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [caseId, channels, ids, locked, active?.session, active?.channel, title]);
  useEffect(() => {
    if (modal) searchBox.current?.focus();
  }, [modal]);
  const matches = groups.flatMap((group) => {
    const selected = group.id === caseId;
    const all = history[group.id] ?? [];
    const topics =
      selected && active && title
        ? [
            {
              ...active,
              title,
              time: all.find((t) => sameAddress(t, active))?.time ?? Date.now(),
            },
            ...all.filter((t) => !sameAddress(t, active)),
          ]
        : all;
    const hit = !caseOnly && (group.title + group.detail).toLocaleLowerCase().includes(keyword);
    const visible = hit
      ? topics
      : topics.filter((t) => t.title.toLocaleLowerCase().includes(keyword));
    return hit || visible.length ? [{ ...group, visible, selected }] : [];
  });
  return (
    <nav
      className={'assistant-workspaces' + (modal ? ' as-drawer' : '')}
      aria-label={caseOnly ? '本案会话' : '案件工作区'}
      data-case-only={caseOnly}
    >
      {!modal && <PaneResize pane="history" />}
      <div className="aw-start">
        <button type="button" disabled={locked} onClick={() => open(caseId)}>
          <MessageCirclePlus size={17} />
          {caseOnly ? '新建本案会话' : '新会话'}
        </button>
        <button type="button" title={closeLabel} aria-label={closeLabel} onClick={close}>
          <PanelLeftClose size={17} />
        </button>
      </div>
      {plugin && (
        <div className="aw-plugins" role="group" aria-label="常用插件">
          <button type="button" onClick={() => plugin('robot')}>
            <MessagesSquare size={15} /> IM 机器人
          </button>
          <button type="button" onClick={() => plugin('market')}>
            <Store size={15} /> 插件市场
          </button>
          {pages.pages.map((p) => (
            <button
              key={p.name}
              type="button"
              title={p.title}
              aria-current={pages.active?.name === p.name ? 'page' : undefined}
              onClick={() => openPage(p.name)}
            >
              <PanelsTopLeft size={15} />
              <span>{p.title}</span>
            </button>
          ))}
          {pages.error && (
            <button type="button" onClick={pages.refresh}>
              {pages.error} · 重试
            </button>
          )}
          {pages.loading && !pages.pages.length && <small role="status">正在读取插件入口…</small>}
        </div>
      )}
      <label className="workspace-search aw-search">
        <Search size={15} />
        <input
          ref={searchBox}
          type="search"
          aria-label={searchLabel}
          placeholder={searchLabel}
          value={query}
          onChange={(e) => search(e.target.value)}
        />
        {query && (
          <button type="button" aria-label="清空搜索" onClick={() => search('')}>
            <X size={14} />
          </button>
        )}
      </label>
      <h3>{caseOnly ? '本案历史会话' : '工作区'}</h3>
      <div className="aw-list">
        {matches.map((g) => {
          const unfolded = expanded.has(g.id) || !!keyword;
          return (
            <div key={g.id}>
              {!caseOnly && (
                <div className="aw-group" data-current={g.selected}>
                  <button
                    type="button"
                    aria-label={(unfolded ? '收起' : '展开') + g.title}
                    aria-expanded={unfolded}
                    onClick={() => toggleGroup(g.id, unfolded)}
                  >
                    {unfolded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                  </button>
                  <button
                    type="button"
                    disabled={locked}
                    aria-current={g.selected ? 'location' : undefined}
                    title={[g.title, g.detail].filter(Boolean).join(' · ')}
                    onClick={() => (g.selected ? toggleGroup(g.id, unfolded) : open(g.id))}
                  >
                    <span>{g.title}</span>
                  </button>
                  <button
                    type="button"
                    disabled={locked}
                    title="新会话"
                    aria-label={g.title + '新会话'}
                    onClick={() => open(g.id)}
                  >
                    <MessageCirclePlus size={15} />
                  </button>
                </div>
              )}
              {unfolded &&
                g.visible.map((row) => (
                  <button
                    key={JSON.stringify([row.channel, row.session])}
                    className="aw-topic"
                    type="button"
                    disabled={locked}
                    title={row.title}
                    aria-current={
                      g.selected && active && sameAddress(row, active) ? 'page' : undefined
                    }
                    onClick={() => open(g.id, row)}
                  >
                    <span>{row.title}</span>
                    <small>{elapsed(row.time)}</small>
                  </button>
                ))}
            </div>
          );
        })}
        {issue && <p role="alert">部分会话暂时无法读取</p>}
        {!matches.length && !loading && !issue && (
          <p>
            {caseOnly
              ? keyword
                ? '没有匹配的会话'
                : '本案还没有历史会话'
              : '没有匹配的案件或会话'}
          </p>
        )}
      </div>
    </nav>
  );
}

type Preview = { id: string } | { key: string; file: OpenWord };

// A document temporarily occupies the inspector slot. Revealing the case or
// history does not change the user's saved pane preferences or remount Word.
export function useCasePreview(base: ReturnType<typeof usePanes>, work?: CaseWork) {
  const [selected, select] = useState<Preview>();
  const [aside, peek] = useState<Pane>();
  const [guard, setGuard] = useState<LeaveCase | null>(null);
  const onGuard = useCallback((next: LeaveCase | null) => setGuard(() => next), []);
  const item =
    selected && 'id' in selected
      ? work?.data.materials.find(
          (m) =>
            m.id === selected.id && m.caseId === work.item.id && m.kind === 'file' && !m.deletedAt,
        )
      : undefined;
  const word: OpenWord | undefined =
    selected && 'file' in selected
      ? selected.file
      : item && isWordFile(item.name)
        ? { name: item.name, source: { kind: 'caseMaterial', caseId: item.caseId, id: item.id } }
        : undefined;
  const key = selected && 'key' in selected ? selected.key : item?.id;
  function clear() {
    base.collapse();
    peek(undefined);
    select(undefined);
  }
  function change(next?: Preview) {
    const destination = next && ('id' in next ? next.id : next.key);
    if (destination && destination === key) {
      peek(undefined);
      return;
    }
    const apply = () => {
      base.collapse();
      peek(undefined);
      select(next);
    };
    if (guard) guard(apply);
    else apply();
  }
  const close = () => change();
  const panes = word
    ? {
        ...base,
        left: aside === 'workspaces',
        right: aside === 'files',
        modal: aside && !base.dock(aside) ? aside : undefined,
        set: (pane: Pane, value: boolean) => {
          const show = () => peek(value ? pane : undefined);
          if (guard)
            guard(() => {
              clear();
              base.set(pane, value);
            });
          else show();
        },
        collapse: () => peek(undefined),
      }
    : base;
  return {
    panes,
    close,
    protectedEdit: !!guard,
    keepInspector: !!word && !aside && base.right && !base.modal,
    open: (id: string) => change({ id }),
    previewWord: (key: string, file: OpenWord) => change({ key, file }),
    view: word ? (
      <>
        {!aside && <DocumentSplit />}
        <div className="assistant-reader" hidden={!!aside}>
          <Suspense fallback={<p role="status">正在打开文档…</p>}>
            <WordWorkspace
              key={key}
              file={word}
              save={work?.save}
              active={!aside}
              onGuard={onGuard}
              onClose={clear}
            />
          </Suspense>
        </div>
      </>
    ) : item && work ? (
      <Suspense fallback={null}>
        <MaterialPreview key={item.id} item={item} save={work.save} onClose={close} />
      </Suspense>
    ) : null,
  };
}

export function CaseFiles({
  work,
  provider,
  modal,
  locked,
  navigation,
  close,
  addText,
  attach,
  attachedIds,
  preview,
  rename,
}: {
  work: CaseWork;
  provider: string;
  modal: boolean;
  locked: boolean;
  navigation: AssistantNavigation;
  close: () => void;
  addText: (value: string) => void;
  attach: (id: string, name: string) => void;
  attachedIds?: readonly string[];
  preview: (id: string) => void;
  rename: (id: string, name?: string) => void;
}) {
  const files = work.data.materials.filter(
    (m) => m.caseId === work.item.id && !m.deletedAt && m.kind === 'file',
  );
  return (
    <CaseInspector
      key={work.item.id}
      work={work}
      options={caseContext(work)}
      files={files}
      refs={[]}
      attachedIds={attachedIds}
      originals={[]}
      provider={provider}
      busy={locked}
      overlay={modal}
      close={close}
      openCase={navigation.openCase}
      directWordPreview
      openWord={preview}
      add={(part) => {
        if (modal) close();
        addText('【' + part.label + '】\n' + part.text);
      }}
      onMention={(file) => {
        if (modal) close();
        attach(file.id, file.name);
      }}
      onFileChanged={rename}
    />
  );
}
