import { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  BookOpen,
  Check,
  ChevronRight,
  Files,
  FilePlus2,
  FolderSearch,
  Search,
  Square,
} from 'lucide-react';
import Button from '../../components/Button';
import Select from '../../components/Select';
import Dialog from '../../components/Dialog';
import type { SaveAction } from '../../domain/types';
import { errorMessage } from '../../services/errors';
import {
  modelChat,
  type ResourceIntent,
  type ResourceResult,
  type SkillDraft,
  type ResourceCollection,
  type StoredResource,
} from '../../services/modelChat';
import { generalChatId, type AssistantNavigation } from './caseAssistant';
import { SkillFields, parseDependencies } from './SkillFields';
import LibraryReader from './LibraryReader';
import './resources.css';

export function ResourceAction({
  intent,
  receipt,
  disabled,
  open,
}: {
  intent: ResourceIntent;
  receipt?: string;
  disabled: boolean;
  open: (value: ResourceIntent) => void;
}) {
  let target = intent;
  let saved = '';
  if (receipt && intent.action === 'collect') {
    try {
      const info = JSON.parse(receipt);
      if (
        typeof info.id === 'string' &&
        typeof info.revision === 'string' &&
        Number.isSafeInteger(info.count)
      ) {
        target = { action: 'browse', base: { id: info.id, revision: info.revision } };
        saved = (info.personal ? '个人' : '本案') + '资料库 · 已收录 ' + info.count + ' 份';
      }
    } catch {
      /* An older receipt may not include the library handle. */
    }
  }
  const action = target;
  const browse = action.action === 'browse';
  const title = browse
    ? '打开资料库'
    : action.session
      ? action.inventory
        ? '查看盘点结果'
        : '核对并入库'
      : action.location
        ? '查找 ' + action.location
        : '选择查找位置';
  const detail = browse
    ? saved || (action.query ? '查找「' + action.query + '」' : '选择底本，创建案件材料')
    : action.session
      ? action.location || '本机文件'
      : '仅在本机查找，保留原件';
  const Icon = browse ? BookOpen : action.inventory ? Files : FolderSearch;
  return (
    <button
      type="button"
      className="ca-resource-action"
      aria-label={title}
      title={detail}
      disabled={disabled}
      onClick={() => open(target)}
    >
      <Icon size={18} />
      <span>
        <strong>{title}</strong>
        <small>{detail}</small>
      </span>
      <ChevronRight size={15} />
    </button>
  );
}

type Props = {
  request?: string;
  intent: ResourceIntent;
  caseId: string;
  caseTitle?: string;
  save?: SaveAction;
  cases?: AssistantNavigation['cases'];
  close: () => void;
  open: (caseId: string, id: string) => void;
  changed: (result: Saved, attached: boolean) => void;
  draft?: SkillDraft;
  refresh: () => void;
};
export default function ResourceLibrary(p: Props) {
  const [current, openLibrary] = useState(p.intent);
  const [create, setCreate] = useState<StoredResource>();
  const [writing, setWriting] = useState(false);
  const [file, setFile] = useState<{ id: string; caseId: string }>();
  const [name, setName] = useState('');
  const [dest, setDest] = useState(p.caseTitle ? p.caseId : '');
  const [error, setError] = useState('');
  const [request, setRequest] = useState(() => crypto.randomUUID());
  useEffect(() => {
    if (create) setName(create.name.replace(/(\.[^.]+)$/, '-副本$1'));
  }, [create]);
  const close = () => {
    if (!writing) p.close();
  };
  return (
    <Dialog
      title={
        create
          ? '从底本新建文件'
          : current.action === 'browse'
            ? '资料库'
            : current.inventory
              ? '文件盘点'
              : '整理本机资料'
      }
      className="ca-resources"
      showFooter={false}
      onClose={close}
    >
      {error && <p role="alert">{error}</p>}
      {create ? (
        <div className="ca-resource-stack">
          <div className="ca-resource-row">
            <Button
              icon={ArrowLeft}
              variant="ghost"
              disabled={writing}
              onClick={() => {
                setCreate(undefined);
                setError('');
                setFile(undefined);
                setRequest(crypto.randomUUID());
              }}
            >
              资料库
            </Button>
            <strong>{create.name}</strong>
          </div>
          {file ? (
            <>
              <strong role="status">已创建并存入案件材料</strong>
              <div className="ca-resource-row">
                <Button
                  onClick={() => {
                    setRequest(crypto.randomUUID());
                    setFile(undefined);
                  }}
                >
                  再建一份
                </Button>
                <Button
                  variant="primary"
                  onClick={() => {
                    close();
                    p.open(file.caseId, file.id);
                  }}
                >
                  查看新文件
                </Button>
              </div>
            </>
          ) : (
            <>
              {p.caseTitle ? (
                <strong>存入 · {p.caseTitle}</strong>
              ) : (
                <Select
                  aria-label="存入案件"
                  value={dest}
                  onValueChange={setDest}
                  disabled={writing}
                >
                  <option value="" disabled>
                    选择要存入的案件
                  </option>
                  {p.cases?.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.title}
                    </option>
                  ))}
                </Select>
              )}
              <label>
                新文件名
                <input
                  value={name}
                  disabled={writing}
                  onChange={(e) => setName(e.target.value)}
                  maxLength={180}
                />
              </label>
              <small>保留底本的格式和全部内容，包括批注和修订。同名文件会自动编号。</small>
              <div className="ca-resource-row">
                <Button variant="ghost" onClick={close} disabled={writing}>
                  取消
                </Button>
                <Button
                  variant="primary"
                  icon={FilePlus2}
                  disabled={!dest || !p.save || writing || !name.trim()}
                  onClick={async () => {
                    if (!p.save || current.action !== 'browse') return;
                    setWriting(true);
                    setError('');
                    try {
                      const id = await p.save('create_skill_material', {
                        caseId: dest,
                        name: name.trim(),
                        requestId: request,
                        selection: { base: current.base, key: create.key },
                      });
                      setFile({ caseId: dest, id });
                    } catch (e) {
                      setError(errorMessage(e));
                    } finally {
                      setWriting(false);
                    }
                  }}
                >
                  {writing ? '正在创建…' : '确认新建'}
                </Button>
              </div>
            </>
          )}
        </div>
      ) : current.action === 'browse' ? (
        <Shelf
          caseId={p.caseId}
          intent={current}
          choose={setCreate}
          updated={(base) => {
            openLibrary({ ...current, base });
            p.refresh();
          }}
        />
      ) : (
        <Collection
          caseId={p.caseId}
          intent={current}
          changed={p.changed}
          request={p.request}
          draft={p.draft}
          writing={setWriting}
          openLibrary={openLibrary}
        />
      )}
    </Dialog>
  );
}
type Listing = Extract<ResourceResult, { kind: 'list' }>;
type Saved = Extract<ResourceResult, { kind: 'saved' }>;
type Preview = Extract<ResourceResult, { kind: 'preview' }>;
type Browse = Extract<ResourceIntent, { action: 'browse' }>;
const filename = (s: string) => s.split(/[\\/]/).at(-1) || s;
function Filter({ query, change }: { query: string; change: (s: string) => void }) {
  return (
    <label className="ca-filter">
      <Search size={16} />
      <input
        type="search"
        aria-label="搜索资料"
        placeholder="搜索名称、类型或来源"
        value={query}
        onChange={(e) => change(e.target.value)}
      />
    </label>
  );
}
function Collection({
  draft: proposed,
  request,
  caseId,
  intent,
  writing,
  changed,
  openLibrary,
}: {
  caseId: string;
  request?: string;
  intent: Extract<ResourceIntent, { action: 'collect' }>;
  writing: (v: boolean) => void;
  changed: Props['changed'];
  draft?: SkillDraft;
  openLibrary: (v: Browse) => void;
}) {
  const general = caseId === generalChatId;
  const [catalog, setCatalog] = useState<ResourceCollection[]>([]);
  const [target, setTarget] = useState('');
  const [title, setTitle] = useState(
    proposed?.name || intent.location?.split(/[\\/]/).filter(Boolean).at(-1) || '本机资料',
  );
  const [draft, setDraft] = useState(proposed);
  const [dependencies, setDependencies] = useState(proposed?.dependencies.join(', ') || '');
  const [include, setInclude] = useState(!!proposed);
  const [confirmed, setConfirmed] = useState(false);
  const [collect, setCollect] = useState(!intent.inventory);
  const [attached, setAttached] = useState(false);
  const [location, setLocation] = useState(intent.location || '');
  const [personal, setPersonal] = useState(general);
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(60);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [preview, setPreview] = useState<Preview>();
  const [listing, setListing] = useState<Listing>();
  const [saved, setSaved] = useState<Saved>();
  const [keys, setKeys] = useState<string[]>([]);
  const [onlyRecommended, setOnly] = useState(false);
  const session = useRef(intent.session || '');
  const stop = () => {
    const previous = session.current;
    session.current = '';
    if (previous && previous !== intent.session)
      void modelChat.resources(caseId, { action: 'close', session: previous }).catch(() => {});
  };
  function show(result: Listing) {
    setListing(result);
    setOnly(!intent.inventory && result.rows.some((r) => r.recommended));
    setQuery('');
    setKeys([]);
    setLimit(60);
  }
  useEffect(() => {
    let live = true;
    void modelChat.resources(caseId, { action: 'collections' }).then(
      (r) => {
        if (live && r.kind === 'collections') setCatalog(r.rows);
      },
      (e) => {
        if (live) setError(errorMessage(e));
      },
    );
    if (intent.session) {
      setBusy('正在打开结果…');
      modelChat
        .resources(caseId, { action: 'list', session: intent.session })
        .then((r) => {
          if (live && r.kind === 'list') {
            session.current = intent.session!;
            show(r);
          }
        })
        .catch((e) => {
          if (live) setError(errorMessage(e));
        })
        .finally(() => {
          if (live) setBusy('');
        });
    }
    return () => {
      live = false;
      stop();
    };
  }, [caseId, intent.session]);
  async function scan() {
    stop();
    setListing(undefined);
    setError('');
    const id = crypto.randomUUID();
    session.current = id;
    setBusy('正在查找并核对内容…');
    try {
      const r = await modelChat.resources(caseId, {
        action: 'scan',
        session: id,
        location: location.trim() || undefined,
      });
      if (session.current === id && r.kind === 'list') show(r);
    } catch (e) {
      if (session.current === id) setError(errorMessage(e));
    } finally {
      if (session.current === id) setBusy('');
    }
  }
  async function inspect(key: string) {
    setError('');
    setBusy('正在打开…');
    const id = session.current;
    try {
      const r = await modelChat.resources(caseId, { action: 'preview', session: id, key });
      if (session.current === id && r.kind === 'preview') setPreview(r);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy('');
    }
  }
  const available = catalog.filter((row) => row.personal === personal);
  const selected = available.find((row) => row.base.id === target);
  const canSave =
    !busy &&
    keys.length > 0 &&
    keys.length <= 200 &&
    (target ? !!selected : !!title.trim()) &&
    (!include ||
      (draft?.name.trim() && draft.description.trim() && draft.instructions.trim() && confirmed));
  async function save() {
    if (!canSave) return;
    writing(true);
    setBusy('正在校验并保存…');
    setError('');
    try {
      const result = await modelChat.resources(caseId, {
        action: 'save',
        title: selected?.title || title.trim(),
        library: selected?.base,
        draft:
          include && draft
            ? { ...draft, dependencies: parseDependencies(dependencies) }
            : undefined,
        request: session.current === intent.session ? request : undefined,
        session: session.current,
        keys,
        personal,
      });
      if (result.kind === 'saved') {
        setSaved(result);
        const linked = !!request && session.current === intent.session;
        setAttached(linked);
        changed(result, linked);
        setCatalog((rows) => [
          {
            base: result.base,
            personal,
            title: selected?.title || title.trim(),
            count: result.count,
            skills: [],
          },
          ...rows.filter((r) => r.base.id !== result.base.id),
        ]);
      }
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      writing(false);
      setBusy('');
    }
  }
  if (saved)
    return (
      <div className="ca-resource-stack">
        <strong role="status">
          <Check size={16} /> 已新增 {saved.added} 份，{saved.personal ? '个人' : '本案'}资料库共{' '}
          {saved.count} 份
        </strong>
        <span>
          {saved.skill
            ? '已关联技能「' + draft?.name + '」。下次在对话框输入 / 可选用。'
            : '可在技能库中将这些资料关联到一个或多个技能。'}
        </span>
        <div className="ca-resource-row">
          {!attached && (
            <Button
              onClick={() => {
                setTarget(saved.base.id);
                setInclude(false);
                setConfirmed(false);
                setSaved(undefined);
                setKeys([]);
              }}
            >
              继续整理
            </Button>
          )}
          <Button
            variant="primary"
            icon={BookOpen}
            onClick={() => openLibrary({ action: 'browse', base: saved.base })}
          >
            打开资料库
          </Button>
        </div>
      </div>
    );
  if (preview)
    return (
      <div className="ca-resource-stack">
        <div className="ca-resource-row">
          <Button variant="ghost" icon={ArrowLeft} onClick={() => setPreview(undefined)}>
            返回列表
          </Button>
          <strong>{preview.name}</strong>
        </div>
        <pre>{preview.text || '暂无正文预览，文件将按原格式保留。'}</pre>
        <small>
          {preview.truncated && '这里仅显示部分内容。'}
          正文预览不包括全部页眉、批注及修订。请核对是否含旧案信息。
        </small>
      </div>
    );
  const filter = query.trim().toLowerCase();
  const items =
    listing?.rows.filter(
      (r) =>
        (!onlyRecommended || filter || r.recommended) &&
        (r.name + ' ' + r.category).toLowerCase().includes(filter),
    ) || [];
  const visible = items.slice(0, limit);
  const usable = visible.filter((r) => r.available);
  const all = usable.length > 0 && usable.every((r) => keys.includes(r.key));
  return (
    <div className="ca-resource-stack">
      {error && <p role="alert">{error}</p>}
      {busy && <small role="status">{busy}</small>}
      {!listing ? (
        <>
          <span>只在本机查找、核对和去重，不改动原件。</span>
          <div className="ca-resource-row">
            <input
              placeholder="输入本机路径，或选择文件夹"
              aria-label="查找位置"
              value={location}
              disabled={!!busy}
              onChange={(e) => setLocation(e.target.value)}
            />
            {busy ? (
              <Button
                icon={Square}
                onClick={() => {
                  stop();
                  setBusy('');
                }}
              >
                停止
              </Button>
            ) : (
              <Button variant="primary" icon={FolderSearch} onClick={() => void scan()}>
                {location.trim() ? '开始查找' : '选择文件夹'}
              </Button>
            )}
          </div>
        </>
      ) : (
        <>
          <div className="ca-resource-row">
            <div className="ca-resource-origin">
              <strong>{listing.rows.length} 份文件</strong>
              <small title={location}>{location || '本机文件'}</small>
            </div>
            <Button
              variant="ghost"
              disabled={!!busy}
              onClick={() => {
                stop();
                setListing(undefined);
                setError('');
              }}
            >
              重新查找
            </Button>
          </div>
          <small className="ca-library-stats">
            合并重复 {listing.duplicates} 份 · 跳过 {listing.skipped} 项
            {!intent.inventory &&
              ' · 建议核对 ' + listing.rows.filter((r) => r.recommended).length + ' 份'}
            {listing.incomplete ? ' · 未覆盖全部内容，请缩小范围重试' : ''}
          </small>
          <div className="ca-resource-row">
            <Filter
              query={query}
              change={(s) => {
                setQuery(s);
                setLimit(60);
              }}
            />
            {!filter && collect && (
              <Button
                variant="ghost"
                onClick={() => {
                  setOnly(!onlyRecommended);
                  setLimit(60);
                }}
              >
                {onlyRecommended ? '查看全部' : '只看建议'}
              </Button>
            )}
          </div>
          {collect && usable.length > 0 && (
            <div className="ca-resource-head">
              <button
                type="button"
                className="inline-link"
                disabled={!!busy}
                onClick={() =>
                  setKeys(
                    all
                      ? keys.filter((k) => !usable.some((r) => r.key === k))
                      : [...new Set([...keys, ...usable.map((r) => r.key)])],
                  )
                }
              >
                {all ? '取消全选' : '选择当前列表'}
              </button>
              <span>已选 {keys.length} 份</span>
            </div>
          )}
          <div className="ca-result-list">
            {visible.map((r) => (
              <div key={r.key} className="ca-result-row">
                {collect && (
                  <input
                    type="checkbox"
                    aria-label={'选择 ' + r.name}
                    disabled={!r.available || !!busy}
                    checked={keys.includes(r.key)}
                    onChange={(e) =>
                      setKeys(e.target.checked ? [...keys, r.key] : keys.filter((k) => k !== r.key))
                    }
                  />
                )}
                <button
                  className="ca-result-name"
                  type="button"
                  disabled={!r.available || !!busy}
                  title={r.name}
                  onClick={() => void inspect(r.key)}
                >
                  <strong>{filename(r.name)}</strong>
                  {filename(r.name) !== r.name && <small>{r.name}</small>}
                </button>
                <small className="ca-file-status">{r.category}</small>
              </div>
            ))}
            {!visible.length && <span>没有匹配的文件</span>}
            {visible.length < items.length && (
              <Button variant="ghost" onClick={() => setLimit(limit + 60)}>
                显示更多
              </Button>
            )}
          </div>
          {!collect ? (
            <div className="ca-resource-row">
              <small>点文件名查看正文。尚未保存任何资料。</small>
              <Button disabled={!!busy} onClick={() => setCollect(true)}>
                选择文件入库
              </Button>
            </div>
          ) : (
            <>
              <small>
                点击文件名预览。只保存勾选文件的完整副本，可能含旧案信息和批注。待转换资料仅留存。
              </small>
              <div className="ca-library-options">
                {available.length > 0 && (
                  <label>
                    存入资料库
                    <Select
                      aria-label="存入资料库"
                      value={target}
                      onValueChange={(value) => {
                        setTarget(value);
                        setConfirmed(false);
                      }}
                      disabled={!!busy}
                    >
                      <option value="">新建资料库</option>
                      {available.map((r) => (
                        <option value={r.base.id} key={r.base.id}>
                          {r.title} · {r.count} 份
                        </option>
                      ))}
                    </Select>
                  </label>
                )}
                {!target && (
                  <label>
                    资料库名称
                    <input
                      value={title}
                      maxLength={80}
                      disabled={!!busy}
                      onChange={(e) => setTitle(e.target.value)}
                    />
                  </label>
                )}
              </div>
              {!!selected?.skills.length && <small>已关联此库的技能也能检索新增资料。</small>}
              {draft && (
                <>
                  <label className="ca-asset-check">
                    <input
                      type="checkbox"
                      checked={include}
                      disabled={!!busy}
                      onChange={(e) => {
                        setInclude(e.target.checked);
                        setConfirmed(false);
                      }}
                    />
                    同时保存并关联技能
                  </label>
                  {include && (
                    <fieldset className="ca-resource-stack ca-method-review" disabled={!!busy}>
                      <SkillFields
                        draft={draft}
                        dependencies={dependencies}
                        change={(value, deps) => {
                          setDraft(value);
                          setDependencies(deps);
                          setConfirmed(false);
                        }}
                      />
                      <label className="ca-asset-check">
                        <input
                          type="checkbox"
                          checked={!!draft.manualOnly}
                          onChange={(e) => {
                            setDraft({ ...draft, manualOnly: e.target.checked });
                            setConfirmed(false);
                          }}
                        />
                        仅手动使用
                      </label>
                      <small>
                        保存后启用。
                        {draft.manualOnly ? '仅在你选择后加载。' : '助手可看到名称和用途。'}
                        查阅正文和写入文件需另行确认。
                      </small>
                      <label className="ca-asset-check">
                        <input
                          type="checkbox"
                          checked={confirmed}
                          onChange={(e) => setConfirmed(e.target.checked)}
                        />
                        {personal
                          ? '已检查并移除方法中的个案信息、路径和凭据'
                          : '已核对步骤，确认在本案保存此方法'}
                      </label>
                    </fieldset>
                  )}
                </>
              )}
              <div className="ca-resource-row ca-resource-foot">
                {!general && (
                  <label className="ca-asset-check">
                    <input
                      type="checkbox"
                      disabled={!!busy}
                      checked={personal}
                      onChange={(e) => {
                        setPersonal(e.target.checked);
                        setTarget('');
                        setConfirmed(false);
                      }}
                    />
                    允许其他案件使用
                  </label>
                )}
                <Button
                  variant="primary"
                  icon={BookOpen}
                  disabled={!canSave}
                  onClick={() => void save()}
                >
                  保存到{personal ? '个人' : '本案'}库 · {keys.length} 份{include ? '及技能' : ''}
                </Button>
              </div>
              {keys.length > 200 && <small>每次最多保存 200 份，请减少选择。</small>}
            </>
          )}
        </>
      )}
    </div>
  );
}

function Shelf({
  caseId,
  intent,
  choose,
  updated,
}: {
  caseId: string;
  intent: Browse;
  choose: (row: StoredResource) => void;
  updated: (base: Browse['base']) => void;
}) {
  const [rows, setRows] = useState<StoredResource[]>([]);
  const [reader, read] = useState<StoredResource>();
  const [query, setQuery] = useState(intent.query || '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(true);
  const [limit, setLimit] = useState(60);
  async function refresh(row?: StoredResource) {
    setBusy(true);
    setError('');
    try {
      const r = await modelChat.resources(
        caseId,
        row
          ? { action: 'activate', base: intent.base, key: row.key, enabled: !row.enabled }
          : { action: 'browse', base: intent.base },
      );
      if (r.kind === 'library') {
        setRows(r.rows);
        if (row && r.base && r.base.revision !== intent.base.revision) updated(r.base);
      }
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    void refresh();
  }, [caseId, intent.base]);
  if (reader)
    return (
      <LibraryReader
        row={reader}
        caseId={caseId}
        base={intent.base}
        close={() => read(undefined)}
      />
    );
  const items = rows.filter((r) =>
    (r.name + ' ' + r.category + ' ' + r.origin).toLowerCase().includes(query.toLowerCase().trim()),
  );
  return (
    <div className="ca-resource-stack">
      {error && <p role="alert">{error}</p>}
      <Filter
        query={query}
        change={(s) => {
          setQuery(s);
          setLimit(60);
        }}
      />
      <small>
        {busy
          ? '正在读取…'
          : !items.length
            ? '没有找到匹配的资料'
            : '找到 ' + items.length + ' 份 · 点名称查正文，启用或停用对关联技能同时生效'}
      </small>
      <div className="ca-result-list">
        {items.slice(0, limit).map((r) => (
          <div key={r.key} className="ca-result-row">
            <button
              type="button"
              className="ca-result-name"
              title={r.origin}
              disabled={busy || !r.enabled}
              onClick={() => read(r)}
              aria-label={'查阅留存副本 ' + r.name}
            >
              <strong>{r.name}</strong>
              <small>
                {r.category} · {r.origin}
              </small>
            </button>
            <Button disabled={busy} variant="ghost" onClick={() => void refresh(r)}>
              {r.enabled ? '停用' : '启用'}
            </Button>
            {r.enabled && r.creatable && (
              <Button icon={FilePlus2} disabled={busy} onClick={() => choose(r)}>
                新建
              </Button>
            )}
          </div>
        ))}
        {items.length > limit && <Button onClick={() => setLimit(limit + 60)}>显示更多</Button>}
        {!items.length && !!query && <Button onClick={() => setQuery('')}>查看全部</Button>}
      </div>
    </div>
  );
}
