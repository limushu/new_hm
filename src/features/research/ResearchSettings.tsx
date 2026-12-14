import { useEffect, useState, type ReactNode } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Eye,
  EyeOff,
  KeyRound,
  LogIn,
  Network,
  Server,
  SlidersHorizontal,
  Workflow,
} from 'lucide-react';
import Button from '../../components/Button';
import Dialog from '../../components/Dialog';
import Select from '../../components/Select';
import { useAction } from '../../components/useAction';
import { nativeRuntime } from '../../services/repository';
import { invoke, labels, modelProfile, status, type Provider } from './research';
import { modelChat, officialChat, type Access, type ModelStatus } from '../../services/modelChat';
import { errorMessage } from '../../services/errors';
import ChatGptSettings from './ChatGptSettings';
import './model-settings.css';

export type ServiceId = Provider | 'zhihe-main';
const serviceInfo = {
  chatgpt: { name: 'ChatGPT', method: '个人套餐 · 本机代理', icon: LogIn },
  deepseek: { name: 'DeepSeek', method: 'API 密钥', icon: KeyRound },
  openai: { name: 'OpenAI API', method: 'API 密钥', icon: KeyRound },
  compatible: { name: labels.compatible, method: '兼容接口 · 可连接本地模型', icon: Server },
  'zhihe-main': { name: '智合', method: '主站账号 · 直连', icon: Network },
  zhihe: { name: '智合数字员工', method: 'MCP 服务 · 接入令牌', icon: Workflow },
} satisfies Record<ServiceId, { name: string; method: string; icon: typeof KeyRound }>;
const connectionLabels: Record<ModelStatus, string> = {
  ready: '已连接',
  closed: '未连接',
  configure: '待配置',
  login: '等待登录',
  loading: '连接中',
  unsupported: '当前平台不支持',
};
type ServiceRow = { id: ServiceId; state: ModelStatus | 'unknown'; model?: string | null };
async function listServices(): Promise<ServiceRow[]> {
  const [capabilities, research] = await Promise.allSettled([modelChat.catalog(), status()]);
  if (capabilities.status === 'rejected' && research.status === 'rejected')
    throw capabilities.reason;
  const drivers = capabilities.status === 'fulfilled' ? new Map(capabilities.value) : null;
  const ids = Object.keys(serviceInfo) as ServiceId[];
  return Promise.all(
    ids.map(async (id): Promise<ServiceRow> => {
      if (id === 'zhihe')
        return {
          id,
          state:
            research.status === 'rejected'
              ? 'unknown'
              : !research.value.installed
                ? 'unsupported'
                : research.value.configured
                  ? 'ready'
                  : 'configure',
        };
      if (!drivers) return { id, state: 'unknown' };
      if (!drivers.get(id)?.installed) return { id, state: 'unsupported' };
      try {
        const access = await modelChat.status(id);
        return { id, state: access.status, model: access.status === 'ready' ? access.model : null };
      } catch {
        return { id, state: 'unknown' };
      }
    }),
  );
}
function useServiceList(showDirectory: boolean) {
  const [rows, setRows] = useState<ServiceRow[]>([]);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let live = true;
    setError('');
    void listServices().then(
      (items) => {
        if (live) setRows(items);
      },
      (reason) => {
        if (live) setError(errorMessage(reason));
      },
    );
    return () => {
      live = false;
    };
  }, [retry, showDirectory]);
  return { rows, error, retryLoad: () => setRetry((value) => value + 1) };
}
function ServiceList({
  open,
  directory,
}: {
  open: (id: ServiceId) => void;
  directory: ReturnType<typeof useServiceList>;
}) {
  const { rows, error, retryLoad } = directory;
  if (error)
    return (
      <div role="alert">
        {error}{' '}
        <Button variant="ghost" onClick={retryLoad}>
          重新读取
        </Button>
      </div>
    );
  if (!rows.length)
    return (
      <p role="status" className="field-hint">
        正在读取本机连接…
      </p>
    );
  return (
    <div className="model-directory">
      {(['主办模型', '法律研究'] as const).map((group) => (
        <section key={group} aria-label={group}>
          <h3>{group}</h3>
          {rows
            .filter(({ id }) => id.startsWith('zhihe') === (group === '法律研究'))
            .map(({ id, state, model }) => {
              const { name, method, icon: Icon } = serviceInfo[id];
              return (
                <button
                  key={id}
                  type="button"
                  className="model-service-row"
                  disabled={state === 'unsupported'}
                  onClick={() => open(id)}
                >
                  <Icon size={19} aria-hidden="true" />
                  <span className="model-service-name">
                    <strong>{name}</strong>
                    <small>{model || method}</small>
                  </span>
                  <span className="model-connection-state" data-ready={state === 'ready'}>
                    {state === 'unknown' ? '状态待核实' : connectionLabels[state]}
                  </span>
                  <ChevronRight size={15} aria-hidden="true" />
                </button>
              );
            })}
        </section>
      ))}
    </div>
  );
}

export function ConnectionDialog({
  onClose,
  initialProvider,
}: {
  onClose: () => void;
  initialProvider?: ServiceId;
}) {
  const [selected, setSelected] = useState<ServiceId | undefined>(initialProvider);
  const directory = useServiceList(!selected);
  if (!selected)
    return (
      <Dialog
        title="模型与服务"
        className="model-settings-dialog"
        showFooter={false}
        onClose={onClose}
      >
        <ServiceList open={setSelected} directory={directory} />
      </Dialog>
    );
  const back = (
    <nav aria-label="切换模型供应商" className="model-provider-switch">
      <Button
        className="model-directory-back"
        variant="ghost"
        icon={ChevronLeft}
        onClick={() => setSelected(undefined)}
      >
        所有服务
      </Button>
      {directory.rows.map(({ id, state }) => (
        <button
          type="button"
          key={id}
          aria-pressed={selected === id}
          disabled={state === 'unsupported'}
          title={state === 'unsupported' ? connectionLabels.unsupported : undefined}
          onClick={() => setSelected(id)}
        >
          {serviceInfo[id].name}
        </button>
      ))}
    </nav>
  );
  if (selected === 'chatgpt') return <ChatGptSettings onClose={onClose} back={back} />;
  if (selected === 'zhihe-main') return <WebsiteSettings onClose={onClose} back={back} />;
  return <CredentialSettings key={selected} onClose={onClose} provider={selected} back={back} />;
}
function WebsiteSettings({ onClose, back }: { onClose: () => void; back: ReactNode }) {
  const [access, setAccess] = useState<Access | null>(null);
  const [readError, setReadError] = useState('');
  const action = useAction();
  useEffect(() => {
    let live = true;
    async function refresh() {
      try {
        const a = await modelChat.status(officialChat.id);
        if (live) {
          setAccess(a);
          setReadError('');
        }
      } catch (e) {
        if (live) setReadError(errorMessage(e));
      }
    }
    void refresh();
    window.addEventListener('focus', refresh);
    const timer = window.setInterval(refresh, 2500);
    return () => {
      live = false;
      window.clearInterval(timer);
      window.removeEventListener('focus', refresh);
    };
  }, []);
  const connected = access?.status === 'ready';
  return (
    <Dialog title="智合账号" className="model-settings-dialog" onClose={onClose} showFooter={false}>
      <fieldset disabled={action.busy}>{back}</fieldset>
      <div className="model-account-line">
        <Network size={20} />
        <div>
          <strong>主站普通对话与研究</strong>
          <small>主站账号 · 直连</small>
        </div>
        <span className="model-connection-state" data-ready={connected}>
          {access ? connectionLabels[access.status] : '正在读取'}
        </span>
      </div>
      <Button
        variant={connected ? 'secondary' : 'primary'}
        disabled={action.busy || !access || access.status === 'unsupported'}
        onClick={() =>
          void action.run(async () => {
            if (connected) await modelChat.disconnect(officialChat.id);
            else await modelChat.connect(officialChat.id);
            setAccess(await modelChat.status(officialChat.id));
          })
        }
      >
        {connected ? '断开本机连接' : '登录智合'}
      </Button>
      {(action.error || readError) && (
        <p role="alert" className="error-message">
          {action.error || readError}
        </p>
      )}
    </Dialog>
  );
}
function CredentialSettings({
  onClose,
  provider,
  back,
}: {
  onClose: () => void;
  provider: Exclude<Provider, 'chatgpt'>;
  back: ReactNode;
}) {
  const [endpoint, setEndpoint] = useState('');
  const [token, setToken] = useState('');
  const [models, setModels] = useState<string[]>([]);
  const [model, setModel] = useState('');
  const [current, setCurrent] = useState('');
  const [showToken, setShowToken] = useState(false);
  const [loading, setLoading] = useState(true);
  const [savedEndpoint, setSavedEndpoint] = useState('');
  const a = useAction();
  useEffect(() => {
    let live = true;
    setCurrent('');
    setToken('');
    setEndpoint('');
    setModel('');
    setModels([]);
    a.setError('');
    const q =
      provider === 'zhihe'
        ? status().then((v) => (v.configured ? '已连接' : ''))
        : modelProfile(provider).then((p) => {
            if (live && p && provider === 'compatible') {
              setEndpoint(p.endpoint);
              setSavedEndpoint(p.endpoint);
              setModel(p.model);
            }
            return p?.model;
          });
    void q
      .then((v) => {
        if (live) setCurrent(v ?? '');
      })
      .catch((e) => {
        if (live) a.setError(errorMessage(e));
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [provider]);
  return (
    <Dialog
      title={serviceInfo[provider].name}
      className="model-settings-dialog"
      onClose={onClose}
      submitLabel={
        provider === 'compatible'
          ? '保存连接'
          : provider !== 'zhihe' && !models.length
            ? '读取可用模型'
            : '验证并保存'
      }
      submitDisabled={
        loading ||
        a.busy ||
        (provider === 'compatible'
          ? !endpoint.trim() || !model.trim()
          : provider === 'zhihe'
            ? !token.trim() || !endpoint.trim()
            : !token.trim() && !current)
      }
      onSubmit={async () => {
        if (provider === 'zhihe') await invoke('research_configure', { endpoint, token });
        else if (provider === 'compatible')
          await invoke('research_model_save', { provider, token, endpoint, model });
        else if (!models.length) {
          const list = await invoke<string[]>('research_models', { provider, token });
          if (!list.length) throw new Error('此凭据没有可用模型');
          setModels(list);
          setModel(
            list.includes(current)
              ? current
              : (list.find((id) => /flash|gpt-4o-mini/i.test(id)) ?? list[0]),
          );
          return false;
        } else await invoke('research_model_save', { provider, token, model });
      }}
    >
      <fieldset disabled={a.busy}>{back}</fieldset>
      <div className="model-account-line">
        <KeyRound size={19} />
        <div>
          <strong>{serviceInfo[provider].method}</strong>
          <small>{loading ? '正在读取' : current || (a.error ? '状态待核实' : '尚未配置')}</small>
        </div>
      </div>
      {provider === 'compatible' && (
        <>
          <label>
            模型服务地址
            <input
              type="url"
              value={endpoint}
              onChange={(e) => setEndpoint(e.target.value)}
              placeholder="服务方提供的 API 基础地址"
              autoComplete="off"
            />
          </label>
          <label>
            模型名称
            <input
              value={model}
              onChange={(e) => setModel(e.target.value)}
              placeholder="填写服务方提供的模型标识"
            />
          </label>
          <p className="field-hint">
            适用于获准使用的 Chat Completions 服务。本机服务可以不填密钥。
          </p>
        </>
      )}
      {provider === 'zhihe' && (
        <>
          <label>
            远程 MCP 服务地址
            <input
              type="url"
              value={endpoint}
              onChange={(e) => setEndpoint(e.target.value)}
              placeholder="https://…"
              autoComplete="off"
            />
          </label>
        </>
      )}
      <label>
        {provider === 'zhihe' ? '对外接入令牌' : 'API 密钥'}
        <span className="model-secret-field">
          <input
            aria-label={provider === 'zhihe' ? '对外接入令牌' : 'API 密钥'}
            type={showToken ? 'text' : 'password'}
            value={token}
            placeholder={
              current &&
              provider !== 'zhihe' &&
              (provider !== 'compatible' || endpoint.trim() === savedEndpoint)
                ? '留空沿用已保存的密钥'
                : undefined
            }
            autoComplete="new-password"
            spellCheck={false}
            onChange={(e) => {
              setToken(e.target.value);
              setModels([]);
              if (provider !== 'compatible') setModel('');
            }}
          />
          <button
            type="button"
            aria-label={showToken ? '隐藏密钥' : '显示密钥'}
            aria-pressed={showToken}
            onClick={() => setShowToken(!showToken)}
          >
            {showToken ? <EyeOff size={16} /> : <Eye size={16} />}
          </button>
        </span>
      </label>
      {!!models.length && (
        <label>
          模型
          <Select aria-label="选择模型" value={model} onValueChange={setModel}>
            {models.map((m) => (
              <option value={m} key={m}>
                {m}
              </option>
            ))}
          </Select>
        </label>
      )}
      <p className="field-hint">凭据保存在本机。验证连接时仅查询服务状态或可用模型。</p>
      {current && (
        <details className="model-account-options">
          <summary>凭据管理</summary>
          <Button
            variant="ghost"
            disabled={a.busy}
            onClick={() =>
              void a.run(async () => {
                await invoke(
                  provider === 'zhihe' ? 'research_disconnect' : 'research_model_remove',
                  provider === 'zhihe' ? {} : { provider },
                );
                setCurrent('');
                setSavedEndpoint('');
                setToken('');
                setModel('');
                setModels([]);
              })
            }
          >
            移除本机凭据
          </Button>
        </details>
      )}
      {a.error && <p role="alert">{a.error}</p>}
    </Dialog>
  );
}
export default function ResearchSettings() {
  const [open, setOpen] = useState(false);
  if (!nativeRuntime) return null;
  return (
    <section className="settings-section">
      <h2>
        <SlidersHorizontal />
        模型与服务
      </h2>
      <button className="model-settings-entry" onClick={() => setOpen(true)}>
        <span>
          <strong>管理模型连接</strong>
          <small>ChatGPT、DeepSeek、自定义接口与智合研究</small>
        </span>
        <ChevronRight size={17} />
      </button>
      {open && <ConnectionDialog onClose={() => setOpen(false)} />}
    </section>
  );
}
