// The Web client slot adapter runs exclusively inside the opaque page frame.
// Client code gets no main-window API, model access, transcript, or IM bridge.
import * as React from 'react';
import * as ReactDOM from 'react-dom';
import * as jsx from 'react/jsx-runtime';
import * as store from '@deepseek-ai/dsh-client-store';
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Button.tsx';
import { Tag } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Tag.tsx';
import { Pill } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Pill.tsx';
import { createRoot } from 'react-dom/client';

const modules = new Map([
  ['react', React],
  ['react-dom', ReactDOM],
  ['react/jsx-runtime', jsx],
  ['@deepseek-ai/dsh-client-store', store],
  ['@deepseek-ai/dsh-client-ui-primitives/client', { Button, Tag, Pill }],
]);
const noop = () => {};
const snapshot = (value) => ({ getSnapshot: () => value, subscribe: () => noop });
function storage(seed, save) {
  const data = new Map(Object.entries(seed));
  const write = (entries) => {
    const next = Object.fromEntries(entries);
    if (JSON.stringify(next).length > 262144) throw Error('插件页数据超出本机容量');
    save(next);
    data.clear();
    for (const [key, value] of entries) data.set(key, value);
  };
  return {
    get length() {
      return data.size;
    },
    key: (i) => Array.from(data.keys())[i] ?? null,
    getItem: (k) => data.get(String(k)) ?? null,
    setItem(k, v) {
      write(new Map(data).set(String(k), String(v)));
    },
    removeItem(k) {
      const next = new Map(data);
      next.delete(String(k));
      write(next);
    },
    clear() {
      write(new Map());
    },
  };
}

// The host already rendered the new-session control outside the frame.
// Compose the action occupants with the same wide/children contract inside it.
function SessionActions({ rows, close }) {
  const group = React.useRef(null);
  React.useLayoutEffect(() => {
    // A single launcher/dialog is already selected by the sidebar click.
    // Present the dialog itself. Never synthesize a click on plugin controls.
    const el = group.current;
    const launchers = el.querySelectorAll(':scope > button');
    const dialogs = el.querySelectorAll(':scope > dialog');
    if (launchers.length !== 1 || dialogs.length !== 1 || el.children.length !== 3) return;
    const dialog = dialogs[0];
    if (dialog.open) return;
    dialog.showModal();
    dialog.addEventListener('close', close);
    return () => dialog.removeEventListener('close', close);
  }, [close]);
  const children = rows.reduceRight(
    (child, row) => React.createElement(row.component, { wide: true }, child),
    React.createElement('span', { 'data-slot-children': 'sidebar.session.action', hidden: true }),
  );
  return React.createElement('div', { ref: group, className: 'session-actions' }, children);
}

async function mount(port, { source, seed, sessionId, slot, entry, theme, tokens }) {
  const tell = (type, details = {}) => port.postMessage({ type, ...details });
  let trouble = false;
  function fail() {
    if (!trouble) tell('failed');
    trouble = true;
  }
  window.addEventListener('error', fail);
  window.addEventListener('unhandledrejection', fail);
  const style = (text) => {
    const sheet = document.createElement('style');
    sheet.textContent = text;
    document.head.append(sheet);
  };
  style(
    'html,body,#page{height:100%;min-width:0}body{font:14px/1.6 "Segoe UI","Microsoft YaHei UI",sans-serif;background:var(--desk-canvas);color:var(--dsw-alias-label-primary);overflow:auto}*{box-sizing:border-box}button,input,textarea,select{font:inherit;color:inherit}button{cursor:pointer}a{color:var(--desk-action)}',
  );
  function palette(theme, tokens) {
    const doc = document.documentElement;
    doc.dataset.theme = theme;
    doc.style.colorScheme = theme;
    for (const [key, value] of Object.entries(tokens)) doc.style.setProperty(key, value);
  }
  palette(theme, tokens);
  const local = storage(seed, (values) => tell('save', { values }));
  Object.defineProperty(window, 'localStorage', { value: local });
  Object.defineProperty(window, 'sessionStorage', { value: storage({}, noop) });
  const handlers = [],
    registry = [],
    dictionaries = new Map(),
    tabs = new Map();
  const cleanup = (disposer) => {
    if (typeof disposer === 'function') handlers.push(disposer);
    return disposer ?? noop;
  };
  const effect = (fn) => {
    const result = fn(ctx);
    if (result && typeof result.next === 'function') {
      for (const handle of result) cleanup(handle);
      return noop;
    }
    return cleanup(result);
  };
  const bind =
    (ns) =>
    (key, params = {}) => {
      if (key === '$locale') return 'zh';
      const messages = dictionaries.get(ns);
      const text =
        messages?.[key] ??
        String(key)
          .split('.')
          .reduce((o, k) => o?.[k], messages) ??
        key;
      return typeof text === 'function'
        ? text(params)
        : String(text).replace(/\{(\w+)\}/g, (full, k) => params[k] ?? full);
    };
  const root = createRoot(document.getElementById('page'), { onUncaughtError: fail });
  let current;
  function display(key) {
    const item = registry.find((r) => r.name === body && (r.key ?? r.id) === key);
    if (!item) return;
    current = key;
    const t = bind(item.locale);
    const tab = { id: key, kind: tabs.get(key)?.kind ?? key, contentId: key };
    const injected = item.inject?.(sessionId, tab) ?? {};
    const state = item.store?.create?.();
    root.render(
      React.createElement(item.component, {
        key,
        sessionId,
        tab,
        active: true,
        t,
        store: state,
        ...injected,
      }),
    );
    tell('selected', { key });
  }
  const action = entry === 'sidebar.session.action';
  const body = action
    ? entry
    : slot === 'sidebar-right'
      ? 'sidebar.right.pane.tab'
      : slot === 'page'
        ? 'conversation.view'
        : 'main';
  const ctx = {
    effect,
    on(event, handler) {
      return event === 'dispose' ? cleanup(handler) : noop;
    },
    inject(keys, fn) {
      return keys.every((key) => Object.hasOwn(ctx, key)) ? effect(fn) : noop;
    },
    get: (key) => ctx[key],
    provide(key, value) {
      if (Object.hasOwn(ctx, key)) throw Error('duplicate service');
      ctx[key] = value;
      return () => {
        delete ctx[key];
      };
    },
    locale: {
      register(ns, messages) {
        dictionaries.set(ns, messages.zh ?? messages['zh-CN'] ?? messages.en ?? messages);
        return () => dictionaries.delete(ns);
      },
      bind,
      getLocale: () => ({ active: 'zh' }),
    },
    layout: {
      selectPanel: (key) => (key && key !== 'chat' ? display(key) : tell('close')),
      closePanel: () => tell('close'),
      selectedPanel: snapshot(undefined),
    },
    sidebarRightTabs: {
      register(def) {
        tabs.set(def.id, def);
        return () => tabs.delete(def.id);
      },
    },
    sidebarRight: {
      openTabs: snapshot(new Map()),
      mounted: snapshot(sessionId),
      openTab: noop,
      closeIn: noop,
    },
    slots: {
      inject(name, fn) {
        return [body, 'sidebar.panellist', 'sidebar.right.pane.tab.title'].includes(name)
          ? effect(fn)
          : noop;
      },
      register(meta, component) {
        const row = { ...meta, component };
        registry.push(row);
        return () => {
          const i = registry.indexOf(row);
          if (i >= 0) registry.splice(i, 1);
        };
      },
    },
  };
  const require = (name) => {
    if (!modules.has(name)) throw Error('Unavailable client dependency');
    return modules.get(name);
  };
  let activation;
  window.__ModuleLoader__ = {
    load({ factory, meta }) {
      const sheets = meta?.()?.stylesheets ?? {};
      for (const sheet of Object.values(sheets)) {
        const text = typeof sheet.text === 'function' ? sheet.text({}) : sheet.text;
        if (typeof text === 'string') style(text);
      }
      const client = factory(require);
      activation = Promise.resolve((client.apply ?? client.default?.apply)(ctx)).then(cleanup);
    },
  };
  // Loading occurs only after an explicit open. No eval or plugin import in
  // the embedding application. Blob URLs stay in this script-only origin.
  const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
  try {
    await new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.onload = resolve;
      script.onerror = reject;
      script.src = url;
      document.body.append(script);
    });
    await activation;
  } finally {
    URL.revokeObjectURL(url);
  }
  port.onmessage = ({ data }) => {
    if (data.type === 'select' && !action && current !== data.key) display(data.key);
    if (data.type === 'theme') palette(data.theme, data.tokens);
  };
  if (action) {
    const rows = registry
      .filter((r) => r.name === body && r.component)
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    if (!rows.length || trouble) return fail();
    style(`
      .session-actions{display:flex;align-items:center;justify-content:center;flex-wrap:wrap;gap:10px;padding:20px;min-height:100%}
      .session-actions button{border:1px solid color-mix(in srgb,currentColor 18%,transparent);background:transparent;border-radius:8px;min-height:34px}
      .session-actions > button{min-width:120px}
      .session-actions button:hover{background:color-mix(in srgb,currentColor 6%,transparent)}
      .session-actions dialog{color:inherit;background:var(--desk-canvas,Canvas);color-scheme:inherit!important;max-width:calc(100vw - 16px);scrollbar-width:thin}
      .session-actions :is(dialog,input,textarea,button){border-color:color-mix(in srgb,currentColor 19%,transparent)!important}
      .session-actions :is(input,textarea,button):focus-visible{outline:2px solid var(--desk-action,Highlight);outline-offset:1px}
      .session-actions dialog::backdrop{background:var(--desk-canvas,Canvas)}
      .session-actions dialog h2{margin:0 0 8px;font-size:17px}
      .session-actions textarea{resize:vertical}
      .session-actions :is(input,textarea,button){max-width:100%;min-width:0}
    `);
    tell('ready', { items: [{ key: body, title: '' }] });
    root.render(React.createElement(SessionActions, { rows, close: () => tell('close') }));
  } else {
    const items = registry
      .filter((r) => r.name === body && r.component)
      .flatMap((row) => {
        const key = row.key ?? row.id;
        if (typeof key !== 'string') return [];
        const link = registry.find((r) => r.name === 'sidebar.panellist' && r.id === key);
        const label = link?.label ?? row.label ?? tabs.get(key)?.title;
        const title = typeof label === 'function' ? label() : label;
        return [{ key, title: typeof title === 'string' ? title : '' }];
      });
    if (!items.length || trouble) return fail();
    tell('ready', { items });
    display(items[0].key);
  }
  window.addEventListener(
    'pagehide',
    () => {
      root.unmount();
      for (const dispose of new Set(handlers.reverse())) dispose();
      port.close();
    },
    { once: true },
  );
}
window.addEventListener('message', function init(event) {
  if (event.source !== window.parent || event.data?.type !== 'anjian-page' || !event.ports[0])
    return;
  window.removeEventListener('message', init);
  const port = event.ports[0];
  mount(port, event.data).catch(() => port.postMessage({ type: 'failed' }));
});
