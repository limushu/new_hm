import { useState } from 'react';
import type { CaseFile, SaveAction, Workspace } from '../../domain/types';
import Button from '../../components/Button';
import { useAction } from '../../components/useAction';
import AttachmentPicker from './AttachmentPicker';
import { invoke } from './research';
import type { FilePreview } from './conversation';

export default function ZhiheDraft({
  item,
  data,
  save,
}: {
  item: CaseFile;
  data: Workspace;
  save: SaveAction;
}) {
  const [question, setQuestion] = useState(''),
    [ids, setIds] = useState<string[]>([]);
  const [draft, setDraft] = useState<{ text: string; files: FilePreview[] } | null>(null),
    [saved, setSaved] = useState(false);
  const a = useAction();
  function edit() {
    setDraft(null);
    setSaved(false);
    a.setError('');
  }
  return (
    <section className="research-conversation" aria-label="智合主站提问草稿">
      <p role="note">这里单独保存本机草稿，问题和选中的材料都不会从这里发送给智合。</p>
      <label>
        研究问题
        <textarea
          rows={3}
          value={question}
          disabled={a.busy}
          placeholder="写下希望智合研究的问题"
          onChange={(e) => {
            setQuestion(e.target.value);
            edit();
          }}
        />
      </label>
      <AttachmentPicker
        caseId={item.id}
        materials={data.materials}
        provider="local"
        busy={a.busy}
        ids={ids}
        setIds={setIds}
        edit={edit}
      />
      {draft && (
        <div className="research-preview">
          <strong>本机预览</strong>
          <pre>{draft.text}</pre>
          {draft.files.map((f) => (
            <div key={f.id}>
              <strong>{f.name}</strong>
              {f.sample ? <pre>{f.sample}</pre> : <span> · 原件未上传</span>}
            </div>
          ))}
        </div>
      )}
      <div className="feature-toolbar">
        {!draft ? (
          <Button
            variant="primary"
            disabled={a.busy || !question.trim()}
            onClick={() =>
              void a.run(async () => {
                const files = await invoke<FilePreview[]>('research_draft_files', {
                  caseId: item.id,
                  ids,
                });
                setDraft({ text: question.trim(), files });
              })
            }
          >
            预览提问草稿
          </Button>
        ) : (
          <Button
            disabled={a.busy || saved}
            onClick={() =>
              void a.run(async () => {
                await save('create_text_document', {
                  target: { caseId: item.id, proceedingId: null, parentId: null },
                  name: '智合提问草稿.md',
                  body: [
                    '# 智合提问草稿',
                    draft.text,
                    ...draft.files.map((f) =>
                      ['材料 · ' + f.name, f.sample ? '正文节选\n' + f.sample : '原件未发送'].join(
                        '\n',
                      ),
                    ),
                  ].join('\n\n'),
                });
                setSaved(true);
              })
            }
          >
            保存草稿到本案材料
          </Button>
        )}
      </div>
      {saved && <p role="status">草稿已保存到本案材料，尚未向智合发送。</p>}
      {a.error && <p role="alert">{a.error}</p>}
    </section>
  );
}
