import { useState, useEffect, useRef } from 'react';
import { ExternalLink, Monitor } from 'lucide-react';
import Dialog from '../../components/Dialog';
import Button from '../../components/Button';
import { errorMessage } from '../../services/errors';
import {
  active,
  companion,
  type BoardRoute,
  type Run,
  type CompanionPanel,
  type CompanionAction,
} from '../../services/workBoard';

type Props = { route: BoardRoute; run: Run };
function Manager({ route, run, close }: Props & { close: () => void }) {
  const [data, show] = useState<CompanionPanel | null>();
  const [secret, reveal] = useState<{ id: string; code: string }>();
  const [busy, wait] = useState(false);
  const [error, fail] = useState('');
  const [checking, check] = useState<string>();
  const [all, confirmAll] = useState(false);
  const [control, setControl] = useState<string>();
  const guarded = useRef(false);
  const nr = useRef(0);
  const live = run.items.some(active);
  const devices = data?.panel.devices ?? [];
  const invited = devices.find((d) => d.state === 'invited');
  async function act(action: CompanionAction) {
    if (guarded.current) return;
    const id = ++nr.current;
    if (action.type !== 'list') {
      guarded.current = true;
      wait(true);
    }
    try {
      const result = await companion(route, run.base.id, action);
      if (nr.current !== id) return;
      show(result);
      fail('');
      const row = result?.panel.devices.find((d) => d.state === 'invited');
      const code = result?.panel.code;
      if (!row) reveal(undefined);
      else if (code) reveal({ id: row.id, code });
      if (action.type !== 'list') {
        confirmAll(false);
        check(undefined);
        setControl(undefined);
      }
    } catch (e) {
      if (nr.current === id) fail(errorMessage(e));
    } finally {
      if (action.type !== 'list') {
        guarded.current = false;
        wait(false);
      }
    }
  }
  useEffect(() => {
    void act({ type: 'list' });
    return () => {
      nr.current++;
    };
  }, []);
  useEffect(() => {
    if (!devices.length || busy || error) return;
    const next = window.setTimeout(
      () => void act({ type: 'list' }),
      devices.every((d) => d.state === 'paired') ? 3500 : 1100,
    );
    return () => window.clearTimeout(next);
  }, [data, busy, error]);
  return (
    <Dialog
      title="浏览器配对"
      showFooter={false}
      className="wb-clients"
      onClose={() => {
        if (!guarded.current) close();
      }}
    >
      <div className="wb">
        <h3>{run.plan.name}</h3>
        {error && (
          <div className="wb-row">
            <span role="alert" className="error-message">
              {error}
            </span>
            <Button onClick={() => void act({ type: 'list' })}>刷新</Button>
          </div>
        )}
        {data === null && <p>当前平台不支持将任务连接到浏览器。</p>}
        {data === undefined && !error && <p>正在核对连接…</p>}
        {data && (
          <fieldset disabled={busy}>
            <p>
              仅供本机的另一个浏览器查看这项任务的步骤编号和状态。案名、对话、分工内容和文件都不会发送。配对
              1 小时后失效，退出案笺后全部断开。
            </p>
            {live ? (
              <div className="wb-row">
                <Button
                  onClick={() => void act({ type: 'invite', version: run.base.version })}
                  variant={invited ? 'ghost' : 'primary'}
                >
                  {invited ? '更换配对码' : '生成一次性配对码'}
                </Button>
              </div>
            ) : (
              <p>任务已结束。可以断开已有连接。</p>
            )}
            {invited && data.endpoint && (
              <section className="wb-stage">
                <div className="wb-row">
                  <strong>本机地址</strong>
                  <Button icon={ExternalLink} onClick={() => void act({ type: 'open' })}>
                    打开进度页
                  </Button>
                </div>
                <code aria-label="进度页地址">{data.endpoint}</code>
                {secret?.id === invited.id ? (
                  <>
                    <small>在进度页输入配对码，剩余 {invited.seconds} 秒</small>
                    <output className="wb-passcode" aria-label="一次性配对码">
                      {secret.code}
                    </output>
                  </>
                ) : (
                  <small>此配对码还可使用 {invited.seconds} 秒。未记住可以更换。</small>
                )}
                <div>
                  <Button onClick={() => void act({ type: 'revoke', id: invited.id })}>
                    取消邀请
                  </Button>
                </div>
              </section>
            )}
            {devices
              .filter((d) => d.state !== 'invited')
              .map((d) => (
                <section className="wb-stage" key={d.id} aria-label={'连接 ' + d.name}>
                  <div className="wb-row">
                    <strong>{d.name}</strong>
                    <small>
                      {d.state === 'waiting' ? '等待你确认' : d.online ? '在线' : '最近未响应'} ·{' '}
                      {d.state === 'waiting'
                        ? d.seconds + ' 秒'
                        : Math.ceil(d.seconds / 60) + ' 分钟'}
                    </small>
                  </div>
                  {d.challenge ? (
                    <>
                      <p>浏览器名称由对方填写。只接受你刚才发起的连接。</p>
                      <output className="wb-passcode" aria-label="连接校验码">
                        {d.challenge}
                      </output>
                      <label className="wb-checks">
                        <input
                          type="checkbox"
                          checked={checking === d.id}
                          onChange={(e) => check(e.target.checked ? d.id : undefined)}
                        />
                        两处六位数相同
                      </label>
                      <label className="wb-checks">
                        <input
                          type="checkbox"
                          checked={control === d.id}
                          onChange={(e) => setControl(e.target.checked ? d.id : undefined)}
                        />
                        允许暂停后续和停止步骤（含停止全部）
                      </label>
                      <div className="wb-row">
                        <Button onClick={() => void act({ type: 'revoke', id: d.id })}>拒绝</Button>
                        <Button
                          variant="primary"
                          disabled={!live || checking !== d.id}
                          onClick={() =>
                            void act({
                              type: 'approve',
                              id: d.id,
                              challenge: d.challenge!,
                              control: control === d.id,
                            })
                          }
                        >
                          {control === d.id ? '允许查看与控制' : '允许查看进度'}
                        </Button>
                      </div>
                    </>
                  ) : (
                    <div className="wb-row">
                      <span>{d.control ? '可查看、暂停及停止' : '只查看进度'}</span>
                      <Button onClick={() => void act({ type: 'revoke', id: d.id })}>
                        断开连接
                      </Button>
                    </div>
                  )}
                </section>
              ))}
            {data.panel.total > 0 &&
              (all ? (
                <section className="wb-stage">
                  <p>断开本机当前账号所有任务的浏览器，并取消尚未使用的配对码。任务会继续运行。</p>
                  <div className="wb-row">
                    <Button onClick={() => confirmAll(false)}>取消</Button>
                    <Button variant="danger" onClick={() => void act({ type: 'revokeAll' })}>
                      确认全部断开
                    </Button>
                  </div>
                </section>
              ) : (
                <div className="wb-row">
                  <Button variant="ghost" onClick={() => confirmAll(true)}>
                    断开所有任务的连接（{data.panel.total}）
                  </Button>
                </div>
              ))}
          </fieldset>
        )}
      </div>
    </Dialog>
  );
}
export default function TaskClients(props: Props) {
  const [show, set] = useState(false);
  return (
    <>
      <Button icon={Monitor} onClick={() => set(true)}>
        浏览器配对
      </Button>
      {show && <Manager {...props} close={() => set(false)} />}
    </>
  );
}
