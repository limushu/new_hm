import { useEffect, useRef, useState } from 'react';
import {
  Boxes,
  Check,
  ChevronRight,
  Compass,
  Download,
  LoaderCircle,
  Plus,
  Puzzle,
  RefreshCw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import Dialog from '../../../components/Dialog';
import Button from '../../../components/Button';
import { errorMessage } from '../../../services/errors';
import {
  AssistantPlugins,
  changeNotice,
  pluginError,
  type Discovery,
  type PluginAction,
  type PluginInventory,
  type PluginBundle,
} from '../../../services/assistantPlugins';
import './plugins.css';

type Confirm = { title: string; detail: string; request: PluginAction };
const pages = ['全部', '已启用', '发现', '安装'] as const;

function PluginItem({
  item: b,
  confirm,
  disabled,
}: {
  item: PluginBundle;
  confirm: (c: Confirm) => void;
  disabled: boolean;
}) {
  const [expanded, expand] = useState(false);
  const web = b.rows.length > 0 && b.rows.every((r) => r.web);
  const issue = b.issue || (b.enabled && b.rows.some((r) => r.phase === 'failed'));
  const Icon = b.market ? Compass : b.removable ? Puzzle : Boxes;
  const install = b.install;
  const text = issue
    ? '加载异常'
    : web
      ? '仅适用于原生 Web 界面'
      : b.enabled
        ? '已启用'
        : b.missing
          ? '按需安装'
          : '';
  return (
    <div className="plug-item">
      <div className="plug-line">
        <button
          type="button"
          className="plug-info"
          aria-expanded={expanded}
          onClick={() => expand(!expanded)}
        >
          <Icon size={17} />
          <span>
            <span className="plug-title">
              {b.title} <ChevronRight size={13} />
            </span>
            {b.description && <span className="plug-summary">{b.description}</span>}
            {text && <span className={issue ? 'plug-error' : 'plug-state'}>{text}</span>}
          </span>
        </button>
        {b.missing && install && b.version ? (
          <Button
            icon={Download}
            disabled={disabled}
            onClick={() =>
              confirm({
                title: '安装并启用 ' + b.title,
                detail: install,
                request: {
                  kind: 'install',
                  spec: install,
                  expected: { name: b.name, version: b.version! },
                },
              })
            }
          >
            安装
          </Button>
        ) : (
          (!web || b.enabled) && (
            <button
              type="button"
              role="switch"
              className="plug-switch"
              aria-label={b.title}
              aria-checked={b.enabled}
              disabled={disabled || b.readOnly || (!b.enabled && (!!b.issue || b.missing))}
              onClick={() =>
                confirm({
                  title: (b.enabled ? '停用 ' : '启用 ') + b.title,
                  detail: b.description,
                  request: { kind: 'bundle', name: b.name, enabled: !b.enabled },
                })
              }
            >
              <span />
            </button>
          )
        )}
      </div>
      {expanded && (
        <div className="plug-detail">
          <div className="plug-inline">
            <span>
              {b.official ? '官方插件' : '已安装的插件'} {b.version}
            </span>
            {b.removable && (
              <Button
                variant="ghost"
                icon={Trash2}
                disabled={disabled}
                onClick={() =>
                  confirm({
                    title: '移除 ' + b.title,
                    detail: b.name,
                    request: { kind: 'remove', name: b.name, version: b.version },
                  })
                }
              >
                移除
              </Button>
            )}
          </div>
          {b.issue && <p className="plug-error">{pluginError(b.issue)}</p>}
          {b.rows.map((r, i) => (
            <div key={r.id ?? i} className="plug-inline">
              <span>{r.title}</span>
              {r.web ? (
                <small>Web 界面</small>
              ) : (
                <>
                  {b.enabled && r.enabled && r.phase !== 'active' && (
                    <small>
                      {r.phase === 'failed'
                        ? '加载失败'
                        : r.phase === 'pending'
                          ? '等待依赖'
                          : '尚未运行'}
                    </small>
                  )}
                  {r.id && !r.readOnly ? (
                    <button
                      type="button"
                      className="plug-switch"
                      role="switch"
                      aria-label={b.title + ' · ' + r.title}
                      aria-checked={r.enabled}
                      disabled={disabled}
                      onClick={() =>
                        confirm({
                          title: (r.enabled ? '停用 ' : '启用 ') + r.title,
                          detail: b.title,
                          request: { kind: 'row', name: b.name, id: r.id!, enabled: !r.enabled },
                        })
                      }
                    >
                      <span />
                    </button>
                  ) : (
                    <small>{b.enabled ? (r.enabled ? '已启用' : '已停用') : '随插件启用'}</small>
                  )}
                </>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function Plugins({ caseId, close }: { caseId: string; close: () => void }) {
  const [service] = useState(() => new AssistantPlugins(caseId));
  const [data, setData] = useState<PluginInventory>();
  const [tab, select] = useState<(typeof pages)[number]>('全部');
  const [filter, setFilter] = useState('');
  const [spec, setSpec] = useState('');
  const [address, editAddress] = useState('');
  const [source, setSource] = useState('');
  const [query, setQuery] = useState('');
  const [results, display] = useState<Discovery>();
  const [notice, note] = useState('');
  const [problem, fail] = useState('');
  const [confirmation, confirm] = useState<Confirm>();
  const [pending, working] = useState<PluginAction['kind']>();
  const started = useRef(false);
  async function execute(request: PluginAction) {
    note('');
    fail('');
    working(request.kind);
    display(undefined);
    try {
      const { inventory, change, page } = await service.run(request);
      if (page) display(page);
      if (inventory) {
        setData(inventory);
        if (!inventory.indexes.some((i) => i.url === source))
          setSource(inventory.indexes[0]?.url ?? '');
      }
      if (request.kind === 'indexes') editAddress('');
      if (change) {
        const message = changeNotice(change);
        if (change.application === 'failed' || change.application === 'overridden') fail(message);
        else {
          note(message);
          if (request.kind === 'install' && change.application !== 'cancelled') {
            setSpec('');
            select('全部');
            setFilter('');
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
      (tab !== '已启用' || b.enabled) &&
      [b.title, b.name, b.description].some((t) =>
        t.toLowerCase().includes(filter.trim().toLowerCase()),
      ),
  );
  const indexes = data?.indexes.map((i) => i.url) ?? [];
  const market = data?.bundles.find((b) => b.market);
  const search = (offset = 0) =>
    void execute({ kind: 'search', url: source, text: query.trim(), offset });
  const mutation = pending && !['list', 'search'].includes(pending);
  const install = () => {
    if (spec.trim() && !pending)
      confirm({
        title: '安装并启用插件',
        detail: spec.trim(),
        request: { kind: 'install', spec: spec.trim() },
      });
  };
  const addSource = () => {
    if (address.trim() && !pending)
      confirm({
        title: '添加插件源',
        detail: address.trim(),
        request: { kind: 'indexes', previous: indexes, urls: [...indexes, address.trim()] },
      });
  };
  return (
    <Dialog
      className="plug-panel"
      title="插件"
      showFooter={false}
      onClose={() => {
        if (!mutation && !confirmation) close();
      }}
      headerActions={
        <Button
          icon={RefreshCw}
          variant="ghost"
          aria-label="刷新插件列表"
          disabled={!!pending}
          onClick={() => void execute({ kind: 'list' })}
        />
      }
    >
      <div className="plug-tabs">
        {pages.map((p) => (
          <button
            type="button"
            key={p}
            disabled={!!pending}
            aria-pressed={p === tab}
            onClick={() => {
              select(p);
              setFilter('');
              fail('');
              note('');
            }}
          >
            {p}
          </button>
        ))}
      </div>
      {pending && (
        <div className="plug-notice" role="status">
          <LoaderCircle size={15} />
          {pending === 'install'
            ? '正在安装插件…'
            : pending === 'list'
              ? '正在读取本机插件…'
              : pending === 'search'
                ? '正在查询插件源…'
                : '正在更新插件配置…'}
        </div>
      )}
      {problem && (
        <div className="plug-error" role="alert">
          {problem}
        </div>
      )}
      {notice && (
        <div role="status" className="plug-notice">
          <Check size={15} />
          {notice}
        </div>
      )}
      {data && (tab === '全部' || tab === '已启用') && (
        <>
          <label className="plug-search">
            <Search size={15} />
            <input
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder="搜索插件"
              aria-label="搜索插件"
            />
            {filter && (
              <button type="button" aria-label="清空搜索" onClick={() => setFilter('')}>
                <X size={14} />
              </button>
            )}
          </label>
          <div className="plug-scroll">
            {list.map((b) => (
              <PluginItem item={b} key={b.name} disabled={!!pending} confirm={confirm} />
            ))}
            {!list.length && (
              <p className="plug-empty">{filter ? '没有匹配的插件' : '还没有启用可选插件'}</p>
            )}
          </div>
          <small>本机当前账户的所有助手会话共用这些设置。展开插件可查看组件或单独调整。</small>
        </>
      )}
      {data && tab === '安装' && (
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
      )}
      {data && tab === '发现' && (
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
                <p className="plug-error">索引服务不可用，请在全部插件中查看组件状态。</p>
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
                  {results.entries.map((entry) => {
                    const { spec, version, registry } = entry;
                    return (
                      <div key={entry.name} className="plug-inline plug-listing">
                        <div>
                          <strong>{entry.title}</strong> <small>{version}</small>
                          <div className="plug-summary">{entry.description}</div>
                        </div>
                        {entry.status !== 'not-installed' ? (
                          <small>已提供</small>
                        ) : !spec || !version ? (
                          <small>不兼容</small>
                        ) : (
                          <Button
                            disabled={!!pending}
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
                  <div className="plug-inline">
                    {results.offset > 0 && (
                      <Button onClick={() => search(Math.max(0, results.offset - 20))}>
                        上一页
                      </Button>
                    )}
                    {results.next !== null && (
                      <Button onClick={() => search(results.next!)}>下一页</Button>
                    )}
                  </div>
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
    </Dialog>
  );
}
