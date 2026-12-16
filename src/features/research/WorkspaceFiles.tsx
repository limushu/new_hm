import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, FileText, Folder, History, FolderOpen, RefreshCw } from 'lucide-react';
import Button from '../../components/Button';
import Dialog from '../../components/Dialog';
import { errorMessage } from '../../services/errors';
import {
  workspaceFiles,
  type Review,
  type Command,
  type Mount,
  type Page,
  type Change,
  type Difference,
} from '../../services/workspaceFiles';
import './workspace-files.css';

type Props = { caseId: string; session: string; review?: Review; close: () => void };
const actions = { create: '新建', move: '移动', replace: '修改', delete: '删除' };
const states = { pending: '待核实', applied: '已核验', failed: '未完成' };
const length = (s: string) => new TextEncoder().encode(s).length;
const join = (path: string, name: string) => (path ? path + '/' + name : name);
const parent = (path: string) => path.split('/').slice(0, -1).join('/');
type Editor = {
  path: string;
  text: string;
  original?: string;
  digest?: string;
  destination: string;
};

export default function WorkspaceFiles({ caseId, session, review, close }: Props) {
  const [mount, setMount] = useState<Mount>();
  const [writable, write] = useState(false);
  const [page, show] = useState<Page>();
  const [dir, setDir] = useState('');
  const [search, filter] = useState('');
  const [editor, edit] = useState<Editor>();
  const [discard, confirmDiscard] = useState(false);
  const [busy, setBusy] = useState(true);
  const [message, note] = useState('');
  const [error, fail] = useState('');
  const epoch = useRef(0);
  const panel = useRef<HTMLDivElement>(null);
  const dirty =
    editor && ((editor.original ?? '') !== editor.text || editor.path !== editor.destination);
  useEffect(() => {
    void request({ kind: 'status' });
    return () => {
      epoch.current++;
    };
  }, [caseId, session]);
  const ticket = page?.kind === 'diff' ? page.ticket : null;
  useEffect(() => {
    if (!ticket || !mount) return;
    return () => {
      void workspaceFiles(caseId, session, mount.mount, { kind: 'dismiss', ticket }).catch(
        () => undefined,
      );
    };
  }, [caseId, session, mount, ticket]);
  async function request(command: Command) {
    const run = ++epoch.current;
    fail('');
    note('');
    setBusy(true);
    confirmDiscard(false);
    let current = mount;
    let next = command;
    try {
      for (;;) {
        const result = await workspaceFiles(caseId, session, current?.mount, next);
        if (epoch.current !== run) return;
        if (result.kind === 'cancelled') return;
        if (result.kind === 'closed') {
          show(undefined);
          setMount(undefined);
          edit(undefined);
          setDir('');
          write(false);
          if (command.kind === 'status' && review)
            fail('原工作区已解除。请重新选择目录并让助手重新核对文件。');
          return;
        }
        if (result.kind === 'ready') {
          current = result;
          setMount(result);
          edit(undefined);
          next =
            review && command.kind === 'status'
              ? { kind: 'review', ...review }
              : { kind: 'list', path: '' };
          continue;
        }
        if (result.kind === 'applied') {
          edit(undefined);
          show(undefined);
          note('已写入并核对目标文件。');
          next = { kind: 'changes' };
          continue;
        }
        if (next.kind === 'read' && result.kind === 'file') {
          edit({
            path: next.path,
            original: result.text,
            text: result.text,
            digest: result.digest,
            destination: next.path,
          });
        }
        if (result.kind === 'list' || result.kind === 'changes') {
          edit(undefined);
          filter('');
          if (next.kind === 'list') setDir(next.path);
        }
        show(result);
        panel.current?.closest('.dialog-body')?.scrollTo(0, 0);
        return;
      }
    } catch (e) {
      if (run === epoch.current) {
        fail(errorMessage(e));
        if (next.kind === 'apply')
          show(
            editor ? { kind: 'file', text: editor.text, digest: editor.digest ?? '' } : undefined,
          );
        panel.current?.closest('.dialog-body')?.scrollTo(0, 0);
      }
    } finally {
      if (epoch.current === run) setBusy(false);
    }
  }
  function browse(path: string) {
    void request({ kind: 'list', path });
  }
  function back() {
    if (page?.kind === 'diff' && editor) {
      show({ kind: 'file', text: editor.text, digest: editor.digest ?? '' });
      fail('');
      return;
    }
    browse(dir);
  }
  function draft(operation: Change['edit']) {
    if (editor)
      void request({
        kind: 'preview',
        change: { path: editor.path, digest: editor.digest, edit: operation },
      });
  }
  const rows =
    page?.kind === 'list'
      ? page.listing.entries.filter((row) =>
          row.name.toLowerCase().includes(search.trim().toLowerCase()),
        )
      : [];
  const dismiss = () => {
    if (!busy) {
      if (dirty) {
        confirmDiscard(true);
        panel.current?.closest('.dialog-body')?.scrollTo(0, 0);
      } else close();
    }
  };
  return (
    <Dialog title="会话工作区" className="ca-files-dialog" showFooter={false} onClose={dismiss}>
      <div className="ca-files" ref={panel}>
        {error && (
          <p className="error-message" role="alert">
            {error}
          </p>
        )}
        {(message || busy) && <p role="status">{busy ? '正在核对工作区…' : message}</p>}
        {discard && (
          <div className="ca-files-bar">
            <span>放弃未保存的修改？</span>
            <Button onClick={() => confirmDiscard(false)}>继续编辑</Button>
            <Button onClick={close}>放弃并关闭</Button>
          </div>
        )}
        {!mount ? (
          !busy && (
            <>
              <strong>选择这次对话可以使用的文件夹</strong>
              <p>
                默认只读。目录名和正文分别由你勾选，再发送给当前模型。关闭窗口后仍在本会话可用，解除目录或退出应用后失效。
              </p>
              <label className="ca-files-permission">
                <input
                  type="checkbox"
                  checked={writable}
                  onChange={(e) => write(e.target.checked)}
                />
                允许提出变更，逐项确认后写入
              </label>
              <Button
                variant="primary"
                icon={FolderOpen}
                onClick={() => void request({ kind: 'choose', writable })}
              >
                选择工作区文件夹
              </Button>
              <small>
                支持 512 KiB 以内的 UTF-8 文本、Markdown、CSV
                和日志。变更前后的内容会保存在本机会话记录中。
              </small>
            </>
          )
        ) : (
          <>
            <div className="ca-files-location">
              <FolderOpen size={17} />
              <span>{mount.location}</span>
              <small>{mount.writable ? '逐项确认' : '只读'}</small>
            </div>
            <fieldset disabled={busy}>
              {(!page || page.kind === 'list' || page.kind === 'changes') && (
                <div className="ca-files-bar">
                  <Button
                    icon={Folder}
                    aria-pressed={page?.kind === 'list'}
                    onClick={() => browse(dir)}
                  >
                    文件
                  </Button>
                  <Button
                    icon={History}
                    aria-pressed={page?.kind === 'changes'}
                    onClick={() => void request({ kind: 'changes' })}
                  >
                    变更
                  </Button>
                  <Button variant="ghost" onClick={() => void request({ kind: 'close' })}>
                    解除目录
                  </Button>
                </div>
              )}
              {page?.kind === 'list' && (
                <>
                  <div className="ca-files-bar">
                    {dir && (
                      <Button
                        icon={ChevronLeft}
                        title="上一级"
                        aria-label="上一级"
                        onClick={() => browse(parent(dir))}
                      />
                    )}
                    <strong>{dir || '根目录'}</strong>
                    <Button
                      icon={RefreshCw}
                      title="刷新"
                      aria-label="刷新"
                      onClick={() => browse(dir)}
                    />
                    {mount.writable && (
                      <Button
                        onClick={() => {
                          const path = join(dir, '');
                          edit({ path, text: '', destination: path });
                          show({ kind: 'file', digest: '', text: '' });
                          fail('');
                        }}
                      >
                        新建文件
                      </Button>
                    )}
                  </div>
                  <input
                    type="search"
                    aria-label="筛选当前目录"
                    placeholder="筛选当前目录"
                    value={search}
                    onChange={(e) => filter(e.target.value)}
                  />
                  <div className="ca-files-list">
                    {rows.map((entry) => (
                      <button
                        type="button"
                        key={entry.name}
                        onClick={() =>
                          void request({
                            kind: entry.directory ? 'list' : 'read',
                            path: join(dir, entry.name),
                          })
                        }
                      >
                        {entry.directory ? <Folder size={16} /> : <FileText size={16} />}
                        <span>{entry.name}</span>
                        <small>{entry.directory ? '目录' : entry.bytes + ' B'}</small>
                      </button>
                    ))}
                    {!rows.length && <p>当前没有匹配的文件。</p>}
                  </div>
                  <small>
                    {rows.length} 项 · 跳过 {page.listing.skipped} 项
                    {page.listing.incomplete ? ' · 仅检查了前 2,048 项' : ''}。支持 512 KiB 以内的
                    UTF-8 文本、Markdown、CSV 和日志。
                  </small>
                </>
              )}
              {page?.kind === 'file' && editor && (
                <>
                  <div className="ca-files-bar">
                    <strong>{editor.digest ? editor.path : '新建文件'}</strong>
                    <small>{length(editor.text)} B</small>
                  </div>
                  {!editor.digest && (
                    <label>
                      相对路径
                      <input
                        placeholder="例  摘要/待核对.md"
                        value={editor.path}
                        onChange={(e) =>
                          edit({ ...editor, path: e.target.value, destination: e.target.value })
                        }
                      />
                    </label>
                  )}
                  <textarea
                    readOnly={!mount.writable}
                    value={editor.text}
                    aria-label="文件正文"
                    spellCheck={false}
                    onChange={(e) =>
                      edit({
                        ...editor,
                        text:
                          editor.original?.includes('\r\n') &&
                          !editor.original.replaceAll('\r\n', '').includes('\n')
                            ? e.target.value.replaceAll('\n', '\r\n')
                            : e.target.value,
                      })
                    }
                  />
                  {editor.digest && mount.writable && (
                    <details>
                      <summary>移动、重命名或删除</summary>
                      <label>
                        目标相对路径
                        <input
                          value={editor.destination}
                          onChange={(e) => edit({ ...editor, destination: e.target.value })}
                        />
                      </label>
                      <div className="ca-files-bar">
                        <Button
                          disabled={
                            editor.original !== editor.text || editor.path === editor.destination
                          }
                          onClick={() => draft({ kind: 'move', destination: editor.destination })}
                        >
                          预览移动
                        </Button>
                        <Button
                          disabled={editor.original !== editor.text}
                          onClick={() => draft({ kind: 'delete' })}
                        >
                          预览删除
                        </Button>
                      </div>
                    </details>
                  )}
                  <div className="ca-files-bar">
                    <Button onClick={back}>{dirty ? '放弃修改' : '返回目录'}</Button>
                    {mount.writable && (
                      <Button
                        variant="primary"
                        disabled={
                          !editor.path ||
                          editor.path.endsWith('/') ||
                          editor.text === editor.original ||
                          length(editor.text) > 524288
                        }
                        onClick={() =>
                          draft({ kind: editor.digest ? 'replace' : 'create', text: editor.text })
                        }
                      >
                        预览差异
                      </Button>
                    )}
                  </div>
                </>
              )}
              {page?.kind === 'changes' && (
                <>
                  <div className="ca-files-list">
                    {page.rows.map((row) => (
                      <div className="ca-files-record" key={row.id}>
                        <button
                          type="button"
                          onClick={() => void request({ kind: 'inspect', id: row.id })}
                        >
                          <span>
                            {row.reverses ? '撤销 · ' : ''}
                            {actions[row.kind]} · {row.path}
                            {row.destination ? ' → ' + row.destination : ''}
                            <small>
                              {row.turn !== null ? '第 ' + (row.turn + 1) + ' 轮' : '手动'} ·{' '}
                              {new Date(row.created).toLocaleString()} · {states[row.state]}
                            </small>
                          </span>
                        </button>
                        {mount.writable && row.state !== 'failed' && (
                          <Button onClick={() => void request({ kind: 'undo', id: row.id })}>
                            预览撤销
                          </Button>
                        )}
                      </div>
                    ))}
                    {!page.rows.length && <p>这个目录在本会话还没有变更记录。</p>}
                  </div>
                  <small>
                    最近 200
                    项。仅记录会话工作区内的操作。点文件名可对照内容，版本不一致时不会覆盖。
                  </small>
                </>
              )}
              {page?.kind === 'diff' && (
                <>
                  <DiffView diff={page.diff} />
                  {page.ticket && (
                    <small>
                      写入前会再次核对原件，变更前后的内容保存在本机。
                      {page.diff.after === null
                        ? '确认后将从文件夹删除此文件，可从本机会话变更记录恢复文字内容。'
                        : ''}
                    </small>
                  )}
                  <div className="ca-files-bar">
                    <Button
                      onClick={() =>
                        page.ticket && !page.diff.reverses
                          ? back()
                          : void request({ kind: 'changes' })
                      }
                    >
                      {page.ticket ? '取消' : '返回变更'}
                    </Button>
                    {page.ticket && (
                      <Button
                        variant={page.diff.after === null ? 'danger' : 'primary'}
                        onClick={() => void request({ kind: 'apply', ticket: page.ticket! })}
                      >
                        {page.diff.reverses
                          ? '确认撤销'
                          : page.diff.after === null
                            ? '确认删除'
                            : '确认写入'}
                      </Button>
                    )}
                  </div>
                </>
              )}
            </fieldset>
          </>
        )}
      </div>
    </Dialog>
  );
}

function DiffView({ diff }: { diff: Difference }) {
  const { before, after, path, destination } = diff;
  const a = before?.split('\n') ?? [],
    b = after?.split('\n') ?? [];
  const bound = Math.min(a.length, b.length);
  let left = 0,
    right = 0;
  while (left < bound && a[left] === b[left]) left++;
  while (right < bound - left && a[a.length - 1 - right] === b[b.length - 1 - right]) right++;
  const content = (rows: string[]) => (
    <pre>
      {rows.slice(0, left).join('\n')}
      {left > 0 && left < rows.length ? '\n' : ''}
      <mark>{rows.slice(left, rows.length - right).join('\n')}</mark>
      {right && rows.length > right ? '\n' : ''}
      {right ? rows.slice(-right).join('\n') : ''}
    </pre>
  );
  return (
    <>
      <strong>
        {diff.reverses ? '撤销 · ' : ''}
        {path}
        {destination ? ' → ' + destination : ''}
      </strong>
      <div className="ca-files-diff">
        <section>
          <small>{before === null ? '原路径为空' : '变更前 · ' + length(before) + ' B'}</small>
          {before !== null && content(a)}
        </section>
        <section>
          <small>
            {after === null
              ? '删除后文件将不存在'
              : (destination ? '移动后' : '变更后') + ' · ' + length(after) + ' B'}
          </small>
          {after !== null && content(b)}
        </section>
      </div>
    </>
  );
}
