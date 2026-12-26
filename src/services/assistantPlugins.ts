import { nativeInvoke } from '../platform/ipc';

export const openAssistantPlugins = 'anjian-open-assistant-plugins';
export type PageSlot = 'sidebar-left' | 'sidebar-right' | 'page';
export type PluginPage = {
  name: string;
  title: string;
  version?: string;
  slot: PageSlot;
  entry?: 'sidebar.session.action';
  digest: string;
};
export type PageChoice = {
  verb: 'create' | 'cancel' | 'restore' | 'undo' | 'dismiss';
  slot: PageSlot;
};
export type PageStatus = {
  type: 'page-status';
  cardId: string;
  slot: PageSlot;
  phase: string;
  application?: string;
  bundleName?: string;
};

export type PluginRow = {
  id?: string;
  title: string;
  enabled: boolean;
  web: boolean;
  readOnly: boolean;
  phase: 'loading' | 'pending' | 'active' | 'failed' | 'unloading' | null;
};
export type PluginBundle = {
  page?: PluginPage;
  name: string;
  title: string;
  description: string;
  version?: string;
  official: boolean;
  enabled: boolean;
  removable: boolean;
  readOnly: boolean;
  install?: string;
  missing: boolean;
  issue?: string;
  market: boolean;
  community?: boolean;
  more?: boolean;
  client?: 'web' | 'web-only';
  icon?: string;
  rows: PluginRow[];
};
export const imBundle = '@xmanrui/dsh-im';
export const imNotice =
  '首次绑定可在机器人面板选择微信扫码。已绑定的账号启动服务即可。收到消息后会使用所选模型的额度。';

export function pluginSupport(bundle: PluginBundle) {
  if (bundle.page?.entry === 'sidebar.session.action')
    return {
      label: '会话侧栏',
      detail: '从会话左侧或这里打开插件的操作面板。页面不会自动读取案件或发送消息。',
    };
  if (bundle.page)
    return {
      label: '会话插件页',
      detail: '可从会话侧栏打开。此页面在独立区域运行，依赖专用服务的功能可能受限。',
    };
  if (bundle.name === imBundle) return;
  if (bundle.community !== undefined || bundle.market) return;
  if (!bundle.enabled && bundle.client === 'web' && !bundle.missing)
    return {
      label: '已停用',
      detail: '启用后检查会话入口。部分插件需要专用的客户端服务。',
    };
  if (
    bundle.enabled &&
    bundle.rows.some((r) => r.enabled && r.phase === 'pending') &&
    !bundle.rows.some((r) => r.enabled && r.phase === 'active')
  )
    return {
      label: '等待依赖',
      detail:
        '插件已启用，所需服务尚未就绪。请在下方核对组件状态。依赖原生网页服务的插件暂时无法在此运行。',
    };
  if (bundle.client === 'web-only' || (bundle.rows.length && bundle.rows.every((r) => r.web)))
    return { label: '仅限原生界面', detail: '此插件需要原生 Web 界面，案笺暂不提供该运行环境。' };
  if (bundle.client === 'web' || bundle.rows.some((r) => r.web))
    return {
      label: '界面受限',
      detail: '未发现可用的侧栏或会话页面。请核对组件开关及插件所需的服务。',
    };
}
export type PluginInventory = {
  bundles: PluginBundle[];
  market: boolean;
  indexes: { title: string; url: string; failed: boolean }[];
};
export type Discovery = {
  total: number;
  next: number | null;
  offset: number;
  categories?: { id: string; title: string }[];
  entries: {
    title: string;
    description: string;
    name: string;
    version?: string;
    spec?: string;
    registry?: string;
    status: string;
    stars?: number;
    category?: string;
    categoryId?: string;
    author?: string;
    downloads?: number;
    published?: number;
    keywords?: string[];
  }[];
};
export type CommunityQuery = {
  kind: 'community';
  text: string;
  category: string;
  order: 'popular' | 'newest' | 'relevance';
  offset: number;
  refresh?: boolean;
};
export const featured: CommunityQuery = {
  kind: 'community',
  text: '',
  category: '',
  order: 'popular',
  offset: 0,
};
type Change = {
  application: 'applied' | 'restart-required' | 'failed' | 'cancelled' | 'overridden';
  reason?: string;
  changed: boolean;
  stage: string;
};
export type PluginAction =
  | { kind: 'list' }
  | { kind: 'detail'; name: string; version?: string }
  | { kind: 'community-detail'; name: string; version: string }
  | CommunityQuery
  | { kind: 'bundle'; name: string; enabled: boolean }
  | { kind: 'row'; name: string; id: string; enabled: boolean }
  | {
      kind: 'install';
      spec: string;
      expected?: { name: string; version: string };
      registry?: string;
    }
  | { kind: 'remove'; name: string; version?: string }
  | { kind: 'indexes'; urls: string[]; previous: string[] }
  | { kind: 'search'; url: string; text: string; offset: number };

type Response = Partial<PluginInventory> & {
  scope: string;
  problem?: string;
  change?: Change;
  page?: Discovery;
  document?: string | null;
};
type PluginDriver = (caseId: string, request: PluginAction, scope?: string) => Promise<Response>;
const windows: PluginDriver = (caseId, request, scope) =>
  nativeInvoke('dsh_plugins', { caseId, request, scope });

export type PageCatalog = { scope: string; pages: PluginPage[] };
export const pluginPages = {
  async list(caseId: string) {
    const data = await nativeInvoke<PageCatalog>('dsh_plugins', {
      caseId,
      request: { kind: 'pages' },
    });
    if (!data?.scope || !Array.isArray(data.pages)) throw Error('未能读取插件入口');
    return data;
  },
  async load(caseId: string, scope: string, { name, version, digest }: PluginPage) {
    const data = await nativeInvoke<{ scope: string; client?: string }>('dsh_plugins', {
      caseId,
      scope,
      request: { kind: 'client', name, version, digest },
    });
    if (data?.scope !== scope || !data.client) throw Error('插件已变化或停用，请刷新后再试。');
    return data.client;
  },
};

const errors: Record<string, string> = {
  'detail-unavailable': '无法读取这个版本随附的插件说明。请刷新列表后重试。',
  'pnpm-missing': '找不到安装组件，请使用完整安装包修复。',
  changed: '配置已变更，请刷新后重试。',
  'read-only': '这项由系统管理，不能在此修改。',
  'build-blocked': '依赖需要额外的构建脚本授权。请在助手会话中核对脚本后再决定是否批准。',
  'operation-error': '插件管理操作未完成，请刷新列表核对状态。',
  'invalid-source': '插件源地址无效、重复或无法保存，请检查地址。',
  'search-failed': '无法读取插件索引，请检查地址、网络或索引格式。',
  'no-market': '插件索引尚未启用，请刷新列表。',
  'market-disabled': '插件市场已停用或未加载，请刷新列表并检查组件开关。',
  'market-unavailable': '无法加载社区插件目录。请检查网络后重试。',
  'already-installed': '此插件已安装。请刷新列表查看。',
  'not-bundle': '所选包没有提供可用的插件组合。',
  'unsupported-platform': '当前系统不支持此插件。',
  'unexpected-package': '下载的包与确认的名称或版本不同，安装已中止。',
  'incompatible-version': '插件与此版本的助手不兼容。',
  'invalid-spec': '请输入有效的插件包名或本地绝对路径。',
  'not-found': '未找到指定的插件包。',
  network: '无法连接插件来源，请检查网络。',
  timeout: '安装超时，请检查网络后重试。',
  'disk-full': '磁盘剩余空间不足。',
  permission: '当前用户没有安装权限。',
  integrity: '插件包完整性验证失败。',
  'bundle-in-use': '插件仍在使用，请先停用。',
  unavailable: '本机插件管理服务不可用。',
};
export const pluginError = (code?: string) =>
  errors[code ?? ''] ?? '未能完成操作，请检查插件来源和兼容性。';

export function changeNotice(result: Change) {
  switch (result.application) {
    case 'applied':
      return result.changed ? '配置已保存。已打开的会话如未更新，请重启案笺。' : '配置没有变化。';
    case 'restart-required':
      return '配置已保存，重启案笺后生效。';
    case 'overridden':
      return '已保存，但其他配置覆盖了此设置。';
    case 'cancelled':
      return '已取消安装。';
    default:
      return pluginError(result.reason);
  }
}

// A panel is bound to one account snapshot. Never retry a write based on a
// response from a previous account or keep a duplicate inventory in storage.
export class AssistantPlugins {
  private scope?: string;
  get accountScope() {
    return this.scope;
  }
  private pending?: Promise<Response>;
  constructor(
    private caseId: string,
    private driver: PluginDriver = windows,
  ) {}
  async run(request: PluginAction) {
    if (this.pending || (!this.scope && request.kind !== 'list'))
      throw Error('请等待插件列表加载完成。');
    const operation = this.driver(this.caseId, request, this.scope);
    this.pending = operation;
    try {
      const response = await operation;
      if (response.problem) throw Error(pluginError(response.problem));
      if (!response.scope || (this.scope && response.scope !== this.scope))
        throw Error('账户已切换，请重新打开插件。');
      if (request.kind === 'detail' || request.kind === 'community-detail') {
        if (response.document !== null && typeof response.document !== 'string')
          throw Error(pluginError('detail-unavailable'));
        return { document: response.document };
      }
      if (request.kind === 'search' || request.kind === 'community') {
        if (!response.page)
          throw Error(
            pluginError(request.kind === 'community' ? 'market-unavailable' : 'search-failed'),
          );
        return { page: response.page };
      }
      if (
        !response.bundles ||
        !response.indexes ||
        typeof response.market !== 'boolean' ||
        (request.kind !== 'list' && request.kind !== 'indexes' && !response.change)
      )
        throw Error(pluginError('operation-error'));
      this.scope = response.scope;
      const inventory: PluginInventory = {
        bundles: response.bundles,
        indexes: response.indexes,
        market: response.market,
      };
      return { inventory, change: response.change };
    } finally {
      this.pending = undefined;
    }
  }
}
