import { useState } from 'react';
import Dialog from '../../components/Dialog';
import Button from '../../components/Button';
import { modelChat, type BundlePreview } from '../../services/modelChat';
import { errorMessage } from '../../services/errors';

export default function SkillBundle({
  bundle,
  caseId,
  independent,
  close,
}: {
  bundle: BundlePreview;
  caseId: string;
  independent: boolean;
  close: (message?: string) => void;
}) {
  const [personal, scope] = useState(independent);
  const [approved, check] = useState(false);
  const [waiting, wait] = useState(false);
  const [error, fail] = useState('');
  const { draft, source, declaredTools } = bundle.preview;
  async function submit() {
    if (waiting || !approved) return;
    wait(true);
    try {
      const session = bundle.session;
      const result = await modelChat.bundle(
        caseId,
        bundle.export ? { kind: 'export', session } : { kind: 'install', session, personal },
      );
      if (result.kind === 'saved') close('已导入技能和 ' + result.count + ' 份资料，技能未启用。');
      else if (result.kind === 'exported') close('已导出技能包。');
      else close();
    } catch (e) {
      fail(errorMessage(e));
      wait(false);
    }
  }
  function cancel() {
    if (waiting) return;
    void modelChat
      .bundle(caseId, { kind: 'dismiss', session: bundle.session })
      .catch(() => undefined);
    close();
  }
  return (
    <Dialog
      title={bundle.export ? '核对导出技能包' : '核对导入技能包'}
      className="ca-skill-dialog"
      showFooter={false}
      onClose={cancel}
    >
      <div className="skill-library ca-bundle">
        <strong>
          {draft.name} · {bundle.declared ? '包内版本 ' + bundle.version : '无版本清单'}
        </strong>
        <p>{draft.description}</p>
        <small>
          ZIP · {bundle.bytes.toLocaleString()} B · SHA-256 {source.digest}
        </small>
        {source.license && <small>许可　{source.license}</small>}
        {source.compatibility && <small>兼容说明　{source.compatibility}</small>}
        <pre>{draft.instructions}</pre>
        {draft.inputs && <p>输入　{draft.inputs}</p>}
        {draft.outcome && <p>交付　{draft.outcome}</p>}
        <small>
          依赖　{draft.dependencies.join('、') || '未声明'} ·{' '}
          {draft.manualOnly ? '仅手动使用' : '启用后可由模型发现'}
        </small>
        {declaredTools && <small>忽略预授权声明　{declaredTools}</small>}
        <strong>文件清单 · {bundle.files.length - 1} 份资料</strong>
        <ul>
          {bundle.files.map((file) => (
            <li key={file.path}>
              <span>{file.path}</span>
              <small title={file.sha256}>
                {file.bytes.toLocaleString()} B · {file.sha256.slice(0, 12)}
              </small>
            </li>
          ))}
        </ul>
        {bundle.export ? (
          <p>
            将导出已保存版本和上方列出的资料原件。请检查正文、批注、旧案信息和文件属性，未保存的编辑不会导出。
          </p>
        ) : (
          <>
            <p>
              保存后技能默认停用，资料原件进入独立资料库。文件摘要仅用于校验内容，来源和授权请自行核对。包内声明不会安装依赖或授予权限。
            </p>
            {!independent && (
              <label>
                <input
                  type="checkbox"
                  checked={personal}
                  onChange={(e) => {
                    scope(e.target.checked);
                    check(false);
                  }}
                />
                保存到个人库，其他案件也可选用
              </label>
            )}
          </>
        )}
        <label>
          <input type="checkbox" checked={approved} onChange={(e) => check(e.target.checked)} />
          已核对来源、步骤和资料范围，允许
          {bundle.export ? '导出这些原件' : personal ? '存入个人库' : '仅存入本案'}
        </label>
        {error && <p role="alert">{error} 请返回后重新选择。</p>}
        <div className="skill-tools">
          <Button disabled={waiting} onClick={cancel}>
            返回
          </Button>
          <Button
            variant="primary"
            disabled={waiting || !approved || !!error}
            onClick={() => void submit()}
          >
            {waiting ? '正在核对…' : bundle.export ? '另存为 ZIP' : '确认导入'}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
