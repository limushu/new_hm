import type { ReactNode } from 'react';
import CasePersonEditor from './CasePersonEditor';
import EventEditor from '../calendar/EventEditor';
import { emptyEvent } from '../calendar/schedule';
import type { ResourceRef } from '../../case-system/contracts';
import { Users, CalendarDays } from 'lucide-react';
import CreationProperties from './CreationProperties';
import ImportMaterials from '../materials/ImportMaterials';
import { defaultCreationProperties } from '../../case-system/objects';
import { useObjectCreation } from '../../case-system/useObjectCreation';
import { EntryForm } from '../finance/Finance';
import { lazy, Suspense, useMemo, useState } from 'react';
import { Mic, Plus, Search, FileText, Flag, NotebookPen, ArrowUpRight } from 'lucide-react';
import Dialog from '../../components/Dialog';
import VoiceTextArea from '../../components/VoiceTextArea';
import DateField from '../../components/DateField';
import Select from '../../components/Select';
import Recorder from '../materials/Recorder';
import TextDocument from '../materials/TextDocument';
import { materialIcon, fileSize } from '../materials/materialPresentation';
import { RecordForm } from './Records';
import { WorkTaskEditor } from './WorkTasks';
import { useSubsystems } from '../../platform/SubsystemProvider';
import { supports } from '../../platform/subsystems';
import { dateKey } from '../../domain/calendar';
import { proceedingName } from '../../domain/proceedings';
import { caseScope } from '../../domain/workspace';
import type { CaseEvent, Material, SaveAction, Workspace } from '../../domain/types';
const Preview = lazy(() => import('../materials/Preview'));
export type CreationPanel =
  | 'recording'
  | 'create'
  | 'document'
  | 'record'
  | 'event'
  | 'task'
  | 'search'
  | 'ledger'
  | 'import'
  | 'node'
  | 'person'
  | 'organization'
  | 'schedule';

export function MilestoneEditor({
  value,
  data,
  save,
  onClose,
  properties,
  nodeMode = false,
}: {
  value: CaseEvent;
  data: Workspace;
  save: SaveAction;
  onClose: () => void;
  properties?: ReactNode;
  nodeMode?: boolean;
}) {
  const [input, setInput] = useState(value);
  const [voiceActive, setVoiceActive] = useState(false);
  return (
    <Dialog
      title={nodeMode ? '关键节点' : '关键事件'}
      submitLabel={nodeMode ? '保存节点' : '保存事件'}
      submitDisabled={voiceActive}
      onClose={onClose}
      onSubmit={async () => {
        await save('save_case_event', { input });
      }}
    >
      <label>
        {nodeMode ? '节点名称' : '发生了什么'}
        <input
          aria-label={nodeMode ? '节点名称' : '事件名称'}
          required
          maxLength={200}
          value={input.title}
          onChange={(e) => setInput({ ...input, title: e.target.value })}
        />
      </label>
      <label>
        {nodeMode ? '节点日期（可选）' : '发生日期'}
        <DateField
          aria-label="事件日期"
          value={input.eventDate}
          onValueChange={(eventDate) => setInput({ ...input, eventDate })}
        />
      </label>
      {!properties && (
        <label>
          关联流程
          <Select
            aria-label="事件关联流程"
            value={input.proceedingId ?? ''}
            onValueChange={(v) => setInput({ ...input, proceedingId: v || null })}
          >
            <option value="">案件共用</option>
            {data.proceedings
              .filter((p) => p.caseId === input.caseId)
              .map((p) => (
                <option key={p.id} value={p.id}>
                  {proceedingName(p, data.proceedings)}
                </option>
              ))}
          </Select>
        </label>
      )}
      <VoiceTextArea
        label="说明与依据"
        aria-label="事件说明"
        rows={5}
        maxLength={20000}
        value={input.notes}
        onValueChange={(notes) => setInput((current) => ({ ...current, notes }))}
        onVoiceActivity={setVoiceActive}
      />
      <p className="field-hint">
        请按实际情况填写。将来的日期显示为计划，文件归档时间不会自动当作事实发生日期。
      </p>
      {properties}
    </Dialog>
  );
}

export default function CaseQuickActions({
  caseId,
  data,
  save,
  onMaterials,
  relatedFrom,
  relationKind = 'related',
  relationLabel = '',
  onClose,
  initialKind,
  onCreated,
}: {
  caseId: string;
  data: Workspace;
  save: SaveAction;
  onMaterials: () => void;
  relatedFrom?: ResourceRef;
  relationKind?: string;
  relationLabel?: string;
  onClose?: () => void;
  initialKind?: CreationPanel;
  onCreated?: (refs: ResourceRef[]) => Promise<void>;
}) {
  const { manifest } = useSubsystems();
  const [objectProperties, setObjectProperties] = useState(defaultCreationProperties);
  const [relationIds] = useState(() => new Map<string, string>());
  const creation = useObjectCreation(caseId, data, objectProperties, save, async (refs) => {
    await onCreated?.(refs);
    if (!relatedFrom) return;
    for (const target of refs) {
      const key = `${target.kind}:${target.id}`;
      if (!relationIds.has(key)) relationIds.set(key, crypto.randomUUID());
      await save('save_resource_relation', {
        input: {
          id: relationIds.get(key)!,
          caseId,
          source: relatedFrom,
          target,
          kind: relationKind,
          label: relationLabel,
        },
      });
    }
  });
  const fields = (
    <CreationProperties
      caseId={caseId}
      data={data}
      value={objectProperties}
      onChange={setObjectProperties}
    />
  );
  const [panel, setPanel] = useState<CreationPanel | null>(
    initialKind ?? (relatedFrom ? 'create' : null),
  );
  function closePanel() {
    setPanel(null);
    onClose?.();
  }
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<Material | null>(null);
  const [draftId, setDraftId] = useState(() => crypto.randomUUID());
  const target = { caseId, proceedingId: null, parentId: null, recordId: null };
  function create(kind: typeof panel) {
    creation.reset();
    setObjectProperties(defaultCreationProperties());
    setDraftId(crypto.randomUUID());
    setPanel(kind);
  }
  const files = useMemo(
    () =>
      data.materials
        .filter((m) => m.caseId === caseId && m.kind === 'file' && !m.deletedAt)
        .filter((m) =>
          `${m.name} ${m.notes}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()),
        )
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    [caseId, data.materials, query],
  );
  const [limit, setLimit] = useState(20);
  const [unsupported, setUnsupported] = useState('');
  function open(item: Material) {
    if (!/\.(pdf|png|jpe?g|gif|webp|bmp|webm|ogg|mp3|wav|m4a|mp4|md|txt)$/i.test(item.name)) {
      setUnsupported('此格式可在材料页导出，再使用对应应用打开。');
      return;
    }
    setUnsupported('');
    setSelected(item);
  }
  return (
    <>
      {!relatedFrom && !initialKind && (
        <nav className="case-quick-actions" aria-label="案件快捷操作">
          <button
            aria-label="快速录音"
            disabled={!supports(manifest, 'record-audio')}
            onClick={() => create('recording')}
          >
            <Mic />
            <span>录音</span>
          </button>
          <button onClick={() => setPanel('create')}>
            <Plus />
            <span>创建</span>
          </button>
          <button
            aria-label="查找案件材料"
            onClick={() => {
              setQuery('');
              setLimit(20);
              setPanel('search');
            }}
          >
            <Search />
            <span>查找</span>
          </button>
        </nav>
      )}
      {panel === 'recording' && (
        <Recorder target={target} save={creation.save} properties={fields} onClose={closePanel} />
      )}
      {panel === 'create' && (
        <Dialog title={relatedFrom ? '新建并关联' : '创建到当前案件'} onClose={closePanel}>
          <div className="case-create-options">
            <button aria-label="人物或机构" onClick={() => create('person')}>
              <Users />
              <span>
                <strong>人物或机构</strong>
                <small>律师、法官、当事人、法院或其他机构</small>
              </span>
            </button>
            <button aria-label="新建日程" onClick={() => create('schedule')}>
              <CalendarDays />
              <span>
                <strong>新建日程</strong>
                <small>安排开庭、会面等具体时间</small>
              </span>
            </button>
            <button aria-label="关键节点" onClick={() => create('node')}>
              <Flag />
              <span>
                <strong>关键节点</strong>
                <small>例如一审、二审、立案或开庭，可自由命名</small>
              </span>
            </button>
            <button aria-label="导入本地材料" onClick={() => create('import')}>
              <FileText />
              <span>
                <strong>导入本地材料</strong>
                <small>归档已有文件，并设置公共属性</small>
              </span>
            </button>
            <button aria-label="记一笔收支" onClick={() => create('ledger')}>
              <FileText />
              <span>
                <strong>记一笔收支</strong>
                <small>关联本案账目与凭据</small>
              </span>
            </button>
            <button aria-label="关键事件" onClick={() => create('event')}>
              <Flag />
              <span>
                <strong>关键事件</strong>
                <small>记录事实或重要的办理节点</small>
              </span>
            </button>
            <button aria-label="工作记录" onClick={() => create('record')}>
              <NotebookPen />
              <span>
                <strong>工作记录</strong>
                <small>记下沟通、进展与办案思路</small>
              </span>
            </button>
            <button aria-label="新建文档" onClick={() => create('document')}>
              <FileText />
              <span>
                <strong>新建文档</strong>
                <small>撰写并保存为本地文档</small>
              </span>
            </button>
            <button aria-label="添加待办" onClick={() => create('task')}>
              <Plus />
              <span>
                <strong>添加待办</strong>
                <small>安排接下来要做的事</small>
              </span>
            </button>
          </div>
        </Dialog>
      )}
      {(panel === 'person' || panel === 'organization') && (
        <CasePersonEditor
          initialMode={initialKind ? 'new' : undefined}
          kind={
            panel === 'organization'
              ? 'organization'
              : initialKind === 'person'
                ? 'person'
                : undefined
          }
          caseId={caseId}
          data={data}
          save={creation.save}
          properties={fields}
          onContactSelected={(contact) => {
            const metadata =
              contact &&
              data.resourceMetadata.find(
                (m) =>
                  m.caseId === caseId &&
                  m.resource.kind === 'contact' &&
                  m.resource.id === contact.id,
              );
            setObjectProperties({
              importance: metadata?.importance ?? 'normal',
              tags: metadata?.tags ?? [],
              nodes: [],
            });
          }}
          onClose={closePanel}
        />
      )}
      {panel === 'schedule' && (
        <EventEditor
          properties={fields}
          existing={false}
          event={{ ...emptyEvent(dateKey(new Date())), id: draftId, caseId }}
          data={data}
          cases={data.cases}
          save={creation.save}
          onClose={closePanel}
          onSaved={closePanel}
        />
      )}
      {panel === 'ledger' && (
        <EntryForm
          value={{
            id: draftId,
            caseId,
            proceedingId: null,
            kind: 'expense',
            amountCents: 0,
            entryDate: dateKey(new Date()),
            category: '',
            notes: '',
            reimbursement: 'none',
            materialId: null,
          }}
          data={data}
          save={creation.save}
          properties={fields}
          onClose={closePanel}
        />
      )}
      {panel === 'node' && (
        <MilestoneEditor
          nodeMode
          value={{ id: draftId, caseId, proceedingId: null, title: '', eventDate: '', notes: '' }}
          data={data}
          save={creation.save}
          properties={fields}
          onClose={closePanel}
        />
      )}
      {panel === 'import' && (
        <ImportMaterials
          onRetryProperties={creation.complete}
          target={target}
          save={creation.save}
          properties={fields}
          onClose={closePanel}
        />
      )}
      {panel === 'document' && (
        <TextDocument
          target={target}
          save={creation.save}
          properties={fields}
          onClose={closePanel}
        />
      )}
      {panel === 'record' && (
        <RecordForm
          value={{ id: draftId, caseId, body: '' }}
          data={data}
          scope={caseScope}
          save={creation.save}
          properties={fields}
          onClose={closePanel}
        />
      )}
      {panel === 'event' && (
        <MilestoneEditor
          value={{
            id: draftId,
            caseId,
            proceedingId: null,
            title: '',
            eventDate: dateKey(new Date()),
            notes: '',
          }}
          data={data}
          save={creation.save}
          properties={fields}
          onClose={closePanel}
        />
      )}
      {panel === 'task' && (
        <WorkTaskEditor
          task={{ id: draftId, caseId, title: '', completed: false, dueDate: null }}
          data={data}
          save={creation.save}
          properties={fields}
          onClose={closePanel}
        />
      )}
      {panel === 'search' && (
        <Dialog
          title="查找案件材料"
          className="case-finder"
          onClose={() => {
            setPanel(null);
            setUnsupported('');
          }}
        >
          <label>
            搜索本案全部材料
            <input
              aria-label="搜索历史材料"
              autoFocus
              placeholder="文件名或备注，包括录音与文档"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setLimit(20);
              }}
            />
          </label>
          <p className="field-hint">{files.length} 份材料 · 全案范围</p>
          <div className="case-found-materials">
            {files.slice(0, limit).map((m) => (
              <button key={m.id} onClick={() => open(m)}>
                {materialIcon(m)}
                <span>
                  <strong>{m.name}</strong>
                  <small>
                    {new Date(m.createdAt).toLocaleDateString('zh-CN')} 归档 · {fileSize(m.size)}
                  </small>
                </span>
                <ArrowUpRight />
              </button>
            ))}
          </div>
          {!files.length && <p className="quiet-empty">没有找到匹配材料</p>}
          {files.length > limit && (
            <button onClick={() => setLimit((v) => v + 20)}>显示更多材料</button>
          )}
          {unsupported && <p role="status">{unsupported}</p>}
          <button
            onClick={() => {
              setPanel(null);
              onMaterials();
            }}
          >
            打开完整材料库 <ArrowUpRight />
          </button>
        </Dialog>
      )}
      {selected && (
        <Suspense fallback={null}>
          <Preview item={selected} save={save} onClose={() => setSelected(null)} />
        </Suspense>
      )}
    </>
  );
}
