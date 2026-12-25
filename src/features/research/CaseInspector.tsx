import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import PaneResize from '../../components/PaneResize';
import {
  Check,
  ChevronLeft,
  FileText,
  FolderOpen,
  MoreHorizontal,
  Pencil,
  Plus,
  Trash2,
  Search,
  X,
} from 'lucide-react';
import type { Material } from '../../domain/types';
import { matchesMaterial, materialTags, tagChoices } from '../materials/materialTags';
import { MaterialTagFilter } from '../materials/MaterialTagControls';
import { readCaseMaterialExcerpt, supportsExcerpt } from '../../services/caseMaterialExcerpt';
import { errorMessage } from '../../services/errors';
import { fileSize, isWordFile, materialIcon } from '../materials/materialPresentation';
const MaterialContent = lazy(() => import('../materials/MaterialContent'));
import type { AssistantNavigation, CaseWork, ContextPart } from './caseAssistant';
import { canCiteMaterial, materialReference } from './materialReference';
import ChatHistory from './ChatHistory';

import FileActions from '../materials/FileActions';
import MaterialActionDialog, { type MaterialEditAction } from '../materials/MaterialActionDialog';
import { usePopover } from '../../components/usePopover';

function InspectorFileMenu({
  file,
  busy,
  edit,
  error,
}: {
  file: Material;
  busy: boolean;
  edit: (kind: MaterialEditAction, file: Material) => void;
  error: (text: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const { anchor, popup } = usePopover(open, close, 182);
  return (
    <div className="inspector-file-menu" ref={anchor}>
      <button
        type="button"
        aria-label={'操作材料 ' + file.name}
        title="材料操作"
        aria-expanded={open}
        disabled={busy}
        onClick={() => setOpen(!open)}
      >
        <MoreHorizontal size={16} />
      </button>
      {open && (
        <div
          popover="manual"
          className="inspector-menu-panel"
          role="menu"
          aria-label="材料操作"
          ref={popup}
        >
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              close();
              edit('rename', file);
            }}
          >
            <Pencil size={15} />
            重命名
          </button>
          <FileActions id={file.id} onSelect={close} onError={error} />
          <button
            type="button"
            role="menuitem"
            className="danger"
            onClick={() => {
              close();
              edit('trash', file);
            }}
          >
            <Trash2 size={15} />
            移入回收站
          </button>
        </div>
      )}
    </div>
  );
}
type Props = {
  work: CaseWork;
  refs: ContextPart[];
  options: ContextPart[];
  files: Material[];
  provider: string;
  originals: readonly string[];
  busy: boolean;
  overlay: boolean;
  add: (part: ContextPart) => void;
  onMention?: (file: Material) => void;
  attachedIds?: readonly string[];
  directWordPreview?: boolean;
  close: () => void;
  openWord: (id: string) => void;
  onFileChanged: (id: string, name?: string) => void;
  openCase?: AssistantNavigation['openCase'];
  openSession?: AssistantNavigation['openSession'];
  sessionId?: string | null;
  startWithFiles?: boolean;
};
export default function CaseInspector({
  work,
  refs,
  options,
  files,
  originals,
  provider,
  busy,
  add,
  onMention,
  attachedIds,
  directWordPreview,
  close,
  overlay,
  openCase,
  openWord,
  onFileChanged,
  openSession,
  sessionId,
  startWithFiles,
}: Props) {
  const [tab, setTab] = useState<'case' | 'files' | 'sessions'>(
      startWithFiles && files.length ? 'files' : 'case',
    ),
    [query, setQuery] = useState(''),
    [tag, setTag] = useState(''),
    [selected, setSelected] = useState('');
  const [action, setAction] = useState<{ kind: MaterialEditAction; file: Material } | null>(null);
  const fileMenu = (file: Material) => (
    <InspectorFileMenu
      file={file}
      busy={busy || !!inFlight}
      error={setError}
      edit={(kind, file) => setAction({ kind, file })}
    />
  );
  const [excerpt, setExcerpt] = useState(''),
    [error, setError] = useState(''),
    [inFlight, setInFlight] = useState('');
  const sequence = useRef(0),
    closeButton = useRef<HTMLButtonElement>(null);
  useEffect(
    () => () => {
      sequence.current++;
    },
    [],
  );
  useEffect(() => {
    if (busy) {
      sequence.current++;
      setInFlight('');
    }
  }, [busy]);
  useEffect(() => {
    if (overlay) closeButton.current?.focus();
  }, [overlay]);
  const picked = files.find((f) => f.id === selected),
    current = work.data.proceedings.find(
      (p) => p.caseId === work.item.id && p.id === work.item.currentProceedingId,
    );
  const textPreview = !!picked && supportsExcerpt(picked.name) && !/\.pdf$/i.test(picked.name);
  const status = work.data.statuses.find((s) => s.id === work.item.statusId);
  const parties = work.data.caseParties.filter((p) => p.caseId === work.item.id);
  const roles = new Map(
    work.data.proceedingPartyRoles
      .filter((r) => current && r.proceedingId === current.id)
      .map((r) => [r.partyId, r.role]),
  );
  const details = [
    ['当前流程', current?.name],
    ['阶段', current?.stage],
    ['案号', current?.caseNumber],
    ['法院', current?.court],
    ['承办法官', current?.judge],
    ...(['client', 'opponent', 'other'] as const).map((side) => [
      { client: '委托方', opponent: '对方', other: '其他参与人' }[side],
      parties
        .filter((p) => p.side === side)
        .map((p) => (roles.get(p.id) ? p.name + '（' + roles.get(p.id) + '）' : p.name))
        .join('、'),
    ]),
  ].filter(([, value]) => !!value);
  useEffect(() => {
    let live = true;
    setExcerpt('');
    setError('');
    if (picked && textPreview)
      void readCaseMaterialExcerpt(work.item.id, picked.id)
        .then((r) => {
          if (live) setExcerpt(r.text + (r.truncated ? '\n…' : ''));
        })
        .catch((e) => {
          if (live) setError(errorMessage(e));
        });
    return () => {
      live = false;
    };
  }, [work.item.id, picked?.id, textPreview]);
  const chosen = (key: string) =>
    refs.some((p) => p.key === key) ||
    (key.startsWith('file:') && !!attachedIds?.includes(key.slice('file:'.length)));
  function citeButton(key: string, label: string, action: () => void, disabled = false) {
    const used = chosen(key);
    return (
      <button
        type="button"
        className="inspector-cite"
        aria-label={(used ? '已引用' : '引用') + label}
        title={used ? '已加入本轮提问' : '加入本轮提问'}
        disabled={used || busy || !!inFlight || disabled}
        onClick={action}
      >
        {used ? <Check size={14} /> : <Plus size={14} />}
      </button>
    );
  }
  async function citeFile(file: Material) {
    if (onMention) return onMention(file);
    const ticket = ++sequence.current;
    setInFlight(file.id);
    setError('');
    try {
      const part = await materialReference(work.item.id, file, provider);
      if (ticket === sequence.current) add(part);
    } catch (e) {
      if (ticket === sequence.current) setError(errorMessage(e));
    } finally {
      if (ticket === sequence.current) setInFlight('');
    }
  }
  const tags = materialTags(work.data, work.item.id);
  const filtered = files.filter((f) => matchesMaterial(f, tags, tag, query));
  return (
    <aside className={'ca-inspector' + (overlay ? ' is-overlay' : '')} aria-label="本案资料栏">
      {!overlay && <PaneResize pane="inspector" />}
      <header>
        <span>
          <FolderOpen size={17} /> 案卷
        </span>
        <button
          ref={closeButton}
          type="button"
          aria-label="收起案情栏"
          title="收起案情栏"
          onClick={close}
        >
          <X size={16} />
        </button>
      </header>
      <div className="inspector-tabs">
        <button type="button" aria-pressed={tab === 'case'} onClick={() => setTab('case')}>
          概览
        </button>
        <button type="button" aria-pressed={tab === 'files'} onClick={() => setTab('files')}>
          材料 <small>{files.length}</small>
        </button>
        {openSession && (
          <button
            type="button"
            aria-pressed={tab === 'sessions'}
            onClick={() => setTab('sessions')}
          >
            会话
          </button>
        )}
      </div>
      <div className="inspector-content">
        {tab === 'sessions' && openSession ? (
          <ChatHistory
            caseId={work.item.id}
            cases={[work.item]}
            currentId={sessionId}
            busy={busy}
            openSession={(s) => {
              if (s.id !== sessionId) openSession(s);
              if (overlay) close();
            }}
          />
        ) : tab === 'case' ? (
          <>
            <h3>{work.item.title}</h3>
            {openCase && (
              <button
                className="inspector-back"
                type="button"
                onClick={() => openCase(work.item.id)}
              >
                <FolderOpen size={15} /> 打开案件详情
              </button>
            )}
            {status && <span className="inspector-status">{status.name}</span>}
            {details.length > 0 && (
              <dl>
                {details.map(([k, v]) => (
                  <div key={k}>
                    <dt>{k}</dt>
                    <dd>{v}</dd>
                  </div>
                ))}
              </dl>
            )}
            {options.map((part) => (
              <section key={part.key}>
                <div className="inspector-row">
                  <h4>{part.label}</h4>
                  {citeButton(part.key, part.label, () => {
                    try {
                      add(part);
                    } catch (e) {
                      setError(errorMessage(e));
                    }
                  })}
                </div>
                <p>
                  {part.key === 'summary'
                    ? work.data.caseDetails.find((d) => d.caseId === work.item.id)?.notes?.trim() ||
                      '尚未填写案情摘要。'
                    : part.text}
                </p>
              </section>
            ))}
            <button className="inspector-files-link" type="button" onClick={() => setTab('files')}>
              <FileText size={15} /> 查看本案材料 <span>{files.length}</span>
            </button>
          </>
        ) : picked ? (
          <>
            <button className="inspector-back" type="button" onClick={() => setSelected('')}>
              <ChevronLeft size={14} /> 全部材料
            </button>
            <div className="inspector-row">
              <h3>{picked.name}</h3>
              {fileMenu(picked)}
              {citeButton(
                'file:' + picked.id,
                picked.name,
                () => void citeFile(picked),
                !onMention && !canCiteMaterial(picked.name, originals),
              )}
            </div>
            {openCase && (
              <button
                className="inspector-back"
                type="button"
                onClick={() => openCase(work.item.id, 'materials', picked.id)}
              >
                <FolderOpen size={15} /> 在案卷中打开
              </button>
            )}
            {isWordFile(picked.name) && (
              <button className="inspector-back" type="button" onClick={() => openWord(picked.id)}>
                打开 Word 文档
              </button>
            )}
            {textPreview ? (
              <p className="inspector-text">{excerpt || (!error ? '正在读取正文…' : '')}</p>
            ) : (
              <Suspense fallback={<p>正在打开材料…</p>}>
                <MaterialContent key={picked.id} item={picked} />
              </Suspense>
            )}
          </>
        ) : (
          <>
            <label className="workspace-search inspector-search">
              <Search size={14} />
              <input
                aria-label="搜索侧栏材料"
                placeholder="搜索材料"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </label>
            <MaterialTagFilter choices={tagChoices(files, tags)} value={tag} onChange={setTag} />
            {filtered.map((f) => (
              <div className="inspector-file" key={f.id}>
                <button
                  type="button"
                  title={f.name}
                  aria-label={'查看' + f.name}
                  onClick={() => {
                    if (directWordPreview && isWordFile(f.name)) openWord(f.id);
                    else setSelected(f.id);
                  }}
                >
                  <span className="inspector-file-icon" aria-hidden="true">
                    {materialIcon(f)}
                  </span>
                  <span className="inspector-file-info">
                    <span>{f.name}</span>
                    <small>{fileSize(f.size)}</small>
                  </span>
                </button>
                {citeButton(
                  'file:' + f.id,
                  f.name,
                  () => void citeFile(f),
                  !onMention && !canCiteMaterial(f.name, originals),
                )}
                {fileMenu(f)}
              </div>
            ))}
            {!filtered.length && <p>{files.length ? '没有匹配的材料。' : '本案还没有材料。'}</p>}
          </>
        )}
        {error && (
          <p role="alert" className="ca-error">
            {error}
          </p>
        )}
      </div>
      {action && (
        <MaterialActionDialog
          item={action.file}
          action={action.kind}
          save={work.save}
          onClose={() => setAction(null)}
          onSaved={(newName) => {
            onFileChanged(action.file.id, newName);
            if (action.kind === 'trash' && selected === action.file.id) setSelected('');
          }}
        />
      )}
    </aside>
  );
}
