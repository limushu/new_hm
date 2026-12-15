import { useEffect, useState } from 'react';
import { MessageCircle } from 'lucide-react';
import Dialog from '../../components/Dialog';
import Button from '../../components/Button';
import { personalWechat, type InboxStatus } from '../../platform/scheduledTasks';
import { errorMessage } from '../../services/errors';
import { PairWechat, wechatReceipts } from '../automations/PersonalWechat';

export default function WechatDraft({
  session,
  draft,
}: {
  session: string;
  draft: { id: string; text: string };
}) {
  const [inbox, setInbox] = useState<InboxStatus>();
  const [status, setStatus] = useState<string | null>();
  const [issue, setIssue] = useState('');
  const [busy, setBusy] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const [pairing, setPairing] = useState(false);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let live = true;
    const read = async () => {
      try {
        const [inbox, receipt] = await Promise.all([
          personalWechat.status(),
          personalWechat.messageStatus(draft.id),
        ]);
        if (live) {
          setInbox(inbox);
          setStatus(receipt);
          setIssue('');
        }
      } catch (e) {
        if (live) setIssue(errorMessage(e));
      }
    };
    void read();
    window.addEventListener('focus', read);
    return () => {
      live = false;
      window.removeEventListener('focus', read);
    };
  }, [draft.id, revision]);
  const canConfirm =
    status === 'draft' || status === 'activate' || status === 'failed' || status === 'reconnect';
  async function confirm() {
    if (rejecting || busy || !canConfirm || !inbox?.binding) return;
    setBusy(true);
    try {
      setStatus(await personalWechat.sendDraft(session, draft.id, inbox.binding));
      setIssue('');
    } catch (e) {
      setIssue(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="ca-wechat-draft" aria-label="微信消息草稿">
      <header>
        <MessageCircle size={17} />
        收件人 · 本人微信
      </header>
      <p className="ca-message-body">{draft.text}</p>
      {status && wechatReceipts[status] && <p role="status">{wechatReceipts[status]}</p>}
      {status === null && <p>这条草稿未关联到当前账号。</p>}
      {issue && <p role="alert">{issue}</p>}
      {canConfirm &&
        (inbox?.paired ? (
          <Button onClick={confirm} disabled={busy}>
            {busy ? '正在发送…' : '确认发送'}
          </Button>
        ) : (
          <Button onClick={() => setPairing(true)}>扫码连接本人微信</Button>
        ))}
      {canConfirm && (
        <Button variant="ghost" disabled={busy} onClick={() => setRejecting(true)}>
          放弃草稿
        </Button>
      )}
      {rejecting && (
        <Dialog
          title="放弃这条微信草稿？"
          danger
          submitLabel="确认放弃"
          onClose={() => setRejecting(false)}
          onSubmit={async () => {
            try {
              setStatus(await personalWechat.rejectDraft(draft.id));
              setIssue('');
            } catch (e) {
              throw errorMessage(e);
            }
          }}
        >
          <p>保留对话记录。这条草稿将无法再发送。</p>
        </Dialog>
      )}
      {issue && (
        <Button variant="ghost" onClick={() => setRevision((r) => r + 1)}>
          刷新状态
        </Button>
      )}
      {pairing && (
        <PairWechat
          onClose={() => setPairing(false)}
          onPaired={() => {
            setPairing(false);
            setRevision((r) => r + 1);
          }}
        />
      )}
    </section>
  );
}
