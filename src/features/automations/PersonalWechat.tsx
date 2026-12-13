import { useEffect, useRef, useState } from 'react';
import { MessageCircle } from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import Button from '../../components/Button';
import Dialog from '../../components/Dialog';
import {
  personalWechat,
  scheduledTasks,
  type DigestPlanner,
  type InboxStatus,
  type PairingResult,
} from '../../platform/scheduledTasks';
import { modelChat } from '../../services/modelChat';
import { errorMessage } from '../../services/errors';
import { labels, type Provider } from '../research/research';

const receipt: Record<string, string> = {
  queued: '等待发送',
  planning: '助手准备中',
  sending: '正在发送',
  accepted: '微信已受理',
  activate: '请在微信 ClawBot 中发一句话，重新激活',
  reconnect: '请重新扫码连接',
  failed: '微信拒绝了这次发送',
  unconfirmed: '发送结果未确认',
  canceled: '已取消',
  expired: '已过执行日',
  model_failed: '模型未完成技能调用',
};
type Scan = Extract<PairingResult, { stage: 'scan' }>;
function PairWechat({ onClose, onPaired }: { onClose: () => void; onPaired: () => void }) {
  const [challenge, setChallenge] = useState<Scan>(),
    [stage, setStage] = useState('starting'),
    [pin, setPin] = useState(''),
    [issue, setIssue] = useState('');
  const [attempt, setAttempt] = useState(0),
    [submitted, setSubmitted] = useState<string>();
  useEffect(() => {
    let live = true;
    let id: string | undefined;
    setStage('starting');
    setIssue('');
    setChallenge(undefined);
    setPin('');
    setSubmitted(undefined);
    void personalWechat
      .start()
      .then((r) => {
        if (r.stage !== 'scan') throw Error('微信未返回二维码');
        id = r.id;
        if (live) {
          setChallenge(r);
          setStage('waiting');
        } else void personalWechat.cancel(id).catch(() => {});
      })
      .catch((e) => {
        if (live) setIssue(errorMessage(e));
      });
    return () => {
      live = false;
      if (id) void personalWechat.cancel(id).catch(() => {});
    };
  }, [attempt]);
  const id = challenge?.id;
  const canPoll = !!id && stage !== 'expired' && (stage !== 'pin' || !!submitted);
  useEffect(() => {
    if (!id || !canPoll) return;
    let live = true,
      timer = 0;
    const poll = async () => {
      try {
        const result = await personalWechat.poll(id, submitted);
        if (!live) return;
        setIssue('');
        if (result.stage === 'connected') {
          onPaired();
          return;
        }
        setStage(result.stage);
        if (result.stage === 'pin') {
          setSubmitted(undefined);
          setPin('');
          return;
        }
        if (result.stage === 'expired') return;
        if (submitted) {
          setSubmitted(undefined);
          return;
        }
      } catch (e) {
        if (!live) return;
        setIssue(errorMessage(e));
      }
      if (live) timer = window.setTimeout(poll, 1500);
    };
    void poll();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [id, canPoll, submitted]);
  return (
    <Dialog title="连接本人的微信" onClose={onClose}>
      {stage === 'expired' ? (
        <p>二维码已失效，请重新获取。</p>
      ) : (
        <>
          {challenge && (
            <div className="personal-qr">
              <QRCodeSVG
                value={challenge.content}
                size={168}
                marginSize={4}
                title="微信 ClawBot 连接二维码"
                role="img"
              />
            </div>
          )}
          <p>
            {stage === 'starting'
              ? '正在向微信获取二维码…'
              : stage === 'scanned'
                ? '已扫码，请在手机上确认。'
                : stage === 'pin'
                  ? '输入手机微信上显示的数字。'
                  : '用自己的手机微信扫码，并确认连接案笺。'}
          </p>
          {stage === 'pin' && (
            <div className="automation-phone">
              <input
                aria-label="微信确认数字"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={12}
                value={pin}
                onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
              />
              <Button disabled={!pin || !!submitted} onClick={() => setSubmitted(pin)}>
                确认数字
              </Button>
            </div>
          )}
        </>
      )}
      {issue && (
        <p role="alert" className="error-message">
          {issue}
        </p>
      )}
      {(stage === 'expired' || issue) && (
        <Button onClick={() => setAttempt((v) => v + 1)}>重新获取二维码</Button>
      )}
    </Dialog>
  );
}
export default function PersonalWechat({
  schedule,
}: {
  schedule: { enabled: boolean; time: string };
}) {
  const [status, setStatus] = useState<InboxStatus>(),
    [issue, setIssue] = useState(''),
    [notice, setNotice] = useState('');
  const [dialog, setDialog] = useState<'pair' | 'authorize' | 'unlink'>(),
    [busy, setBusy] = useState(false);
  const [models, setModels] = useState<(DigestPlanner & { name: string })[]>([]),
    [choice, setChoice] = useState('');
  const serial = useRef(0);
  const read = async () => {
    const seq = ++serial.current;
    try {
      const next = await personalWechat.status();
      if (seq === serial.current) {
        setStatus(next);
        setIssue('');
      }
    } catch (e) {
      if (seq === serial.current) setIssue(errorMessage(e));
    }
  };
  useEffect(() => {
    void read();
    const focus = () => void read();
    window.addEventListener('focus', focus);
    const stop = scheduledTasks.watch(focus);
    const timer = window.setInterval(focus, 20000);
    return () => {
      serial.current++;
      clearInterval(timer);
      window.removeEventListener('focus', focus);
      void stop.then(
        (off) => off(),
        () => {},
      );
    };
  }, []);
  useEffect(() => {
    if (dialog !== 'authorize') return;
    let live = true;
    void modelChat
      .catalog()
      .then(async (catalog) => {
        const rows = await Promise.allSettled(
          catalog
            .filter(([, cap]) => cap.installed && cap.history === 'messages')
            .map(async ([provider]) => {
              const a = await modelChat.status(provider);
              return a.status === 'ready' && a.connection
                ? {
                    provider,
                    connection: a.connection,
                    name: a.model || labels[provider as Provider] || provider,
                  }
                : null;
            }),
        );
        if (live)
          setModels(rows.flatMap((r) => (r.status === 'fulfilled' && r.value ? [r.value] : [])));
      })
      .catch((e) => {
        if (live) setIssue(errorMessage(e));
      });
    return () => {
      live = false;
    };
  }, [dialog]);
  const act = async (work: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setNotice('');
    setIssue('');
    try {
      await work();
      await read();
    } catch (e) {
      setIssue(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const latest = status?.receipts[0];
  return (
    <section className="automation-channel" aria-label="个人微信提醒">
      <div className="automation-row">
        <div className="automation-subtitle">
          <MessageCircle />
          <div>
            <h2>个人微信提醒</h2>
            <p>
              {!status
                ? '正在读取连接…'
                : !status.paired
                  ? '让这台电脑把每日待办数量发到你自己的微信。'
                  : !status.active
                    ? '请在手机的「微信 ClawBot」会话发一句话，激活收件。'
                    : !status.enabled
                      ? '微信已连接，定时发送未授权。'
                      : schedule.enabled
                        ? `每天 ${schedule.time} 发到本人微信`
                        : '微信已授权，每日任务已暂停。'}
            </p>
          </div>
        </div>
        {status &&
          (status.paired ? (
            <div className="automation-actions">
              <Button
                disabled={busy}
                onClick={() => {
                  setChoice(status.planner?.provider ?? '');
                  setDialog('authorize');
                }}
              >
                {status.enabled ? '发送设置' : '授权定时发送'}
              </Button>
              <Button variant="ghost" onClick={() => setDialog('unlink')}>
                断开微信
              </Button>
            </div>
          ) : (
            <Button onClick={() => setDialog('pair')}>扫码连接微信</Button>
          ))}
      </div>
      {status?.paired && (
        <div className="automation-actions">
          <Button
            disabled={busy}
            variant="ghost"
            onClick={() =>
              void act(async () => {
                const result = await personalWechat.test();
                setNotice('测试消息 · ' + (receipt[result.state] || result.state));
              })
            }
          >
            发送测试消息
          </Button>
          {status.enabled && (
            <Button
              variant="ghost"
              disabled={busy}
              onClick={() =>
                void act(async () => {
                  await personalWechat.authorize(false, null);
                })
              }
            >
              暂停微信提醒
            </Button>
          )}
        </div>
      )}
      {latest && (
        <details className="wechat-receipts">
          <summary>
            最近微信提醒 · {latest.day} · {receipt[latest.state] || latest.state}
          </summary>
          <ul>
            {status.receipts.map((r) => (
              <li key={r.day}>
                {r.day} · {receipt[r.state] || r.state}
              </li>
            ))}
          </ul>
        </details>
      )}
      {notice && <p role="status">{notice}</p>}
      {(issue || status?.problem) && (
        <p role="alert" className="error-message">
          {issue || errorMessage(status?.problem)}
        </p>
      )}
      {dialog === 'pair' && (
        <PairWechat
          onClose={() => setDialog(undefined)}
          onPaired={() => {
            setDialog(undefined);
            void read();
          }}
        />
      )}
      {dialog === 'unlink' && (
        <Dialog
          title="断开本人微信"
          onClose={() => setDialog(undefined)}
          submitLabel="断开连接"
          danger
          onSubmit={async () => {
            await personalWechat.unlink();
            await read();
          }}
        >
          断开后将清除这台电脑的微信凭据，并取消待发送的提醒。
        </Dialog>
      )}
      {dialog === 'authorize' && (
        <Dialog
          title="授权定时发送到本人微信"
          onClose={() => setDialog(undefined)}
          submitLabel="保存授权"
          onSubmit={async () => {
            const model = models.find((m) => m.provider === choice);
            if (choice && !model) throw Error('请选择已连接的模型');
            await personalWechat.authorize(
              true,
              model ? { provider: model.provider, connection: model.connection } : null,
            );
            await read();
          }}
        >
          <label>
            执行方式
            <select value={choice} onChange={(e) => setChoice(e.target.value)}>
              <option value="">本机直接发送</option>
              {choice && !models.some((m) => m.provider === choice) && (
                <option value={choice} disabled>
                  等待模型连接
                </option>
              )}
              {models.map((m) => (
                <option value={m.provider} key={m.provider}>
                  由 {m.name} 调用发送技能
                </option>
              ))}
            </select>
          </label>
          <p>
            每天 {schedule.time}{' '}
            发送逾期、今日、以后和未定日期的数量。请保持电脑联网、案笺打开或驻留托盘。微信会话失效后，在机器人会话里发一句话可重新激活。
          </p>
          {choice && <p>所选模型会收到日期和四项数量，并可调用本机发送技能一次。</p>}
        </Dialog>
      )}
    </section>
  );
}
