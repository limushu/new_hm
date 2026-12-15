import { useCallback, useRef, useState } from 'react';
import { Check, ChevronDown, Settings2 } from 'lucide-react';
import { errorMessage } from '../../services/errors';
import { useAction } from '../../components/useAction';
import { usePopover } from '../../components/usePopover';

export type ServiceOption = {
  id: string;
  name: string;
  fixed?: string;
  connection?: string;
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
  modelChoices?: (provider: string) => Promise<{ id: string; name: string; connection?: string }[]>;
  chooseModel: (provider: string, id: string, connection?: string) => Promise<void>;
  manage: () => void;
  more?: () => void;
  guide: () => void;
  usage?: () => void;
  disconnect?: () => void;
};
export default function ComposerModelPicker(p: Props) {
  const [open, setOpen] = useState(false);
  const [models, setModels] = useState<{ id: string; name: string; connection?: string }[] | null>(
    null,
  );
  const [group, setGroup] = useState<string>();
  const [loading, setLoading] = useState(false);
  const action = useAction();
  const generation = useRef(0);
  const close = useCallback(() => {
    generation.current++;
    setOpen(false);
    setModels(null);
    setGroup(undefined);
    setLoading(false);
  }, []);
  const { anchor, popup } = usePopover(open, close, 326);
  const current = p.options.find((o) => o.id === p.provider);
  const display = p.activeModel || current?.model || p.label.split(' · ')[0];
  function perform(action?: () => void) {
    close();
    anchor.current?.querySelector('button')?.focus();
    action?.();
  }
  async function toggleModels(service: ServiceOption) {
    const request = ++generation.current;
    setGroup(group === service.id ? undefined : service.id);
    setModels(null);
    setLoading(false);
    action.setError('');
    if (group === service.id || !p.modelChoices) return;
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
            <strong>模型供应商</strong>
            <button
              type="button"
              aria-label="连接设置"
              title="连接设置"
              onClick={() => perform(p.manage)}
            >
              <Settings2 size={15} />
            </button>
          </div>
          {p.options.map((o) => {
            const active = p.provider === o.id;
            const expanded = group === o.id;
            const canExpand = !o.fixed && !!o.model && !o.disabled && !!p.modelChoices;
            const name = o.name;
            const model = active && p.activeModel ? p.activeModel : o.model;
            return (
              <div className="ca-provider" key={o.id}>
                <div className="ca-provider-row" data-selected={active}>
                  <button
                    type="button"
                    disabled={o.disabled || action.busy}
                    aria-label={name}
                    aria-pressed={active}
                    aria-expanded={active && canExpand ? expanded : undefined}
                    onClick={() =>
                      active && canExpand
                        ? void toggleModels(o)
                        : perform(() => {
                            if (!active || (!o.fixed && !o.model)) p.select(o.id);
                          })
                    }
                  >
                    <span>{name}</span>
                    <small>{o.disabled ? '不可用' : o.fixed || model || '配置连接'}</small>
                    {active && <Check size={15} />}
                  </button>
                  {canExpand && (
                    <button
                      type="button"
                      className="ca-model-expand"
                      disabled={action.busy}
                      aria-label={'选择 ' + o.name + ' 的模型'}
                      title="切换具体模型"
                      aria-expanded={expanded}
                      onClick={() => void toggleModels(o)}
                    >
                      <ChevronDown size={15} />
                    </button>
                  )}
                </div>
                {expanded && (
                  <div className="ca-model-choices" role="group" aria-label={o.name + ' 可用模型'}>
                    {loading && <p role="status">正在读取可用模型…</p>}
                    {models?.map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        disabled={action.busy}
                        aria-pressed={active && display === m.id}
                        onClick={() =>
                          void action.run(async () => {
                            if (!active || display !== m.id)
                              await p.chooseModel(o.id, m.id, m.connection);
                            perform();
                          })
                        }
                      >
                        <span>{m.name}</span>
                        {active && display === m.id && <Check size={15} />}
                      </button>
                    ))}
                    {models?.length === 0 && <p>当前连接未提供可选模型。</p>}
                  </div>
                )}
              </div>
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
          {action.error && <p role="alert">{action.error}</p>}
        </div>
      )}
    </div>
  );
}
