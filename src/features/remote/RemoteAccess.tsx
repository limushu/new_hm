import { useCallback, useEffect, useRef, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { Laptop, Smartphone, ScanLine, RefreshCw, ShieldCheck } from 'lucide-react';
import Dialog from '../../components/Dialog';
import { realtime, devices } from '../../platform/remoteRelay';
import { readPairingCode } from '../../platform/readPairingCode';
import { generalChatId } from '../../services/assistantTopics';
import { owner } from '../../services/remote/files';
import { invite, join, type Candidate, type Invitation } from '../../services/remote/pairing';
import type { State } from '../../services/remote/link';
import { client, serve } from '../../services/remote/rpc';
import type { Device, Relay, DeviceStore } from '../../services/remote/transport';
import type { Room } from '../../services/remote/contracts';
import { desktop } from '../../services/remote/desktop';
import { savedTranscript } from '../research/dsh/providerTranscript';
import Phone from './Phone';
import './remote.css';

type Props = {
  role: 'desktop' | 'phone';
  visible: boolean;
  dismiss: () => void;
  cases: Room[];
  relay?: Relay;
  store?: DeviceStore;
  standalone?: boolean;
};
const issue = (e: unknown) =>
  e instanceof Error ? e.message : '当前设备无法保存配对，请检查浏览器存储权限';

export default function RemoteAccess({
  role,
  visible,
  dismiss,
  cases,
  relay = realtime,
  store = devices,
  standalone,
}: Props) {
  const host = role === 'desktop';
  const [device, setDevice] = useState<Device>();
  const [scope, setScope] = useState('');
  const [error, setError] = useState('');
  const [state, setState] = useState<State>('connecting');
  const [waiting, setWaiting] = useState(false);
  const [qr, setQr] = useState<Invitation>();
  const [candidate, setCandidate] = useState<Candidate>();
  const [text, setText] = useState('');
  const [name, setName] = useState('我的手机');
  const [ready, setReady] = useState(false);
  const [generation, restart] = useState(0);
  const [change, tick] = useState(0);
  const [phone, setPhone] = useState<ReturnType<typeof client>>();
  const [manage, setManage] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const serving = useRef<ReturnType<typeof serve> | undefined>(undefined);
  const pairing = useRef<{ close: () => void } | undefined>(undefined);
  const sequence = useRef(0);
  const current = useRef(cases);
  current.current = cases;
  const cancel = useCallback(() => {
    sequence.current++;
    pairing.current?.close();
    pairing.current = undefined;
    setCandidate(undefined);
    setWaiting(false);
    setQr(undefined);
    setReady(false);
  }, []);
  useEffect(() => {
    if (!visible) cancel();
    return () => {
      sequence.current++;
      pairing.current?.close();
    };
  }, [visible, cancel]);
  useEffect(() => {
    let alive = true;
    void (host ? owner(generalChatId) : Promise.resolve('phone'))
      .then(async (id) => {
        if (!id) throw Error('请先打开工作区');
        const saved = await store.read(role + '/' + id);
        if (!alive) return;
        setScope(id);
        setDevice(saved);
      })
      .catch((e) => {
        if (alive) setError(issue(e));
      });
    return () => {
      alive = false;
    };
  }, [host, role, store, generation]);
  const persist = async (next?: Device) => {
    if (!scope) throw Error('工作区还未就绪');
    if (host && (await owner(generalChatId)) !== scope) throw Error('电脑工作区已切换，请重新连接');
    await store.write(role + '/' + scope, next);
    setDevice(next);
  };
  useEffect(() => {
    if (!device || device.paused || !scope) return;
    setState('connecting');
    if (host) {
      const service = serve(
        relay,
        device,
        desktop(
          scope,
          () => current.current.map(({ id, title }) => ({ id, title })),
          savedTranscript,
        ),
        setState,
      );
      serving.current = service;
      return () => {
        service.close();
        serving.current = undefined;
      };
    }
    const session = client(
      relay,
      device,
      setState,
      () => tick((n) => n + 1),
      () => {
        setDevice(undefined);
        void store.write(role + '/' + scope).catch((e) => setError(issue(e)));
        setError('电脑已解除配对');
      },
    );
    setPhone(session);
    return () => {
      session.close();
      setPhone(undefined);
    };
  }, [host, role, scope, device, relay, store, generation]);

  async function start(code?: string) {
    cancel();
    setError('');
    setWaiting(true);
    const seq = sequence.current;
    const live = () => sequence.current === seq;
    const status = (v: boolean) => {
      if (live()) setReady(v);
    };
    try {
      if (!globalThis.crypto?.subtle)
        throw Error('当前环境不支持加密连接，请在案笺或安全网页内配对');
      if (host) {
        const invitation = await invite(
          relay,
          (c) => {
            if (live()) setCandidate(c);
          },
          status,
        );
        if (!live()) return invitation.close();
        const expiry = setTimeout(() => {
          if (live()) {
            cancel();
            setError('配对码已过期，请重新生成');
          }
        }, invitation.expires - Date.now());
        pairing.current = {
          close() {
            clearTimeout(expiry);
            invitation.close();
          },
        };
        setQr(invitation);
      } else {
        const request = await join(relay, code ?? text, name, status);
        if (!live()) return request.close();
        setCandidate(request);
        let accepted = false;
        const link = connectForPair(request.device, async () => {
          if (!live() || accepted) return;
          accepted = true;
          try {
            await persist(request.device);
            if (live()) {
              cancel();
              setText('');
            }
          } catch (e) {
            if (live()) {
              cancel();
              setError(issue(e));
            }
          }
        });
        const timer = setTimeout(
          () => {
            if (live()) {
              cancel();
              setError('未能确认连接，请检查两台设备的网络和时间后重新配对');
            }
          },
          request.expires - Date.now() + 5000,
        );
        pairing.current = {
          close() {
            clearTimeout(timer);
            link.close();
            request.close();
          },
        };
      }
    } catch (e) {
      if (live()) {
        cancel();
        setError(issue(e));
      }
    }
  }
  function connectForPair(d: Device, onReady: () => void) {
    return client(
      relay,
      d,
      (s) => {
        if (s === 'online') onReady();
      },
      () => {},
      () => {},
    );
  }
  async function accept() {
    if (!candidate || !host || !qr) return;
    try {
      if (qr.expires <= Date.now()) throw Error('二维码已过期');
      await persist(candidate.device);
      cancel();
      setError('');
    } catch (e) {
      setError(issue(e));
    }
  }
  async function remove() {
    try {
      await store.write(role + '/' + scope);
      await serving.current?.revoke();
      setDevice(undefined);
      setConfirm(false);
      setManage(false);
      setError('');
      setState('connecting');
    } catch (e) {
      setError(issue(e));
    }
  }
  if (!visible) return null;
  const statusText = device?.paused
    ? '已暂停'
    : state === 'online'
      ? '已连接'
      : state === 'waiting'
        ? host
          ? '等待手机在线'
          : '等待电脑上线'
        : '正在连接中继';
  const content =
    phone && device && !manage ? (
      <Phone
        call={phone.call}
        change={change}
        online={state === 'online'}
        status={statusText}
        manage={() => setManage(true)}
      />
    ) : (
      <div className="remote-setup">
        {standalone && <h2>案笺 · 远程工作区</h2>}
        {error && (
          <p role="alert" className="error-message">
            {error}
          </p>
        )}
        {device ? (
          <section>
            <div className="remote-device">
              {host ? <Smartphone /> : <Laptop />}
              <div>
                <strong>{device.name}</strong>
                <p>
                  <i data-connected={state === 'online' && !device.paused} />
                  {statusText}
                </p>
              </div>
            </div>
            <p>配对于 {new Date(device.since).toLocaleString()}</p>
            <p>
              {host
                ? '关闭这个窗口后仍可连接。请让电脑保持唤醒，案笺可最小化。'
                : '手机断网或锁屏时，电脑上的任务会继续。重新连接后查看同一条会话。'}
            </p>
            {!host && (
              <button type="button" className="remote-main" onClick={() => setManage(false)}>
                返回会话
              </button>
            )}
            {host && (
              <button
                type="button"
                onClick={() =>
                  void persist({ ...device, paused: !device.paused }).catch((e) =>
                    setError(issue(e)),
                  )
                }
              >
                {device.paused ? '恢复连接' : '暂停远程访问'}
              </button>
            )}
            {!device.paused && (
              <button type="button" onClick={() => restart((n) => n + 1)}>
                <RefreshCw />
                重新连接
              </button>
            )}
            <button type="button" onClick={() => setConfirm(!confirm)}>
              {confirm ? '取消' : '解除配对'}
            </button>
            {confirm && (
              <div>
                <p>解除后需要重新配对。已提交的任务会在电脑上继续。</p>
                <button type="button" className="remote-danger" onClick={() => void remove()}>
                  确认解除配对
                </button>
              </div>
            )}
          </section>
        ) : candidate ? (
          <section>
            <h3>{host ? '确认连接「' + candidate.device.name + '」' : '请在电脑上确认'}</h3>
            <p>请核对两台设备显示的六位数字是否一致。</p>
            <strong className="remote-code">
              {candidate.digits.slice(0, 3)} {candidate.digits.slice(3)}
            </strong>
            {host && (
              <>
                <p>
                  配对后，这部手机可查看当前工作区的全部案件和独立会话、使用已连接的模型、发送文件、批准操作和归档材料。
                </p>
                <button type="button" className="remote-main" onClick={() => void accept()}>
                  数字一致，允许连接
                </button>
              </>
            )}
            <button type="button" onClick={cancel}>
              {host ? '拒绝' : '取消配对'}
            </button>
          </section>
        ) : (
          <section>
            <div className="remote-device">
              {host ? <Smartphone /> : <Laptop />}
              <div>
                <strong>{host ? '在手机上接续会话' : '连接我的电脑'}</strong>
                <p>
                  {host
                    ? '在手机端打开远程工作区，扫描电脑上的配对码。'
                    : '在电脑上打开「设置 → 远程工作区 → 连接手机」。'}
                </p>
              </div>
            </div>
            {host ? (
              qr ? (
                <div>
                  <div className="remote-qr">
                    <QRCodeSVG value={qr.code} size={196} marginSize={4} />
                  </div>
                  <p role="status">{ready ? '配对码 3 分钟内有效' : '正在连接中继，请检查网络…'}</p>
                  <details>
                    <summary>改用文字配对码</summary>
                    <textarea
                      aria-label="电脑配对码"
                      readOnly
                      value={qr.code}
                      onFocus={(e) => e.currentTarget.select()}
                    />
                  </details>
                  <button type="button" onClick={cancel}>
                    取消配对
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  className="remote-main"
                  disabled={!scope || waiting}
                  onClick={() => void start()}
                >
                  生成配对码
                </button>
              )
            ) : (
              <>
                <label>
                  此设备名称
                  <input value={name} maxLength={30} onChange={(e) => setName(e.target.value)} />
                </label>
                <label className="remote-main remote-scan">
                  <ScanLine />
                  拍摄配对码
                  <input
                    hidden
                    type="file"
                    accept="image/*"
                    capture="environment"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      e.target.value = '';
                      if (f)
                        void readPairingCode(f)
                          .then((v) => start(v))
                          .catch((e) => setError(issue(e)));
                    }}
                  />
                </label>
                <details>
                  <summary>输入文字配对码</summary>
                  <textarea
                    aria-label="配对码"
                    placeholder="粘贴电脑上的文字配对码"
                    value={text}
                    onChange={(e) => setText(e.target.value)}
                  />
                  <button
                    type="button"
                    disabled={!text.trim() || !scope || waiting}
                    onClick={() => void start()}
                  >
                    请求连接
                  </button>
                </details>
              </>
            )}
            {!scope && error && (
              <button type="button" onClick={() => restart((n) => n + 1)}>
                重新读取
              </button>
            )}
          </section>
        )}
        <p className="remote-note">
          <ShieldCheck />
          端到端加密 · 任务在电脑执行，模型凭据留在电脑。
        </p>
      </div>
    );
  return standalone ? (
    <main className="remote-full">{content}</main>
  ) : (
    <Dialog
      title={host ? '远程工作区' : 'AI 助手 · 电脑'}
      className={'remote-dialog ' + (host ? '' : 'remote-phone')}
      onClose={dismiss}
      showFooter={false}
    >
      {content}
    </Dialog>
  );
}
