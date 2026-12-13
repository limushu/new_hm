import { useEffect, useState } from 'react';
import { BookOpenCheck, Settings2 } from 'lucide-react';
import Button from '../../components/Button';
import Dialog from '../../components/Dialog';
import Select from '../../components/Select';
import { useAction } from '../../components/useAction';
import { nativeRuntime } from '../../services/repository';
import { invoke, labels, modelProfile, status, type Provider } from './research';
import { modelChat } from '../../services/modelChat';
import ChatGptSettings from './ChatGptSettings';
export function ConnectionDialog({
  onClose,
  initialProvider = 'zhihe',
}: {
  onClose: () => void;
  initialProvider?: Provider;
}) {
  const [provider, setProvider] = useState<Provider>(initialProvider);
  const [endpoint, setEndpoint] = useState('');
  const [token, setToken] = useState('');
  const [models, setModels] = useState<string[]>([]);
  const [model, setModel] = useState('');
  const [current, setCurrent] = useState('');
  const a = useAction();
  const [planAvailable, setPlanAvailable] = useState(initialProvider === 'chatgpt');
  useEffect(() => {
    let live = true;
    if (nativeRuntime)
      void modelChat
        .catalog()
        .then((rows) => {
          if (live) setPlanAvailable(rows.some(([id, c]) => id === 'chatgpt' && c.installed));
        })
        .catch(() => {});
    return () => {
      live = false;
    };
  }, []);
  useEffect(() => {
    let live = true;
    setCurrent('');
    setToken('');
    setEndpoint('');
    setModel('');
    setModels([]);
    a.setError('');
    if (provider === 'chatgpt') return;
    const q =
      provider === 'zhihe'
        ? status().then((v) => (v.configured ? '已连接' : ''))
        : modelProfile(provider).then((p) => {
            if (live && p && provider === 'compatible') {
              setEndpoint(p.endpoint);
              setModel(p.model);
            }
            return p?.model;
          });
    void q
      .then((v) => {
        if (live) setCurrent(v ?? '');
      })
      .catch((e) => {
        if (live) a.setError(String(e));
      });
    return () => {
      live = false;
    };
  }, [provider]);
  if (provider === 'chatgpt') return <ChatGptSettings onClose={onClose} />;
  return (
    <Dialog
      title="研究服务"
      onClose={onClose}
      submitLabel={
        provider === 'compatible'
          ? '保存连接'
          : provider !== 'zhihe' && !models.length
            ? '读取可用模型'
            : '验证并保存'
      }
      submitDisabled={
        a.busy ||
        (provider === 'compatible'
          ? !endpoint.trim() || !model.trim()
          : !token.trim() || (provider === 'zhihe' && !endpoint.trim()))
      }
      onSubmit={async () => {
        if (provider === 'zhihe') await invoke('research_configure', { endpoint, token });
        else if (provider === 'compatible')
          await invoke('research_model_save', { provider, token, endpoint, model });
        else if (!models.length) {
          const list = await invoke<string[]>('research_models', { provider, token });
          if (!list.length) throw new Error('此凭据没有可用模型');
          setModels(list);
          setModel(list.find((id) => /flash|gpt-4o-mini/i.test(id)) ?? list[0]);
          return false;
        } else await invoke('research_model_save', { provider, token, model });
      }}
    >
      <label>
        服务
        <Select
          aria-label="选择服务"
          value={provider}
          onValueChange={(v) => setProvider(v as Provider)}
        >
          {Object.entries(labels)
            .filter(([k]) => k !== 'chatgpt' || planAvailable)
            .map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
        </Select>
      </label>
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
      {current && (
        <div className="feature-toolbar">
          <span>本机已连接 · {current === '已连接' ? '智合' : current}</span>
          <Button
            disabled={a.busy}
            onClick={() =>
              void a.run(async () => {
                await invoke(
                  provider === 'zhihe' ? 'research_disconnect' : 'research_model_remove',
                  provider === 'zhihe' ? {} : { provider },
                );
                setCurrent('');
              })
            }
          >
            移除本机凭据
          </Button>
        </div>
      )}
      {provider === 'zhihe' && (
        <>
          <p className="field-hint">
            此连接使用智合 Skill 工作台的数字员工授权。普通聊天请在「智合 ·
            主站普通对话」中打开官方工作台登录。
          </p>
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
        <input
          type="password"
          value={token}
          autoComplete="new-password"
          spellCheck={false}
          onChange={(e) => {
            setToken(e.target.value);
            setModels([]);
            if (provider !== 'compatible') setModel('');
          }}
        />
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
      <p className="field-hint">
        凭据仅保存在此设备。连接检查不发送案件内容。实际提问会使用相应账号的积分或 API 额度。
      </p>
      {a.error && <p role="alert">{a.error}</p>}
    </Dialog>
  );
}
export default function ResearchSettings() {
  const [open, setOpen] = useState(false);
  const [installed, setInstalled] = useState(false);
  useEffect(() => {
    if (nativeRuntime)
      void status()
        .then((s) => setInstalled(s.installed))
        .catch(() => {});
  }, []);
  if (!installed) return null;
  return (
    <section className="settings-section">
      <h2>
        <BookOpenCheck />
        法律研究
      </h2>
      <Button icon={Settings2} onClick={() => setOpen(true)}>
        配置研究服务
      </Button>
      {open && <ConnectionDialog onClose={() => setOpen(false)} />}
    </section>
  );
}
