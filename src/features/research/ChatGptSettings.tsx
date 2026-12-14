import { useEffect, useState, type ReactNode } from 'react';
import { UserRound } from 'lucide-react';
import Button from '../../components/Button';
import Dialog from '../../components/Dialog';
import Select from '../../components/Select';
import { useAction } from '../../components/useAction';
import { chatGptPlan, modelChat, type ChatGptSettings } from '../../services/modelChat';

export type PlanDraft = { proxy?: string; model?: string };
export default function ChatGptSettings({
  onClose,
  providers,
  draft,
  onConnection,
}: {
  onClose: () => void;
  providers: ReactNode;
  draft: PlanDraft;
  onConnection: (ready: boolean, model?: string | null) => void;
}) {
  const [settings, setSettings] = useState<ChatGptSettings | null>(null);
  const [proxy, setProxy] = useState('');
  const [model, setModel] = useState('');
  const action = useAction();
  function show(s: ChatGptSettings) {
    setSettings(s);
    onConnection(s.connected, s.selected);
    setProxy(s.proxy ?? '');
    setModel(s.selected ?? '');
  }
  useEffect(() => {
    let live = true;
    void chatGptPlan
      .settings()
      .then((s) => {
        if (!live) return;
        show(s);
        if (draft.proxy !== undefined) setProxy(draft.proxy);
        if (s.models.some((item) => item.slug === draft.model)) setModel(draft.model!);
      })
      .catch((e) => {
        if (live) action.setError(String(e));
      });
    return () => {
      live = false;
    };
  }, [draft]);
  useEffect(() => {
    if (settings) Object.assign(draft, { proxy, model });
  }, [draft, settings, proxy, model]);
  const configuredProxy = proxy.trim() || null;
  const hasProxy = !!(configuredProxy || settings?.detectedProxy);
  const authorize = async (other = false) => {
    await chatGptPlan.configure(configuredProxy, null);
    try {
      if (other) await chatGptPlan.otherAccount();
      else await modelChat.connect('chatgpt');
    } finally {
      show(await chatGptPlan.settings());
    }
  };
  return (
    <Dialog
      title="ChatGPT 账号"
      className="model-settings-dialog"
      onClose={() => {
        if (!action.busy) onClose();
      }}
      submitLabel={settings?.connected ? '保存连接' : '使用 ChatGPT 登录'}
      submitDisabled={!settings || !hasProxy || action.busy}
      onSubmit={async () => {
        if (!settings?.connected) {
          await authorize();
          return false;
        }
        await chatGptPlan.configure(configuredProxy, model || null);
        if (!model) {
          show(await chatGptPlan.models());
          return false;
        }
      }}
    >
      <fieldset disabled={action.busy}>{providers}</fieldset>
      <section className="model-editor">
        <div className="model-account-line">
          <UserRound size={20} />
          <div>
            <strong>ChatGPT 个人套餐</strong>
            <small>{settings?.account || '使用 ChatGPT 账号授权'}</small>
          </div>
          <span className="model-connection-state" data-ready={!!settings?.connected}>
            {!settings ? '正在读取' : settings.connected ? '已连接' : '未连接'}
          </span>
        </div>
        <label>
          ChatGPT 本机 HTTP 代理
          <input
            value={proxy}
            disabled={action.busy || !settings}
            onChange={(e) => setProxy(e.target.value)}
            type="url"
            autoComplete="off"
            spellCheck={false}
            placeholder={settings?.detectedProxy ?? 'http://127.0.0.1:端口'}
          />
        </label>
        <p className="field-hint">
          {settings?.detectedProxy
            ? '留空使用当前系统代理。'
            : '填写 VPN 软件提供的本机 HTTP 或混合代理地址。'}
          登录和模型请求都经过此代理，代理中断时停止请求。智合使用直连。
        </p>
        {settings?.connected && (
          <>
            {settings.models.length > 0 && (
              <label>
                主办模型
                <Select
                  aria-label="ChatGPT 主办模型"
                  value={model}
                  disabled={action.busy}
                  onValueChange={setModel}
                >
                  {settings.models.map((m) => (
                    <option key={m.slug} value={m.slug}>
                      {m.display_name || m.slug}
                    </option>
                  ))}
                </Select>
              </label>
            )}
            <div className="feature-toolbar">
              <Button
                disabled={action.busy || !hasProxy}
                onClick={() =>
                  void action.run(async () => {
                    await chatGptPlan.configure(configuredProxy, null);
                    show(await chatGptPlan.models());
                  })
                }
              >
                刷新模型
              </Button>
              <Button
                disabled={action.busy}
                onClick={() =>
                  void action.run(async () => {
                    await chatGptPlan.configure(configuredProxy, null);
                    await chatGptPlan.usage();
                  })
                }
              >
                管理用量
              </Button>
            </div>
          </>
        )}
        {!settings?.connected && settings?.account && (
          <Button
            variant="ghost"
            disabled={action.busy || !hasProxy}
            onClick={() => void action.run(() => authorize(true))}
          >
            使用其他 ChatGPT 账号
          </Button>
        )}
        {!settings?.connected && (
          <p className="field-hint">
            在浏览器中授权案笺使用你的 ChatGPT 套餐。完成后可在当前案件中选择模型并委托智合研究。
          </p>
        )}
        {settings?.connected && (
          <details className="model-account-options">
            <summary>账号操作</summary>
            <div className="feature-toolbar">
              <Button
                variant="ghost"
                disabled={action.busy || !hasProxy}
                onClick={() => void action.run(authorize)}
              >
                重新授权
              </Button>
              <Button
                variant="ghost"
                disabled={action.busy}
                onClick={() =>
                  void action.run(async () => {
                    try {
                      await modelChat.disconnect('chatgpt');
                    } finally {
                      show(await chatGptPlan.settings());
                    }
                  })
                }
              >
                退出此连接
              </Button>
            </div>
          </details>
        )}
        {action.error && (
          <p role="alert" className="error-message">
            {action.error}
          </p>
        )}
      </section>
    </Dialog>
  );
}
