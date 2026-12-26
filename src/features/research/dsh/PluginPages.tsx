import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowLeft, LoaderCircle, RotateCw, X } from 'lucide-react';
import PaneResize from '../../../components/PaneResize';
import {
  pluginPages,
  type PageCatalog,
  type PageChoice,
  type PageSlot,
  type PluginPage,
  type PageStatus,
} from '../../../services/assistantPlugins';
import './plugin-pages.css';

const slots = { 'sidebar-left': '左侧栏', page: '会话标签页', 'sidebar-right': '右侧栏' };
const labels: Record<string, string> = {
  creating: '正在后台创建，可以继续对话',
  installing: '正在校验并安装页面',
  failed: '创建未完成，可重新尝试',
  installed: '已安装',
  kept: '已安装',
  removed: '已移除',
  interrupted: '上次创建已中断',
  unconfirmed: '尚无法确认安装结果',
  cancelled: '已取消创建',
  dismissed: '已忽略方案',
};
export type PageActions = {
  states: Map<string, PageStatus>;
  act: (message: string, choice: PageChoice) => Promise<void>;
  open: (name: string) => void;
  loading: boolean;
  missing: (name: string) => boolean;
};

export function PageControls({
  message,
  location,
  actions,
}: {
  message: string;
  location: PageSlot;
  actions: PageActions;
}) {
  const [slot, choose] = useState(actions.states.get(message)?.slot ?? location);
  const [pending, setPending] = useState(false);
  const [error, report] = useState('');
  const state = actions.states.get(message);
  const phase = state?.phase;
  const offer = !phase || ['failed', 'cancelled', 'interrupted', 'unconfirmed'].includes(phase);
  const installed = phase === 'installed' || phase === 'kept';
  async function decide(verb: PageChoice['verb']) {
    setPending(true);
    report('');
    try {
      await actions.act(message, { verb, slot });
    } catch (e) {
      report(e instanceof Error ? e.message : '页面操作未完成，请重试。');
    } finally {
      setPending(false);
    }
  }
  return (
    <div className="page-controls" onClick={(e) => e.stopPropagation()}>
      {phase && (
        <small role="status">
          {['creating', 'installing'].includes(phase) && (
            <LoaderCircle size={14} className="dsh-loading" />
          )}
          {labels[phase] ?? '请刷新插件列表核对状态'}
          {state?.slot && ' · ' + slots[state.slot]}
          {state?.application === 'restart-required'
            ? ' · 重启后生效'
            : state?.application === 'failed'
              ? ' · 加载失败，请检查插件组件'
              : ''}
        </small>
      )}
      {offer && (
        <small>
          点击后会使用当前模型额度生成并安装本机插件，可能需要几分钟。只创建你信任的方案。
        </small>
      )}
      <div>
        {offer && (
          <>
            <select
              value={slot}
              disabled={pending}
              aria-label="页面位置"
              onChange={(e) => choose(e.target.value as PageSlot)}
            >
              {Object.entries(slots).map(([key, label]) => (
                <option value={key} key={key}>
                  {label}
                </option>
              ))}
            </select>
            <button type="button" disabled={pending} onClick={() => void decide('dismiss')}>
              暂不创建
            </button>
            <button
              className="page-primary"
              type="button"
              disabled={pending}
              onClick={() => void decide('create')}
            >
              {pending ? '正在提交…' : phase ? '重新创建' : '创建'}
            </button>
          </>
        )}
        {phase === 'creating' && (
          <button type="button" disabled={pending} onClick={() => void decide('cancel')}>
            取消创建
          </button>
        )}
        {installed && state?.bundleName && (
          <>
            <button type="button" disabled={pending} onClick={() => void decide('undo')}>
              移除页面
            </button>
            <button
              type="button"
              className="page-primary"
              disabled={pending}
              onClick={() => actions.open(state.bundleName!)}
            >
              {actions.loading ? '读取入口…' : '打开页面'}
            </button>
          </>
        )}
        {phase === 'removed' && (
          <button type="button" disabled={pending} onClick={() => void decide('restore')}>
            恢复安装
          </button>
        )}
      </div>
      {installed && !actions.loading && state?.bundleName && actions.missing(state.bundleName) && (
        <small role="alert">未发现可用入口。请在插件详情核对安装和启用状态。</small>
      )}
      {error && <small role="alert">{error}</small>}
    </div>
  );
}

export function usePluginPages(caseId: string, visible: boolean, session?: string) {
  const [catalog, save] = useState<PageCatalog>();
  const [selected, select] = useState<string>();
  const [states, decide] = useState(new Map<string, PageStatus>());
  const [error, report] = useState('');
  const [loading, wait] = useState(false);
  const request = useRef(0);
  const [titles, rename] = useState<Record<string, string>>({});
  const [revision, reload] = useState(0);
  const force = useRef(false);
  const refresh = () => {
    force.current = true;
    reload((n) => n + 1);
  };
  const update = (next: PageCatalog) => {
    request.current++;
    force.current = false;
    save(next);
    wait(false);
    report('');
    select((name) => (next.pages.some((p) => p.name === name) ? name : undefined));
  };
  useEffect(() => {
    if (!visible && !force.current) {
      wait(false);
      return;
    }
    const id = ++request.current;
    wait(true);
    report('');
    const timer = window.setTimeout(function query() {
      if (id !== request.current) return;
      void pluginPages
        .list(caseId)
        .then((data) => {
          if (id === request.current) update(data);
        })
        .catch(() => {
          if (id !== request.current) return;
          report('插件入口未能加载');
          wait(false);
        });
    }, 150);
    return () => {
      window.clearTimeout(timer);
      request.current++;
    };
  }, [caseId, visible, revision]);
  useEffect(() => {
    if (selected && !visible) select(undefined);
  }, [session]);
  const status = (entry: PageStatus, restore: boolean) => {
    decide((prev) => new Map(prev).set(entry.cardId, entry));
    if (!restore && ['installed', 'removed', 'kept'].includes(entry.phase)) refresh();
  };
  const pages = (catalog?.pages ?? []).map((p) => {
    const receipt = Array.from(states.values()).find((v) => v.bundleName === p.name);
    return {
      ...p,
      title: titles[p.digest] ?? p.title,
      slot: p.entry ? p.slot : (receipt?.slot ?? p.slot),
    };
  });
  function open(name: string) {
    if (!pages.some((p) => p.name === name)) refresh();
    select(name);
  }
  return {
    pages,
    states,
    status,
    refresh,
    update,
    open,
    loading,
    error,
    missing: (name: string) => !!error || (!!catalog && !pages.some((p) => p.name === name)),
    scope: catalog?.scope,
    active: pages.find((p) => p.name === selected),
    title: (digest: string, text: string) => rename((prev) => ({ ...prev, [digest]: text })),
    close: () => select(undefined),
    reset() {
      decide(new Map());
      select(undefined);
    },
  };
}

function themeOf(host: HTMLElement) {
  const style = getComputedStyle(host);
  const tokens: Record<string, string> = {};
  for (const name of Array.from(style))
    if (name.startsWith('--dsw-') || name === '--desk-canvas' || name === '--desk-action')
      tokens[name] = style.getPropertyValue(name);
  return { theme: document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light', tokens };
}

type Nav = { key: string; title: string };
const memoryKey = (scope: string, page: PluginPage, session?: string) =>
  'anjian.page.' +
  JSON.stringify([scope, page.name, page.slot === 'sidebar-left' ? null : session]);
function stored(key: string) {
  const values = JSON.parse(localStorage.getItem(key) ?? '{}');
  return values && typeof values === 'object' && !Array.isArray(values) ? values : {};
}

export function PluginSurface({
  caseId,
  scope,
  session,
  page,
  close,
  title,
  side,
}: {
  caseId: string;
  scope: string;
  session?: string;
  page: PluginPage;
  close: () => void;
  title: (digest: string, title: string) => void;
  side: boolean;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const channel = useRef<MessagePort | undefined>(undefined);
  const [error, report] = useState('');
  const [warning, warn] = useState('');
  const [views, show] = useState<Nav[]>([]);
  const [active, activate] = useState('');
  const [retry, again] = useState(0);
  const current = useRef({ close, title });
  current.current = { close, title };
  const { digest, name, slot, version, entry } = page;
  const scoped = slot !== 'sidebar-left' ? session : undefined;
  useLayoutEffect(() => {
    const node = frame.current!;
    let stopped = false;
    report('');
    warn('');
    show([]);
    if (slot !== 'sidebar-left' && !scoped) {
      report('此页面需要关联会话，请先打开一条历史会话或发送首条消息。');
      return;
    }
    const key = memoryKey(scope, page, scoped);
    let initialized = false;
    const timeout = window.setTimeout(() => report('页面加载超时，请重试。'), 30000);
    const { port1, port2 } = new MessageChannel();
    channel.current = port1;
    const observer = new MutationObserver(() =>
      port1.postMessage({ type: 'theme', ...themeOf(node) }),
    );
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });
    port1.onmessage = ({ data }) => {
      if (stopped || !data || typeof data !== 'object') return;
      if (data.type === 'failed') {
        clearTimeout(timeout);
        report('插件未能显示页面。请检查是否需要专用客户端组件或后台服务。');
      }
      if (data.type === 'close') current.current.close();
      if (data.type === 'ready' && Array.isArray(data.items)) {
        const list: Nav[] = data.items
          .slice(0, 24)
          .filter((r: Nav) => typeof r?.key === 'string' && typeof r.title === 'string')
          .map((r: Nav) => ({ key: r.key.slice(0, 250), title: r.title.slice(0, 70) }));
        if (list.length) {
          clearTimeout(timeout);
          show(list);
          if (list[0].title)
            current.current.title(
              digest,
              list[0].title.replace(/\b(?:DeepSeek Harness|DSH)\b/gi, '助手'),
            );
        }
      }
      if (data.type === 'selected' && typeof data.key === 'string') activate(data.key);
      if (data.type === 'save') {
        try {
          if (
            !data.values ||
            typeof data.values !== 'object' ||
            Array.isArray(data.values) ||
            !Object.values(data.values).every((v) => typeof v === 'string')
          )
            throw Error();
          const json = JSON.stringify(data.values);
          if (json.length > 262144) throw Error();
          localStorage.setItem(key, json);
        } catch {
          warn('本次修改无法保存在本机。');
        }
      }
    };
    const load = async () => {
      if (initialized) {
        report('页面导航已停止，请重新打开。');
        return;
      }
      initialized = true;
      try {
        const source = await pluginPages.load(caseId, scope, {
          name,
          digest,
          version,
          slot,
          title: page.title,
        });
        if (stopped) return;
        node.contentWindow?.postMessage(
          {
            type: 'anjian-page',
            source,
            slot,
            entry,
            sessionId: scoped,
            ...themeOf(node),
            seed: stored(key),
          },
          '*',
          [port2],
        );
      } catch {
        clearTimeout(timeout);
        if (!stopped) report('无法读取此插件版本。请检查是否已停用、更新或移除。');
      }
    };
    node.addEventListener('load', load);
    node.src = 'https://anjian-page.localhost/';
    return () => {
      stopped = true;
      clearTimeout(timeout);
      observer.disconnect();
      node.removeEventListener('load', load);
      port1.close();
      port2.close();
    };
  }, [caseId, scope, scoped, digest, name, version, slot, entry, retry]);
  return (
    <section
      className={'plugin-surface' + (side ? ' as-side ca-inspector' : '')}
      aria-label="插件页面"
    >
      {side && <PaneResize pane="inspector" />}
      <header>
        <button type="button" onClick={close} aria-label="返回对话">
          <ArrowLeft size={16} />
        </button>
        <strong>{page.title}</strong>
        {views.length > 1 && (
          <select
            aria-label="切换页面"
            value={active}
            onChange={(e) => channel.current?.postMessage({ type: 'select', key: e.target.value })}
          >
            {views.map((v) => (
              <option key={v.key} value={v.key}>
                {v.title || v.key}
              </option>
            ))}
          </select>
        )}
        <button type="button" aria-label="重新加载页面" onClick={() => again((n) => n + 1)}>
          <RotateCw size={15} />
        </button>
        <button type="button" aria-label="关闭插件页面" onClick={close}>
          <X size={16} />
        </button>
      </header>
      {warning && <span role="alert">{warning}</span>}
      {error ? <p role="alert">{error}</p> : !views.length && <p role="status">正在打开页面…</p>}
      <iframe
        key={retry}
        ref={frame}
        title={page.title}
        sandbox={entry ? 'allow-scripts allow-forms' : 'allow-scripts'}
        referrerPolicy="no-referrer"
        hidden={!!error || !views.length}
      />
    </section>
  );
}
