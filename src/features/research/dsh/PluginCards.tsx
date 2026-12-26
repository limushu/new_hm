import {
  BookOpen,
  Bot,
  Boxes,
  ChevronRight,
  Compass,
  Download,
  Puzzle,
  Trash2,
} from 'lucide-react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import Button from '../../../components/Button';
import {
  imBundle,
  pluginError,
  pluginSupport,
  type PluginAction,
  type PluginBundle,
} from '../../../services/assistantPlugins';

export type Confirm = { title: string; detail: string; request: PluginAction };
export function PluginManual({ markdown }: { markdown: string }) {
  return (
    <div className="plug-readme">
      <h3>插件作者提供的说明</h3>
      <Markdown
        skipHtml
        remarkPlugins={[remarkGfm]}
        components={{
          img: () => null,
          a: ({ children }) => <span>{children}</span>,
        }}
      >
        {markdown}
      </Markdown>
    </div>
  );
}
type Props = {
  item: PluginBundle;
  confirm: (c: Confirm) => void;
  openMarket: () => void;
  disabled: boolean;
};

export function Artwork({ item: b }: { item: PluginBundle }) {
  const Icon =
    b.name === imBundle
      ? Bot
      : b.market || b.community !== undefined
        ? Compass
        : b.official
          ? Boxes
          : Puzzle;
  return (
    <span className="plug-art" aria-hidden="true">
      {b.icon ? <img alt="" src={b.icon} /> : <Icon size={21} />}
    </span>
  );
}

function BundleAction({ item: b, confirm, disabled, openMarket }: Props) {
  const { install, version } = b;
  const webOnly = b.rows.length > 0 && b.rows.every((r) => r.web);
  return (
    <>
      {b.community && (
        <Button className="plug-open" disabled={disabled} onClick={openMarket}>
          打开市场
        </Button>
      )}
      {b.missing && install && version ? (
        <Button
          icon={Download}
          disabled={disabled}
          onClick={() =>
            confirm({
              title: '安装并启用 ' + b.title,
              detail: install,
              request: { kind: 'install', spec: install, expected: { name: b.name, version } },
            })
          }
        >
          安装
        </Button>
      ) : (
        (!webOnly || b.enabled) && (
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
    </>
  );
}

export function PluginItem(props: Props & { open: () => void }) {
  const { item: b, open } = props;
  const support = pluginSupport(b);
  const failed = b.issue || b.rows.some((r) => r.enabled && r.phase === 'failed');
  const state = failed
    ? '加载异常'
    : b.missing
      ? '待安装'
      : !support &&
          b.enabled &&
          b.rows.length &&
          !b.rows.some((r) => r.enabled && r.phase === 'active')
        ? '未运行'
        : '';
  return (
    <div className="plug-item plug-line">
      <button type="button" className="plug-info" onClick={open} aria-label={b.title + ' 详情'}>
        <Artwork item={b} />
        <span>
          <span className="plug-title">
            {b.title}
            {support && <small className="plug-label">{support.label}</small>}
            {state && <small className={failed ? 'plug-error' : 'plug-label'}>{state}</small>}
            <ChevronRight size={14} />
          </span>
          <span className="plug-summary">{b.description || b.name}</span>
        </span>
      </button>
      <BundleAction {...props} />
    </div>
  );
}

export function PluginDetail(
  props: Props & {
    robot?: React.ReactNode;
    openPage?: (name: string) => void;
    document: string | null | undefined;
    read: () => void;
  },
) {
  const { item: b, confirm, disabled, read, document: markdown } = props;
  const support = pluginSupport(b);
  return (
    <article className="plug-details">
      <div className="plug-line">
        <Artwork item={b} />
        <div className="plug-detail-title">
          <h2>{b.title}</h2>
          <small>
            {b.official ? '内置插件' : '已安装插件'}
            {b.version && ' · v' + b.version}
          </small>
        </div>
        <BundleAction {...props} />
      </div>
      <p>{b.description}</p>
      {b.issue && <p className="plug-error">{pluginError(b.issue)}</p>}
      {b.name === imBundle && props.robot}
      {b.page && props.openPage && (
        <button
          type="button"
          className="page-primary"
          disabled={disabled}
          onClick={() => props.openPage?.(b.name)}
        >
          打开页面
        </button>
      )}
      {support && (
        <div className="plug-support">
          <h3>{support.label}</h3>
          <p>{support.detail}</p>
        </div>
      )}
      <section>
        <h3>包含的组件</h3>
        {b.rows.length === 0 && <small>此插件未列出独立组件。</small>}
        {b.rows.map((r, i) => (
          <div key={r.id ?? i} className="plug-inline plug-part">
            <span>{r.title}</span>
            <small>
              {r.web
                ? '原生 Web 界面'
                : !b.enabled || !r.enabled
                  ? '已停用'
                  : r.phase === 'active'
                    ? '已加载'
                    : r.phase === 'failed'
                      ? '加载异常'
                      : r.phase === 'pending'
                        ? '等待依赖'
                        : r.phase === 'loading'
                          ? '加载中'
                          : '未运行'}
            </small>
            {r.id && !r.readOnly && !r.web && (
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
            )}
          </div>
        ))}
      </section>
      <section>
        <h3>来源信息</h3>
        <div className="plug-inline plug-part">
          <span>{b.name}</span>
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
      </section>
      {!b.missing && (
        <section>
          {markdown === undefined ? (
            <Button icon={BookOpen} disabled={disabled} onClick={read}>
              查看使用说明
            </Button>
          ) : markdown ? (
            <PluginManual markdown={markdown} />
          ) : (
            <small>此版本未随附使用说明。</small>
          )}
        </section>
      )}
    </article>
  );
}
