import {
  Bot,
  BookOpen,
  Boxes,
  Brain,
  ChartNoAxesColumn,
  ChevronRight,
  CodeXml,
  Database,
  Download,
  Eye,
  FileText,
  GitBranch,
  Globe,
  LayoutGrid,
  MessagesSquare,
  Mic,
  Palette,
  Puzzle,
  Search,
  ShieldCheck,
  Star,
  Store,
  Workflow,
  Wrench,
  X,
  type LucideIcon,
} from 'lucide-react';
import Button from '../../../components/Button';
import {
  imBundle,
  imNotice,
  type CommunityQuery,
  type Discovery,
} from '../../../services/assistantPlugins';
import { PluginManual, type Confirm } from './PluginCards';

export type MarketEntry = Discovery['entries'][number];
type Actions = {
  disabled: boolean;
  confirm: (c: Confirm) => void;
  openInstalled: (name: string) => void;
};
const artwork: Record<string, LucideIcon> = {
  ui: LayoutGrid,
  theme: Palette,
  usage: ChartNoAxesColumn,
  model: Brain,
  identity: MessagesSquare,
  session: MessagesSquare,
  memory: Database,
  tools: Wrench,
  browser: Globe,
  vision: Eye,
  voice: Mic,
  docs: FileText,
  skill: BookOpen,
  workflow: Workflow,
  git: GitBranch,
  notify: MessagesSquare,
  dev: CodeXml,
  security: ShieldCheck,
  remote: Globe,
  market: Store,
  agi: Boxes,
};

function Artwork({ entry }: { entry: MarketEntry }) {
  const id = entry.categoryId ?? '';
  const Icon = entry.name === imBundle ? Bot : Object.hasOwn(artwork, id) ? artwork[id] : Puzzle;
  return (
    <span className="plug-art" aria-hidden="true">
      <Icon size={19} />
    </span>
  );
}

function Action({ entry, disabled, confirm, openInstalled }: Actions & { entry: MarketEntry }) {
  const { spec, version, registry } = entry;
  if (entry.status !== 'not-installed')
    return (
      <Button variant="ghost" onClick={() => openInstalled(entry.name)} disabled={disabled}>
        {entry.status === 'provided' ? '已提供' : '已安装'} <ChevronRight size={14} />
      </Button>
    );
  if (!spec || !version) return <small>不兼容</small>;
  return (
    <Button
      disabled={disabled}
      onClick={() =>
        confirm({
          title: '安装并启用 ' + entry.title,
          detail: [spec, registry].filter(Boolean).join(' · '),
          request: { kind: 'install', spec, registry, expected: { name: entry.name, version } },
        })
      }
    >
      安装
    </Button>
  );
}

function Meta({ entry }: { entry: MarketEntry }) {
  return (
    <small className="plug-meta">
      {entry.category && <span>{entry.category}</span>}
      {entry.author && <span>{entry.author}</span>}
      {entry.version && <span>v{entry.version}</span>}
      {entry.stars != null && (
        <span title="GitHub 星标">
          <Star size={12} />
          {entry.stars.toLocaleString()}
        </span>
      )}
      {entry.downloads != null && (
        <span title="近 30 天下载量">
          <Download size={12} />
          {entry.downloads.toLocaleString()}
        </span>
      )}
    </small>
  );
}

export function MarketDetail({
  entry,
  manual,
  read,
  ...actions
}: Actions & {
  entry: MarketEntry;
  manual?: string | null;
  read: (name: string, version: string) => void;
}) {
  const { name, version } = entry;
  return (
    <article className="plug-market-detail">
      <div className="plug-line">
        <Artwork entry={entry} />
        <div className="plug-entry-title">
          <h2>{entry.title}</h2>
          <small>{name}</small>
        </div>
        <Action entry={entry} {...actions} />
      </div>
      <p>{entry.description || '作者未提供简短介绍。'}</p>
      <Meta entry={entry} />
      {entry.published ? (
        <small>版本发布日期　{new Date(entry.published * 1000).toLocaleDateString('zh-CN')}</small>
      ) : null}
      {!!entry.keywords?.length && <small>关键词　{entry.keywords.join(' · ')}</small>}
      <div className="plug-support">
        {name === imBundle
          ? imNotice
          : '此插件由社区提供。依赖原生 Web 页面的插件在案笺中可能没有操作入口。'}
      </div>
      {manual ? (
        <PluginManual markdown={manual} />
      ) : manual === null ? (
        <small>这个版本没有提供可读取的使用说明。</small>
      ) : (
        version && (
          <Button icon={BookOpen} disabled={actions.disabled} onClick={() => read(name, version)}>
            查看使用说明
          </Button>
        )
      )}
    </article>
  );
}

export function MarketFilters({
  results,
  browse,
  term,
  setTerm,
  visit,
  disabled,
}: {
  results?: Discovery;
  browse: CommunityQuery;
  term: string;
  setTerm: (s: string) => void;
  visit: (query: CommunityQuery) => void;
  disabled: boolean;
}) {
  const search = (text: string) =>
    visit({
      ...browse,
      text: text.trim(),
      offset: 0,
      order: text.trim() ? 'relevance' : 'popular',
    });
  const categories = results?.categories ?? [];
  const change = (category: string) => visit({ ...browse, text: term.trim(), category, offset: 0 });
  const picks = ['notify', 'docs', 'workflow', 'tools', 'voice', 'usage', 'skill'];
  const quick = picks.map((id) => categories.find((c) => c.id === id)).filter((c) => !!c);
  return (
    <>
      <div className="plug-inline plug-market-search">
        <label className="plug-search">
          <Search size={16} />
          <input
            aria-label="搜索社区插件"
            placeholder="搜索名称或用途，如微信、翻译、文档"
            maxLength={200}
            value={term}
            onChange={(e) => setTerm(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                e.preventDefault();
                search(term);
              }
            }}
          />
          {term && (
            <button
              type="button"
              aria-label="清除市场搜索"
              disabled={disabled}
              onClick={() => {
                setTerm('');
                if (browse.text) search('');
              }}
            >
              <X size={15} />
            </button>
          )}
        </label>
        <Button disabled={disabled} onClick={() => search(term)}>
          搜索
        </Button>
      </div>
      {results && (
        <>
          {quick.length > 0 && (
            <div className="plug-categories" role="group" aria-label="按用途浏览">
              <button
                type="button"
                aria-pressed={!browse.category}
                disabled={disabled}
                onClick={() => change('')}
              >
                全部
              </button>
              {quick.map((c) => (
                <button
                  type="button"
                  key={c.id}
                  aria-pressed={browse.category === c.id}
                  disabled={disabled}
                  onClick={() => change(c.id)}
                >
                  {c.title}
                </button>
              ))}
            </div>
          )}
          <div className="plug-filters">
            <select
              aria-label="市场分类"
              disabled={disabled}
              value={browse.category}
              onChange={(e) => change(e.target.value)}
            >
              <option value="">全部分类</option>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.title}
                </option>
              ))}
            </select>
            <select
              aria-label="市场排序"
              disabled={disabled}
              value={browse.order}
              onChange={(e) =>
                visit({ ...browse, order: e.target.value as CommunityQuery['order'], offset: 0 })
              }
            >
              <option value="popular">最受欢迎</option>
              <option value="newest">最近发布</option>
              <option value="relevance">相关度</option>
            </select>
            <small>{results.total.toLocaleString()} 个插件</small>
          </div>
        </>
      )}
    </>
  );
}

export function CatalogEntries({
  results,
  navigate,
  show,
  ...actions
}: Actions & {
  results: Discovery;
  navigate: (offset: number) => void;
  show?: (entry: MarketEntry) => void;
}) {
  return (
    <div className="plug-scroll plug-results" key={results.offset}>
      {results.total === 0 && <p className="plug-empty">没有匹配的插件，试试其他名称或分类。</p>}
      {results.entries.map((entry) => (
        <div key={entry.name} className="plug-line plug-listing">
          <Artwork entry={entry} />
          <div>
            {show ? (
              <button
                type="button"
                className="plug-entry-open"
                aria-label={entry.title + ' 详情'}
                disabled={actions.disabled}
                onClick={() => show(entry)}
              >
                {entry.title}
              </button>
            ) : (
              <strong>{entry.title}</strong>
            )}
            <div className="plug-summary">
              {entry.description || (show ? '点击查看插件详情' : '作者未提供简介')}
            </div>
            <Meta entry={entry} />
          </div>
          <Action entry={entry} {...actions} />
        </div>
      ))}
      {(results.offset > 0 || results.next != null) && (
        <div className="plug-inline plug-pagination">
          <Button
            disabled={actions.disabled || !results.offset}
            onClick={() => navigate(Math.max(0, results.offset - 20))}
          >
            上一页
          </Button>
          <small>
            {Math.floor(results.offset / 20) + 1} / {Math.ceil(results.total / 20)}
          </small>
          <Button
            disabled={actions.disabled || results.next == null}
            onClick={() => results.next != null && navigate(results.next)}
          >
            下一页
          </Button>
        </div>
      )}
    </div>
  );
}
