import { useCallback, useRef, useState } from 'react';
import { Check, ChevronDown, ChevronRight, ChevronLeft, Settings2 } from 'lucide-react';
import { errorMessage } from '../../services/errors';
import { useAction } from '../../components/useAction';
import { usePopover } from '../../components/usePopover';

export type ServiceOption = {
  id: string;
  name: string;
  fixed?: string;
  model: string;
  disabled: boolean;
};
type Props = {
  activeModel?: string;
  label: string;
  provider: string;
  options: ServiceOption[];
  state: string;
  ready: boolean;
  disabled: boolean;
  select: (id: string) => void;
  modelChoices?: (provider: string) => Promise<{ id: string; name: string }[]>;
  chooseModel: (provider: string, id: string) => Promise<void>;
  manage: () => void;
  more?: () => void;
  guide: () => void;
  usage?: () => void;
  disconnect?: () => void;
};
export default function ComposerModelPicker(p: Props) {
  const [open, setOpen] = useState(false);
  const [models, setModels] = useState<{ id: string; name: string }[] | null>(null);
  const [group, setGroup] = useState<string>();
  const [loading, setLoading] = useState(false);
  const groups = Array.from(new Set(p.options.map((o) => o.name)));
  const services = p.options.filter((o) => o.name === group);
  const action = useAction();
  const generation = useRef(0);
  const close = useCallback(() => {
    generation.current++;
    setOpen(false);
    setModels(null);
    setGroup(undefined);
  }, []);
  const { anchor, popup } = usePopover(open, close, 265);
  const current = p.options.find((o) => o.id === p.provider);
  const display = p.activeModel || current?.model || p.label.split(' · ')[0];
  function perform(action?: () => void) {
    close();
    anchor.current?.querySelector('button')?.focus();
    action?.();
  }
  async function showGroup(name?: string) {
    const request = ++generation.current;
    setGroup(name);
    setModels(null);
    setLoading(false);
    action.setError('');
    const service = p.options.find((o) => o.name === name && !o.fixed && !o.disabled && o.model);
    if (!service || !p.modelChoices) return;
    setLoading(true);
    try {
      const list = await p.modelChoices(service.id);
      if (request === generation.current) setModels(list);
    } catch (e) {
      if (request === generation.current) {
        setModels([{ id: service.model, name: service.model }]);
        action.setError(errorMessage(e));
      }
    } finally {
      if (request === generation.current) setLoading(false);
    }
  }
  return (
    <div ref={anchor} className="ca-model-picker">
      <button
        type="button"
        className="ca-model-trigger"
        disabled={p.disabled}
        aria-label={p.label + '连接 · ' + p.state}
        title={'选择模型 · ' + display + ' · ' + p.state}
        aria-expanded={open}
        onClick={() => {
          action.setError('');
          if (open) close();
          else setOpen(true);
        }}
      >
        <i data-ready={p.ready} aria-hidden="true" />
        <span>{display}</span>
        <ChevronDown size={13} />
      </button>
      {open && (
        <div
          ref={popup}
          popover="manual"
          className="ca-model-menu"
          role="group"
          aria-label="选择对话模型"
        >
          <div className="ca-picker-heading">
            {group && (
              <button type="button" aria-label="返回模型供应商" onClick={() => void showGroup()}>
                <ChevronLeft size={16} />
              </button>
            )}
            <strong>{group || '模型供应商'}</strong>
            <button
              type="button"
              aria-label="连接设置"
              title="连接设置"
              onClick={() => perform(p.manage)}
            >
              <Settings2 size={15} />
            </button>
          </div>
          {group ? (
            <>
              {loading && <p role="status">正在读取可用模型…</p>}
              {services.map((o) =>
                o.fixed ? (
                  <button
                    key={o.id}
                    type="button"
                    disabled={o.disabled}
                    aria-pressed={p.provider === o.id}
                    onClick={() => perform(() => p.select(o.id))}
                  >
                    <span>{o.fixed}</span>
                    {p.provider === o.id && <Check size={15} />}
                  </button>
                ) : !o.model ? (
                  <button
                    key={o.id}
                    type="button"
                    disabled={o.disabled}
                    onClick={() => perform(() => p.select(o.id))}
                  >
                    配置 {o.name}
                    <ChevronRight size={15} />
                  </button>
                ) : (
                  models?.map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      disabled={action.busy}
                      aria-pressed={p.provider === o.id && display === m.id}
                      onClick={() => {
                        void action.run(async () => {
                          if (p.provider !== o.id || display !== m.id)
                            await p.chooseModel(o.id, m.id);
                          perform();
                        });
                      }}
                    >
                      <span>{m.name}</span>
                      {p.provider === o.id && display === m.id && <Check size={15} />}
                    </button>
                  ))
                ),
              )}
              {models?.length === 0 && <p>当前连接未提供可选模型。</p>}
            </>
          ) : (
            <>
              {groups.map((name) => {
                const options = p.options.filter((o) => o.name === name);
                const selected = current?.name === name;
                return (
                  <button
                    type="button"
                    key={name}
                    disabled={options.every((o) => o.disabled)}
                    aria-pressed={selected}
                    onClick={() => void showGroup(name)}
                  >
                    <span>{name}</span>
                    <span className="ca-provider-tail">
                      {selected ? (
                        <Check size={14} />
                      ) : options.every((o) => !o.fixed && !o.model) ? (
                        '待连接'
                      ) : (
                        ''
                      )}
                      <ChevronRight size={14} />
                    </span>
                  </button>
                );
              })}
              <div className="ca-model-actions">
                {p.more && (
                  <button type="button" onClick={() => perform(p.more)}>
                    服务选项
                  </button>
                )}
                {p.usage && (
                  <button type="button" onClick={() => perform(p.usage)}>
                    管理 ChatGPT 套餐用量
                  </button>
                )}
                {p.disconnect && (
                  <button type="button" onClick={() => perform(p.disconnect)}>
                    退出并清除本机登录
                  </button>
                )}
                <button type="button" onClick={() => perform(p.guide)}>
                  能力与工具
                </button>
              </div>
            </>
          )}
          {action.error && <p role="alert">{action.error}</p>}
        </div>
      )}
    </div>
  );
}
