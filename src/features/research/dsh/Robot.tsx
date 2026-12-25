import {
  useEffect,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { MessagesSquare, RefreshCw, Square } from 'lucide-react';
import Dialog from '../../../components/Dialog';
import Button from '../../../components/Button';
import { assistantRobot as robot } from '../../../services/assistantRobot';
import { type PluginBundle, imNotice } from '../../../services/assistantPlugins';
import type { Route, WechatAccess } from '../../../services/dsh';
import { standbyRoute } from '../assistantStartup';
import { generalChatId } from '../caseAssistant';
import { DecisionCard } from './Decision';

type Item = { id: string; title: string };
export type RobotTarget = { caseId: string; caseTitle?: string; cases?: Item[]; route?: Route };
const useRobot = () => useSyncExternalStore(robot.subscribe, robot.snapshot);

export function RobotShortcut({ setup }: { setup: () => void }) {
  const { binding, phase } = useRobot();
  return (
    <button
      type="button"
      onClick={binding ? () => robot.show(true) : setup}
      title={binding ? binding.title + ' · ' + binding.route.model : undefined}
    >
      <MessagesSquare size={15} /> IM 机器人
      {binding && <small>{phase === 'running' ? '运行中' : '启动中'}</small>}
    </button>
  );
}

export function RobotSetup({
  caseId,
  caseTitle,
  cases,
  scope,
  route,
  bundle,
  disabled,
}: RobotTarget & { scope?: string; bundle: PluginBundle; disabled: boolean }) {
  const state = useRobot();
  const [target, choose] = useState(caseId);
  const [resolved, resolve] = useState<{ id: string; model: Route | null }>();
  const supplied = target === caseId && route !== undefined;
  useEffect(() => {
    if (supplied || !bundle.enabled) return;
    let live = true;
    resolve(undefined);
    void standbyRoute(target).then(
      (r) => {
        if (live) resolve({ id: target, model: r?.route ?? null });
      },
      () => {
        if (live) resolve({ id: target, model: null });
      },
    );
    return () => {
      live = false;
    };
  }, [target, supplied, bundle.enabled]);
  const model = supplied ? route : resolved?.id === target ? resolved.model : undefined;
  const title =
    target === generalChatId
      ? '独立工作区'
      : (cases?.find((c) => c.id === target)?.title ?? (target === caseId ? caseTitle : undefined));
  const current = state.binding;
  const available =
    bundle.enabled &&
    !bundle.issue &&
    !bundle.missing &&
    bundle.rows.some((r) => r.enabled && r.phase === 'active');
  if (current)
    return (
      <section className="plug-robot">
        <h3>{state.phase === 'running' ? '服务运行中' : '正在启动服务…'}</h3>
        <p>
          {current.title} · {current.route.model}
        </p>
        <div className="plug-inline">
          <Button icon={MessagesSquare} onClick={() => robot.show(true)}>
            打开机器人面板
          </Button>
          <Button icon={Square} variant="ghost" onClick={() => void robot.stop()}>
            停止服务
          </Button>
        </div>
        <small>
          在案件助手里说「给我的微信发一句，材料已备好」，选收件人并确认即可。更换工作区或模型前请先停止服务。
        </small>
      </section>
    );
  const startable = !!(
    available &&
    model?.connection &&
    !model.kind &&
    scope &&
    bundle.version &&
    title
  );
  return (
    <section className="plug-robot">
      <h3>配置 IM 机器人</h3>
      {!available ? (
        <p>请先启用插件和机器人组件，再刷新列表。</p>
      ) : (
        <>
          <p>{imNotice}</p>
          <div className="plug-inline">
            {cases ? (
              <label>
                工作区{' '}
                <select
                  aria-label="机器人工作区"
                  value={target}
                  disabled={disabled}
                  onChange={(e) => choose(e.target.value)}
                >
                  <option value={generalChatId}>独立工作区</option>
                  {cases.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.title}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <strong>{title}</strong>
            )}
            <span>
              {model?.connection && !model.kind
                ? model.model
                : resolved === undefined && !supplied
                  ? '正在读取模型…'
                  : '请在案件助手里选择已连接的模型后打开插件。'}
            </span>
          </div>
          <small>
            各工作区单独绑定。
            {target !== generalChatId &&
              '绑定本人微信后，可启用「信任我的微信」，在微信核对并批准归档。'}
            关闭面板后服务继续运行，退出案笺后停止。请只授权可信的聊天对象。
          </small>
          {state.error && (
            <p role="alert" className="plug-error">
              {state.error}
            </p>
          )}
          <Button
            icon={MessagesSquare}
            disabled={!startable || disabled || state.phase === 'stopping'}
            onClick={() => {
              if (startable)
                void robot.start({
                  caseId: target,
                  title: title!,
                  route: model!,
                  scope: scope!,
                  version: bundle.version!,
                });
            }}
          >
            {state.phase === 'stopping' ? '正在停止…' : '启动并打开机器人面板'}
          </Button>
        </>
      )}
    </section>
  );
}

function Panel({ url, checkAccess }: { url: string; checkAccess: () => void }) {
  const [slow, warn] = useState(false);
  const frame = useRef<HTMLIFrameElement>(null);
  useLayoutEffect(() => {
    const timer = setTimeout(() => warn(true), 15000);
    function ready(e: MessageEvent) {
      if (e.source !== frame.current?.contentWindow || e.origin !== new URL(url).origin) return;
      if (e.data === 'anjian-im-access-changed') checkAccess();
      if (e.data === 'anjian-im-ready') {
        clearTimeout(timer);
        warn(false);
      }
    }
    window.addEventListener('message', ready);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('message', ready);
    };
  }, [url, checkAccess]);
  return (
    <>
      {slow && <p role="alert">面板加载较慢。如仍为空白，请停止服务后重试。</p>}
      <iframe
        ref={frame}
        title="机器人账号与渠道"
        sandbox="allow-scripts allow-same-origin allow-forms"
        src={url + (document.documentElement.dataset.theme === 'light' ? '#light' : '#dark')}
        referrerPolicy="no-referrer"
      />
    </>
  );
}

function WechatPermission() {
  const [grant, show] = useState<WechatAccess>();
  const [busy, wait] = useState(true);
  const [issue, warn] = useState('');
  const counter = useRef(0);
  async function refresh(enabled?: boolean, expected?: string) {
    const token = ++counter.current;
    wait(true);
    warn('');
    try {
      const value = await robot.wechatAccess(enabled, expected);
      if (token === counter.current) show(value);
    } catch {
      if (token === counter.current)
        warn(enabled === false ? '撤销失败，请停止服务后重试。' : '无法核对绑定，请刷新后重试。');
    } finally {
      if (token === counter.current) wait(false);
    }
  }
  useEffect(() => {
    void refresh();
    return () => {
      counter.current++;
    };
  }, []);
  return (
    <section className="plug-wechat" aria-busy={busy}>
      <div>
        <label>
          <input
            type="checkbox"
            checked={!!grant?.enabled}
            disabled={busy || !grant?.expected}
            onChange={(e) => void refresh(e.currentTarget.checked, grant?.expected)}
          />
          信任我的微信
        </label>
        {grant?.label && <small>扫码账号 · {grant.label}</small>}
        {grant?.saved && !grant.enabled && (
          <button type="button" disabled={busy} onClick={() => void refresh(false)}>
            撤销旧授权
          </button>
        )}
        <button
          type="button"
          disabled={busy}
          aria-label="刷新微信绑定"
          title="刷新微信绑定"
          onClick={() => void refresh()}
        >
          <RefreshCw size={14} />
        </button>
      </div>
      <small role="status">
        {issue ||
          (busy
            ? '正在核对微信绑定…'
            : grant?.expected
              ? grant.enabled
                ? '已保存到本机。仅扫码本人私聊可读取本案信息和材料副本。归档时在微信回复「批准」或「拒绝」。'
                : '勾选后立即保存。仅扫码本人私聊可读取本案信息和材料副本，归档仍需在微信逐次批准。'
              : grant?.problem || '暂时无法确认本人微信，本案仍需在电脑上授权。')}
      </small>
    </section>
  );
}

export function RobotSession({ cases }: { cases: Item[] }) {
  const { binding, visible, panel, requests } = useRobot();
  const [revision, checkAccess] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    const stop = () => void robot.stop();
    window.addEventListener('pagehide', stop);
    return () => {
      window.removeEventListener('pagehide', stop);
      stop();
    };
  }, []);
  useEffect(() => {
    if (binding && binding.caseId !== generalChatId && !cases.some((c) => c.id === binding.caseId))
      void robot.stop();
  }, [binding, cases]);
  if (!binding) return null;
  const question = requests[0];
  return (
    <>
      {visible && (
        <Dialog
          title="IM 机器人"
          className="plug-im-dialog"
          showFooter={false}
          headerActions={
            <Button icon={Square} variant="ghost" onClick={() => void robot.stop()}>
              停止服务
            </Button>
          }
          onClose={() => robot.show(false)}
        >
          <div className="plug-im-status">
            {binding.title} · {binding.route.model} ·{' '}
            {panel ? '服务运行中，关闭面板后仍会接收消息' : '正在启动机器人服务…'}
          </div>
          {panel && binding.caseId !== generalChatId && (
            <WechatPermission key={panel + '-access-' + revision} />
          )}
          {panel && <Panel key={panel} url={panel} checkAccess={checkAccess} />}
        </Dialog>
      )}
      {question && (
        <Dialog
          title={'IM 机器人 · ' + binding.title}
          showFooter={false}
          className="plug-im-request"
          onClose={() => void robot.answer(question.id, { allow: false }).catch(() => {})}
        >
          <p>请核对请求。提供的资料或处理结果可能会发送到机器人所在的聊天。</p>
          <DecisionCard
            key={question.id}
            item={question}
            model={binding.route.model}
            append={() => {}}
            send={(id, v) => robot.answer(id, v)}
          />
        </Dialog>
      )}
    </>
  );
}
