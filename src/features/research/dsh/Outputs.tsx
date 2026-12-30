import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  Archive,
  Check,
  Copy,
  Download,
  FileText,
  Eye,
  FolderOpen,
  LoaderCircle,
  RefreshCw,
} from 'lucide-react';
import { harness, type Artifact, type Entry, type Route } from '../../../services/dsh';
import { archiveChatDocument, useChatDocument, type ArchiveDocument } from '../chatDocuments';
import { errorMessage } from '../../../services/errors';
import type { OpenWord } from '../../materials/WordWorkspace';
import { fileSize, isWordFile } from '../../materials/materialPresentation';
import './outputs.css';

export type OutputContext = {
  archiveDocument?: ArchiveDocument;
  caseId: string;
  route: Route;
  session?: string;
  caseTitle?: string;
  workspace?: string;
  materials: Map<string, string>;
  previewWord: (key: string, file: OpenWord) => void;
  onReceipt: (entry: Entry) => void;
};

type ReceiptProps = { ctx: OutputContext; open?: (id: string) => void };
export function ArchivedReceipt({
  ctx,
  open,
  id,
  name,
  warning,
}: ReceiptProps & { id: string; name?: string; warning?: boolean }) {
  const archived = ctx.materials.get(id);
  return (
    <div className="dsh-receipt">
      <FileText size={18} />
      <span>
        {archived
          ? '已归入「' + ctx.caseTitle + '」材料 · ' + archived
          : '归档回执 · ' + name + ' · 当前材料列表中未找到'}
        {warning && '（会话记录未保存）'}
      </span>
      {archived && open && <button onClick={() => open(id)}>查看归档件</button>}
    </div>
  );
}

export function ProviderFile({
  ctx,
  open,
  file,
}: ReceiptProps & { file: NonNullable<Entry['providerFile']> }) {
  const { caseId, archiveDocument } = ctx;
  const request = { caseId, id: file.session, turn: file.ordinal, name: file.name };
  const state = useChatDocument(request);
  if (state?.phase === 'filed')
    return <ArchivedReceipt ctx={ctx} open={open} id={state.id} name={file.name} />;
  const failed =
    state?.phase === 'failed'
      ? state.error
      : !state && file.error
        ? errorMessage({ code: file.error })
        : undefined;
  return (
    <div className="dsh-receipt dsh-provider-file">
      <FileText size={18} />
      <span role={failed ? 'alert' : 'status'}>
        {file.name}
        {failed
          ? ' · ' + failed
          : state?.phase === 'retrieving'
            ? ' · 正在取回并归档'
            : ' · 尚未归档'}
      </span>
      {failed && archiveDocument && (state?.phase === 'failed' || file.verified) && (
        <button type="button" onClick={() => void archiveChatDocument(archiveDocument, request)}>
          重新取回
        </button>
      )}
    </div>
  );
}

const documentName =
  /\.(?:txt|md|markdown|csv|docx?|dotx|pptx?|potx|xlsx?|xltx|wps|wpt|dpt|dps|et|ett|pdf|rtf|odt|ods|odp|png|jpe?g|gif|webp|tiff?|bmp|heic)$/i;

// The SDK event carries process paths; Markdown destinations are URI encoded.
// Only candidate names reach inspectOutput. The native layer owns all file access.
export function outputPath(raw: string, uri = true): string | undefined {
  if (typeof raw !== 'string' || raw.length > 4096) return;
  let path = raw;
  if (uri) {
    try {
      path = decodeURIComponent(path.split('#', 1)[0]);
    } catch {
      return;
    }
  }
  path = path.replaceAll('\\', '/');
  if (!uri && /^\/\/\?\/[a-z]:\//i.test(path)) path = path.slice(4);
  if (/^file:\/\/\/[a-z]:\//i.test(path)) path = path.slice(8);
  if (/^\/[a-z]:\//i.test(path)) path = path.slice(1);
  path = path.replace(/^(\.\/)+/, '');
  const tail = path.replace(/^[a-z]:\//i, '');
  if (
    (uri && !documentName.test(tail)) ||
    /[\x00-\x1f\x7f:*?"<>|\u202a-\u202e\u2066-\u2069]/.test(tail)
  )
    return;
  if (
    tail
      .split('/')
      .some(
        (part) =>
          !part ||
          part.startsWith('.') ||
          /[. ]$/.test(part) ||
          /^(con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(part),
      )
  )
    return;
  return path;
}

// Old responses sometimes have unescaped spaces in the link destination.
// Keep this narrow so normal prose, code and external destinations are unchanged.
export function outputMarkdown(text: string) {
  return text.replace(
    /(\[[^\]\n]{1,300}\]\()([^()\r\n<>]{1,2048})\)/g,
    (whole, start: string, dest: string) =>
      dest.includes(' ') && outputPath(dest) ? start + dest.replaceAll(' ', '%20') + ')' : whole,
  );
}

type Props = {
  ctx: OutputContext;
  path: string;
  receipts: Entry[];
  label?: ReactNode;
  open?: (id: string) => void;
  compact: boolean;
};

const errors: Record<string, string> = {
  agent_workspace_path: '文件不在当前会话的可用范围内。',
  agent_source_format: '此类型的文件无法直接打开或归档。',
  agent_source_changed: '文件已移动、被删除或内容已改变，请重新读取。',
  agent_artifact_too_large: '文件太大，无法直接归档。',
};
function failure(reason: unknown) {
  const code =
    reason && typeof reason === 'object' && 'code' in reason ? String(reason.code) : String(reason);
  return errors[code] ?? (reason instanceof Error ? reason.message : '无法处理这个文件，请重试。');
}

export function OutputCard({ ctx, path, receipts, label, open, compact }: Props) {
  const [file, setFile] = useState<Artifact>();
  const [checking, setChecking] = useState(true);
  const [problem, setProblem] = useState('');
  const [notice, setNotice] = useState('');
  const [action, setAction] = useState('');
  const [revision, reload] = useState(0);
  const mounted = useRef(false);
  const { caseId, session, route, caseTitle } = ctx;
  useEffect(() => {
    mounted.current = true;
    let current = true;
    setChecking(true);
    setFile(undefined);
    setProblem('');
    setNotice('');
    if (!session || !documentName.test(path)) {
      setProblem(session ? errors.agent_source_format : '当前会话不可用。');
      setChecking(false);
    } else {
      void harness
        .inspectOutput(ctx, path)
        .then((result) => {
          if (current) setFile(result);
        })
        .catch((reason) => {
          if (current) setProblem(failure(reason));
        })
        .finally(() => {
          if (current) setChecking(false);
        });
    }
    return () => {
      current = false;
      mounted.current = false;
    };
  }, [session, caseId, route.connection, path, revision]);

  // Match the exact case workspace path, including subfolders. A same-named
  // file elsewhere or a new version at the same path is a different document.
  const root = ctx.workspace?.replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase();
  const source = path.toLowerCase();
  const relative = root && source.startsWith(root + '/') ? source.slice(root.length + 1) : source;
  const receipt = receipts.find(
    (e) =>
      !e.failed &&
      e.material &&
      (!e.caseId || e.caseId === caseId) &&
      e.file &&
      e.file.path.toLowerCase() === relative &&
      (!file || (e.file.sha256 === file.sha256 && e.file.size === file.size)),
  );
  const external =
    !!root && /^[a-z]:\//.test(source) && !source.startsWith(root + '/') && documentName.test(path);
  const material = receipt?.material;
  const archived = material && ctx.materials.get(material);
  const name = file?.name || path.split('/').at(-1);
  const pending = !!action || checking;
  const preview =
    file && isWordFile(file.name)
      ? () =>
          ctx.previewWord(JSON.stringify([caseId, session, file.path, file.sha256]), {
            name: file.name,
            load: () => harness.previewWord({ caseId, route }, file),
          })
      : undefined;
  async function act(op: 'archive' | 'open' | 'reveal' | 'export' | 'copy') {
    if (pending) return;
    setAction(op);
    setNotice('');
    if (file) setProblem('');
    try {
      if (op === 'reveal' && external && !file) {
        await harness.revealLocal(ctx, path);
      } else if (op === 'copy') {
        await navigator.clipboard.writeText(path);
        if (mounted.current) setNotice('已复制路径');
      } else if (file && op === 'archive' && caseTitle && !archived) {
        const receipt = await harness.archiveOutput(ctx, file);
        if (receipt.kind !== 'receipt' || !receipt.material || receipt.failed)
          throw Error('未收到归档回执，请在本案材料中核对。');
        if (mounted.current) ctx.onReceipt(receipt);
      } else if (file && op !== 'archive') {
        const done = await harness.useOutput(ctx, file, op);
        if (mounted.current && done && op === 'export') setNotice('已另存副本');
      }
    } catch (reason) {
      if (mounted.current) setProblem(failure(reason));
    } finally {
      if (mounted.current) setAction('');
    }
  }
  if (material && archived && open && !checking && (!file || compact))
    return (
      <button
        type="button"
        className="dsh-output-link"
        title={'打开「' + caseTitle + '」的归档材料'}
        onClick={() => open(material)}
      >
        <FileText size={16} /> {archived} · 查看归档件
      </button>
    );
  if (compact && !problem)
    return (
      <button
        type="button"
        className="dsh-output-link"
        disabled={pending || !file}
        title={path}
        onClick={preview ?? (() => void act('open'))}
      >
        <FileText size={15} />
        {label || name}
      </button>
    );
  return (
    <span className="dsh-output" role="group" aria-label={name} aria-busy={pending}>
      <span className="out-summary">
        {pending ? <LoaderCircle className="dsh-loading" size={19} /> : <FileText size={20} />}
        <strong>{name}</strong>
        <small>
          {checking ? '读取中…' : file ? fileSize(file.size) : external ? '本地文件' : '不可用'}
        </small>
      </span>
      <span className="out-path" title={path}>
        {file ? '会话工作区 / ' + file.path : path}
      </span>
      {material && archived && (
        <span className="out-receipt">
          <Check size={14} />
          已归入「{caseTitle || '本案'}」
        </span>
      )}
      <span className="out-actions">
        {file && (
          <>
            {preview && (
              <button type="button" disabled={pending} onClick={preview}>
                <Eye size={14} />
                预览
              </button>
            )}
            <button type="button" disabled={pending} onClick={() => void act('open')}>
              <FileText size={14} />
              {preview ? '外部打开' : '打开'}
            </button>
            <button type="button" disabled={pending} onClick={() => void act('reveal')}>
              <FolderOpen size={14} />
              所在位置
            </button>
            <button type="button" disabled={pending} onClick={() => void act('export')}>
              <Download size={14} />
              另存为
            </button>
            {material && archived && open ? (
              <button type="button" className="out-primary" onClick={() => open(material)}>
                查看已归档材料
              </button>
            ) : (
              !archived &&
              caseTitle && (
                <button
                  type="button"
                  className="out-primary"
                  disabled={pending}
                  title={'归入「' + caseTitle + '」的案件材料'}
                  onClick={() => void act('archive')}
                >
                  <Archive size={14} />
                  {action === 'archive' ? '正在归档…' : '归入「' + caseTitle + '」'}
                </button>
              )
            )}
          </>
        )}
        {external && !file && !checking && (
          <button type="button" disabled={pending} onClick={() => void act('reveal')}>
            <FolderOpen size={14} />
            在文件夹中显示
          </button>
        )}
        {!file && !checking && (
          <button type="button" disabled={pending} onClick={() => void act('copy')}>
            <Copy size={14} />
            复制路径
          </button>
        )}
        {problem && (file || problem === errors.agent_source_changed) && (
          <button type="button" disabled={pending} onClick={() => reload((n) => n + 1)}>
            <RefreshCw size={14} />
            重新读取
          </button>
        )}
      </span>
      {problem && !(external && problem === errors.agent_workspace_path) && (
        <span role="alert">{problem}</span>
      )}
      {notice && <span role="status">{notice}</span>}
    </span>
  );
}
