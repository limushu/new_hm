import { useEffect, useState } from 'react';
import {
  ArrowLeft,
  ArrowUpRight,
  BookOpen,
  ChevronRight,
  History,
  FileInput,
  FileOutput,
  Plus,
  Search,
  Sparkles,
  Plug,
  Blocks,
} from 'lucide-react';
import Dialog from '../../components/Dialog';
import Button from '../../components/Button';
import { errorMessage } from '../../services/errors';
import {
  modelChat,
  type ResourceIntent,
  type SkillDraft,
  type SkillChoice,
  type SkillEntry,
  type SkillRequest,
  type SkillPreview,
  type SkillSource,
} from '../../services/modelChat';
import { generalChatId } from './caseAssistant';
import './skill-library.css';

const blank: SkillDraft = {
  name: '',
  description: '',
  inputs: '',
  instructions: '',
  outcome: '',
  dependencies: [],
};
function base({ id, revision }: SkillEntry) {
  return { id, revision };
}
type Edit = {
  original?: SkillEntry;
  preview?: SkillPreview;
  source?: SkillSource;
  draft: SkillDraft;
  enabled: boolean;
  personal: boolean;
  dependencies: string;
};

import { SkillFields, parseDependencies } from './SkillFields';
import Extensions from './Extensions';
import LibraryManager from './LibraryManager';
import SkillBundle from './SkillBundle';
import type { BundlePreview, SkillBase } from '../../services/modelChat';

export default function SkillLibrary({
  caseId,
  initial,
  close,
  changed,
  useSkill,
  panels,
  resource,
  ask,
}: {
  caseId: string;
  initial?: SkillDraft;
  close: () => void;
  changed: (entries: SkillEntry[]) => void;
  useSkill: (entry: SkillChoice) => void;
  ask: () => void;
  panels?: () => void;
  resource?: (intent: ResourceIntent) => void;
}) {
  const independent = caseId === generalChatId;
  function form(draft = blank, original?: SkillEntry): Edit {
    return {
      draft,
      original,
      source: original?.source,
      personal: original?.personal ?? independent,
      enabled: original?.enabled ?? true,
      dependencies: draft.dependencies.join(', '),
    };
  }
  const [edit, setEdit] = useState<Edit | undefined>(() => (initial ? form(initial) : undefined));
  const [extensions, setExtensions] = useState(false);
  const [manager, setManager] = useState<SkillEntry | true>();
  const [entries, setEntries] = useState<SkillEntry[]>();
  const [query, setQuery] = useState('');
  const [versions, setVersions] = useState<SkillEntry[]>();
  const [confirmed, setConfirmed] = useState(false);
  const [bundle, setBundle] = useState<BundlePreview>();
  const [exporting, setExporting] = useState(false);
  const [notice, setNotice] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [revision, refresh] = useState(0);
  useEffect(() => {
    let live = true;
    void modelChat.skills(caseId, { action: 'list' }).then(
      (rows) => {
        if (live) setEntries(rows);
      },
      (e) => {
        if (live) setError(errorMessage(e));
      },
    );
    return () => {
      live = false;
    };
  }, [caseId, revision]);

  function show(next?: Edit) {
    setConfirmed(false);
    setDeleting(false);
    setExporting(false);
    setNotice('');
    setVersions(undefined);
    setError('');
    setEdit(next);
  }
  async function previewBundle(base?: SkillBase) {
    if (busy) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const reply = await modelChat.bundle(
        caseId,
        base ? { kind: 'prepare', base } : { kind: 'select' },
      );
      if (reply.kind === 'preview') setBundle(reply);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  async function apply(action: SkillRequest) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const items = await modelChat.skills(caseId, action);
      if (action.action === 'versions') {
        setVersions(items);
        return;
      }
      changed(items);
      setEntries(items);
      if (action.action !== 'activate') {
        setQuery('');
        show();
      }
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  async function pickFile() {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const preview = await modelChat.pickSkillFile(caseId);
      if (preview)
        show({ ...form(preview.draft), preview, source: preview.source, enabled: false });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  async function exportFile(original: SkillEntry) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const saved = await modelChat.exportSkillFile(caseId, base(original));
      if (saved) {
        setExporting(false);
        setNotice('已导出第 ' + original.version + ' 版技能说明');
      }
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  const editing = !!edit && !exporting && !deleting && !versions;
  const review = !!(edit?.personal || edit?.preview);
  const blocked =
    busy ||
    !editing ||
    !edit?.draft.name.trim() ||
    !edit.draft.description.trim() ||
    !edit.draft.instructions.trim() ||
    (review && !confirmed);
  async function save(): Promise<false> {
    if (!edit || blocked) return false;
    const draft = {
      ...edit.draft,
      name: edit.draft.name.trim(),
      description: edit.draft.description.trim(),
      dependencies: parseDependencies(edit.dependencies),
    };
    await apply({
      action: 'save',
      base: edit.original && base(edit.original),
      personal: edit.personal,
      enabled: edit.enabled,
      source: edit.source,
      draft,
    });
    return false;
  }
  const sameName =
    edit?.preview &&
    !edit.original &&
    entries?.filter((item) => item.draft.name === edit.draft.name.trim());
  const dependencies = new Set(edit?.dependencies.split(/[,，\s]+/).filter(Boolean));
  const previous = edit?.original?.draft.dependencies ?? [];
  const added = Array.from(dependencies).filter((id) => !previous.includes(id));
  const removed = previous.filter((id) => !dependencies.has(id));
  const title = exporting
    ? '导出技能说明'
    : deleting
      ? '删除技能'
      : versions
        ? '版本记录'
        : edit?.preview
          ? '审阅导入的技能'
          : edit
            ? edit.original
              ? '编辑技能'
              : initial
                ? '审阅技能草案'
                : '新建技能'
            : '技能库';
  const visible = entries?.filter((row) =>
    (row.draft.name + ' ' + row.draft.description + ' ' + (row.resources ? '资料库 底本' : ''))
      .toLowerCase()
      .includes(query.trim().toLowerCase()),
  );
  function back() {
    if (busy) return;
    if (exporting) setExporting(false);
    else if (deleting) setDeleting(false);
    else if (versions) setVersions(undefined);
    else if (edit) show();
    else close();
  }
  if (extensions) return <Extensions caseId={caseId} close={() => setExtensions(false)} />;
  if (bundle)
    return (
      <SkillBundle
        caseId={caseId}
        bundle={bundle}
        independent={independent}
        close={(message) => {
          setBundle(undefined);
          if (message) {
            setNotice(message);
            if (!bundle.export)
              void modelChat.skills(caseId, { action: 'list' }).then(
                (rows) => {
                  setEntries(rows);
                  changed(rows);
                },
                (e) => setError(errorMessage(e)),
              );
          }
        }}
      />
    );
  if (manager && resource)
    return (
      <LibraryManager
        caseId={caseId}
        skill={manager === true ? undefined : manager}
        resource={resource}
        close={(items) => {
          setManager(undefined);
          if (items) {
            setEntries(items);
            changed(items);
          }
        }}
      />
    );
  return (
    <Dialog
      title={title}
      key={title}
      showFooter={editing}
      onSubmit={editing ? save : undefined}
      submitLabel={edit?.original ? '保存新版本' : '保存技能'}
      submitDisabled={blocked}
      className="ca-skill-dialog"
      onClose={() => {
        if (!busy) close();
      }}
      cancelAction={back}
    >
      <div className="skill-library" aria-busy={busy}>
        {error && (
          <div role="alert">
            {error}
            <Button
              variant="ghost"
              disabled={busy}
              onClick={() => {
                show();
                refresh((n) => n + 1);
              }}
            >
              刷新列表
            </Button>
          </div>
        )}
        {notice && <small role="status">{notice}</small>}
        {exporting && edit?.original ? (
          <>
            <p>
              导出已保存的「{edit.original.draft.name}」第 {edit.original.version}{' '}
              版。未保存的改动不会导出。
            </p>
            <small>
              文件包含名称、适用场景、操作步骤、参数、交付标准和依赖。请检查其中的个案信息与许可。不会附带对话记录、授权或案卷文件。
            </small>
            <div className="skill-tools">
              <Button variant="ghost" onClick={back} disabled={busy}>
                取消
              </Button>
              <Button
                variant="primary"
                icon={FileOutput}
                disabled={busy}
                onClick={() => void exportFile(edit.original!)}
              >
                另存为 SKILL.md
              </Button>
            </div>
          </>
        ) : deleting && edit?.original ? (
          <>
            <p>
              要删除「{edit.draft.name}
              」及其所有版本吗？关联的资料库、已完成的对话和办理记录会保留。
            </p>
            <div className="skill-tools">
              <Button variant="ghost" onClick={back} disabled={busy}>
                取消
              </Button>
              <Button
                variant="danger"
                disabled={busy}
                onClick={() => void apply({ action: 'delete', base: base(edit.original!) })}
              >
                确认删除
              </Button>
            </div>
          </>
        ) : versions && edit ? (
          <>
            <Button variant="ghost" icon={ArrowLeft} onClick={back}>
              返回编辑
            </Button>
            <small>选中旧版后可先修改，再保存成新版本。</small>
            {versions.map((v) => (
              <button
                type="button"
                className="skill-row"
                key={v.version}
                onClick={() =>
                  show({
                    ...form(
                      {
                        ...v.draft,
                        manualOnly: v.draft.manualOnly || edit.original?.draft.manualOnly,
                      },
                      edit.original,
                    ),
                    source: v.source,
                  })
                }
              >
                <span>
                  <strong>
                    {v.draft.name} · 第 {v.version} 版
                  </strong>
                  <small>
                    {v.draft.description}
                    {v.draft.manualOnly && ' · 仅手动使用'}
                  </small>
                  <small>
                    {v.digest.slice(0, 12)}
                    {v.source && ' · 导入源 ' + v.source.digest.slice(0, 12)}
                  </small>
                </span>
                <ChevronRight size={16} />
              </button>
            ))}
          </>
        ) : edit ? (
          <>
            <div className="skill-tools skill-nav">
              <Button variant="ghost" icon={ArrowLeft} onClick={back} disabled={busy}>
                技能库
              </Button>
              {edit.original?.resources && <small>资料库 · {edit.original.resources} 份文件</small>}
              {edit.original && !edit.preview && (
                <>
                  <Button
                    variant="ghost"
                    icon={FileOutput}
                    disabled={busy}
                    title={edit.original.resources ? '核对当前版本和关联资料后导出 ZIP' : undefined}
                    onClick={() => {
                      if (edit.original?.resources) {
                        void previewBundle(base(edit.original));
                        return;
                      }
                      setExporting(true);
                      setNotice('');
                    }}
                  >
                    {edit.original?.resources ? '导出技能包' : '导出'}
                  </Button>
                  <Button
                    variant="ghost"
                    disabled={busy}
                    onClick={() =>
                      show({
                        ...form(edit.draft),
                        dependencies: edit.dependencies,
                        source: edit.source,
                      })
                    }
                  >
                    另存为
                  </Button>
                  <Button
                    icon={History}
                    variant="ghost"
                    disabled={busy}
                    onClick={() => void apply({ action: 'versions', base: base(edit.original!) })}
                  >
                    第 {edit.original.version} 版
                  </Button>
                </>
              )}
            </div>
            {edit.source && (
              <div className="skill-origin">
                <strong>SKILL.md{edit.preview ? ' · ' + edit.preview.originalName : ''}</strong>
                <small title={edit.source.digest}>
                  源文件 SHA-256 · {edit.source.digest.slice(0, 16)}…
                </small>
                {edit.source.license && <small>许可声明　{edit.source.license}</small>}
                {edit.source.compatibility && <small>环境要求　{edit.source.compatibility}</small>}
                {edit.preview && (
                  <p>仅导入文字说明。未验证作者，不会安装脚本、读取配套文件或授予工具权限。</p>
                )}
                {edit.preview?.declaredTools && (
                  <small>已忽略文件中的预授权声明　{edit.preview.declaredTools}</small>
                )}
              </div>
            )}
            {sameName && sameName.length > 0 && (
              <div className="skill-origin">
                <p>已有同名技能。直接保存会另建一项，也可以选一个版本更新。</p>
                {sameName.map((item) => (
                  <Button
                    key={item.id}
                    disabled={busy}
                    variant="ghost"
                    onClick={() =>
                      show({
                        ...edit,
                        draft: {
                          ...edit.draft,
                          manualOnly: edit.draft.manualOnly || item.draft.manualOnly,
                        },
                        personal: item.personal,
                        original: item,
                      })
                    }
                  >
                    更新{item.personal ? '个人' : '本案'} · 第 {item.version} 版 ·{' '}
                    {item.digest.slice(0, 8)}
                  </Button>
                ))}
              </div>
            )}
            {edit.preview && edit.original && (
              <div className="skill-origin">
                <strong>
                  将更新「{edit.original.draft.name}」第 {edit.original.version} 版
                </strong>
                <details>
                  <summary>对照原步骤</summary>
                  <p>{edit.original.draft.instructions}</p>
                </details>
                <Button
                  disabled={busy}
                  variant="ghost"
                  onClick={() => show({ ...edit, original: undefined, personal: independent })}
                >
                  改为新建
                </Button>
              </div>
            )}
            <SkillFields
              draft={edit.draft}
              dependencies={edit.dependencies}
              change={(draft, dependencies) => {
                setConfirmed(false);
                setEdit({ ...edit, draft, dependencies });
              }}
            />
            {edit.original && (added.length > 0 || removed.length > 0) && (
              <div className="skill-origin">
                {added.length > 0 && <p>新增依赖　{added.join('、')}</p>}
                {removed.length > 0 && <p>移除依赖　{removed.join('、')}</p>}
                <small>保存新版本不会改变授权。</small>
              </div>
            )}
            <div className="skill-flags">
              {!independent && (
                <label>
                  <input
                    type="checkbox"
                    disabled={!!edit.original}
                    checked={edit.personal}
                    onChange={(e) => {
                      setConfirmed(false);
                      setEdit({ ...edit, personal: e.target.checked });
                    }}
                  />
                  在其他案件和独立会话中也可使用
                </label>
              )}
              <label>
                <input
                  type="checkbox"
                  checked={edit.enabled}
                  onChange={(e) => {
                    setConfirmed(false);
                    setEdit({ ...edit, enabled: e.target.checked });
                  }}
                />
                启用技能
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={!!edit.draft.manualOnly}
                  onChange={(e) => {
                    setConfirmed(false);
                    setEdit({ ...edit, draft: { ...edit.draft, manualOnly: e.target.checked } });
                  }}
                />
                仅手动使用
              </label>
              <small>
                {edit.draft.manualOnly
                  ? '不加入模型的技能目录。启用后，在输入框键入 / 或从技能库选用。'
                  : '启用后，模型可看到技能名称和用途。你选用或批准后，模型才能读取步骤。'}
                工具权限另行申请。
              </small>
              {review && (
                <label>
                  <input
                    type="checkbox"
                    checked={confirmed}
                    onChange={(e) => setConfirmed(e.target.checked)}
                  />
                  {edit.preview && '已核对来源和步骤。'}
                  {edit.personal ? '已检查并移除个案信息、路径和凭据' : '确认在本案保存此方法'}
                </label>
              )}
            </div>
            <div className="skill-tools">
              {edit.original && !edit.preview && (
                <Button variant="ghost" disabled={busy} onClick={() => setDeleting(true)}>
                  删除技能
                </Button>
              )}
              {review && !confirmed && <small>请先勾选上方的核对项。</small>}
            </div>
          </>
        ) : (
          <>
            <div className="skill-tools">
              <div className="skill-search">
                <Search size={16} />
                <input
                  aria-label="搜索技能"
                  placeholder="搜索名称或用途"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
              </div>
              {resource && (
                <Button icon={BookOpen} disabled={busy} onClick={() => setManager(true)}>
                  资料库
                </Button>
              )}
              <Button icon={FileInput} disabled={busy} onClick={() => void pickFile()}>
                导入
              </Button>
              {resource && (
                <Button icon={FileInput} disabled={busy} onClick={() => void previewBundle()}>
                  技能包
                </Button>
              )}
              <Button icon={Plug} disabled={busy} onClick={() => setExtensions(true)}>
                扩展
              </Button>
              {panels && (
                <Button icon={Blocks} disabled={busy} onClick={panels}>
                  本机组件
                </Button>
              )}
              <Button disabled={busy} icon={Plus} onClick={() => show(form())}>
                新建
              </Button>
              <Button disabled={busy} icon={Sparkles} variant="primary" onClick={ask}>
                让助手起草
              </Button>
            </div>
            <small>
              选择技能会把它加入当前草稿。也可以在对话中直接描述任务，由助手匹配已启用的技能。
            </small>
            {!entries && !error && <p role="status">正在加载…</p>}
            {visible?.length === 0 && (
              <div className="skill-empty">
                <BookOpen size={24} />
                <strong>{query ? '没有匹配的技能' : '还没有保存技能'}</strong>
                <p>
                  {query
                    ? '换个关键词试试。'
                    : '完成一次核对后，可以对助手说“把刚才的核对方法保存为技能”。'}
                </p>
              </div>
            )}
            {visible?.map((item) => (
              <div className="skill-item" key={item.id}>
                <button
                  type="button"
                  className="skill-row"
                  aria-label={'编辑技能 ' + item.draft.name}
                  onClick={() => show(form(item.draft, item))}
                  disabled={busy}
                >
                  <span>
                    <strong>{item.draft.name}</strong>
                    <small>{item.draft.description}</small>
                    <small>
                      {item.personal ? '个人' : '本案'} · 第 {item.version} 版
                      {item.resources ? ' · 资料 ' + item.resources + ' 份' : ''}
                      {item.draft.manualOnly && ' · 仅手动使用'}
                      {item.enabled ? '' : ' · 已停用'}
                    </small>
                  </span>
                  <ChevronRight size={16} />
                </button>
                <div className="skill-tools">
                  <Button
                    disabled={busy}
                    variant="ghost"
                    onClick={() =>
                      void apply({ action: 'activate', base: base(item), enabled: !item.enabled })
                    }
                  >
                    {item.enabled ? '停用' : '启用'}
                  </Button>
                  {resource && (
                    <Button variant="ghost" disabled={busy} onClick={() => setManager(item)}>
                      关联资料库
                    </Button>
                  )}
                  <Button
                    icon={ArrowUpRight}
                    disabled={busy || !item.enabled}
                    onClick={() =>
                      useSkill({
                        resources: item.resources,
                        ...base(item),
                        name: item.draft.name,
                        description: item.draft.description,
                        personal: item.personal,
                        version: item.version,
                        manualOnly: item.draft.manualOnly,
                      })
                    }
                  >
                    使用
                  </Button>
                </div>
              </div>
            ))}
          </>
        )}
      </div>
    </Dialog>
  );
}
