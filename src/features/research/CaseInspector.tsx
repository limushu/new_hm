import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { Check, ChevronLeft, FileText, FolderOpen, Plus, Search, X } from 'lucide-react';
import type { Material } from '../../domain/types';
import { readCaseMaterialExcerpt, supportsExcerpt } from '../../services/caseMaterialExcerpt';
import { errorMessage } from '../../services/errors';
import { fileSize, materialIcon } from '../materials/materialPresentation';
const MaterialContent = lazy(() => import('../materials/MaterialContent'));
import type { AssistantNavigation, CaseWork, ContextPart } from './caseAssistant';
import { canCiteMaterial, materialReference } from './materialReference';
import ChatHistory from './ChatHistory';

type Props = {
  work: CaseWork;
  refs: ContextPart[];
  options: ContextPart[];
  files: Material[];
  originals: readonly string[];
  busy: boolean;
  overlay: boolean;
  add: (part: ContextPart) => void;
  close: () => void;
  openWord: (id: string) => void;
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
  busy,
  add,
  close,
  overlay,
  openCase,
  openWord,
  openSession,
  sessionId,
  startWithFiles,
}: Props) {
  const [tab, setTab] = useState<'case' | 'files' | 'sessions'>(
      startWithFiles && files.length ? 'files' : 'case',
    ),
    [query, setQuery] = useState(''),
    [selected, setSelected] = useState('');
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
  const chosen = (key: string) => refs.some((p) => p.key === key);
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
    const ticket = ++sequence.current;
    setInFlight(file.id);
    setError('');
    try {
      const part = await materialReference(work.item.id, file, originals);
      if (ticket === sequence.current) add(part);
    } catch (e) {
      if (ticket === sequence.current) setError(errorMessage(e));
    } finally {
      if (ticket === sequence.current) setInFlight('');
    }
  }
  const filtered = files.filter((f) =>
    f.name.toLocaleLowerCase().includes(query.toLocaleLowerCase()),
  );
  return (
    <aside className={'ca-inspector' + (overlay ? ' is-overlay' : '')} aria-label="本案资料栏">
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
            {current && (
              <dl>
                {[
                  ['当前流程', current.name],
                  ['阶段', current.stage],
                  ['案号', current.caseNumber],
                  ['法院', current.court],
                ]
                  .filter(([, v]) => !!v)
                  .map(([k, v]) => (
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
              {citeButton(
                'file:' + picked.id,
                picked.name,
                () => void citeFile(picked),
                !canCiteMaterial(picked.name, originals),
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
            {/\.docx$/i.test(picked.name) && (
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
            <label className="inspector-search">
              <Search size={14} />
              <input
                aria-label="搜索侧栏材料"
                placeholder="搜索材料"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </label>
            {filtered.map((f) => (
              <div className="inspector-file" key={f.id}>
                <button
                  type="button"
                  title={f.name}
                  aria-label={'查看' + f.name}
                  onClick={() => setSelected(f.id)}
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
                  !canCiteMaterial(f.name, originals),
                )}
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
    </aside>
  );
}
