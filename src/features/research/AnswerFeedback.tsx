import { useEffect, useRef, useState } from 'react';
import { MessageSquarePlus, ThumbsDown, ThumbsUp } from 'lucide-react';
import {
  modelHistory,
  type FeedbackTopic,
  type TurnFeedback,
  type TurnResponse,
} from '../../services/modelChat';
import { errorMessage } from '../../services/errors';
import './answer-feedback.css';

export const topics: Record<FeedbackTopic, string> = {
  accurate: '核对准确',
  useful: '有帮助',
  facts: '事实或金额',
  source: '依据或引文',
  scope: '范围或权限',
  clarity: '表达与结构',
  other: '其他',
};

export function useAnswerFeedback(caseId: string, session: string | null, hasHistory: boolean) {
  const [snapshot, setSnapshot] = useState<{ session: string; items: Map<string, TurnFeedback> }>();
  const [target, setTarget] = useState<string>();
  const [problem, setProblem] = useState('');
  const version = useRef(0);
  useEffect(() => {
    setTarget(undefined);
    setProblem('');
    setSnapshot(undefined);
    if (!session || !hasHistory) return;
    const stamp = ++version.current;
    void modelHistory
      .organize(caseId, session, { action: 'inspect' })
      .then((value) => {
        if (stamp === version.current && value?.feedback)
          setSnapshot({ session, items: new Map(value.feedback.map((v) => [v.request, v])) });
      })
      .catch((e) => {
        if (stamp === version.current) setProblem(errorMessage(e));
      });
    return () => {
      version.current++;
    };
  }, [session, caseId, hasHistory]);
  const items = session && snapshot?.session === session ? snapshot.items : undefined;
  async function save(
    request: string,
    revision: string | undefined,
    response: TurnResponse | null,
  ) {
    if (!session) throw Error('请返回原会话后再保存。');
    const stamp = ++version.current;
    const data = await modelHistory.organize(caseId, session, {
      action: 'feedback',
      request,
      revision,
      response,
    });
    if (stamp === version.current) {
      setSnapshot({ session, items: new Map(data.feedback.map((v) => [v.request, v])) });
      setProblem('');
    }
    return data.feedback.find((v) => v.request === request)?.revision;
  }
  return { items, problem, target, setTarget, save };
}
type Feedback = ReturnType<typeof useAnswerFeedback>;
export function FeedbackButton({ feedback, id }: { feedback: Feedback; id: string }) {
  const value = feedback.items?.get(id)?.response;
  const Icon = !value ? MessageSquarePlus : value.helpful ? ThumbsUp : ThumbsDown;
  const label = value ? '查看反馈 · ' + topics[value.topic] : '评价或纠正回答';
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-expanded={feedback.target === id}
      data-rated={!!value}
      onClick={() => feedback.setTarget(feedback.target === id ? undefined : id)}
    >
      <Icon size={15} />
    </button>
  );
}
export function AnswerFeedback({
  id,
  feedback,
  onQuote,
}: {
  id: string;
  feedback: Feedback;
  onQuote?: (note: string) => void;
}) {
  const record = feedback.items?.get(id);
  const initial = record?.response;
  const [form, setForm] = useState<TurnResponse | undefined>(initial ?? undefined);
  const [revision, setRevision] = useState(record?.revision);
  const [issue, setIssue] = useState('');
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState('');
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    box.current?.scrollIntoView({ block: 'nearest' });
  }, [!!form]);
  const close = () => feedback.setTarget(undefined);
  async function submit(value: TurnResponse | null) {
    setIssue('');
    setNotice('');
    setSaving(true);
    try {
      setRevision(await feedback.save(id, revision, value));
      if (!value) {
        close();
        return;
      }
      setNotice('已保存在本机');
    } catch (e) {
      setIssue(errorMessage(e));
    } finally {
      setSaving(false);
    }
  }
  function rate(helpful: boolean) {
    setNotice('');
    setForm({ helpful, topic: helpful ? 'useful' : 'facts', detail: form?.detail ?? '' });
  }
  if (!feedback.items)
    return (
      <div role="status" className="ca-response-form">
        {feedback.problem || '正在读取反馈…'}
        <button type="button" onClick={close}>
          关闭
        </button>
      </div>
    );
  return (
    <div
      role="form"
      ref={box}
      className="ca-response-form"
      aria-label="本条回答反馈"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !e.nativeEvent.isComposing) {
          e.stopPropagation();
          if (!saving) close();
        }
      }}
    >
      <div>
        <button
          type="button"
          aria-pressed={form?.helpful === true}
          disabled={saving}
          onClick={() => rate(true)}
        >
          <ThumbsUp size={14} />
          有帮助
        </button>
        <button
          type="button"
          aria-pressed={form?.helpful === false}
          disabled={saving}
          onClick={() => rate(false)}
        >
          <ThumbsDown size={14} />
          需要改进
        </button>
        {form && (
          <select
            value={form.topic}
            aria-label="反馈分类"
            disabled={saving}
            onChange={(e) => {
              setNotice('');
              setForm({ ...form, topic: e.target.value as FeedbackTopic });
            }}
          >
            {(Object.keys(topics) as FeedbackTopic[])
              .filter((k) => form.helpful || !['useful', 'accurate'].includes(k))
              .map((k) => (
                <option value={k} key={k}>
                  {topics[k]}
                </option>
              ))}
          </select>
        )}
      </div>
      {form && (
        <textarea
          aria-label="反馈说明"
          rows={3}
          disabled={saving}
          maxLength={2000}
          value={form.detail}
          placeholder="可填写更正或建议，限 2000 字"
          onChange={(e) => {
            setNotice('');
            setForm({ ...form, detail: e.target.value });
          }}
        />
      )}
      <p>反馈仅保存在本机。填入更正后可编辑，发送前模型看不到。</p>
      {issue && <p role="alert">{issue}</p>}
      <div>
        {initial && (
          <button type="button" disabled={saving} onClick={() => void submit(null)}>
            移除反馈
          </button>
        )}
        {initial && !initial.helpful && initial.detail.trim() && onQuote && (
          <button
            type="button"
            disabled={saving || form?.detail !== initial.detail}
            onClick={() => {
              onQuote(initial.detail);
              close();
            }}
          >
            填入更正
          </button>
        )}
        {notice && <small role="status">{notice}</small>}
        <button type="button" disabled={saving} onClick={close}>
          {notice ? '关闭' : '取消'}
        </button>
        <button
          type="button"
          className="ca-save-response"
          onClick={() => {
            if (form && !saving) void submit(form);
          }}
          disabled={saving || !form}
        >
          保存反馈
        </button>
      </div>
    </div>
  );
}
