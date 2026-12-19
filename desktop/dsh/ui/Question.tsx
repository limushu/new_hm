// Host bindings for the official QuestionComposer and pending waterfall.
import { useEffect, useMemo, useState } from 'react';
import { QuestionComposer } from './QuestionComposer';
import {
  PendingQuestion,
  createWaterfallRequest,
  type AskUserQuestionItem,
  type QuestionComposerProps,
} from './slots';
import { zh } from './locales';
import { createQuestionDraftStore } from './draft-store';
import { bindSnapshotSelector } from './bind';
import { MarkdownText } from './primitives';
const dictionary: Record<string, string> = {
  ...zh,
  submit: '提交',
  submitting: '提交中…',
  copy: '复制',
  copied: '已复制',
  'codeBlock.title': '代码',
  'codeBlock.wrap': '换行',
  'codeBlock.unwrap': '取消换行',
  'markdown.footnotes': '脚注',
};
export const questionText: QuestionComposerProps['t'] = (key, params) =>
  (dictionary[key] ?? key).replace(/\{(\w+)\}/g, (_, k) => String(params?.[k] ?? ''));

// The SDK exposes a blocking onUserQuestion callback. The only transport
// adaptation is connecting that request to the native composer waterfall.
export function Question({
  sessionId,
  requestId,
  questions,
  send,
  append,
}: {
  sessionId: string;
  requestId: string;
  questions: AskUserQuestionItem[];
  send: (id: string, value: unknown) => Promise<void>;
  append: (value: string) => void;
}) {
  const [plan, setPlan] = useState('');
  const [delivery, setDelivery] = useState({ attempt: 0, error: '' });
  const { store, props } = useMemo(() => {
    const matched = new PendingQuestion(sessionId, questions);
    const store = createQuestionDraftStore().create(sessionId + '.' + requestId);
    const useCard = bindSnapshotSelector(matched);
    const props: QuestionComposerProps = {
      matched,
      t: questionText,
      appendToDraft: append,
      actions: store.actions,
      useStore: bindSnapshotSelector(store),
      useQuestionCard: (_, read) => useCard(read),
      renderSlot: (_, owner) => (
        <button type="button" onClick={() => setPlan(owner.review.plan)}>
          查看完整计划
        </button>
      ),
    };
    return { store, props };
  }, [sessionId, requestId, questions, append]);
  useEffect(() => () => store.clearPersisted(), [store]);
  useEffect(() => {
    const controller = new AbortController();
    const pending = props.matched;
    const waterfall = createWaterfallRequest(undefined, controller.signal, (channel, withdrawn) =>
      pending.detachWaterfall(channel, withdrawn),
    );
    pending.attachWaterfall(waterfall.channel);
    void waterfall.result
      .then(
        (answer) => send(requestId, answer),
        (error) => {
          if (controller.signal.aborted || waterfall.isDelegation(error)) return;
          if (error?.code === 'ASK_CANCELLED') return send(requestId, { cancelled: true });
          throw error;
        },
      )
      .catch((error) => {
        // A rejected IPC write left the same SDK callback waiting. Reopen
        // that request with the same store; never send a second answer on its own.
        if (!controller.signal.aborted)
          setDelivery((prev) => ({ attempt: prev.attempt + 1, error: String(error) }));
      });
    return () => controller.abort();
  }, [props, requestId, send, delivery.attempt]);
  return (
    <>
      {plan && (
        <section className="dsh-preview">
          <button onClick={() => setPlan('')}>收起计划</button>
          <MarkdownText text={plan} />
        </section>
      )}
      <QuestionComposer key={delivery.attempt} {...props} />
      {delivery.error && <p role="alert">{delivery.error}</p>}
    </>
  );
}
