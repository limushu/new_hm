import { useCallback, useRef, useState } from 'react';
import { Check, ChevronDown, ChevronRight, Settings2 } from 'lucide-react';
import { useAction } from '../../components/useAction';
import { usePopover } from '../../components/usePopover';

export type ServiceOption = { id: string; name: string; model: string; disabled: boolean };
type Props = {
  label: string;
  provider: string;
  options: ServiceOption[];
  state: string;
  ready: boolean;
  disabled: boolean;
  select: (id: string) => void;
  modelChoices?: () => Promise<{ id: string; name: string }[]>;
  chooseModel: (id: string) => Promise<void>;
  manage: () => void;
  more?: () => void;
  guide: () => void;
  usage?: () => void;
  disconnect?: () => void;
};
export default function ComposerModelPicker(p: Props) {
  const [open, setOpen] = useState(false);
  const [models, setModels] = useState<{ id: string; name: string }[] | null>(null);
  const action = useAction();
  const generation = useRef(0);
  const close = useCallback(() => {
    generation.current++;
    setOpen(false);
    setModels(null);
  }, []);
  const { anchor, popup } = usePopover(open, close, 265);
  const current = p.options.find((o) => o.id === p.provider);
  const display = current?.model || p.label.split(' · ')[0];
  function perform(action?: () => void) {
    close();
    anchor.current?.querySelector('button')?.focus();
    action?.();
  }
  function showModels() {
    if (!p.modelChoices) return;
    const read = p.modelChoices;
    const request = generation.current;
    void action.run(async () => {
      const list = await read();
      if (request === generation.current) setModels(list);
    });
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
            <strong>{models ? p.label : '对话模型'}</strong>
            <button
              type="button"
              aria-label="连接设置"
              title="连接设置"
              onClick={() => perform(p.manage)}
            >
              <Settings2 size={15} />
            </button>
          </div>
          {models ? (
            <>
              <button type="button" onClick={() => setModels(null)}>
                返回所有服务
              </button>
              {models.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  disabled={action.busy}
                  aria-pressed={current?.model === m.id}
                  onClick={() => {
                    void action.run(async () => {
                      if (current?.model !== m.id) await p.chooseModel(m.id);
                      close();
                    });
                  }}
                >
                  <span>{m.name}</span>
                  {current?.model === m.id && <Check size={15} />}
                </button>
              ))}
              {!models.length && <p>当前连接未提供可选模型。</p>}
            </>
          ) : (
            <>
              {p.modelChoices && (
                <button
                  type="button"
                  className="ca-picker-models"
                  disabled={action.busy}
                  onClick={showModels}
                >
                  {action.busy ? '读取模型中…' : '更换此服务的模型'}
                  <ChevronRight size={15} />
                </button>
              )}
              {p.options.map((o) => (
                <button
                  type="button"
                  key={o.id}
                  disabled={o.disabled}
                  aria-pressed={p.provider === o.id}
                  onClick={() =>
                    o.id === p.provider && p.modelChoices
                      ? showModels()
                      : perform(o.id === p.provider ? undefined : () => p.select(o.id))
                  }
                >
                  <span>
                    {o.name}
                    <small>
                      {o.model ||
                        (o.disabled
                          ? '当前设备不支持'
                          : o.id === p.provider
                            ? p.state
                            : o.id === 'zhihe-main'
                              ? '主站账号'
                              : '待配置')}
                    </small>
                  </span>
                  {p.provider === o.id && <Check size={15} />}
                </button>
              ))}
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
