import Button from '../../components/Button';
import AssistantMark from '../../components/AssistantMark';
import { useBackNavigation } from '../../components/useBackNavigation';
import Dialog from '../../components/Dialog';
import RetainedView from '../../components/RetainedView';
import Select from '../../components/Select';
import { nativeRuntime } from '../../services/repository';
import CaseResearch from '../research/CaseResearch';
import { useAssistantStandby } from '../research/assistantStartup';
import type { CaseChatEntry, ComposerDraft } from '../research/caseAssistant';
import CaseOverview from './CaseOverview';
import CaseChronicle from './CaseChronicle';
import CaseQuickActions from './CaseQuickActions';
import CasePeople from './CasePeople';
import CaseParties from './CaseParties';
import WorkflowForm from './WorkflowForm';
import CaseTags from './CaseTags';
import CaseStatusPicker from './CaseStatusPicker';
import ProceedingPath from './ProceedingPath';
import CaseSchedule from './CaseSchedule';
import { proceedingName } from '../../domain/proceedings';
import './case-overview.css';
import './program-detail.css';
import './case-workspace.css';
import ProgramContacts from '../contacts/ProgramContacts';
import Finance from '../finance/Finance';
import { CaseContacts } from '../contacts/Contacts';
import Stages from './Stages';
import Records from './Records';
import WorkTasks from './WorkTasks';
import StageWork from './StageWork';
import { ScopeFilter } from './WorkScopeField';
import { caseScope, resourceLinks } from '../../domain/workspace';
import './work-area.css';
import './case-chronicle.css';
import './case-workspace-ui.css';
import Materials from '../materials/Materials';
import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from 'react';
import {
  BookOpen,
  ChevronDown,
  CircleDot,
  Tag,
  ChevronRight,
  ChevronLeft,
  Expand,
  Plus,
  X,
  LayoutDashboard,
  Files,
  Network,
  Ellipsis,
  Wallet,
} from 'lucide-react';
import type { CaseFile, CaseInput, SaveAction, Workspace, WorkScope } from '../../domain/types';
import { createCaseHeaderQueue } from '../../domain/caseHeaderQueue';
import { CaseEditorLeave, type LeaveCase } from './caseLeave';

export interface CaseNavigation {
  openAssistant: () => void;
  leave: (destination: () => void) => Promise<void>;
}

interface Props {
  navigationRef: Ref<CaseNavigation>;
  item: CaseFile;
  data: Workspace;
  draft: boolean;
  save: SaveAction;
  close: () => void;
  created: (id: string) => void;
  onCase: (id: string, tab?: string) => void;
  tab: string;
  setTab: (tab: string) => void;
  focusMaterialId?: string;
  openMaterial: (id: string) => void;
  chatEntry?: CaseChatEntry;
  onAgentCase?: (id: string, entry?: CaseChatEntry) => void;
  onGeneralAgent?: (entry?: CaseChatEntry) => void;
  chatDrafts: Map<string, ComposerDraft>;
}
export default function CasePage({
  navigationRef,
  item,
  data,
  draft,
  save,
  close,
  created,
  onCase,
  tab,
  setTab,
  focusMaterialId,
  openMaterial,
  chatEntry,
  onAgentCase,
  onGeneralAgent,
  chatDrafts,
}: Props) {
  const [title, setTitle] = useState(item.title);
  const caseType = item.caseType;
  const [tags, setTags] = useState(() =>
    data.caseTags.filter((t) => t.caseId === item.id).map((t) => t.tag),
  );
  const [viewedId, setViewedId] = useState(item.currentProceedingId);
  const [parentId, setParentId] = useState<string | null>(null);
  const [finishProgram, setFinishProgram] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [workflowName, setWorkflowName] = useState('');
  const [statusId, setStatusId] = useState(item.statusId);
  const inChat = tab === 'conversations';
  const [focusRequest, setFocusRequest] = useState(0);
  const [showDetails, setShowDetails] = useState(false);
  function openAssistant() {
    if (draft) return;
    setTab('conversations');
    setShowDetails(false);
    setFocusRequest((n) => n + 1);
  }
  const [saved, setSaved] = useState(!draft);
  const compact = inChat && !showDetails && saved && title.trim() === item.title;
  const [visitedChat, setVisitedChat] = useState(inChat);
  if (inChat && !visitedChat) setVisitedChat(true);
  const assistantConnections = useAssistantStandby(
    draft || chatEntry ? undefined : item.id,
    visitedChat || inChat,
  );
  const tabs = [
    { id: 'overview', label: '脉络', Icon: LayoutDashboard },
    { id: 'materials', label: '材料', Icon: Files },
    { id: 'relations', label: '人员', Icon: Network },
    { id: 'finance', label: '费用', Icon: Wallet },
    ...(nativeRuntime && !draft
      ? [{ id: 'conversations', label: '案件助手', Icon: AssistantMark }]
      : []),
  ];
  const [materialScope, setMaterialScope] = useState<WorkScope>(caseScope);
  const [financeScope, setFinanceScope] = useState<WorkScope>(caseScope);
  const [stageSelection, setStageSelection] = useState<Record<string, string | null>>({});
  const [expanded, setExpanded] = useState(true);
  const [peopleOpen, setPeopleOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [headerPending, setHeaderPending] = useState(0);
  const [localError, setLocalError] = useState('');
  const [programForm, setProgramForm] = useState(false);
  const [remove, setRemove] = useState(false);
  const [leaveDestination, setLeaveDestination] = useState<(() => void) | null>(null);
  const editorLeave = useRef<LeaveCase>(null);
  const [numberEdit, setNumberEdit] = useState<{ id: string; value: string } | null>(null);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const inFlight = useRef<Promise<boolean> | null>(null);
  const pendingAction = useRef<Promise<boolean> | null>(null);
  const section = useRef<HTMLElement>(null);
  const titleInput = useRef<HTMLTextAreaElement>(null);
  const headerWrite = useRef(save);
  headerWrite.current = save;
  const [headerQueue] = useState(() =>
    createCaseHeaderQueue({ ...item, tags }, (input) =>
      headerWrite.current('update_case', { input }),
    ),
  );
  const tagEdit = useRef(0);
  const statusEdit = useRef(0);
  useEffect(() => {
    headerQueue.rebase({
      ...item,
      tags: data.caseTags.filter((tag) => tag.caseId === item.id).map((tag) => tag.tag),
    });
  }, [headerQueue, item, data.caseTags]);
  const programs = data.proceedings.filter((p) => p.caseId === item.id);
  const program =
    programs.find((p) => p.id === viewedId) ??
    programs.find((p) => p.id === item.currentProceedingId) ??
    programs[0];
  const stages = data.stages.filter((s) => s.proceedingId === program?.id);
  const selectedStageId =
    program && program.id in stageSelection
      ? stageSelection[program.id]
      : (stages.find((s) => s.state === 'current')?.id ?? null);
  const workScope: WorkScope = {
    proceedingId: program?.id ?? null,
    stageId: stages.some((s) => s.id === selectedStageId) ? (selectedStageId ?? null) : null,
  };
  function viewWork(scope: WorkScope) {
    if (scope.proceedingId) {
      setViewedId(scope.proceedingId);
      setStageSelection((v) => ({ ...v, [scope.proceedingId!]: scope.stageId }));
    }
    setTab('info');
  }
  function viewProgram(id: string) {
    setViewedId(id);
    setTab('info');
  }
  function addProgram() {
    setParentId(null);
    setProgramForm(true);
    setTab('info');
  }
  useEffect(() => {
    if (draft) titleInput.current?.focus();
  }, [draft]);
  useLayoutEffect(() => {
    const field = titleInput.current;
    if (!field) return;
    const resize = () => {
      field.style.height = 'auto';
      field.style.height = `${field.scrollHeight}px`;
    };
    resize();
    let width = field.clientWidth;
    let frame = 0;
    const observer = new ResizeObserver(() => {
      if (field.clientWidth !== width) {
        width = field.clientWidth;
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(resize);
      }
    });
    observer.observe(field);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [title, compact]);
  useEffect(() => {
    setSaved(!draft);
  }, [draft]);
  useEffect(() => {
    // A deleted stage leaves its records at flow scope. Resource views must
    // follow that move instead of retaining an invisible, impossible filter.
    const normalize = (scope: WorkScope): WorkScope => {
      if (
        scope.proceedingId &&
        scope.proceedingId !== 'shared' &&
        !data.proceedings.some((p) => p.id === scope.proceedingId)
      )
        return caseScope;
      return scope.stageId &&
        !data.stages.some((s) => s.id === scope.stageId && s.proceedingId === scope.proceedingId)
        ? { ...scope, stageId: null }
        : scope;
    };
    setMaterialScope(normalize);
    setFinanceScope(normalize);
  }, [data.stages, data.proceedings]);

  function act(action: () => Promise<unknown>): Promise<boolean> {
    if (pendingAction.current) return pendingAction.current;
    if (saving) return Promise.resolve(false);
    setSaving(true);
    setLocalError('');
    // Read event-bound values before React restores controlled inputs.
    const task = (async () => {
      try {
        await action();
        return true;
      } catch (error) {
        setLocalError(String(error));
        return false;
      } finally {
        setSaving(false);
      }
    })();
    pendingAction.current = task;
    void task.finally(() => {
      if (pendingAction.current === task) pendingAction.current = null;
    });
    return task;
  }
  function commit(overrides: Partial<CaseInput> = {}): Promise<boolean> {
    if (saved) {
      const patch = Object.keys(overrides).length ? overrides : { title: title.trim(), caseType };
      if (patch.title !== undefined && !patch.title.trim()) return Promise.resolve(false);
      const confirmed = headerQueue.snapshot();
      if (
        !headerPending &&
        (patch.title === undefined || patch.title === confirmed.title) &&
        (patch.caseType === undefined || patch.caseType === confirmed.caseType) &&
        (patch.statusId === undefined || patch.statusId === confirmed.statusId) &&
        (patch.tags === undefined ||
          JSON.stringify([...patch.tags].sort()) ===
            JSON.stringify([...(confirmed.tags ?? [])].sort()))
      )
        return Promise.resolve(true);
      setLocalError('');
      setHeaderPending((count) => count + 1);
      return headerQueue.enqueue(patch).then(
        () => {
          setHeaderPending((count) => count - 1);
          return true;
        },
        (error) => {
          setLocalError(String(error));
          setHeaderPending((count) => count - 1);
          return false;
        },
      );
    }
    if (inFlight.current) return inFlight.current;
    const value = { id: item.id, title: title.trim(), caseType, statusId, tags, ...overrides };
    if (!value.title) return Promise.resolve(false);
    setLocalError('');
    setSaving(true);
    const promise = (async () => {
      try {
        await save('create_case', { input: value });
        setSaved(true);
        created(item.id);
        return true;
      } catch (error) {
        setLocalError(String(error));
        return false;
      } finally {
        setSaving(false);
        inFlight.current = null;
      }
    })();
    inFlight.current = promise;
    return promise;
  }
  async function requestLeave(destination: () => void) {
    if (headerPending && !(await headerQueue.settled())) return;
    if (pendingAction.current && !(await pendingAction.current)) return;
    if (inFlight.current && !(await inFlight.current)) return;
    const finish = () => {
      if (editorLeave.current) editorLeave.current(destination);
      else destination();
    };
    if (
      title.trim() !== (saved ? headerQueue.snapshot().title : item.title) &&
      (saved || title.trim())
    )
      setLeaveDestination(() => finish);
    else finish();
  }
  const onClose = () => requestLeave(close);
  useImperativeHandle(navigationRef, () => ({ leave: requestLeave, openAssistant }));
  useBackNavigation(onClose, 20);

  return (
    <CaseEditorLeave.Provider value={editorLeave}>
      <button
        className="case-dismiss-surface"
        aria-label="返回主页面"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => void onClose()}
      />
      <section
        ref={section}
        className={`case-page case-redesigned ${expanded ? 'expanded' : ''}`}
        aria-label="案件详情"
        data-tab={tab}
        data-compact={compact || undefined}
      >
        <header className="case-toolbar">
          <button
            className="icon-button case-back"
            aria-label="返回看板"
            title="返回看板"
            onClick={onClose}
          >
            <ChevronLeft aria-hidden="true" />
            <span>案件</span>
          </button>
          {compact ? (
            <button
              className="case-compact-title"
              type="button"
              title={title}
              aria-label={'展开案件信息 · ' + title}
              aria-expanded={false}
              onClick={() => setShowDetails(true)}
            >
              <BookOpen size={17} />
              <span>{title}</span>
              <ChevronDown size={14} />
            </button>
          ) : (
            <div className="case-title-row">
              <BookOpen className="case-page-icon" aria-hidden="true" />
              <div className="case-title-field">
                <span aria-hidden="true">{title || '新建案件'}</span>
                <textarea
                  ref={titleInput}
                  rows={1}
                  aria-label="案件名称"
                  className="page-title-input"
                  placeholder="新建案件"
                  value={title}
                  maxLength={120}
                  onChange={(e) => setTitle(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      void commit();
                    }
                  }}
                />
              </div>
            </div>
          )}
          {(title.trim() !== item.title || !saved) && (
            <div className="case-name-confirm">
              <Button
                type="button"
                variant="primary"
                disabled={saving || !!headerPending || !title.trim()}
                onClick={() => void commit()}
              >
                {saved ? '保存名称' : '创建案件'}
              </Button>
              <button
                type="button"
                disabled={saving || !!headerPending}
                onClick={() => {
                  if (!saved) close();
                  else setTitle(item.title);
                }}
              >
                取消修改
              </button>
            </div>
          )}
          <div className="case-properties" hidden={compact}>
            <div className="case-status-property">
              <span>
                <CircleDot aria-hidden="true" />
                状态
              </span>
              <CaseStatusPicker
                value={statusId}
                statuses={data.statuses}
                disabled={saving}
                onChoose={async (status, create) => {
                  try {
                    if (create) await save('save_case_status', { input: status });
                    const version = ++statusEdit.current;
                    setStatusId(status.id);
                    if (saved)
                      void commit({ statusId: status.id }).then((ok) => {
                        if (!ok && statusEdit.current === version)
                          setStatusId(headerQueue.snapshot().statusId);
                      });
                    return true;
                  } catch (error) {
                    setLocalError(String(error));
                    return false;
                  }
                }}
              />
            </div>
            <div className="case-category">
              <span>
                <Tag aria-hidden="true" />
                标签
              </span>
              <CaseTags
                value={tags}
                catalog={data.tagCatalog}
                disabled={saving}
                onChange={(value) => {
                  const version = ++tagEdit.current;
                  setTags(value);
                  if (saved)
                    void commit({ tags: value }).then((ok) => {
                      if (!ok && tagEdit.current === version)
                        setTags(headerQueue.snapshot().tags ?? []);
                    });
                }}
              />
            </div>
          </div>
          <div className="case-heading-actions">
            {inChat && !compact && saved && title.trim() === item.title && (
              <button
                type="button"
                className="icon-button"
                aria-label="收起案件信息"
                title="收起案件信息"
                aria-expanded={true}
                onClick={() => setShowDetails(false)}
              >
                <ChevronDown style={{ transform: 'rotate(180deg)' }} />
              </button>
            )}
            <span className="save-state" aria-live="polite">
              {saving || headerPending
                ? '保存中…'
                : saved
                  ? title.trim() === item.title
                    ? '已保存'
                    : '名称待保存'
                  : '填写名称后保存'}
            </span>
            <button
              className="expand-action icon-button"
              aria-label={expanded ? '收起为侧页' : '展开案件'}
              title={expanded ? '收起为侧页' : '展开案件'}
              onClick={() => setExpanded(!expanded)}
            >
              <Expand />
            </button>
            {saved && (
              <button
                className="icon-button case-more-action"
                aria-label="案件管理"
                onClick={() => setMoreOpen(true)}
              >
                <Ellipsis />
              </button>
            )}
          </div>
        </header>
        <div className="case-body">
          {localError && (
            <p className="error-message" role="alert">
              {localError}
            </p>
          )}
          <nav className="case-tabs" aria-label="案件功能" role="tablist">
            {tabs.map(({ id, label, Icon }, index) => (
              <button
                key={id}
                role="tab"
                id={'case-tab-' + id}
                aria-controls={id === 'conversations' ? 'case-conversation-panel' : undefined}
                aria-selected={tab === id}
                tabIndex={tab === id ? 0 : -1}
                className={tab === id ? 'active' : ''}
                onClick={() => (id === 'conversations' ? openAssistant() : setTab(id))}
                onKeyDown={(e) => {
                  const ids = tabs.map((t) => t.id);
                  const next =
                    e.key === 'ArrowRight'
                      ? (index + 1) % ids.length
                      : e.key === 'ArrowLeft'
                        ? (index + ids.length - 1) % ids.length
                        : e.key === 'Home'
                          ? 0
                          : e.key === 'End'
                            ? ids.length - 1
                            : -1;
                  if (next >= 0) {
                    e.preventDefault();
                    setTab(ids[next]);
                    e.currentTarget.parentElement
                      ?.querySelectorAll<HTMLButtonElement>('[role="tab"]')
                      [next]?.focus();
                  }
                }}
              >
                <Icon size={17} aria-hidden="true" />
                {label}
              </button>
            ))}
          </nav>
          {!saved ? (
            <div className="empty-case">
              <p>先为案件起个名称</p>
              <span>其他信息可以在办理过程中逐步完善。</span>
            </div>
          ) : (
            <>
              <RetainedView active={tab === 'overview'}>
                <div className="case-overview-content">
                  <CaseChronicle item={item} data={data} save={save} />
                  <details
                    className="case-workspace-details"
                    onToggle={(e) => setArchiveOpen(e.currentTarget.open)}
                  >
                    <summary>工作与案件资料</summary>
                    <RetainedView active={archiveOpen}>
                      <CaseOverview
                        item={item}
                        data={data}
                        save={save}
                        onCase={onCase}
                        onProgram={viewProgram}
                        onAdd={addProgram}
                        actions={
                          <>
                            <WorkTasks caseId={item.id} data={data} save={save} onWork={viewWork} />
                            <CaseSchedule caseId={item.id} data={data} save={save} />
                          </>
                        }
                        onFinance={() => {
                          setFinanceScope(caseScope);
                          setTab('finance');
                        }}
                      />
                      <section className="case-section" data-tone="violet">
                        <div className="section-title">
                          <h3>
                            <Files aria-hidden="true" />
                            材料
                          </h3>
                          <button onClick={() => setTab('materials')}>
                            查看材料
                            <ChevronRight />
                          </button>
                        </div>
                        <div className="overview-materials">
                          {[
                            { id: 'all', name: '全案材料' },
                            { id: 'shared', name: '案件共用' },
                            ...programs.map((p) => ({
                              id: p.id,
                              name: proceedingName(p, programs),
                            })),
                          ].map((scope) => (
                            <button
                              key={scope.id}
                              onClick={() => {
                                setMaterialScope({
                                  proceedingId: scope.id === 'all' ? null : scope.id,
                                  stageId: null,
                                });
                                setTab('materials');
                              }}
                            >
                              <span>{scope.name}</span>
                              <strong>
                                {
                                  data.materials.filter(
                                    (m) =>
                                      m.caseId === item.id &&
                                      !m.deletedAt &&
                                      m.kind === 'file' &&
                                      (scope.id === 'all' ||
                                        (m.proceedingId ?? 'shared') === scope.id ||
                                        resourceLinks(data, 'material', m.id).some(
                                          (l) => l.proceedingId === scope.id,
                                        )),
                                  ).length
                                }{' '}
                                份
                              </strong>
                            </button>
                          ))}
                        </div>
                      </section>
                      <Records caseId={item.id} data={data} save={save} />
                    </RetainedView>
                  </details>
                </div>
              </RetainedView>
              <RetainedView active={tab === 'info'}>
                <div className="program-detail">
                  {programs.length > 1 && (
                    <div className="work-navigation">
                      <nav className="work-programs" aria-label="办理工作选择">
                        {programs.map((p) => (
                          <button
                            key={p.id}
                            aria-label={`查看${proceedingName(p, programs)}流程`}
                            aria-pressed={p.id === program?.id}
                            onClick={() => setViewedId(p.id)}
                          >
                            <strong>{proceedingName(p, programs)}</strong>
                            <small>
                              {p.state === 'completed' ? '已办结' : p.stage || '未指定阶段'}
                              {p.id === item.currentProceedingId ? ' · 关注' : ''}
                            </small>
                          </button>
                        ))}
                      </nav>
                      <button className="work-add-program" onClick={addProgram}>
                        <Plus />
                        新增流程
                      </button>
                    </div>
                  )}
                  {programs.length > 1 && (
                    <details className="work-relations">
                      <summary>流程关系</summary>
                      <ProceedingPath
                        item={item}
                        programs={programs}
                        selected={program?.id ?? null}
                        data={data}
                        onSelect={viewProgram}
                      />
                    </details>
                  )}
                  {!program && (
                    <>
                      <button className="work-add-program" onClick={addProgram}>
                        <Plus />
                        新增流程
                      </button>
                      <p className="quiet-empty">直接记录待办与日程，或新增流程组织工作。</p>
                      <WorkTasks caseId={item.id} data={data} save={save} />
                      <CaseSchedule caseId={item.id} data={data} save={save} />
                      <Records caseId={item.id} data={data} save={save} />
                    </>
                  )}
                  {program && (
                    <header className="program-detail-heading">
                      <h2>{proceedingName(program, programs)}</h2>
                      <span>
                        {program.state === 'completed'
                          ? '已办结'
                          : item.currentProceedingId === program.id
                            ? '当前关注 · 办理中'
                            : '办理中'}
                      </span>
                      <div className="program-detail-actions">
                        {programs.length === 1 && (
                          <button onClick={addProgram}>
                            <Plus />
                            新增流程
                          </button>
                        )}
                        <button
                          onClick={() => {
                            setWorkflowName(program.name);
                            setRenaming(true);
                          }}
                        >
                          重命名
                        </button>
                        {program.state === 'active' && item.currentProceedingId !== program.id && (
                          <button
                            disabled={saving}
                            onClick={() =>
                              void act(() =>
                                save('select_proceeding', {
                                  caseId: item.id,
                                  proceedingId: program.id,
                                }),
                              )
                            }
                          >
                            设为当前关注
                          </button>
                        )}
                        <button disabled={saving} onClick={() => setFinishProgram(true)}>
                          {program.state === 'completed' ? '恢复办理' : '标记办结'}
                        </button>
                      </div>
                    </header>
                  )}
                  {program && (
                    <Stages
                      key={program.id}
                      caseId={item.id}
                      proceedingId={program.id}
                      selected={workScope.stageId}
                      onSelect={(id) => setStageSelection((v) => ({ ...v, [program.id]: id }))}
                      data={data}
                      save={save}
                    >
                      <StageWork
                        key={`${program.id}-${workScope.stageId ?? 'all'}`}
                        caseId={item.id}
                        data={data}
                        save={save}
                        scope={workScope}
                        onMaterials={(scope) => {
                          setMaterialScope(scope);
                          setTab('materials');
                        }}
                        onFinance={(scope) => {
                          setFinanceScope(scope);
                          setTab('finance');
                        }}
                      />
                      <details className="work-details">
                        <summary>流程资料与当事人</summary>
                        <section className="program-details-section" aria-label="流程资料">
                          <header>
                            <h3>流程资料</h3>
                          </header>
                          <div className="program-fields" key={program.id}>
                            {(
                              [
                                [
                                  'caseNumber',
                                  program.category === 'non_litigation' ? '参考编号' : '案号',
                                ],
                              ] as const
                            ).map(([key, label]) => (
                              <label key={key}>
                                <span>{label}</span>
                                <button
                                  type="button"
                                  className="program-number-value"
                                  aria-label={`编辑${label}`}
                                  onClick={() =>
                                    setNumberEdit({ id: program.id, value: program[key] })
                                  }
                                >
                                  {program[key] || '未填写'}
                                </button>
                              </label>
                            ))}
                            <label>
                              <span>承接自</span>
                              <Select
                                aria-label="前序流程"
                                value={program.parentId ?? ''}
                                disabled={saving}
                                onValueChange={(value) =>
                                  void act(() =>
                                    save('update_proceeding_meta', {
                                      input: {
                                        id: program.id,
                                        parentId: value || null,
                                        state: program.state,
                                      },
                                    }),
                                  )
                                }
                              >
                                <option value="">独立流程 / 未指定</option>
                                {programs
                                  .filter((p) => p.id !== program.id)
                                  .map((p) => (
                                    <option key={p.id} value={p.id}>
                                      {proceedingName(p, programs)}
                                      {p.caseNumber ? ' · ' + p.caseNumber : ''}
                                    </option>
                                  ))}
                              </Select>
                            </label>
                            {program.category === 'non_litigation' ? (
                              <details className="optional-judicial">
                                <summary>司法信息（可选）</summary>{' '}
                                <ProgramContacts
                                  key={program.id}
                                  program={program}
                                  data={data}
                                  save={save}
                                  onCase={onCase}
                                />
                              </details>
                            ) : (
                              <>
                                {' '}
                                <ProgramContacts
                                  key={program.id}
                                  program={program}
                                  data={data}
                                  save={save}
                                  onCase={onCase}
                                />
                              </>
                            )}
                          </div>
                        </section>
                        <CaseParties
                          key={`parties-${program.id}`}
                          caseId={item.id}
                          program={program}
                          data={data}
                          save={save}
                          onCase={onCase}
                        />
                        <CaseContacts caseId={item.id} data={data} save={save} onCase={onCase} />
                      </details>
                    </Stages>
                  )}
                </div>
              </RetainedView>
              {nativeRuntime && visitedChat && (
                <section
                  id="case-conversation-panel"
                  role="tabpanel"
                  aria-labelledby="case-tab-conversations"
                  hidden={!inChat}
                >
                  <CaseResearch
                    connections={assistantConnections}
                    key={chatEntry?.harnessSession}
                    embedded
                    visible={inChat}
                    focusRequest={focusRequest}
                    item={item}
                    data={data}
                    save={save}
                    entry={chatEntry}
                    drafts={chatDrafts}
                    onEnterCase={onAgentCase}
                    onGeneralAgent={onGeneralAgent}
                    onOpenCase={(id, target = 'overview', material) => {
                      if (id !== item.id) {
                        if (data.cases.some((c) => c.id === id && !c.deletedAt)) onCase(id, target);
                        return;
                      }
                      if (target === 'materials' && material) {
                        setMaterialScope(caseScope);
                        openMaterial(material);
                      } else setTab(target);
                    }}
                  />
                </section>
              )}
              <RetainedView active={tab === 'relations'}>
                <CasePeople
                  caseId={item.id}
                  data={data}
                  save={save}
                  onCase={onCase}
                  onClose={() => setTab('overview')}
                  inline
                />
              </RetainedView>
              <RetainedView active={tab === 'materials'}>
                <>
                  {materialScope.proceedingId && (
                    <ScopeFilter
                      data={data}
                      value={materialScope}
                      onClear={() => setMaterialScope(caseScope)}
                      onBack={() => viewWork(materialScope)}
                    />
                  )}
                  <Materials
                    key={focusMaterialId}
                    caseId={item.id}
                    data={data}
                    save={save}
                    focusId={focusMaterialId}
                    initialScope={materialScope.proceedingId ?? 'all'}
                    initialStageId={materialScope.stageId}
                    onScopeChange={setMaterialScope}
                  />
                </>
              </RetainedView>
              <RetainedView active={tab === 'finance'}>
                <>
                  <ScopeFilter
                    data={data}
                    value={financeScope}
                    onClear={() => setFinanceScope(caseScope)}
                    onBack={() => viewWork(financeScope)}
                  />
                  <Finance caseId={item.id} data={data} save={save} scope={financeScope} />
                </>
              </RetainedView>
            </>
          )}
        </div>
        {saved && (
          <CaseQuickActions
            caseId={item.id}
            data={data}
            save={save}
            onMaterials={() => {
              setMaterialScope(caseScope);
              setTab('materials');
            }}
          />
        )}
        {moreOpen && (
          <Dialog title="案件管理" onClose={() => setMoreOpen(false)}>
            {nativeRuntime && (
              <button
                type="button"
                onClick={() => {
                  setMoreOpen(false);
                  window.dispatchEvent(new Event('anjian-open-assistant'));
                }}
              >
                打开案件助手
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setMoreOpen(false);
                setTab('info');
              }}
            >
              历史流程资料
            </button>
            <button
              type="button"
              onClick={() => {
                setMoreOpen(false);
                setRemove(true);
              }}
            >
              删除案件
            </button>
          </Dialog>
        )}
        {peopleOpen && (
          <CasePeople
            caseId={item.id}
            data={data}
            save={save}
            onCase={onCase}
            onClose={() => setPeopleOpen(false)}
          />
        )}
        <button className="mobile-case-close icon-button" aria-label="关闭案件" onClick={onClose}>
          <X />
        </button>
      </section>
      {programForm && (
        <WorkflowForm
          caseId={item.id}
          programs={programs}
          parent={parentId}
          data={data}
          save={save}
          onClose={() => setProgramForm(false)}
          onCreated={(id) => {
            setViewedId(id);
            setTab('info');
          }}
        />
      )}
      {renaming && program && (
        <Dialog
          title="重命名流程"
          onClose={() => setRenaming(false)}
          onSubmit={async () => {
            await save('rename_proceeding', { id: program.id, name: workflowName.trim() });
          }}
        >
          <label>
            流程名称
            <input
              aria-label="新的流程名称"
              required
              maxLength={80}
              value={workflowName}
              onChange={(e) => setWorkflowName(e.target.value)}
            />
          </label>
        </Dialog>
      )}
      {finishProgram && program && (
        <Dialog
          title={program.state === 'active' ? '办结流程' : '恢复流程办理'}
          onClose={() => setFinishProgram(false)}
          onSubmit={async () => {
            await save('update_proceeding_meta', {
              input: {
                id: program.id,
                parentId: program.parentId,
                state: program.state === 'active' ? 'completed' : 'active',
              },
            });
          }}
        >
          <p className="feature-description">
            {program.state === 'active'
              ? '将此流程标记为办结，保留阶段与全部资料；如果正在关注此流程，会取消关注。'
              : '恢复此流程的办理状态。'}
            此操作不改变整个案件的结案状态。
          </p>
        </Dialog>
      )}
      {leaveDestination && (
        <Dialog
          title="离开前保存修改？"
          submitLabel="保存并离开"
          onClose={() => setLeaveDestination(null)}
          onSubmit={async () => {
            if (!(await commit())) throw new Error('请填写有效的案件名称后保存');
            setLeaveDestination(null);
            leaveDestination();
          }}
        >
          <p>案件名称尚未保存。</p>
          <button
            type="button"
            className="discard-case-name"
            onClick={() => {
              setTitle(item.title);
              setLeaveDestination(null);
              leaveDestination();
            }}
          >
            放弃修改并离开
          </button>
        </Dialog>
      )}
      {numberEdit && (
        <Dialog
          title="编辑流程编号"
          onClose={() => setNumberEdit(null)}
          onSubmit={async () => {
            const current = data.proceedings.find((p) => p.id === numberEdit.id);
            if (!current) throw new Error('流程已不存在');
            await save('update_proceeding', {
              input: {
                id: current.id,
                stage: current.stage,
                court: current.court,
                judge: current.judge,
                caseNumber: numberEdit.value,
              },
            });
          }}
        >
          <label>
            {program?.category === 'non_litigation' ? '参考编号' : '案号'}
            <input
              aria-label="流程编号"
              value={numberEdit.value}
              onChange={(e) => setNumberEdit({ ...numberEdit, value: e.target.value })}
              maxLength={200}
            />
          </label>
        </Dialog>
      )}
      {remove && (
        <Dialog
          title="删除案件"
          danger
          submitLabel="移入回收站"
          onClose={() => setRemove(false)}
          onSubmit={async () => {
            await save('trash_case', { id: item.id });
            close();
          }}
        >
          <p className="feature-description">
            将“{item.title}”移入回收站？案件及其材料、工作记录会保留，可在回收站恢复。
          </p>
        </Dialog>
      )}
    </CaseEditorLeave.Provider>
  );
}
