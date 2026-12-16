import { useEffect, useState } from 'react';
import {
  ArrowLeft,
  ArrowUpRight,
  BookOpen,
  ChevronRight,
  History,
  Plus,
  Search,
  Sparkles,
} from 'lucide-react';
import Dialog from '../../components/Dialog';
import Button from '../../components/Button';
import { errorMessage } from '../../services/errors';
import {
  modelChat,
  type SkillDraft,
  type SkillEntry,
  type SkillRequest,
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
  draft: SkillDraft;
  enabled: boolean;
  personal: boolean;
  dependencies: string;
};

export default function SkillLibrary({
  caseId,
  initial,
  close,
  changed,
  useSkill,
  ask,
}: {
  caseId: string;
  initial?: SkillDraft;
  close: () => void;
  changed: (entries: SkillEntry[]) => void;
  useSkill: (entry: SkillEntry) => void;
  ask: () => void;
}) {
  const independent = caseId === generalChatId;
  function form(draft = blank, original?: SkillEntry): Edit {
    return {
      draft,
      original,
      personal: original?.personal ?? independent,
      enabled: original?.enabled ?? true,
      dependencies: draft.dependencies.join(', '),
    };
  }
  const [edit, setEdit] = useState<Edit | undefined>(() => (initial ? form(initial) : undefined));
  const [entries, setEntries] = useState<SkillEntry[]>();
  const [query, setQuery] = useState('');
  const [versions, setVersions] = useState<SkillEntry[]>();
  const [confirmed, setConfirmed] = useState(false);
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
    setVersions(undefined);
    setError('');
    setEdit(next);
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
  function save() {
    if (!edit) return;
    const draft = {
      ...edit.draft,
      name: edit.draft.name.trim(),
      description: edit.draft.description.trim(),
      dependencies: [...new Set(edit.dependencies.split(/[,，\s]+/).filter(Boolean))],
    };
    void apply({
      action: 'save',
      base: edit.original && base(edit.original),
      personal: edit.personal,
      enabled: edit.enabled,
      draft,
    });
  }
  const title = deleting
    ? '删除技能'
    : versions
      ? '版本记录'
      : edit
        ? edit.original
          ? '编辑技能'
          : initial
            ? '审阅技能草案'
            : '新建技能'
        : '技能库';
  const visible = entries?.filter((row) =>
    (row.draft.name + ' ' + row.draft.description)
      .toLowerCase()
      .includes(query.trim().toLowerCase()),
  );
  function back() {
    if (busy) return;
    if (deleting) setDeleting(false);
    else if (versions) setVersions(undefined);
    else if (edit) show();
    else close();
  }
  function field(
    key: Exclude<keyof SkillDraft, 'dependencies'>,
    label: string,
    placeholder: string,
    max: number,
    rows?: number,
  ) {
    if (!edit) return null;
    const props = {
      value: edit.draft[key],
      placeholder,
      maxLength: max,
      required: ['name', 'instructions', 'description'].includes(key),
      onChange: (event: React.ChangeEvent<HTMLTextAreaElement | HTMLInputElement>) => {
        setConfirmed(false);
        setEdit({ ...edit, draft: { ...edit.draft, [key]: event.target.value } });
      },
    };
    return (
      <label>
        {label}
        {rows ? <textarea {...props} rows={rows} /> : <input {...props} />}
      </label>
    );
  }
  return (
    <Dialog
      title={title}
      showFooter={false}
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
        {deleting && edit?.original ? (
          <>
            <p>要删除「{edit.draft.name}」及其所有版本吗？已完成的对话和办理记录会保留。</p>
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
                onClick={() => show(form(v.draft, edit.original))}
              >
                <span>
                  <strong>
                    {v.draft.name} · 第 {v.version} 版
                  </strong>
                  <small>{v.draft.description}</small>
                  <small>{v.digest.slice(0, 12)}</small>
                </span>
                <ChevronRight size={16} />
              </button>
            ))}
          </>
        ) : edit ? (
          <>
            <div className="skill-tools">
              <Button variant="ghost" icon={ArrowLeft} onClick={back} disabled={busy}>
                技能库
              </Button>
              {edit.original && (
                <>
                  <Button variant="ghost" disabled={busy} onClick={() => show(form(edit.draft))}>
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
            {field('name', '名称', '例如，核对两份材料', 48)}
            {field('description', '适用场景', '什么情况下应当使用这个技能？', 160)}
            {field('inputs', '所需信息', '每次使用时重新询问的参数', 512)}
            {field(
              'instructions',
              '操作步骤',
              '写明核对顺序、缺少信息时如何处理以及注意事项',
              4000,
              6,
            )}
            {field('outcome', '交付标准', '例如，逐项列出差异、出处和未核实事项', 512)}
            <label>
              依赖工具（选填）
              <input
                placeholder="例如 case.materials, case.read"
                value={edit.dependencies}
                onChange={(e) => {
                  setConfirmed(false);
                  setEdit({ ...edit, dependencies: e.target.value });
                }}
              />
            </label>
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
                  onChange={(e) => setEdit({ ...edit, enabled: e.target.checked })}
                />
                启用技能
              </label>
              <small>
                保存在此设备的{edit.personal ? '个人技能库' : '当前案件'}
                。启用后，会向所选模型提供名称和用途。读取步骤需要你选用或批准。技能不授予工具权限。
              </small>
              {edit.personal && (
                <label>
                  <input
                    type="checkbox"
                    checked={confirmed}
                    onChange={(e) => setConfirmed(e.target.checked)}
                  />
                  已检查并移除个案信息、路径和凭据
                </label>
              )}
            </div>
            <div className="skill-tools">
              {edit.original && (
                <Button variant="ghost" disabled={busy} onClick={() => setDeleting(true)}>
                  删除技能
                </Button>
              )}
              <Button variant="ghost" disabled={busy} onClick={back}>
                取消
              </Button>
              <Button
                variant="primary"
                disabled={
                  busy ||
                  !edit.draft.name.trim() ||
                  !edit.draft.description.trim() ||
                  !edit.draft.instructions.trim() ||
                  (edit.personal && !confirmed)
                }
                onClick={save}
              >
                {edit.original ? '保存新版本' : '保存技能'}
              </Button>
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
              <Button icon={Plus} onClick={() => show(form())}>
                新建
              </Button>
              <Button icon={Sparkles} variant="primary" onClick={ask}>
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
                  <Button
                    icon={ArrowUpRight}
                    disabled={busy || !item.enabled}
                    onClick={() => useSkill(item)}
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
