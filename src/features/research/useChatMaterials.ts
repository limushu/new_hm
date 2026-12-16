import { useEffect, useRef, useState } from 'react';
import { watchMaterialDrop } from '../../platform/documents';
import { useSubsystems } from '../../platform/SubsystemProvider';
import { supports } from '../../platform/subsystems';
import { errorMessage } from '../../services/errors';
import { canCiteMaterial, materialReference } from './materialReference';
import type { CaseWork, ContextPart } from './caseAssistant';

export function useChatMaterials(
  work: CaseWork | undefined,
  originals: readonly string[],
  provider: string,
  add: (part: ContextPart) => void,
  disabled: boolean,
) {
  const surface = useRef<HTMLDivElement>(null),
    live = useRef(true),
    active = useRef(false);
  const [over, setOver] = useState(false),
    [busy, setBusy] = useState(false),
    [notice, setNotice] = useState('');
  const { manifest } = useSubsystems(),
    drop = !!work && supports(manifest, 'native-drop'),
    pick = !!work && supports(manifest, 'file-picker');
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  async function archive(paths?: string[]) {
    if (!work || disabled || active.current || paths?.length === 0) return;
    active.current = true;
    setBusy(true);
    setNotice('');
    const target = { caseId: work.item.id, proceedingId: null, parentId: null };
    try {
      const report = paths
        ? await work.save('import_material_paths', { target, paths: [...new Set(paths)] })
        : await work.save('pick_materials', { target });
      if (!live.current) return;
      let added = 0;
      const issues = report.errors.map((e) =>
        typeof e === 'string' ? e : e.name + ' · ' + errorMessage(e.error),
      );
      for (const file of report.materials) {
        if (!live.current) return;
        if (!canCiteMaterial(file.name, originals)) {
          issues.push(file.name + ' 已归档，当前模型不支持引用此格式。');
          continue;
        }
        try {
          const part = await materialReference(target.caseId, file, provider);
          if (!live.current) return;
          add(part);
          added++;
        } catch (e) {
          issues.push(file.name + ' · ' + errorMessage(e));
        }
      }
      setNotice(
        [
          report.imported
            ? '已归档 ' + report.imported + ' 份材料，已加入本轮 ' + added + ' 份。'
            : '',
          ...issues,
        ]
          .filter(Boolean)
          .join('\n'),
      );
    } catch (e) {
      if (live.current) setNotice(errorMessage(e));
    } finally {
      active.current = false;
      if (live.current) setBusy(false);
    }
  }
  const latest = useRef({ disabled, archive });
  latest.current = { disabled, archive };
  useEffect(() => {
    const target = surface.current;
    if (!drop || !target) return;
    let canceled = false,
      stop: (() => void) | undefined;
    void watchMaterialDrop(target, (e) => {
      if (canceled) return;
      if (e.type === 'drop') {
        setOver(false);
        void latest.current.archive(e.paths);
      } else setOver(e.type !== 'leave' && !active.current && !latest.current.disabled);
    })
      .then((fn) => {
        if (canceled) fn();
        else stop = fn;
      })
      .catch((reason) => {
        if (!canceled) setNotice(errorMessage(reason));
      });
    return () => {
      canceled = true;
      stop?.();
    };
  }, [drop, work?.item.id]);
  return {
    surface,
    over,
    busy,
    notice,
    clear: () => setNotice(''),
    pick: pick ? () => void archive() : undefined,
  };
}
