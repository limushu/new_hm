import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Check,
  ChevronRight,
  LoaderCircle,
  Plus,
  Puzzle,
  RefreshCw,
  Search,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import Dialog from '../../../components/Dialog';
import Button from '../../../components/Button';
import { errorMessage } from '../../../services/errors';
import {
  AssistantPlugins,
  changeNotice,
  featured,
  imBundle,
  imNotice,
  type CommunityQuery,
  type Discovery,
  type PluginAction,
  type PluginInventory,
} from '../../../services/assistantPlugins';
import { PluginItem, PluginDetail, type Confirm } from './PluginCards';
import { RobotSetup, type RobotTarget } from './Robot';
import { useBackNavigation } from '../../../components/useBackNavigation';
import './plugins.css';

const pages = ['已安装', '市场', '发现'] as const;

function CatalogEntries({
  openInstalled,
  results,
  disabled,
  confirm,
  navigate,
}: {
  openInstalled: (name: string) => void;
  results: Discovery;
  disabled: boolean;
  confirm: (c: Confirm) => void;
  navigate: (offset: number) => void;
}) {
  return (
    <div className="plug-scroll plug-results" key={results.offset}>
      {results.total === 0 && <p className="plug-empty">没有匹配的插件，试试其他名称或分类。</p>}
      {results.entries.map((entry) => {
        const { spec, version, registry } = entry;
        return (
          <div key={entry.name} className="plug-line plug-listing">
            <span aria-hidden="true" className="plug-art">
              <Puzzle size={20} />
            </span>
            <div>
              <strong>{entry.title}</strong> <small>{version}</small>
              {entry.name === imBundle && <div className="plug-support-hint">{imNotice}</div>}
              <div className="plug-summary">{entry.description}</div>
              <small className="plug-meta">
                {entry.name !== entry.title && <span>{entry.name}</span>}
                {entry.category && <span>{entry.category}</span>}
                {entry.stars != null && (
                  <span>
                    <Star size={12} /> {entry.stars.toLocaleString()}
                  </span>
                )}
              </small>
            </div>
            {entry.status !== 'not-installed' ? (
              <Button variant="ghost" onClick={() => openInstalled(entry.name)} disabled={disabled}>
                {entry.status === 'provided' ? '已提供' : '已安装'}
                <ChevronRight size={14} />
              </Button>
            ) : !spec || !version ? (
              <small>不兼容</small>
            ) : (
              <Button
                disabled={disabled}
                onClick={() =>
                  confirm({
                    title: '安装并启用 ' + entry.title,
                    detail: [spec, registry].filter(Boolean).join(' · '),
                    request: {
                      kind: 'install',
                      spec,
                      registry,
                      expected: { name: entry.name, version },
                    },
                  })
                }
              >
                安装
              </Button>
            )}
          </div>
        );
      })}
      {(results.offset > 0 || results.next != null) && (
        <div className="plug-inline plug-pagination">
          <Button
            disabled={disabled || !results.offset}
            onClick={() => navigate(Math.max(0, results.offset - 20))}
          >
            上一页
          </Button>
          <small>
            {Math.floor(results.offset / 20) + 1} / {Math.ceil(results.total / 20)}
          </small>
          <Button
            disabled={disabled || results.next == null}
            onClick={() => results.next != null && navigate(results.next)}
          >
            下一页
          </Button>
        </div>
      )}
    </div>
  );
}

export function Plugins({
  caseId,
  close,
  initial,
  onChange,
  ...target
}: RobotTarget & {
  close?: () => void;
  initial?: 'plugins' | 'robot' | 'market';
  onChange?: () => void;
}) {
  const [service] = useState(() => new AssistantPlugins(caseId));
  const [data, setData] = useState<PluginInventory>();
  const [tab, select] = useState<(typeof pages)[number]>('已安装');
  const [enabledOnly, onlyEnabled] = useState(false);
  const [more, showMore] = useState(false);
  const [adding, add] = useState(false);
  const [selected, inspect] = useState<string>();
  const [manual, showDocument] = useState<string | null>();
  const active = data?.bundles.find((b) => b.name === selected);
  const content = useRef<HTMLDivElement>(null);
  const position = useRef(0);
  useLayoutEffect(() => {
    const scroller = content.current;
    if (scroller) scroller.scrollTop = active ? 0 : position.current;
  }, [active?.name, tab]);
  const [filter, setFilter] = useState('');
  const [spec, setSpec] = useState('');
  const [address, editAddress] = useState('');
  const [source, setSource] = useState('');
  const [query, setQuery] = useState('');
  const [results, display] = useState<Discovery>();
  const [browse, setBrowse] = useState<CommunityQuery>(featured);
  const [term, setTerm] = useState('');
  const [catalog, setCatalog] = useState<Discovery>();
  const [notice, note] = useState('');
  const [problem, fail] = useState('');
  const [confirmation, confirm] = useState<Confirm>();
  const [pending, working] = useState<PluginAction['kind']>();
  const started = useRef(false);
  async function execute(request: PluginAction) {
    note('');
    fail('');
    working(request.kind);
    if (request.kind !== 'detail') display(undefined);
    try {
      const { inventory, change, page, document: readme } = await service.run(request);
      if (request.kind === 'detail') showDocument(readme);
      if (page) {
        if (content.current) content.current.scrollTop = 0;
        if (request.kind === 'community') setCatalog(page);
        else display(page);
      }
      if (inventory) {
        setData(inventory);
        if (selected && !inventory.bundles.some((b) => b.name === selected)) inspect(undefined);
        if (request.kind === 'list') showDocument(undefined);
        if (!inventory.bundles.some((b) => b.community)) {
          setCatalog(undefined);
          if (tab === '市场') select('已安装');
        }
        if (!inventory.indexes.some((i) => i.url === source))
          setSource(inventory.indexes[0]?.url ?? '');
      }
      if (request.kind === 'indexes') editAddress('');
      if (change) {
        if (change.changed) onChange?.();
        const message = changeNotice(change);
        if (change.application === 'failed' || change.application === 'overridden') fail(message);
        else {
          note(message);
          if (request.kind === 'install' && change.application !== 'cancelled') {
            setSpec('');
            select('已安装');
            setFilter('');
            onlyEnabled(false);
            const installed =
              request.expected?.name ??
              inventory?.bundles.find((item) => !data?.bundles.some((b) => b.name === item.name))
                ?.name;
            if (installed && inventory?.bundles.some((b) => b.name === installed)) {
              position.current = 0;
              showDocument(undefined);
              inspect(installed);
            }
          }
        }
      }
    } catch (e) {
      fail(errorMessage(e));
    } finally {
      working(undefined);
    }
  }
  useEffect(() => {
    if (!started.current) {
      started.current = true;
      void execute({ kind: 'list' });
    }
  }, []);
  const list = (data?.bundles ?? []).filter(
    (b) =>
      (!enabledOnly || b.enabled) &&
      [b.title, b.name, b.description].some((t) =>
        t.toLowerCase().includes(filter.trim().toLowerCase()),
      ),
  );
  const indexes = data?.indexes.map((i) => i.url) ?? [];
  const market = data?.bundles.find((b) => b.market);
  const community = data?.bundles.find((b) => b.community);
  const visit = (next: CommunityQuery, refresh = false) => {
    if (!community || pending) return;
    setBrowse(next);
    setTerm(next.text);
    void execute(refresh ? { ...next, refresh: true } : next);
  };
  const resetView = () => {
    inspect(undefined);
    showDocument(undefined);
    if (data) fail('');
    note('');
  };
  function openInstalled(name: string) {
    if (!data?.bundles.some((b) => b.name === name)) {
      fail('当前列表中找不到该插件，请在「已安装」中刷新后重试。');
      return;
    }
    position.current = content.current?.scrollTop ?? 0;
    showDocument(undefined);
    inspect(name);
    fail('');
  }
  const openMarket = () => {
    position.current = 0;
    resetView();
    select('市场');
    setCatalog(undefined);
    visit(featured);
  };
  const destination = useRef(initial);
  useEffect(() => {
    if (!data || pending || !destination.current) return;
    const to = destination.current;
    destination.current = undefined;
    if (to === 'robot') {
      if (data.bundles.some((b) => b.name === imBundle)) openInstalled(imBundle);
      else {
        setSpec(imBundle);
        add(true);
      }
    } else if (to === 'market') {
      if (community) openMarket();
      else {
        const installed = data.bundles.find((b) => b.community === false);
        if (installed) openInstalled(installed.name);
        else select('发现');
      }
    }
  }, [data, pending]);
  const searchMarket = () =>
    visit({
      ...browse,
      text: term.trim(),
      offset: 0,
      order: term.trim() ? 'relevance' : 'popular',
    });
  const search = (offset = 0) =>
    void execute({ kind: 'search', url: source, text: query.trim(), offset });
  const mutation = pending && !['list', 'search', 'community', 'detail'].includes(pending);
  const install = () => {
    if (spec.trim() && !pending) {
      add(false);
      confirm({
        title: '安装并启用插件',
        detail: spec.trim(),
        request: { kind: 'install', spec: spec.trim() },
      });
    }
  };
  const addSource = () => {
    if (address.trim() && !pending)
      confirm({
        title: '添加插件源',
        detail: address.trim(),
        request: { kind: 'indexes', previous: indexes, urls: [...indexes, address.trim()] },
      });
  };
  const groups = [
    { key: 'mine', title: '已安装插件', items: list.filter((b) => !b.official) },
    {
      key: 'optional',
      title: '实验性插件',
      items: list.filter((b) => b.official && (!b.more || b.enabled || more || !!filter.trim())),
    },
  ];
  const hasMore =
    !enabledOnly && !filter.trim() && list.some((b) => b.official && b.more && !b.enabled);
  function leave() {
    if (mutation || confirmation || adding) return;
    if (active) resetView();
    else close?.();
  }
  useBackNavigation(
    () => {
      if (!pending) resetView();
    },
    110,
    !!active && !confirmation && !adding,
  );
  const toolbar = (
    <div className="plug-toolbar">
      <Button
        icon={RefreshCw}
        aria-label={tab === '市场' && !active ? '刷新插件市场' : '刷新插件列表'}
        disabled={!!pending}
        onClick={() =>
          tab === '市场' && !active
            ? visit({ ...browse, offset: 0 }, true)
            : void execute({ kind: 'list' })
        }
      >
        <span>刷新</span>
      </Button>
      {!active && (
        <Button
          aria-label="添加插件"
          className="plug-add"
          icon={Plus}
          disabled={!data || !!pending}
          onClick={() => add(true)}
        >
          添加插件
        </Button>
      )}
    </div>
  );
  const panel = (
    <div ref={content} className="plug-content" aria-busy={!!pending}>
      {active ? (
        <div className="plug-back">
          <Button icon={ArrowLeft} disabled={!!pending} variant="ghost" onClick={resetView}>
            返回{tab}
          </Button>
        </div>
      ) : (
        <div className="plug-tabs" aria-label="插件视图" role="group">
          {pages
            .filter((p) => p !== '市场' || community)
            .map((p) => (
              <button
                type="button"
                key={p}
                disabled={!!pending}
                aria-pressed={p === tab}
                onClick={() => {
                  if (p === '市场') return openMarket();
                  position.current = 0;
                  resetView();
                  select(p);
                }}
              >
                {p}
              </button>
            ))}
        </div>
      )}
      {pending && (
        <div className="plug-notice" role="status">
          <LoaderCircle size={15} />
          {pending === 'install'
            ? '正在安装插件…'
            : pending === 'detail'
              ? '正在读取插件说明…'
              : pending === 'list'
                ? '正在读取本机插件…'
                : pending === 'community'
                  ? '正在加载插件市场…'
                  : pending === 'search'
                    ? '正在查询插件源…'
                    : '正在更新插件配置…'}
        </div>
      )}
      {problem && !data ? (
        <div className="plug-inline">
          <div className="plug-error" role="alert">
            <strong>无法读取插件列表</strong>
            <div>{problem}</div>
          </div>
          <Button
            icon={RefreshCw}
            disabled={!!pending}
            onClick={() => void execute({ kind: 'list' })}
          >
            重新加载插件
          </Button>
        </div>
      ) : (
        problem && (
          <div className="plug-error" role="alert">
            {problem}
          </div>
        )
      )}
      {notice && (
        <div role="status" className="plug-notice">
          <Check size={15} />
          {notice}
        </div>
      )}
      {active && (
        <PluginDetail
          robot={
            active.name === imBundle && (
              <RobotSetup
                {...target}
                caseId={caseId}
                scope={service.accountScope}
                bundle={active}
                disabled={!!pending}
              />
            )
          }
          item={active}
          disabled={!!pending}
          openMarket={openMarket}
          confirm={confirm}
          document={manual}
          read={() => void execute({ kind: 'detail', name: active.name, version: active.version })}
        />
      )}
      {!active && tab === '已安装' && (
        <>
          <div className="plug-inline plug-finder">
            <label className="plug-search">
              <Search size={15} />
              <input
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                disabled={!data}
                placeholder="搜索插件"
                aria-label="搜索插件"
              />
              {filter && (
                <button type="button" aria-label="清空搜索" onClick={() => setFilter('')}>
                  <X size={14} />
                </button>
              )}
            </label>
            <button
              type="button"
              className="plug-enabled"
              aria-pressed={enabledOnly}
              onClick={() => onlyEnabled(!enabledOnly)}
            >
              {enabledOnly && <Check size={13} />}已启用
            </button>
          </div>
          {data && (
            <div className="plug-list">
              {groups.map((group) =>
                group.items.length || (group.key === 'optional' && hasMore) ? (
                  <section key={group.key}>
                    <div className="plug-group-head">
                      <h3>{group.title}</h3>
                      <small>{group.items.length}</small>
                      {group.key === 'optional' && hasMore && (
                        <button type="button" aria-expanded={more} onClick={() => showMore(!more)}>
                          {more ? '收起' : '更多'}
                          <ChevronRight size={14} />
                        </button>
                      )}
                    </div>
                    {group.items.map((b) => (
                      <PluginItem
                        item={b}
                        key={b.name}
                        disabled={!!pending}
                        confirm={confirm}
                        openMarket={openMarket}
                        open={() => openInstalled(b.name)}
                      />
                    ))}
                  </section>
                ) : null,
              )}
              {!list.length && (
                <p className="plug-empty">
                  {filter
                    ? '没有匹配的插件'
                    : enabledOnly
                      ? '还没有启用可选插件'
                      : '还没有安装插件'}
                </p>
              )}
              <small>插件设置适用于本机当前账户的所有会话。</small>
            </div>
          )}
        </>
      )}
      {!active && community && tab === '市场' && (
        <div className="plug-form plug-community">
          <div className="plug-inline">
            <input
              aria-label="搜索社区插件"
              placeholder="搜索插件名称、用途或关键词"
              maxLength={200}
              value={term}
              onChange={(e) => setTerm(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  searchMarket();
                }
              }}
            />
            <Button disabled={!!pending} onClick={searchMarket} icon={Search}>
              搜索
            </Button>
          </div>
          {catalog && (
            <div className="plug-filters">
              <select
                aria-label="市场分类"
                disabled={!!pending}
                value={browse.category}
                onChange={(e) => visit({ ...browse, category: e.target.value, offset: 0 })}
              >
                <option value="">全部分类</option>
                {catalog.categories?.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.title}
                  </option>
                ))}
              </select>
              <select
                aria-label="市场排序"
                disabled={!!pending}
                value={browse.order}
                onChange={(e) =>
                  visit({ ...browse, order: e.target.value as CommunityQuery['order'], offset: 0 })
                }
              >
                <option value="popular">最受欢迎</option>
                <option value="newest">最近发布</option>
                <option value="relevance">相关度</option>
              </select>
              <small>{catalog.total.toLocaleString()} 个插件</small>
            </div>
          )}
          {problem && !pending && <Button onClick={() => visit(browse, true)}>重试</Button>}
          {catalog && !problem && (
            <CatalogEntries
              openInstalled={openInstalled}
              results={catalog}
              disabled={!!pending}
              confirm={confirm}
              navigate={(offset) => visit({ ...browse, offset })}
            />
          )}
          <small>社区插件由第三方提供。依赖原生 Web 界面的扩展可能无法在案笺中显示。</small>
        </div>
      )}
      {data && adding && (
        <Dialog
          title="添加插件"
          className="plug-confirm"
          onClose={() => add(false)}
          showFooter={false}
        >
          <div className="plug-form">
            <label>
              插件包名或本地路径
              <input
                value={spec}
                maxLength={2048}
                onChange={(e) => setSpec(e.target.value)}
                placeholder="包名@版本、Git 地址或本地绝对路径"
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    install();
                  }
                }}
              />
            </label>
            <small>
              只安装来源可信、与当前版本兼容的插件组合包。插件可在本机运行代码，安装前请核实来源。
            </small>
            <Button icon={Plus} disabled={!!pending || !spec.trim()} onClick={install}>
              检查安装信息
            </Button>
          </div>
        </Dialog>
      )}
      {!active && data && tab === '发现' && (
        <div className="plug-form">
          {!data.market ? (
            <>
              <strong>自定义插件索引</strong>
              <small>启用后可添加信任的插件源，按需搜索其中的插件。默认没有订阅任何来源。</small>
              {market && !market.enabled ? (
                <Button
                  disabled={!!pending}
                  onClick={() =>
                    confirm({
                      title: '启用自定义插件索引',
                      detail: '仅开启索引功能，添加来源后才可查询。',
                      request: { kind: 'bundle', name: market.name, enabled: true },
                    })
                  }
                >
                  启用索引
                </Button>
              ) : (
                <p className="plug-error">索引服务不可用，请在已安装插件中查看组件状态。</p>
              )}
            </>
          ) : (
            <>
              <div className="plug-inline">
                <input
                  aria-label="插件源地址"
                  placeholder="添加可信索引地址"
                  value={address}
                  maxLength={2048}
                  onChange={(e) => editAddress(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      addSource();
                    }
                  }}
                />
                <Button disabled={!!pending || !address.trim()} onClick={addSource} icon={Plus}>
                  添加源
                </Button>
              </div>
              {!indexes.length && (
                <small>支持 HTTP(S) 索引文件或 Git 索引。点击搜索时才会向该来源请求目录。</small>
              )}
              {indexes.length > 0 && (
                <>
                  <div className="plug-inline">
                    <select
                      aria-label="选择插件源"
                      value={source}
                      disabled={!!pending}
                      onChange={(e) => {
                        display(undefined);
                        setSource(e.target.value);
                      }}
                    >
                      {data.indexes.map((i) => (
                        <option value={i.url} key={i.url}>
                          {i.title || i.url}
                        </option>
                      ))}
                    </select>
                    <Button
                      disabled={!!pending}
                      icon={Trash2}
                      variant="ghost"
                      aria-label="移除插件源"
                      onClick={() =>
                        confirm({
                          title: '移除插件源',
                          detail: source,
                          request: {
                            kind: 'indexes',
                            previous: indexes,
                            urls: indexes.filter((u) => u !== source),
                          },
                        })
                      }
                    />
                  </div>
                  <div className="plug-inline">
                    <input
                      aria-label="搜索插件源"
                      placeholder="查找插件，留空浏览全部"
                      disabled={!!pending}
                      maxLength={200}
                      value={query}
                      onChange={(e) => {
                        setQuery(e.target.value);
                        display(undefined);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                          e.preventDefault();
                          search();
                        }
                      }}
                    />
                    <Button icon={Search} disabled={!!pending || !source} onClick={() => search()}>
                      搜索
                    </Button>
                  </div>
                </>
              )}
              {results && (
                <>
                  <small>找到 {results.total} 个插件</small>
                  <CatalogEntries
                    openInstalled={openInstalled}
                    results={results}
                    disabled={!!pending}
                    confirm={confirm}
                    navigate={search}
                  />
                </>
              )}
            </>
          )}
        </div>
      )}
      {confirmation && (
        <Dialog
          title={confirmation.title}
          className="plug-confirm"
          submitLabel={confirmation.request.kind === 'install' ? '安装并启用' : '确认'}
          danger={confirmation.request.kind === 'remove'}
          onClose={() => confirm(undefined)}
          onSubmit={async () => {
            confirm(undefined);
            void execute(confirmation.request);
          }}
        >
          <p>{confirmation.detail}</p>
          {confirmation.request.kind === 'install' &&
            (confirmation.request.expected?.name === imBundle ||
              confirmation.request.spec === imBundle ||
              confirmation.request.spec.startsWith(imBundle + '@')) && (
              <p className="plug-support-hint">{imNotice}</p>
            )}
          {confirmation.request.kind === 'indexes' ? (
            <small>仅修改本机的插件来源。已安装的插件会保留。</small>
          ) : (
            <small>
              更改会作用于本机当前账户的所有案件和独立会话。
              {(confirmation.request.kind === 'install' ||
                ('enabled' in confirmation.request && confirmation.request.enabled)) &&
                '插件可在工作区沙箱之外以当前用户权限执行代码，请确认来源可信。'}
            </small>
          )}
        </Dialog>
      )}
    </div>
  );
  return close ? (
    <Dialog
      className="plug-panel plug-window"
      title="插件"
      showFooter={false}
      onClose={leave}
      headerActions={toolbar}
    >
      {panel}
    </Dialog>
  ) : (
    <section className="plug-panel plug-workspace" aria-label="插件">
      <div className="plug-masthead">
        <div>
          <h1>插件</h1>
          <p>安装、启用和管理插件</p>
        </div>
        {toolbar}
      </div>
      {panel}
    </section>
  );
}
