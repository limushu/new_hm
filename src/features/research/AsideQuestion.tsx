import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import Button from '../../components/Button';
import Dialog from '../../components/Dialog';
import { errorMessage } from '../../services/errors';
import {
  workBoard,
  type Board,
  type BoardRoute,
  type Run,
  type Preview,
} from '../../services/workBoard';

export type AsideDraft = { request: string; question: string };
type Destination = { route: BoardRoute; provider: string };
export function AsideQuestion({
  route,
  provider,
  draft,
  close,
  accepted,
}: Destination & {
  draft: AsideDraft;
  close: () => void;
  accepted: (panel: Board) => void;
}) {
  const [snapshot, review] = useState<{ model: string; preview: Preview }>();
  const [include, choose] = useState(false);
  const [busy, lock] = useState(false);
  const [error, fail] = useState('');
  const [attempt, retry] = useState(0);
  const alive = useRef(false);
  const { caseId, provider: id, connection, session } = route;
  const length = Array.from(draft.question).length;
  useEffect(() => {
    let live = true;
    alive.current = true;
    review(undefined);
    fail('');
    choose(false);
    void workBoard(
      { caseId, provider: id, connection, session },
      { type: 'previewAside', request: draft.request },
    ).then(
      (data) => {
        if (!live) return;
        if (
          !data?.supported ||
          !data.preview ||
          !data.model ||
          data.preview.selection.request !== draft.request
        ) {
          fail('当前连接不能同时办理另一条提问。');
          return;
        }
        review({ preview: data.preview, model: data.model });
      },
      (e) => {
        if (live) fail(errorMessage(e));
      },
    );
    return () => {
      live = false;
      alive.current = false;
    };
  }, [caseId, id, connection, session, draft.request, attempt]);
  async function send() {
    if (!snapshot || busy) return;
    lock(true);
    fail('');
    try {
      const {
        model,
        preview: { selection },
      } = snapshot;
      const data = await workBoard(route, {
        type: 'askAside',
        model,
        selection,
        include,
        question: draft.question,
      });
      if (!data?.runs.some((row) => row.base.id === selection.token && row.aside))
        throw Error('未核实提交结果。请先查看任务记录，避免重复发送。');
      if (alive.current) accepted(data);
    } catch (e) {
      if (alive.current) fail(errorMessage(e));
    } finally {
      if (alive.current) lock(false);
    }
  }
  return (
    <Dialog
      className="wb-side-dialog"
      title="单独提问"
      showFooter={false}
      onClose={() => {
        if (!busy) close();
      }}
    >
      <div className="wb">
        <p>
          主任务继续。新问题由同一模型另行回答，可能另计用量。不会带入附件、工具权限或主任务的答复。
        </p>
        <pre className="wb-body">{draft.question}</pre>
        {length > 1600 && (
          <p className="error-message" role="alert">
            共 {length} 字，请返回输入框缩短到 1,600 字以内。
          </p>
        )}
        {snapshot ? (
          <>
            <small>
              {provider} · {snapshot.model}
            </small>
            {snapshot.preview.count > 0 ? (
              <section className="wb-stage">
                <label className="wb-side-check">
                  <input
                    type="checkbox"
                    checked={include}
                    disabled={busy}
                    onChange={(e) => choose(e.currentTarget.checked)}
                  />
                  附上当前主问题的文字
                </label>
                <details open={include}>
                  <summary>核对主问题</summary>
                  <pre className="wb-body">{snapshot.preview.body}</pre>
                </details>
              </section>
            ) : (
              <p>主问题过长或不宜附上，只发送新问题。</p>
            )}
          </>
        ) : (
          !error && <p role="status">正在核对当前会话…</p>
        )}
        {error && (
          <p className="error-message" role="alert">
            {error}
          </p>
        )}
        <div className="wb-row">
          <Button disabled={busy} onClick={close}>
            返回输入框
          </Button>
          {error && !snapshot && <Button onClick={() => retry((n) => n + 1)}>重新核对</Button>}
          <Button
            variant="primary"
            disabled={busy || !snapshot || length > 1600}
            onClick={() => void send()}
          >
            单独发送
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
export function canReadAside(run: Run) {
  return !!run.aside && ['complete', 'truncated'].includes(run.items[0]?.phase);
}
export function AsideAnswer({
  route,
  provider,
  run,
  close,
  insert,
}: Destination & { run: Run; close: () => void; insert?: (text: string) => void }) {
  const [answer, setAnswer] = useState<Board['answer']>();
  const [busy, lock] = useState(false);
  const [error, fail] = useState('');
  const dest = useRef<typeof insert>(undefined);
  const job = run.items[0];
  const { caseId, provider: id, connection, session } = route;
  const { id: runId, version } = run.base;
  useLayoutEffect(() => {
    dest.current = insert;
    return () => {
      dest.current = undefined;
    };
  }, [insert]);
  useEffect(() => {
    let live = true;
    void workBoard(
      { caseId, provider: id, connection, session },
      { type: 'readAside', base: { id: runId, version } },
    ).then(
      (result) => {
        if (!live) return;
        if (result?.answer?.request === job.request) setAnswer(result.answer);
        else fail('单独答复已变化，请重新打开。');
      },
      (e) => {
        if (live) fail(errorMessage(e));
      },
    );
    return () => {
      live = false;
    };
  }, [caseId, id, connection, session, runId, version, job.request]);
  async function quote() {
    if (!answer || busy || !insert) return;
    fail('');
    lock(true);
    try {
      const fresh = (await workBoard(route, { type: 'readAside', base: run.base })).answer;
      if (
        !fresh ||
        fresh.request !== answer.request ||
        fresh.text !== answer.text ||
        fresh.more !== answer.more ||
        !dest.current
      )
        throw 'agent_board_changed';
      dest.current(
        (fresh.more || job.phase === 'truncated' ? '（仅部分答复）\n' : '') + fresh.text,
      );
      close();
    } catch (e) {
      setAnswer(undefined);
      fail(errorMessage(e));
    } finally {
      lock(false);
    }
  }
  return (
    <Dialog
      title="单独答复"
      className="wb-side-dialog"
      showFooter={false}
      onClose={() => {
        if (!busy) close();
      }}
    >
      <div className="wb">
        <small>
          {provider} · {run.model} · {run.aside?.include ? '已附主问题文字' : '未附主问题'}
        </small>
        <p className="wb-body">{run.plan.steps[0].task}</p>
        {answer ? (
          <>
            <pre className="wb-body">{answer.text}</pre>
            {answer.more && <p>这里显示前 16,000 字。完整答复可在分支中核对。</p>}
            {job.phase === 'truncated' && <p>服务只返回了部分答复。</p>}
            <small>主任务不会自动收到这段答复。加入草稿后由你决定是否发送。</small>
          </>
        ) : (
          !error && <p role="status">读取原答复…</p>
        )}
        {error && (
          <p role="alert" className="error-message">
            {error}
          </p>
        )}
        <div className="wb-row">
          <Button disabled={busy} onClick={close}>
            返回
          </Button>
          {insert && (
            <Button
              disabled={busy || !answer?.text.trim()}
              variant="primary"
              onClick={() => void quote()}
            >
              加入草稿
            </Button>
          )}
        </div>
      </div>
    </Dialog>
  );
}
