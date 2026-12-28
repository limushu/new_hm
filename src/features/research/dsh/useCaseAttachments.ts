import { useState, type RefObject } from 'react';
import { harness } from '../../../services/dsh';
import { errorMessage } from '../../../services/errors';
import { modelChat, type FileRef } from '../../../services/modelChat';
import type { CaseWork } from '../caseAssistant';

type Options = {
  caseId: string;
  work?: CaseWork;
  direct: boolean;
  research: boolean;
  generation: RefObject<number>;
  initialSelected: () => FileRef[];
  initialPaths: () => string[];
  report: (message: string) => void;
  onAttach: () => void;
};

// Each selection belongs to the current topic. A delayed file read must never
// add its result to the draft opened after a topic change.
export function useCaseAttachments({
  caseId,
  work,
  direct,
  research,
  generation,
  initialSelected,
  initialPaths,
  report,
  onAttach,
}: Options) {
  const [selected, setSelected] = useState(initialSelected);
  const [paths, setPaths] = useState(initialPaths);
  const [pendingFiles, setPendingFiles] = useState(0);
  const caseTitle = work?.item.id === caseId ? work.item.title : undefined;
  const pinFile = direct ? modelChat.original : harness.pinMaterial;
  function attachPaths(files: string[]) {
    if (!files.length) return;
    if (research || (direct && !work)) {
      report('请在案件中选择支持文件的服务后引用材料。');
      return;
    }
    setPaths((list) => [...new Set([...list, ...files])]);
    report('');
    onAttach();
  }
  async function pasteImages(files: File[]) {
    if (research || (direct && !work)) {
      report('当前服务不能引用本地图片，请切换到支持附件的模型。');
      return;
    }
    const g = generation.current;
    setPendingFiles((n) => n + 1);
    try {
      const images = await Promise.allSettled(
        files.map((file) => harness.stageImage(caseId, file)),
      );
      if (g !== generation.current) return;
      attachPaths(images.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : [])));
      const failed = images.find((r) => r.status === 'rejected');
      if (failed)
        report(
          failed.reason instanceof Error ? failed.reason.message : '截图无法添加，请重新粘贴。',
        );
    } finally {
      setPendingFiles((n) => n - 1);
    }
  }
  function attach(id: string, name: string) {
    if (research) {
      report('数字员工只接受文字与工具参数。可在模型与服务中切换到主站对话以提供原件。');
      return;
    }
    if (!work || work.item.id !== caseId || selected.some((f) => f.id === id)) return;
    const g = generation.current;
    setPendingFiles((n) => n + 1);
    report('');
    onAttach();
    void pinFile(caseId, id)
      .then((file) => {
        if (g !== generation.current) return;
        if (file.name !== name) throw Error('材料已更名，请重新选择。');
        setSelected((list) => (list.some((x) => x.id === id) ? list : [...list, file]));
      })
      .catch((e) => {
        if (g === generation.current) report(name + ' · ' + errorMessage(e));
      })
      .finally(() => setPendingFiles((n) => n - 1));
  }
  function materialSaved(id: string, name?: string) {
    if (!selected.some((file) => file.id === id)) return;
    // rename_material preserves both identity and extension. Keep the original
    // size and digest so the sender still rejects a concurrent content change.
    if (name) {
      setSelected((list) => list.map((file) => (file.id === id ? { ...file, name } : file)));
    } else {
      setSelected((list) => list.filter((file) => file.id !== id));
      report('材料已移入回收站，已从草稿中移除引用。');
    }
  }
  async function archiveDrops() {
    if (!caseTitle || !work || !paths.length || pendingFiles) return;
    const g = generation.current;
    const snapshot = paths;
    setPendingFiles((n) => n + 1);
    try {
      const result = await work.save('import_material_paths', {
        target: { caseId, proceedingId: null, parentId: null },
        paths: snapshot,
      });
      if (g !== generation.current) return;
      const failures = result.errors.map((e) =>
        typeof e === 'string' ? e : e.name + ' · ' + errorMessage(e.error),
      );
      const pinned: FileRef[] = [];
      for (const material of result.materials) {
        if (g !== generation.current) return;
        try {
          pinned.push(await pinFile(caseId, material.id));
        } catch (e) {
          failures.push(material.name + ' 已归档，无法引用 · ' + errorMessage(e));
        }
      }
      if (g !== generation.current) return;
      setSelected((list) => [...list, ...pinned.filter((f) => !list.some((x) => x.id === f.id))]);
      setPaths((list) => list.filter((p) => !snapshot.includes(p)));
      report(failures.join('\n'));
    } catch (e) {
      if (g === generation.current) report(errorMessage(e));
    } finally {
      setPendingFiles((n) => n - 1);
    }
  }
  return {
    selected,
    setSelected,
    paths,
    setPaths,
    pendingFiles,
    caseTitle,
    attachPaths,
    pasteImages,
    attach,
    materialSaved,
    archiveDrops,
  };
}
