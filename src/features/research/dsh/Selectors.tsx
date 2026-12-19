import { portalHost } from '../../../../desktop/dsh/ui/portal';
import { useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { zh as modelZh } from '@deepseek-ai/dsh-client-ui-model-selection/src/client/locales.ts';
import { accessZh } from '@deepseek-ai/dsh-client-ui-permission-presets/src/client/locales.ts';
import { RiskConfirmation } from '../../../../desktop/dsh/ui/RiskConfirmation';
import { PermissionSelect } from '../../../../desktop/dsh/ui/PermissionSelect';
import { ModelSelect, type ModelSelectInjected } from '../../../../desktop/dsh/ui/ModelSelect';
import styles from '../../../../desktop/dsh/ui/ModelSelect.module.css';
import type { ModelChoice } from '../../../services/modelChat';

function translate(words: Record<string, string>) {
  return (key: string, values?: Record<string, string>) =>
    (words[key] ?? key).replace(/\{(\w+)\}/g, (_, key) => values?.[key] ?? '');
}
const permissionText = translate(accessZh);
const modelText = translate({ ...modelZh, 'effort.providerDefault': '模型默认' });
const presets = ['read-only', 'workspace-write', 'danger-full-access'].map((value) => ({
  name: value,
  value,
}));
export function Permissions({
  locked,
  value,
  change,
}: {
  locked: boolean;
  value: string;
  change: (id: string) => Promise<boolean>;
}) {
  return (
    <PermissionSelect
      locked={locked}
      select={change}
      usePermissionCatalog={(select) => select({ value: { options: presets } })}
      useProjection={() => (value ? { currentValue: value } : undefined)}
      t={permissionText}
    />
  );
}
export function ConfirmAccess({
  cancel,
  confirm,
  locked,
}: {
  cancel: () => void;
  confirm: () => void;
  locked: boolean;
}) {
  const [ack, setAck] = useState(false);
  return (
    <RiskConfirmation
      open
      acknowledged={ack}
      disabled={locked}
      onAcknowledgedChange={setAck}
      onCancel={cancel}
      onConfirm={() => {
        if (ack && !locked) confirm();
      }}
      title={accessZh['confirm.title']}
      description={accessZh['confirm.description']}
      acknowledgeLabel={accessZh['confirm.acknowledge']}
      cancelLabel={accessZh['confirm.cancel']}
      closeLabel={accessZh.close}
      confirmLabel={accessZh['confirm.enable']}
    />
  );
}
function Portal({ children }: { children: ReactNode }) {
  return createPortal(children, portalHost());
}
type Props = {
  provider: string;
  label: string;
  model: string;
  levels: { id: string; name: string }[];
  effort: string;
  locked: boolean;
  services: { id: string; name: string; disabled: boolean }[];
  selectService: (id: string) => void;
  settings: () => void;
  load: (service: string) => Promise<ModelChoice[]>;
  change: (next: ModelChoice) => Promise<void>;
  setEffort: (effort: string) => Promise<void>;
};
export function Models({
  provider,
  label,
  model,
  levels,
  effort,
  locked,
  services,
  selectService,
  settings,
  load,
  change,
  setEffort,
}: Props) {
  const [catalog, setCatalog] = useState<ModelChoice[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [reading, read] = useState(false);
  const [pending, setPending] = useState<Parameters<ModelSelectInjected['select']>[0] | null>(null);
  const generation = useRef(0);
  const reload = () => {
    const id = ++generation.current;
    read(true);
    setError(null);
    void load(provider)
      .then((items) => {
        if (id === generation.current) setCatalog(items);
      })
      .catch((e) => {
        if (id === generation.current) setError(String(e));
      })
      .finally(() => {
        if (id === generation.current) read(false);
      });
  };
  const list = catalog.some((item) => item.id === model)
    ? catalog
    : [{ id: model, name: label }, ...catalog];
  const snapshot: ReturnType<ModelSelectInjected['directory']['getSnapshot']> = {
    current: { provider, model, reasoningEffort: effort || undefined },
    pending,
    error,
    status: reading ? 'loading' : error ? 'error' : 'ready',
    failures: [],
    groups: [
      {
        id: provider,
        name: services.find((item) => item.id === provider)?.name ?? provider,
        models: list.map((item) => ({
          id: item.id,
          name: item.id === model ? label : item.name,
          reasoning: levels.length && item.id === model ? { efforts: levels } : undefined,
        })),
      },
    ],
  };
  const select: ModelSelectInjected['select'] = async (next) => {
    setPending(next);
    try {
      if (next.model === model) await setEffort(next.reasoningEffort ?? '');
      else {
        const item = catalog.find((item) => item.id === next.model);
        if (!item) throw Error('模型列表已变化，请重新选择');
        await change(item);
      }
      return { ok: true };
    } catch (e) {
      return { ok: false, error: { code: 'model', message: String(e) } };
    } finally {
      setPending(null);
    }
  };
  const renderSlot: ModelSelectInjected['renderSlot'] = (
    name,
    owner,
    options?: { fallback?: ReactNode; entryKey?: string },
  ) => {
    if (name === 'conversation.input.model.label') return options?.fallback;
    if (name !== 'conversation.input.model.options' || !('dismiss' in owner)) return null;
    return (
      <>
        {services
          .filter((s) => s.id !== provider)
          .map((s) => (
            <button
              key={s.id}
              type="button"
              role="menuitem"
              className={styles.cell}
              disabled={owner.locked || s.disabled}
              onClick={() => {
                owner.dismiss();
                selectService(s.id);
              }}
            >
              {s.name}
            </button>
          ))}
        <button
          type="button"
          role="menuitem"
          className={styles.cell}
          disabled={owner.locked}
          onClick={() => {
            owner.dismiss();
            settings();
          }}
        >
          模型与服务
        </button>
      </>
    );
  };
  return (
    <ModelSelect
      locked={locked}
      available
      directory={{ getSnapshot: () => snapshot, subscribe: () => () => {} }}
      useMobile={() => false}
      useDocumentPortal={() => Portal}
      resolveText={(s) => s}
      select={select}
      load={reload}
      t={modelText}
      renderSlot={renderSlot}
    />
  );
}
