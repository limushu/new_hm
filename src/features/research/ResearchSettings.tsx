import { useEffect, useState } from 'react';
import { BookOpenCheck, Settings2 } from 'lucide-react';
import Button from '../../components/Button';
import Dialog from '../../components/Dialog';
import Select from '../../components/Select';
import { useAction } from '../../components/useAction';
import { nativeRuntime } from '../../services/repository';
import { invoke, labels, modelStatus, status, type Provider } from './research';
export function ConnectionDialog({ onClose }: { onClose: () => void }) {
  const [provider, setProvider] = useState<Provider>('zhihe');
  const [endpoint, setEndpoint] = useState('');
  const [token, setToken] = useState('');
  const [models, setModels] = useState<string[]>([]);
  const [model, setModel] = useState('');
  const [current, setCurrent] = useState('');
  const a = useAction();
  useEffect(() => {
    let live = true;
    setCurrent('');
    setToken('');
    setModel('');
    setModels([]);
    a.setError('');
    const q =
      provider === 'zhihe'
        ? status().then((v) => (v.configured ? '已连接' : ''))
        : modelStatus(provider);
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
  return (
    <Dialog
      title="研究服务"
      onClose={onClose}
      submitLabel={provider !== 'zhihe' && !models.length ? '读取可用模型' : '验证并保存'}
      submitDisabled={a.busy || !token.trim() || (provider === 'zhihe' && !endpoint.trim())}
      onSubmit={async () => {
        if (provider === 'zhihe') await invoke('research_configure', { endpoint, token });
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
          {Object.entries(labels).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </Select>
      </label>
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
            在智合 Skill 工作台的「连接器 → 对外接入令牌」绑定数字员工，填写生成的服务地址和令牌。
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
            setModel('');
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
