import { useEffect, useState } from 'react';
import { ArrowLeft, FolderPlus, Search } from 'lucide-react';
import Button from '../../components/Button';
import Dialog from '../../components/Dialog';
import { errorMessage } from '../../services/errors';
import {
  modelChat,
  type ResourceCollection,
  type ResourceIntent,
  type SkillEntry,
} from '../../services/modelChat';

type Props = {
  caseId: string;
  skill?: SkillEntry;
  resource: (intent: ResourceIntent) => void;
  close: (items?: SkillEntry[]) => void;
};

export default function LibraryManager({ caseId, skill, resource, close }: Props) {
  const [rows, setRows] = useState<ResourceCollection[]>();
  const [checked, setChecked] = useState<string[]>([]);
  const [remove, setRemove] = useState<ResourceCollection>();
  const [changed, setChanged] = useState<SkillEntry[]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  useEffect(() => {
    let live = true;
    void modelChat.resources(caseId, { action: 'collections' }).then(
      (result) => {
        if (!live || result.kind !== 'collections') return;
        const visible = result.rows.filter((row) => !skill?.personal || row.personal);
        setRows(visible);
        if (skill)
          setChecked(
            visible.filter((row) => row.skills.includes(skill.id)).map((row) => row.base.id),
          );
      },
      (e) => {
        if (live) setError(errorMessage(e));
      },
    );
    return () => {
      live = false;
    };
  }, [caseId, skill]);
  const back = () => {
    if (!busy) {
      if (remove) setRemove(undefined);
      else close(changed);
    }
  };
  async function apply() {
    if (!rows || busy || (!skill && !remove)) return;
    setBusy(true);
    setError('');
    try {
      if (remove) {
        await modelChat.resources(caseId, { action: 'remove', base: remove.base });
        setRows(rows.filter((row) => row.base.id !== remove.base.id));
        setRemove(undefined);
      } else if (skill) {
        const { id, revision } = skill;
        await modelChat.resources(caseId, {
          action: 'bind',
          skill: { id, revision },
          libraries: rows.filter((row) => checked.includes(row.base.id)).map((row) => row.base),
        });
      }
      const items = await modelChat.skills(caseId, { action: 'list' });
      if (skill) close(items);
      else setChanged(items);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  const filtered = rows?.filter((row) =>
    row.title.toLowerCase().includes(query.trim().toLowerCase()),
  );
  return (
    <Dialog
      title={remove ? '删除资料库' : skill ? '关联资料库' : '资料库'}
      className="ca-skill-dialog"
      showFooter={false}
      onClose={back}
    >
      <div className="skill-library" aria-busy={busy}>
        {error && <p role="alert">{error}</p>}
        {remove ? (
          <>
            <p>
              删除「{remove.title}」中的 {remove.count}{' '}
              份本机副本？所有关联技能将失去这些资料。原件、技能说明和已生成的案件材料保留。
            </p>
            <div className="skill-tools">
              <Button disabled={busy} variant="ghost" onClick={back}>
                取消
              </Button>
              <Button variant="danger" disabled={busy} onClick={() => void apply()}>
                确认删除资料库
              </Button>
            </div>
          </>
        ) : (
          <>
            <div className="skill-tools">
              <Button icon={ArrowLeft} variant="ghost" disabled={busy} onClick={back}>
                技能库
              </Button>
              <div className="skill-search">
                <Search size={16} />
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="查找资料库"
                  aria-label="查找资料库"
                />
              </div>
              {!skill && (
                <Button
                  icon={FolderPlus}
                  onClick={() => resource({ action: 'collect' })}
                  disabled={busy}
                >
                  整理本机资料
                </Button>
              )}
            </div>
            {skill ? (
              <>
                <strong>{skill.draft.name}</strong>
                <small>
                  {skill.personal
                    ? '个人技能可关联个人资料库。'
                    : '本案技能可关联本案或个人资料库。'}
                  可选多个。发送正文给模型时另行确认。
                </small>
              </>
            ) : (
              <small>一份资料可以供不同技能使用。删除技能会保留资料库。</small>
            )}
            {!rows && !error && <p role="status">正在读取…</p>}
            {filtered?.length === 0 && <p>{query ? '没有匹配结果' : '暂无可用资料库'}</p>}
            {filtered?.map((row) => (
              <div key={row.base.id} className="skill-item">
                <label className="ca-binding-row">
                  {skill && (
                    <input
                      type="checkbox"
                      aria-label={'关联 ' + row.title}
                      disabled={busy}
                      checked={checked.includes(row.base.id)}
                      onChange={(e) =>
                        setChecked(
                          e.target.checked
                            ? [...checked, row.base.id]
                            : checked.filter((id) => id !== row.base.id),
                        )
                      }
                    />
                  )}
                  <span>
                    <strong>{row.title}</strong>
                    <small>
                      {row.personal ? '个人' : '本案'} · {row.count} 份
                      {row.skills.length ? ' · 已关联可见技能 ' + row.skills.length + ' 项' : ''}
                    </small>
                  </span>
                </label>
                {!skill && (
                  <div className="skill-tools">
                    <Button variant="ghost" disabled={busy} onClick={() => setRemove(row)}>
                      删除
                    </Button>
                    <Button
                      disabled={busy}
                      onClick={() => resource({ action: 'browse', base: row.base })}
                    >
                      打开资料库
                    </Button>
                  </div>
                )}
              </div>
            ))}
            {skill && (
              <div className="skill-tools">
                <Button variant="ghost" onClick={back} disabled={busy}>
                  取消
                </Button>
                <Button
                  variant="primary"
                  disabled={busy || !rows || checked.length > 64}
                  onClick={() => void apply()}
                >
                  保存关联 · {checked.length}
                </Button>
              </div>
            )}
          </>
        )}
      </div>
    </Dialog>
  );
}
