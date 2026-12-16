import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Blocks, FileInput, Play, RefreshCw } from 'lucide-react';
import Dialog from '../../components/Dialog';
import Button from '../../components/Button';
import { errorMessage } from '../../services/errors';
import {
  callPanel,
  type ComponentAction,
  type ComponentEntry,
  type ComponentPreview,
  type Mode,
  type ResultView,
} from '../../services/localPanels';
import { generalChatId } from './caseAssistant';
import { refreshPanels, type PanelIntent } from './useLocalPanels';
import './local-panels.css';

type Props = {
  caseId: string;
  close: () => void;
  disabled: boolean;
  insert: (text: string) => void;
};
const status: Record<Mode, string> = {
  disabled: '已停用',
  manual: '仅手动',
  assistant: '允许助手申请',
};
const placeName = { answer: '回答下方', composer: '输入框 / 菜单' };
const places = ({ places }: ComponentEntry['info']) => places.map((p) => placeName[p]).join('、');
function Identity({ info, mode }: { info: ComponentEntry['info']; mode?: Mode }) {
  return (
    <>
      <div className="lp-row">
        <strong dir="auto">{info.name}</strong>
        <small>v{info.version}</small>
        {mode && <small>{status[mode]}</small>}
      </div>
      <p dir="auto">{info.description}</p>
      <small>
        {info.id} · {places(info)}
      </small>
      <details>
        <summary>组件包摘要 · {info.bytes.toLocaleString()} 字节</summary>
        <code>SHA-256 {info.digest}</code>
      </details>
    </>
  );
}
type Confirm = { type: 'remove' | 'assistant'; row: ComponentEntry };
function Manager({ caseId, close }: Pick<Props, 'caseId' | 'close'>) {
  const [rows, setRows] = useState<ComponentEntry[]>();
  const [preview, show] = useState<ComponentPreview>();
  const [checked, setChecked] = useState(false);
  const [confirm, setConfirm] = useState<Confirm>();
  const [error, report] = useState('');
  const [busy, setBusy] = useState(false);
  const current = useRef(0);
  const discard = (ticket: string) => {
    void callPanel(caseId, { type: 'discard', ticket }).catch(() => {});
  };
  async function apply(action: ComponentAction) {
    const id = ++current.current;
    setBusy(true);
    report('');
    try {
      const panel = await callPanel(caseId, action);
      if (!panel || !Array.isArray(panel.rows)) throw new Error('设备未提供本机组件运行环境。');
      if (current.current !== id) {
        if (panel.preview) discard(panel.preview.ticket);
        return;
      }
      if (action.type === 'stage') {
        if (panel.preview) {
          show(panel.preview);
          setChecked(false);
        }
        return;
      }
      setRows(panel.rows);
      setConfirm(undefined);
      show(undefined);
      if (action.type !== 'list') refreshPanels();
    } catch (e) {
      if (id === current.current) {
        report(errorMessage(e));
        if (action.type === 'install') {
          show(undefined);
          setChecked(false);
        }
        setConfirm(undefined);
      }
    } finally {
      if (id === current.current) setBusy(false);
    }
  }
  useEffect(() => {
    void apply({ type: 'list' });
    return () => {
      current.current++;
    };
  }, [caseId]);
  useEffect(() => {
    if (preview) return () => discard(preview.ticket);
  }, [preview, caseId]);
  return (
    <Dialog
      title="本机组件"
      className="lp-dialog"
      onClose={() => {
        if (!busy) close();
      }}
      showFooter={false}
    >
      <div className="lp" aria-busy={busy}>
        {preview ? (
          <section>
            <h3>{preview.previous ? '更新组件' : '安装组件'}</h3>
            <small>{preview.file}</small>
            <Identity info={preview.info} />
            {preview.previous && (
              <p>
                将替换 {preview.previous.info.name} v{preview.previous.info.version}
                。现有授权与处理预览会失效。
              </p>
            )}
            <p>安装后默认停用。请在 10 分钟内核对，文件摘要只能校验内容，无法证明发布者身份。</p>
            <label className="lp-choice">
              <input
                type="checkbox"
                disabled={busy}
                checked={checked}
                onChange={(e) => setChecked(e.currentTarget.checked)}
              />
              我已核对来源和用途
            </label>
            <div className="lp-row">
              <Button disabled={busy} onClick={() => show(undefined)}>
                取消
              </Button>
              <Button
                disabled={busy || !checked}
                variant="primary"
                onClick={() => void apply({ type: 'install', ticket: preview.ticket })}
              >
                {preview.previous ? '确认更新' : '确认安装'}
              </Button>
            </div>
          </section>
        ) : confirm ? (
          <section>
            <h3>{confirm.type === 'remove' ? '移除组件' : '允许助手申请使用'}</h3>
            <Identity info={confirm.row.info} />
            <p>
              {confirm.type === 'remove'
                ? '本范围的组件、授权和未使用的预览会失效。已加入草稿或会话的文字会保留。'
                : '后续提问时，模型可以看到这个版本的组件编号、名称、用途和版本号。每次处理需要你的许可，只有勾选的结果才会发给模型。'}
            </p>
            <div className="lp-row">
              <Button disabled={busy} onClick={() => setConfirm(undefined)}>
                取消
              </Button>
              {confirm.type === 'remove' ? (
                <Button
                  disabled={busy}
                  variant="danger"
                  onClick={() => void apply({ type: 'remove', key: confirm.row.key })}
                >
                  确认移除
                </Button>
              ) : (
                <Button
                  disabled={busy}
                  variant="primary"
                  onClick={() =>
                    void apply({ type: 'change', key: confirm.row.key, mode: 'assistant' })
                  }
                >
                  允许此版本
                </Button>
              )}
            </div>
          </section>
        ) : (
          <>
            <p>
              {caseId === generalChatId ? '仅限当前账号的通用对话' : '仅限当前账号的本案对话'}
              。组件只处理交给它的文字，无法联网或访问文件。手动运行的结果可以加入草稿。
            </p>
            <div className="lp-row">
              <Button
                icon={FileInput}
                variant="primary"
                disabled={busy}
                onClick={() => void apply({ type: 'stage' })}
              >
                导入组件
              </Button>
              <Button icon={RefreshCw} disabled={busy} onClick={() => void apply({ type: 'list' })}>
                刷新
              </Button>
            </div>
            <div className="lp-row">
              <small>内置示例</small>
              <Button
                disabled={busy}
                onClick={() => void apply({ type: 'stage', example: 'amounts' })}
              >
                提取金额线索
              </Button>
              <Button
                disabled={busy}
                onClick={() => void apply({ type: 'stage', example: 'lines' })}
              >
                整理多余空行
              </Button>
            </div>
            {rows?.length === 0 && <p>还没有安装组件。可先选一个示例查看用途。</p>}
            {rows?.map((row) => (
              <section key={row.key.revision}>
                <Identity info={row.info} mode={row.mode} />
                <div className="lp-row">
                  {row.mode !== 'manual' && (
                    <Button
                      disabled={busy}
                      onClick={() => void apply({ type: 'change', key: row.key, mode: 'manual' })}
                    >
                      {row.mode === 'disabled' ? '仅手动启用' : '改为仅手动'}
                    </Button>
                  )}
                  {row.mode !== 'assistant' && (
                    <Button disabled={busy} onClick={() => setConfirm({ type: 'assistant', row })}>
                      允许助手申请
                    </Button>
                  )}
                  {row.mode !== 'disabled' && (
                    <Button
                      disabled={busy}
                      onClick={() => void apply({ type: 'change', key: row.key, mode: 'disabled' })}
                    >
                      停用
                    </Button>
                  )}
                  <Button
                    variant="ghost"
                    disabled={busy}
                    onClick={() => setConfirm({ type: 'remove', row })}
                  >
                    移除
                  </Button>
                </div>
              </section>
            ))}
          </>
        )}
        {busy && <p role="status">正在处理…</p>}
        {error && <p role="alert">{error}</p>}
      </div>
    </Dialog>
  );
}
export function AnswerPanelButton({
  rows,
  input,
  disabled,
  open,
}: {
  rows: ComponentEntry[];
  input: string;
  disabled: boolean;
  open: (text: string) => void;
}) {
  if (!rows.length) return null;
  const title = '用' + (rows.length === 1 ? rows[0].info.name : '本机组件') + '处理回答';
  return (
    <button
      type="button"
      aria-label={title}
      title={title}
      disabled={disabled}
      onClick={() => open(input)}
    >
      <Blocks size={15} />
      <span className="ca-action-label">组件</span>
    </button>
  );
}

function Output({ value, lines }: { value: string; lines: boolean }) {
  if (!value.trim()) return <p>没有返回文字。</p>;
  const rows = lines ? value.split(/\r\n?|\n/) : [];
  if (rows.at(-1) === '') rows.pop();
  if (rows.length && rows.length <= 250)
    return (
      <ol>
        {rows.map((text, i) => (
          <li key={i} dir="auto">
            {text}
          </li>
        ))}
      </ol>
    );
  return <pre dir="auto">{value}</pre>;
}

function Runner({
  intent,
  caseId,
  disabled,
  close,
  insert,
}: Props & { intent: Extract<PanelIntent, { type: 'run' }> }) {
  const [entry, select] = useState(intent.choices.length === 1 ? intent.choices[0] : undefined);
  const [input, edit] = useState(intent.input);
  const [output, setOutput] = useState<ResultView>();
  const [error, report] = useState('');
  const [busy, setBusy] = useState(false);
  const destination = useRef<Props['insert'] | undefined>(undefined);
  useLayoutEffect(() => {
    destination.current = disabled ? undefined : insert;
    return () => {
      destination.current = undefined;
    };
  }, [insert, disabled]);
  const size = new TextEncoder().encode(input).length;
  const large = size > 32768;
  async function run(recheck?: ResultView) {
    if (!entry || busy) return;
    setBusy(true);
    report('');
    try {
      const result = await callPanel(caseId, {
        type: 'run',
        key: entry.key,
        place: intent.place,
        input,
        receipt: recheck?.receipt,
      });
      const value = result.output;
      if (
        !value ||
        value.key.id !== entry.key.id ||
        value.key.revision !== entry.key.revision ||
        (recheck && (recheck.receipt !== value.receipt || recheck.text !== value.text))
      )
        throw 'panel_changed';
      if (recheck) {
        if (!destination.current) throw new Error('当前无法加入草稿，请稍后再试。');
        destination.current(value.text);
      } else setOutput(value);
    } catch (e) {
      setOutput(undefined);
      report(errorMessage(e));
      refreshPanels();
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog
      title={entry?.info.name ?? '选择本机组件'}
      className="lp-dialog"
      onClose={() => {
        if (!busy) close();
      }}
      showFooter={false}
    >
      <div className="lp" aria-busy={busy}>
        {entry ? (
          <>
            <small>
              {entry.info.id} · v{entry.info.version} · 仅在本机处理
            </small>
            <p>{entry.info.description}</p>
            <label>
              处理文字
              <textarea
                value={input}
                rows={6}
                disabled={busy}
                onChange={(event) => {
                  edit(event.currentTarget.value);
                  setOutput(undefined);
                  report('');
                }}
              />
            </label>
            <div className="lp-row">
              <Button
                disabled={busy || !input.trim() || large}
                icon={Play}
                variant={output ? 'secondary' : 'primary'}
                onClick={() => void run()}
              >
                仅在本机运行
              </Button>
              <small>{size.toLocaleString()} / 32,768 字节</small>
            </div>
            {large && <p role="alert">文字超过 32 KiB，请先选取要处理的部分。</p>}
            {output && (
              <section aria-label="处理结果">
                <h3>处理结果</h3>
                <Output value={output.text} lines={entry.info.layout === 'lines'} />
                {output.text.trim() && (
                  <p>请核对文字。加入时会再次检查版本与结果，草稿由你确认发送。</p>
                )}
              </section>
            )}
            {error && <p role="alert">{error}</p>}
            <div className="lp-row">
              <Button disabled={busy} onClick={close}>
                取消
              </Button>
              {output?.text.trim() && (
                <Button
                  disabled={busy || disabled}
                  variant="primary"
                  onClick={() => void run(output)}
                >
                  加入草稿
                </Button>
              )}
            </div>
          </>
        ) : (
          intent.choices.map((row) => (
            <button
              type="button"
              className="lp-select"
              key={row.key.revision}
              onClick={() => select(row)}
            >
              <strong>{row.info.name}</strong>
              <small>
                {row.info.id} · v{row.info.version}
              </small>
              <span>{row.info.description}</span>
            </button>
          ))
        )}
      </div>
    </Dialog>
  );
}

export default function LocalPanels({ intent, ...props }: Props & { intent: PanelIntent }) {
  return intent.type === 'manage' ? (
    <Manager caseId={props.caseId} close={props.close} />
  ) : (
    <Runner intent={intent} {...props} />
  );
}
