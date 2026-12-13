import { useEffect, useRef, useState } from 'react';
import { MessageCircle } from 'lucide-react';
import Button from '../../components/Button';
import Dialog from '../../components/Dialog';
import { command } from '../../services/repository';
import { errorMessage } from '../../services/errors';
import { scheduledTasks, type WechatStatus, type SmsState } from '../../platform/scheduledTasks';
import type { IdentitySnapshot } from '../../domain/identity';

const receipt: Record<SmsState, string> = {
  queued: '待发送',
  accepted: '微信已受理',
  checking: '等待微信回执',
  delivered: '微信已送达',
  failed: '发送失败',
  expired: '已过期',
  canceled: '已取消',
  unconfirmed: '送达未确认',
};
export default function WechatSubscription({ enabled, time }: { enabled: boolean; time: string }) {
  const [status, setStatus] = useState<WechatStatus>();
  const [account, setAccount] = useState<IdentitySnapshot>();
  const [dialog, setDialog] = useState<'subscribe' | 'unsubscribe' | 'login'>();
  const [busy, setBusy] = useState(false),
    [issue, setIssue] = useState('');
  const [now, setNow] = useState(Date.now);
  const serial = useRef(0),
    loading = useRef(false),
    actionLock = useRef(false);
  const read = async () => {
    if (loading.current || actionLock.current) return;
    loading.current = true;
    const req = ++serial.current;
    try {
      const id = await command('identity_status', {});
      if (req !== serial.current) return;
      setAccount(id);
      if (!id.account) {
        setStatus(undefined);
        setIssue('');
        return;
      }
      const next = await scheduledTasks.wechat({ action: 'status' });
      if (req !== serial.current) return;
      setStatus((old) => ({
        ...next,
        challenge: next.challenge
          ? {
              ...next.challenge,
              qrImage: next.challenge.id === old?.challenge?.id ? old.challenge.qrImage : null,
            }
          : null,
      }));
      setIssue('');
    } catch (e) {
      if (req === serial.current) {
        setIssue(errorMessage(e));
        setStatus(undefined);
      }
    } finally {
      loading.current = false;
    }
  };
  const pending = status?.challenge?.id;
  useEffect(() => {
    loading.current = false;
    void read();
    const id = window.setInterval(
      () => void read(),
      dialog === 'subscribe' && pending ? 3000 : 60000,
    );
    const focus = () => void read();
    window.addEventListener('focus', focus);
    return () => {
      serial.current++;
      clearInterval(id);
      window.removeEventListener('focus', focus);
    };
  }, [pending, dialog]);
  useEffect(() => {
    if (!pending) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [pending]);
  // Keep an explicit completion state in the open dialog after the phone confirms.
  const act = async (fn: () => Promise<void>) => {
    if (actionLock.current) return;
    actionLock.current = true;
    serial.current++;
    setBusy(true);
    setIssue('');
    try {
      await fn();
    } catch (e) {
      setIssue(errorMessage(e));
    } finally {
      setBusy(false);
      actionLock.current = false;
    }
  };
  const begin = () =>
    act(async () => {
      setStatus(await scheduledTasks.wechat({ action: 'begin' }));
      setNow(Date.now());
      setDialog('subscribe');
    });
  const c = status?.challenge,
    remaining = c ? Math.max(0, Math.ceil((Date.parse(c.expiresAt) - now) / 1000)) : 0;
  const close = () => setDialog(undefined);
  const line = !account?.account
    ? account
      ? '登录后可订阅自己的每日摘要。'
      : '正在读取账号…'
    : status?.binding
      ? status.available
        ? status.source
          ? enabled
            ? '每天 ' + time + ' 发送到你的微信'
            : '已订阅，定时任务已暂停'
          : '已订阅，使用订阅设备的时间和待办'
        : '微信提醒通道已暂停，可退订'
      : status?.available === false
        ? '案笺公众号的微信提醒尚未开放。'
        : status
          ? '通过案笺公众号接收自己的待办数量。'
          : '正在读取订阅状态…';
  const delivered = status?.deliveries?.[0];
  return (
    <section className="automation-channel" aria-label="微信提醒">
      <div className="automation-row">
        <div className="automation-subtitle">
          <MessageCircle />
          <div>
            <h2>微信提醒</h2>
            <p>{!status && issue ? '暂时无法读取订阅状态。' : line}</p>
          </div>
        </div>
        {account && !account.account ? (
          <Button onClick={() => setDialog('login')}>登录案笺</Button>
        ) : status?.binding ? (
          <Button variant="ghost" onClick={() => setDialog('unsubscribe')}>
            退订微信提醒
          </Button>
        ) : status?.available ? (
          <Button disabled={busy} onClick={() => void begin()}>
            {c ? '继续订阅' : '订阅微信提醒'}
          </Button>
        ) : null}
      </div>
      {status?.binding && (
        <p className="field-hint">
          {status.syncedAt
            ? '最近同步待办数量 · ' + new Date(status.syncedAt).toLocaleString()
            : '等候订阅设备首次同步待办数量。'}
        </p>
      )}
      {delivered && (
        <details className="wechat-receipts">
          <summary>
            最近微信提醒 · {delivered.day} · {receipt[delivered.state]}
          </summary>
          <ul>
            {status.deliveries.map((x) => (
              <li key={x.day}>
                {x.day}　{receipt[x.state]}
              </li>
            ))}
          </ul>
        </details>
      )}
      {issue && !dialog && (
        <div role="alert" className="automation-actions">
          <span>{issue}</span>
          <Button variant="ghost" onClick={() => void read()}>
            刷新
          </Button>
        </div>
      )}
      {dialog === 'subscribe' && (
        <Dialog title="订阅案笺微信提醒" onClose={close} showFooter={false}>
          {status?.binding ? (
            <>
              <p role="status">
                订阅成功。
                {enabled
                  ? '每天 ' + time + ' 会通过案笺公众号发送摘要。'
                  : '启用每日任务后开始发送。'}
              </p>
              <Button onClick={close}>完成</Button>
            </>
          ) : c && remaining > 0 ? (
            <>
              <p>用自己的微信扫码，关注「案笺」，在公众号会话中发送下方的六位订阅码。</p>
              {c.qrImage && !c.scanned && (
                <img className="wechat-qr" alt="当前案笺账号专用的微信订阅二维码" src={c.qrImage} />
              )}
              <p className="wechat-code" aria-label="订阅码">
                {c.code}
              </p>
              <p className="field-hint" role="status">
                {c.scanned ? '已扫码，等待公众号收到订阅码。' : '等待扫码。'} 订阅码还有{' '}
                {Math.ceil(remaining / 60)} 分钟有效。
              </p>
              <p className="field-hint">
                案笺仅同步各日期的待办数量。电脑关闭时根据最近同步的数量发送。可在公众号回复「退订」。
              </p>
              <Button
                disabled={busy}
                onClick={() =>
                  void act(async () => {
                    setStatus(await scheduledTasks.wechat({ action: 'cancel', challenge: c.id }));
                    close();
                  })
                }
              >
                取消此次订阅
              </Button>
            </>
          ) : (
            <>
              <p>这次订阅码已失效。</p>
              <Button disabled={busy} onClick={() => void begin()}>
                获取新二维码
              </Button>
            </>
          )}
          {issue && <p role="alert">{issue}</p>}
        </Dialog>
      )}
      {dialog === 'unsubscribe' && (
        <Dialog
          title="退订微信提醒"
          onClose={close}
          danger
          submitLabel="确认退订"
          onSubmit={async () => {
            if (!status?.binding) return;
            setStatus(
              await scheduledTasks.wechat({ action: 'unsubscribe', binding: status.binding }),
            );
          }}
        >
          <p>停止向这个账号关联的微信发送待办数量。仍可在案笺内查看每日摘要。</p>
        </Dialog>
      )}
      {dialog === 'login' && (
        <Dialog title="登录案笺" onClose={close} showFooter={false}>
          <p>使用自己的案笺账号，然后用自己的微信扫码确认。</p>
          {account?.providers
            .filter((p) => p.enabled)
            .map((p) => (
              <Button
                key={p.provider}
                disabled={busy}
                onClick={() =>
                  void act(async () => {
                    setAccount(await command('identity_sign_in', { provider: p.provider }));
                    close();
                  })
                }
              >
                使用 {{ apple: 'Apple', google: 'Google', azure: 'Microsoft' }[p.provider]} 登录
              </Button>
            ))}
          {issue && <p role="alert">{issue}</p>}
        </Dialog>
      )}
    </section>
  );
}
