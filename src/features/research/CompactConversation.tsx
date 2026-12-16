import { useState, useEffect } from 'react';
import Dialog from '../../components/Dialog';
import { modelChat, type CompactPreview } from '../../services/modelChat';
import { errorMessage } from '../../services/errors';

export default function CompactConversation({
  caseId,
  session,
  close,
  refresh,
}: {
  caseId: string;
  session: string;
  close: () => void;
  refresh: () => void;
}) {
  const [preview, setPreview] = useState<CompactPreview>();
  const [error, setError] = useState('');
  useEffect(() => {
    let valid = true;
    void modelChat.compact(caseId, session, { action: 'preview' }).then(
      (v) => {
        if (valid) setPreview(v);
      },
      (err) => {
        if (valid) setError(errorMessage(err));
      },
    );
    return () => {
      valid = false;
    };
  }, [caseId, session]);
  async function submit(action: 'apply' | 'reset') {
    if (!preview) return false as const;
    try {
      await modelChat.compact(caseId, session, { action, revision: preview.revision });
      refresh();
    } catch (e) {
      setError(errorMessage(e));
      return false as const;
    }
  }
  return (
    <Dialog
      title="压缩会话"
      className="ca-compact-dialog"
      onClose={close}
      onSubmit={preview?.supported && preview.text ? () => submit('apply') : undefined}
      secondaryAction={
        preview?.active ? { label: '恢复自动选择', run: () => submit('reset') } : undefined
      }
      submitDisabled={!preview || !!error}
      submitLabel={preview?.active ? '更新压缩范围' : '使用这份摘录'}
    >
      {error && <p role="alert">{error}</p>}
      {!preview && !error && <p role="status">正在核对会话…</p>}
      {preview &&
        (!preview.supported ? (
          <p>此连接由服务端保存上下文。案笺无法压缩服务端记录。</p>
        ) : !preview.text ? (
          <p>暂无可压缩的早期问答。最近的完整问答会优先保留。</p>
        ) : (
          <section className="ca-compact-summary">
            <p>
              {preview.active ? '已启用手动压缩。' : ''}前 {preview.through} 轮整理为{' '}
              {preview.coverage.turns.length} 条摘录。最近 {preview.remaining} 轮优先保留原文。
            </p>
            <small>
              当前窗口内的早期问答 {preview.originalBytes.toLocaleString()} 字节，摘录{' '}
              {preview.bytes.toLocaleString()} 字节。仅计算文字。
            </small>
            <div tabIndex={0} role="region" aria-label="会话摘录预览">
              {preview.text.split('\n').map((s, i) => {
                let text = s;
                if (s.startsWith('"')) {
                  try {
                    text = JSON.parse(s);
                  } catch {
                    /* Display the stored text. */
                  }
                }
                return s ? <p key={i}>{text}</p> : null;
              })}
            </div>
            <small>
              原会话保留在本机，确认时不向服务发送请求。下次提问将按剩余空间带入摘录。再次输入
              /compact 可恢复自动选择。
            </small>
          </section>
        ))}
    </Dialog>
  );
}
