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
  type StoredResource,
} from '../../services/modelChat';
import { generalChatId, type AssistantNavigation } from './caseAssistant';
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
  changed: (result: Saved) => void;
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
        <Shelf caseId={p.caseId} intent={current} choose={setCreate} />
      ) : (
        <Collection
          caseId={p.caseId}
          intent={current}
          changed={p.changed}
          request={p.request}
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
  changed: (result: Saved) => void;
  openLibrary: (v: Browse) => void;
}) {
  const general = caseId === generalChatId;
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
  async function save() {
    writing(true);
    setBusy('正在校验并保存…');
    setError('');
    try {
      const result = await modelChat.resources(caseId, {
        action: 'save',
        request,
        session: session.current,
        keys,
        personal,
      });
      if (result.kind === 'saved') {
        setSaved(result);
        changed(result);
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
        <span>「按模板创建文件」可检索这些底本。下次输入 / 选择技能，或直接描述要创建的文件。</span>
        <div className="ca-resource-row">
          <Button
            onClick={() => {
              setSaved(undefined);
              setKeys([]);
            }}
          >
            继续整理
          </Button>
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
            {!filter && !intent.inventory && (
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
          {!intent.inventory && usable.length > 0 && (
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
                {!intent.inventory && (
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
          {intent.inventory ? (
            <small>点文件名查看正文。以上为本机盘点结果，未保存文件。</small>
          ) : (
            <>
              <small>
                点击文件名预览。只保存勾选文件的完整副本，可能含旧案信息和批注。待转换资料仅留存。
              </small>
              <div className="ca-resource-row ca-resource-foot">
                {!general && (
                  <label className="ca-asset-check">
                    <input
                      type="checkbox"
                      disabled={!!busy}
                      checked={personal}
                      onChange={(e) => setPersonal(e.target.checked)}
                    />
                    允许其他案件使用
                  </label>
                )}
                <Button
                  variant="primary"
                  icon={BookOpen}
                  disabled={!!busy || !keys.length || keys.length > 200}
                  onClick={() => void save()}
                >
                  保存到{personal ? '个人' : '本案'}库 · {keys.length} 份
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
}: {
  caseId: string;
  intent: Browse;
  choose: (row: StoredResource) => void;
}) {
  const [rows, setRows] = useState<StoredResource[]>([]);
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
      if (r.kind === 'library') setRows(r.rows);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    void refresh();
  }, [caseId, intent.base]);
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
            ? '没有找到匹配的底本'
            : '找到 ' + items.length + ' 份 · 选择底本新建文件'}
      </small>
      <div className="ca-result-list">
        {items.slice(0, limit).map((r) => (
          <div key={r.key} className="ca-result-row">
            <div className="ca-result-name" title={r.origin}>
              <strong>{r.name}</strong>
              <small>
                {r.category} · {r.origin}
              </small>
            </div>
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
