import { useEffect, useState } from 'react';
import { Smartphone } from 'lucide-react';
import Button from '../../components/Button';
import Dialog from '../../components/Dialog';
import { useAction } from '../../components/useAction';
import { scheduledTasks, type ScheduledTaskStatus } from '../../platform/scheduledTasks';
import { command } from '../../services/repository';
import type { IdentitySnapshot } from '../../domain/identity';

type Props = { data: ScheduledTaskStatus; update: (data: ScheduledTaskStatus) => void };
function BindPhone({ close, update }: { close: () => void; update: Props['update'] }) {
  const [phone, setPhone] = useState(''),
    [code, setCode] = useState(''),
    [challenge, setChallenge] = useState('');
  const [until, setUntil] = useState(0),
    [now, setNow] = useState(Date.now);
  const [identity, setIdentity] = useState<IdentitySnapshot>(),
    [loadError, setLoadError] = useState('');
  const login = useAction();
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    let live = true;
    void Promise.resolve().then(async () => {
      if (!live) return;
      try {
        const next = await command('identity_status', {});
        if (live) setIdentity(next);
      } catch (e) {
        if (live) setLoadError(String(e));
      }
    });
    return () => {
      live = false;
    };
  }, [refresh]);
  const left = Math.max(0, Math.ceil((until - now) / 1000));
  useEffect(() => {
    if (!until) return;
    const id = window.setInterval(() => {
      const t = Date.now();
      setNow(t);
      if (t >= until) clearInterval(id);
    }, 1000);
    return () => clearInterval(id);
  }, [until]);
  const send = async () => {
    const r = await scheduledTasks.challenge(phone);
    setChallenge(r.challenge);
    setCode('');
    const t = Date.now();
    setNow(t);
    setUntil(t + 60000);
  };
  const valid = /^1[3-9]\d{9}$/.test(phone);
  return (
    <Dialog
      title="绑定短信通知"
      onClose={close}
      submitLabel={challenge ? '验证并启用短信' : '获取验证码'}
      submitDisabled={
        !identity?.account || !valid || (challenge ? !/^\d{6}$/.test(code) : left > 0)
      }
      onSubmit={async () => {
        if (!challenge) {
          await send();
          return false;
        }
        update(await scheduledTasks.verify(challenge, code));
      }}
    >
      <p className="field-hint">
        每天在任务执行后接收一条待办数量摘要。短信不包含案名、当事人或待办正文。
      </p>
      {!identity && !loadError && <p role="status">正在读取案笺账号…</p>}
      {loadError && (
        <div className="automation-login">
          <p role="alert">{loadError}</p>
          <Button
            onClick={() => {
              setLoadError('');
              setRefresh((v) => v + 1);
            }}
          >
            重新读取账号
          </Button>
        </div>
      )}
      {identity && !identity.account && (
        <div className="automation-login">
          <p>登录案笺后即可验证收件号码。</p>
          {identity.providers
            .filter((p) => p.enabled)
            .map(({ provider }) => (
              <Button
                key={provider}
                disabled={login.busy}
                onClick={() =>
                  void login.run(async () =>
                    setIdentity(await command('identity_sign_in', { provider })),
                  )
                }
              >
                使用 {{ apple: 'Apple', google: 'Google', azure: 'Microsoft' }[provider]} 登录
              </Button>
            ))}
          {!identity.providers.some((p) => p.enabled) && (
            <p className="field-hint">当前设备暂时没有可用的账号登录方式。</p>
          )}
          {login.error && <p role="alert">{login.error}</p>}
        </div>
      )}
      {identity?.account && (
        <>
          <label>
            中国大陆手机号
            <div className="automation-phone">
              <span>+86</span>
              <input
                type="tel"
                inputMode="tel"
                autoComplete="tel-national"
                maxLength={11}
                value={phone}
                readOnly={!!challenge}
                onChange={(e) => setPhone(e.target.value.trim())}
              />
            </div>
          </label>
          {challenge && (
            <>
              <label>
                短信验证码
                <input
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                />
              </label>
              <div className="automation-actions">
                <Button disabled={left > 0 || login.busy} onClick={() => void login.run(send)}>
                  {left ? left + ' 秒后可重发' : '重新获取验证码'}
                </Button>
                <Button
                  variant="ghost"
                  onClick={() => {
                    setChallenge('');
                    setPhone('');
                    setCode('');
                  }}
                >
                  更换号码
                </Button>
              </div>
              {login.error && <p role="alert">{login.error}</p>}
            </>
          )}
        </>
      )}
    </Dialog>
  );
}
export default function SmsSubscription({ data, update }: Props) {
  const [dialog, setDialog] = useState<'bind' | 'unlink'>();
  const action = useAction();
  const recipient = data.recipient;
  return (
    <section className="automation-channel" aria-label="短信通知">
      <div className="automation-row">
        <div className="automation-subtitle">
          <Smartphone />
          <div>
            <h2>短信通知</h2>
            <p>
              {recipient
                ? recipient.masked + ' · ' + (recipient.enabled ? '已启用' : '已暂停')
                : '未绑定手机号'}
            </p>
          </div>
        </div>
        <div className="automation-actions">
          {recipient ? (
            <>
              <Button
                disabled={action.busy}
                onClick={() =>
                  void action.run(async () =>
                    update(await scheduledTasks.smsEnabled(!recipient.enabled)),
                  )
                }
              >
                {recipient.enabled ? '暂停短信' : '恢复短信'}
              </Button>
              <Button variant="ghost" onClick={() => setDialog('unlink')}>
                解绑
              </Button>
            </>
          ) : (
            <Button onClick={() => setDialog('bind')}>绑定手机号</Button>
          )}
        </div>
      </div>
      {action.error && (
        <p role="alert" className="error-message">
          {action.error}
        </p>
      )}
      {dialog === 'bind' && <BindPhone close={() => setDialog(undefined)} update={update} />}
      {dialog === 'unlink' && (
        <Dialog
          title="解除手机号绑定"
          danger
          submitLabel="确认解绑"
          onClose={() => setDialog(undefined)}
          onSubmit={async () => update(await scheduledTasks.unlink())}
        >
          <p>停止向 {recipient?.masked} 发送新的短信，移除账号中的号码。案笺会继续生成本机摘要。</p>
        </Dialog>
      )}
    </section>
  );
}
