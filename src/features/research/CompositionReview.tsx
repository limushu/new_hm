import { useState } from 'react';
import { Check, ChevronDown, FileText } from 'lucide-react';
import Button from '../../components/Button';
import { modelChat, type ResourceResult, type AgentStep } from '../../services/modelChat';
import { errorMessage } from '../../services/errors';
import type { SaveAction } from '../../domain/types';

type Props = {
  caseId: string;
  caseTitle: string;
  request: string;
  proposal: NonNullable<AgentStep['composition']>;
  material?: string;
  disabled: boolean;
  open: (id: string) => void;
  save: SaveAction;
  saved: (id: string) => void;
};
type Preview = Extract<ResourceResult, { kind: 'reviewed' }>;

export default function CompositionReview({
  caseId,
  caseTitle,
  request,
  proposal,
  material,
  disabled,
  open,
  save,
  saved,
}: Props) {
  const [preview, setPreview] = useState<Preview>();
  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [verified, setVerified] = useState(false);
  async function toggle() {
    if (busy) return;
    setVerified(false);
    if (expanded) {
      setExpanded(false);
      setPreview(undefined);
      setError('');
      return;
    }
    setBusy(true);
    setError('');
    setExpanded(true);
    try {
      const result = await modelChat.resources(caseId, { action: 'review', request });
      if (result.kind !== 'reviewed') throw new Error('agent_source_changed');
      setPreview(result);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  async function confirm() {
    if (!preview || !verified || busy || disabled || material) return;
    setBusy(true);
    setError('');
    try {
      const id = await save('create_skill_material', {
        caseId,
        requestId: request,
        name: proposal.name,
        selection: { base: proposal.base, key: proposal.key, review: preview.digest },
      });
      saved(id);
    } catch (e) {
      setVerified(false);
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="ca-composition" aria-label={'文书草稿 ' + proposal.name}>
      <button
        type="button"
        className="ca-resource-action"
        disabled={busy || (!material && disabled)}
        onClick={() => (material ? open(material) : void toggle())}
        aria-expanded={material ? undefined : expanded}
      >
        <FileText size={18} />
        <span>
          <strong title={proposal.name}>{proposal.name}</strong>
          <small>
            {material
              ? '已存入案件材料 · 打开'
              : expanded
                ? '收起核对内容'
                : '核对 ' + proposal.changes.length + ' 处改写 · 尚未保存'}
          </small>
        </span>
        {material ? <Check size={16} /> : <ChevronDown size={16} />}
      </button>
      {!material && expanded && (
        <div className="ca-resource-stack ca-draft-details">
          {busy && (
            <small role="status">{preview ? '正在核验并保存…' : '正在核对底本与改写位置…'}</small>
          )}
          {error && <p role="alert">{error}</p>}
          {preview && (
            <>
              <small>
                底本　{preview.original} · {proposal.digest.slice(0, 12)}
              </small>
              {proposal.changes.map((change, i) => (
                <div className="ca-replacement" key={i}>
                  <del>{change.before}</del>
                  <ins>{change.after || '删除原文'}</ins>
                </div>
              ))}
              <details>
                <summary>查看改写后的正文{preview.truncated ? '（节选）' : ''}</summary>
                <pre>{preview.text}</pre>
                {preview.truncated && <small>正文较长，预览仅显示前 60,000 字。</small>}
              </details>
              {preview.mixed.length > 0 && (
                <p>有 {preview.mixed.length} 处跨越不同格式，保存后请核对样式。</p>
              )}
              {/\.xlsx$/i.test(proposal.name) && (
                <p>
                  表格按单元格列出，数值为底本原始值。公式和图表缓存未重算，打开后请核对计算结果和显示格式。
                </p>
              )}
              {/\.pptx$/i.test(proposal.name) && (
                <p>按幻灯片顺序预览文字。保存后请核对排版、图表和演讲者备注。</p>
              )}
              <small>
                将另存至「{caseTitle}
                」。保留底本其他内容，页眉、修订、批注和隐藏信息可能未出现在正文预览里。
              </small>
              <label className="ca-asset-check">
                <input
                  type="checkbox"
                  checked={verified}
                  disabled={disabled || busy}
                  onChange={(e) => setVerified(e.target.checked)}
                />
                已核对改写、本案事实及保留的旧案信息
              </label>
              <div className="ca-resource-row ca-resource-foot">
                <Button variant="ghost" disabled={busy} onClick={() => void toggle()}>
                  取消
                </Button>
                <Button
                  variant="primary"
                  disabled={!verified || busy || disabled}
                  onClick={() => void confirm()}
                >
                  确认另存到本案
                </Button>
              </div>
            </>
          )}
        </div>
      )}
    </section>
  );
}
