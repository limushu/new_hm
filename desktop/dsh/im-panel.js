// Host only the installed client's IM services in a separate frame.
import * as React from 'react';
import * as ReactDOM from 'react-dom';
import { createRoot } from 'react-dom/client';

document.documentElement.style.colorScheme = location.hash === '#dark' ? 'dark' : 'light';
const root = createRoot(document.getElementById('im'));
const pages = new Map();
const noop = () => {};
const dispose = [];
let service;
function show(key) {
  const page = pages.get(key);
  root.render(page ? React.createElement(page.component, page.props()) : service.render());
}
async function call(channel, endpoint, payload, signal) {
  if (channel !== '/api' || !/^dsh-im\/[\w.~-]+$/.test(endpoint)) throw Error('不支持的机器人请求');
  const rpcId = crypto.randomUUID();
  const res = await fetch(endpoint, {
    method: 'POST',
    credentials: 'omit',
    headers: { 'content-type': 'application/json', 'x-im-panel': '1' },
    body: JSON.stringify({ type: 'client-request', method: endpoint, payload, rpcId }),
    signal,
  });
  if (!res.ok) throw Object.assign(Error('机器人服务无法访问'), { status: res.status });
  const reply = await res.json();
  if (reply.type !== 'server-response' || reply.rpcId !== rpcId || !reply.result)
    throw Error('机器人响应无效');
  if (endpoint === 'dsh-im/weixin' && payload?.method === 'bot.access-policy.set')
    window.parent.postMessage('anjian-im-access-changed', '*');
  return reply.result;
}
const ctx = {
  connection: { rpc: { call } },
  locale: {
    register: () => noop,
    bind: () => (s) => {
      if (s === '$locale') return 'zh';
      if (s === 'DSH-IM') return '机器人账号';
      if (s === '让 DeepSeek Harness 触手可及') return '选择平台并绑定账号';
      return typeof s === 'string'
        ? s.replace(/DeepSeek Harness|Harness Host|\b(?:DSH|Harness)\b/g, '案笺')
        : s;
    },
    getLocale: () => ({ active: 'zh' }),
  },
  layout: { selectPanel: show },
  slots: {
    inject(slot, mount) {
      return ['main', 'settings.section'].includes(slot) ? mount() : noop;
    },
    register({ name, key, inject }, component) {
      if (name !== 'main') return noop;
      pages.set(key, { props: inject, component });
      return () => pages.delete(key);
    },
  },
  on: () => noop,
  effect(mount) {
    const remove = mount();
    if (typeof remove === 'function') dispose.push(remove);
    return remove;
  },
  inject(keys, mount) {
    if (keys.every((k) => Object.hasOwn(ctx, k))) ctx.effect(() => mount(ctx));
  },
  provide(id, value) {
    if (id === 'dshImClient') service = value;
  },
};
function failed() {
  document.querySelector('#failure').hidden = false;
}
window.addEventListener('error', failed);
window.addEventListener(
  'pagehide',
  () => {
    root.unmount();
    for (const remove of dispose.reverse()) remove();
  },
  { once: true },
);
window.__ModuleLoader__ = {
  load({ id, factory }) {
    if (id !== '@xmanrui/dsh-im') return failed();
    const client = factory((name) => {
      if (name === 'react') return React;
      if (name === 'react-dom') return ReactDOM;
      throw Error('当前版本缺少客户端依赖');
    });
    client.apply(ctx);
    if (service?.version !== 1) return failed();
    show();
    window.parent.postMessage('anjian-im-ready', '*');
  },
};
