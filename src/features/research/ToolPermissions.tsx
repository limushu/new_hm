import { useEffect, useState } from 'react';
import { RefreshCw, ShieldCheck } from 'lucide-react';
import Dialog from '../../components/Dialog';
import Button from '../../components/Button';
import { errorMessage } from '../../services/errors';
import { modelChat, type ReadLease } from '../../services/modelChat';
import './tool-permissions.css';

type Props = {
  session: string | null;
  inCase: boolean;
  enabled: boolean;
  destination: string;
  change?: (enabled: boolean) => void;
  close: () => void;
};

export default function ToolPermissions({
  session,
  inCase,
  enabled,
  destination,
  change,
  close,
}: Props) {
  const [rows, setRows] = useState<ReadLease[]>([]);
  const [generation, refresh] = useState(0);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  useEffect(() => {
    let current = true;
    setBusy(true);
    setError('');
    modelChat
      .permissions({ action: 'list' })
      .then((items) => {
        if (current) setRows(items);
      })
      .catch((e) => {
        if (current) setError(errorMessage(e));
      })
      .finally(() => {
        if (current) setBusy(false);
      });
    return () => {
      current = false;
    };
  }, [generation]);
  useEffect(() => {
    if (!rows.length) return;
    const next = Math.min(...rows.map((r) => r.expires));
    const timer = window.setTimeout(
      () => setRows((prev) => prev.filter((r) => r.expires > Date.now())),
      Math.max(1, next - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [rows]);
  const revoke = async (id: string) => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      setRows(await modelChat.permissions({ action: 'revoke', id }));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog className="ca-permissions-dialog" title="工具权限" showFooter={false} onClose={close}>
      <div className="ca-permissions">
        {change && (
          <section>
            <h3>
              <ShieldCheck size={17} />
              下一次提问
            </h3>
            <p>默认按需询问。手动添加的引用会随问题一起发送，仍有效的临时授权可用于相同的读取。</p>
            <div className="ca-permission-rule">
              <strong>{inCase ? '查阅本案' : '查阅全部在办台账'}</strong>
              <p>
                {inCase
                  ? '允许查阅本案材料、当事人、进展、待办和已授权要点。'
                  : '允许查阅全部在办案件的名称、节点、工作记录摘录和待办日期。'}
                相关内容可交给 {destination}。发送一次后自动关闭。
              </p>
              <Button
                variant={enabled ? 'secondary' : 'primary'}
                onClick={() => {
                  change(!enabled);
                  close();
                }}
              >
                {enabled ? '取消本轮授权' : '仅允许下一次提问'}
              </Button>
            </div>
          </section>
        )}
        <section>
          <div className="ca-permission-heading">
            <h3>本机临时授权</h3>
            <Button
              icon={RefreshCw}
              aria-label="刷新授权"
              variant="ghost"
              disabled={busy}
              onClick={() => refresh((v) => v + 1)}
            />
          </div>
          <p>
            仅限原会话和接收模型。撤销后再次读取会重新询问，已发送的内容仍在历史中。修改和外发另行确认。
          </p>
          {error && <p role="alert">{error}</p>}
          {!rows.length && !error && <p role="status">{busy ? '正在查询…' : '暂无临时授权'}</p>}
          {rows.map((row) => (
            <div className="ca-permission-rule" key={row.id}>
              <div className="ca-permission-heading">
                <strong>{row.operation}</strong>
                <Button
                  variant="ghost"
                  disabled={busy}
                  aria-label={'撤销 ' + row.operation}
                  onClick={() => void revoke(row.id)}
                >
                  撤销
                </Button>
              </div>
              <p>{row.target}</p>
              <p>
                {row.session === session ? '当前会话' : row.title || '其他会话'} · {row.provider} ·{' '}
                {row.model}
              </p>
              <small>
                {new Date(row.expires).toLocaleTimeString('zh-CN', { hour12: false })} 到期
              </small>
            </div>
          ))}
        </section>
      </div>
    </Dialog>
  );
}
