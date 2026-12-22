import { currentStage, proceedingName } from '../../domain/proceedings';
import Dialog from '../../components/Dialog';
import Button from '../../components/Button';
import PageHeader from '../../components/PageHeader';
import { statusPalette } from '../../domain/statusPalette';
import { useId, useRef, useState, useMemo } from 'react';
import { Columns3, Folder, Plus, Search, MoreHorizontal, Trash2, GripVertical } from 'lucide-react';
import type { CaseFile, CaseStatus, SaveAction, Workspace } from '../../domain/types';
import { useBoardDrag } from './useBoardDrag';
import MobileCaseList from './MobileCaseList';
import './case-board.css';

interface Props {
  data: Workspace;
  save: SaveAction;
  query: string;
  loading: boolean;
  onQueryChange: (value: string) => void;
  onCreate: (statusId: string) => void;
  onOpen: (id: string) => void;
  onMove: (id: string, statusId: string) => Promise<void>;
  compact: boolean;
}

export default function CaseBoard({
  data,
  query,
  loading,
  onQueryChange,
  onCreate,
  onOpen,
  onMove,
  save,
  compact,
}: Props) {
  const [exampleId] = useState(() => crypto.randomUUID());
  const [exampleBusy, setExampleBusy] = useState(false);
  const [statusEdit, setStatusEdit] = useState<CaseStatus | null>(null);
  const [statusName, setStatusName] = useState('');
  const [statusColor, setStatusColor] = useState('#768b9a');
  function editStatus(status: CaseStatus) {
    setStatusEdit(status);
    setStatusName(status.name);
    setStatusColor(status.color);
  }
  const tone = (id: string) => statusPalette(data.statuses.find((s) => s.id === id));
  const board = useRef<HTMLDivElement>(null);
  const instructionId = useId();
  const [pending, setPending] = useState<{ id: string; statusId: string } | null>(null);
  const saving = useRef(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [removed, setRemoved] = useState<CaseFile | null>(null);
  const [deleting, setDeleting] = useState<CaseFile | null>(null);
  const [trashBusy, setTrashBusy] = useState(false);
  const activeCases = useMemo(() => data.cases.filter((item) => !item.deletedAt), [data.cases]);
  const summaries = useMemo(() => {
    const byCase = new Map(
      activeCases.map((item) => [
        item.id,
        {
          tags: [] as string[],
          numbers: [] as string[],
          next: null as Workspace['tasks'][number] | null,
        },
      ]),
    );
    for (const tag of data.caseTags) byCase.get(tag.caseId)?.tags.push(tag.tag);
    for (const program of data.proceedings)
      byCase.get(program.caseId)?.numbers.push(program.caseNumber.toLocaleLowerCase());
    for (const task of data.tasks) {
      const summary = byCase.get(task.caseId);
      if (
        summary &&
        !task.completed &&
        task.dueDate &&
        (!summary.next || task.dueDate < summary.next.dueDate!)
      )
        summary.next = task;
    }
    const programs = new Map(data.proceedings.map((p) => [p.id, p]));
    const nodes = new Map<string, string>([
      ...data.proceedings.map((p) => [`proceeding:${p.id}`, p.name] as const),
      ...data.caseEvents.map((e) => [`milestone:${e.id}`, e.title] as const),
    ]);
    const focused = new Map(
      data.resourceRelations
        .filter((r) => r.source.kind === 'case' && r.kind === 'focus')
        .map((r) => [r.caseId, nodes.get(`${r.target.kind}:${r.target.id}`)]),
    );
    return { byCase, programs, focused };
  }, [
    activeCases,
    data.caseTags,
    data.proceedings,
    data.tasks,
    data.caseEvents,
    data.resourceRelations,
  ]);
  const queryText = query.trim().toLocaleLowerCase();
  const matches = (item: CaseFile) =>
    item.title.toLocaleLowerCase().includes(queryText) ||
    summaries.byCase.get(item.id)?.tags.some((tag) => tag.includes(queryText.replace(/^#/, ''))) ||
    summaries.byCase.get(item.id)?.numbers.some((number) => number.includes(queryText));
  const visibleCases = queryText ? activeCases.filter(matches) : activeCases;
  const statusOf = (item: CaseFile) => (pending?.id === item.id ? pending.statusId : item.statusId);
  async function trash(id: string) {
    const item = activeCases.find((c) => c.id === id);
    if (!item || saving.current) return;
    saving.current = true;
    setTrashBusy(true);
    setError('');
    try {
      await save('trash_case', { id });
      setRemoved(item);
      setNotice(`“${item.title}”已移入回收站`);
    } catch (error) {
      setError(`删除未完成，案件已保留。${String(error)}`);
      throw error;
    } finally {
      saving.current = false;
      setTrashBusy(false);
    }
  }

  async function move(id: string, statusId: string) {
    const item = activeCases.find((item) => item.id === id);
    const status = data.statuses.find((status) => status.id === statusId);
    if (!item || !status || item.statusId === statusId || saving.current) return;
    saving.current = true;
    setPending({ id, statusId });
    setError('');
    setNotice(`正在将“${item.title}”移至${status.name}`);
    try {
      await onMove(id, statusId);
      setNotice(`“${item.title}”已移至${status.name}`);
    } catch (error) {
      setError(`状态未保存，案件已回到原来的列。${String(error)}`);
      setNotice('移动未完成');
    } finally {
      saving.current = false;
      setPending(null);
      requestAnimationFrame(() => {
        Array.from(board.current?.querySelectorAll<HTMLButtonElement>('[data-case-id]') ?? [])
          .find((card) => card.dataset.caseId === id)
          ?.focus({ preventScroll: true });
      });
    }
  }
  const { drag, pointerDown, lift, canOpen } = useBoardDrag(
    board,
    data.statuses,
    !!pending || trashBusy,
    (id, statusId) => void move(id, statusId),
    !compact,
  );
  const dragItem = drag ? activeCases.find((item) => item.id === drag.id) : null;
  const overName = data.statuses.find((status) => status.id === drag?.over)?.name;

  function content(item: CaseFile, status?: CaseStatus) {
    const program = summaries.programs.get(item.currentProceedingId ?? '');
    const { next, tags } = summaries.byCase.get(item.id)!;
    return (
      <>
        <span className="case-card-title">
          <Folder />
          <span>{item.title}</span>
        </span>
        <span className="case-card-meta">
          {status && (
            <span className="board-status-pill">
              <i />
              {status.name}
            </span>
          )}
          {(summaries.focused.get(item.id) || program) && (
            <span>
              {summaries.focused.get(item.id)
                ? `关注 ${summaries.focused.get(item.id)}`
                : `关注 ${proceedingName(program!, data.proceedings)} · ${currentStage(data, program!)}`}
            </span>
          )}
        </span>
        {tags.length > 0 && (
          <span className="case-card-tags">
            {tags.slice(0, 2).map((t) => (
              <span key={t}>#{t}</span>
            ))}
          </span>
        )}
        {next && (
          <time dateTime={next.dueDate!} title={next.title}>
            {next.dueDate} · {next.title}
          </time>
        )}
      </>
    );
  }

  const onboarding = !loading && !data.cases.length && (
    <p className="onboarding-note">
      直接新建案件开始，也可以先
      <button
        disabled={exampleBusy}
        onClick={async () => {
          if (exampleBusy) return;
          setExampleBusy(true);
          try {
            await save('seed_example', { id: exampleId });
          } catch (error) {
            setError(String(error));
          } finally {
            setExampleBusy(false);
          }
        }}
      >
        添加虚构示例案件
      </button>
      熟悉功能。
    </p>
  );
  return (
    <div className="cases-page workspace-page">
      {!compact && (
        <PageHeader
          title="案件"
          actions={
            <Button
              variant="primary"
              icon={Plus}
              className="new-case"
              disabled={loading || !data.statuses.length}
              onClick={() => onCreate(data.statuses[0].id)}
            >
              新建案件
            </Button>
          }
        />
      )}
      {!compact && onboarding}
      {!compact && (
        <div className="board-toolbar">
          <span className="view-pill">
            <Columns3 />
            按状态
          </span>
          <span className="case-count" aria-live="polite">
            {queryText
              ? `匹配 ${visibleCases.length} / ${activeCases.length}`
              : `${activeCases.length} 个案件`}
          </span>
          <label className="board-search">
            <Search />
            <input
              aria-label="搜索案件"
              placeholder="搜索案件名称、案号或标签"
              value={query}
              onChange={(event) => onQueryChange(event.target.value)}
            />
          </label>
        </div>
      )}
      <p className="board-sr-only" id={instructionId}>
        拖动到其他状态列更改状态。键盘可按空格拿起，左右方向键选列，回车放下，Escape
        取消。删除请使用卡片右上角的按钮。
      </p>
      <p className="board-sr-only" role="status" aria-live="polite">
        {drag
          ? `已拿起“${dragItem?.title}”。${overName ? `目标：${overName}` : '移至状态列后放下'}`
          : notice}
      </p>
      {error && (
        <p className="board-error" role="alert">
          {error}
        </p>
      )}
      {loading ? (
        <p className="empty-text">正在打开本地工作空间…</p>
      ) : compact ? (
        <MobileCaseList
          onboarding={onboarding}
          cases={visibleCases.map((item) =>
            pending?.id === item.id ? { ...item, statusId: pending.statusId } : item,
          )}
          statuses={data.statuses}
          query={query}
          onQueryChange={onQueryChange}
          onCreate={onCreate}
          onOpen={onOpen}
          onMove={move}
          onDelete={setDeleting}
          onEditStatus={editStatus}
          content={content}
          busy={!!pending || trashBusy}
        />
      ) : (
        <div className={`case-board ${drag ? 'has-drag' : ''}`} ref={board}>
          {data.statuses.map((status) => {
            const cases = visibleCases.filter((item) => statusOf(item) === status.id);
            return (
              <section
                className={`case-column ${drag?.over === status.id ? 'is-drop-target' : ''}`}
                style={tone(status.id)}
                key={status.id}
                data-status-id={status.id}
                aria-label={`${status.name}案件`}
              >
                <header>
                  <span className="board-status-pill">
                    <i />
                    {status.name}
                  </span>
                  <small>{cases.length}</small>
                  <button
                    className="icon-button column-menu"
                    title={`编辑${status.name}状态`}
                    onClick={() => editStatus(status)}
                  >
                    <MoreHorizontal />
                  </button>
                  <button
                    className="icon-button column-create"
                    title={`在${status.name}中新建案件`}
                    onClick={() => onCreate(status.id)}
                  >
                    <Plus />
                  </button>
                </header>
                <div className="case-cards">
                  {cases.map((item) => (
                    <div className="case-card-shell" key={item.id}>
                      <button
                        className={`case-card ${drag?.id === item.id ? 'is-dragging' : ''} ${pending?.id === item.id ? 'is-saving' : ''}`}
                        data-case-id={item.id}
                        aria-label={item.title}
                        aria-describedby={instructionId}
                        aria-disabled={pending?.id === item.id || undefined}
                        onPointerDown={(event) => pointerDown(event, item.id)}
                        onKeyDown={(event) => {
                          if (event.key === ' ' && !drag && !event.repeat) {
                            event.preventDefault();
                            event.stopPropagation();
                            lift(item.id, statusOf(item));
                          }
                        }}
                        onClick={() => {
                          if (canOpen() && !pending) onOpen(item.id);
                        }}
                      >
                        {content(item)}
                      </button>
                      <button
                        className="card-drag-handle"
                        aria-label={`拖动案件「${item.title}」`}
                        onPointerDown={(event) => pointerDown(event, item.id, true)}
                        onKeyDown={(event) => {
                          if (event.key === ' ' && !drag && !event.repeat) {
                            event.preventDefault();
                            lift(item.id, statusOf(item));
                          }
                        }}
                      >
                        <GripVertical />
                      </button>
                      <button
                        type="button"
                        className="card-delete-button"
                        aria-label={`删除案件「${item.title}」`}
                        title="移入回收站"
                        disabled={!!pending || trashBusy}
                        onClick={() => setDeleting(item)}
                      >
                        <Trash2 />
                      </button>
                    </div>
                  ))}
                </div>
                {!cases.length && queryText && <p className="column-empty">没有匹配的案件</p>}
              </section>
            );
          })}
          <button
            className="add-status"
            title="新增状态"
            onClick={() => editStatus({ id: crypto.randomUUID(), name: '', color: '#768b9a' })}
          >
            <Plus />
          </button>
        </div>
      )}
      {drag && dragItem && !drag.keyboard && (
        <div
          className="case-card case-drag-preview"
          aria-hidden="true"
          style={{
            ...tone(drag.over || statusOf(dragItem)),
            left: drag.x,
            top: drag.y,
            width: drag.width,
          }}
        >
          {content(dragItem)}
        </div>
      )}
      {!loading && removed && (
        <div className="board-bottom">
          {removed && (
            <div className="case-trash-notice" role="status">
              <span>“{removed.title}”已移入回收站</span>
              <button
                disabled={trashBusy}
                onClick={async () => {
                  if (saving.current) return;
                  saving.current = true;
                  setTrashBusy(true);
                  setError('');
                  try {
                    await save('restore_item', { kind: 'case', id: removed.id });
                    setRemoved(null);
                  } catch (error) {
                    setError(String(error));
                  } finally {
                    saving.current = false;
                    setTrashBusy(false);
                  }
                }}
              >
                撤销
              </button>
            </div>
          )}
        </div>
      )}
      {deleting && (
        <Dialog
          title="删除案件"
          danger
          submitLabel="移入回收站"
          onClose={() => setDeleting(null)}
          onSubmit={() => trash(deleting.id)}
        >
          <p className="feature-description">
            将“{deleting.title}”移入回收站？案件、材料和工作记录均可恢复。
          </p>
        </Dialog>
      )}
      {statusEdit && (
        <Dialog
          title={statusEdit.name ? '编辑案件状态' : '新增案件状态'}
          onClose={() => setStatusEdit(null)}
          onSubmit={async () => {
            await save('save_case_status', {
              input: { ...statusEdit, name: statusName, color: statusColor },
            });
          }}
        >
          <label>
            状态名称
            <input
              aria-label="状态名称"
              required
              maxLength={30}
              value={statusName}
              onChange={(e) => setStatusName(e.target.value)}
            />
          </label>
          <label>
            状态颜色
            <input
              aria-label="状态颜色"
              type="color"
              value={statusColor}
              onChange={(e) => setStatusColor(e.target.value)}
            />
          </label>
          {!['not_started', 'in_progress', 'closed'].includes(statusEdit.id) &&
            data.statuses.some((s) => s.id === statusEdit.id) && (
              <button
                type="button"
                className="inline-link danger"
                onClick={async () => {
                  try {
                    await save('delete_case_status', { id: statusEdit.id });
                    setStatusEdit(null);
                  } catch (error) {
                    setError(String(error));
                    setStatusEdit(null);
                  }
                }}
              >
                删除空状态列
              </button>
            )}
        </Dialog>
      )}
    </div>
  );
}
