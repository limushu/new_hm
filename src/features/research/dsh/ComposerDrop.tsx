import { useEffect, useEffectEvent, useState, type RefObject } from 'react';
import { watchMaterialDrop } from '../../../platform/documents';
import { useSubsystems } from '../../../platform/SubsystemProvider';
import { supports } from '../../../platform/subsystems';
import { errorMessage } from '../../../services/errors';
import './composerDrop.css';

export function useComposerDrop(
  ref: RefObject<HTMLDivElement | null>,
  enabled: boolean,
  receive: (paths: string[]) => void,
  error: (text: string) => void,
) {
  const { manifest } = useSubsystems();
  const listen = enabled && supports(manifest, 'native-drop');
  const [over, setOver] = useState(false);
  const report = useEffectEvent((reason: unknown) => error(errorMessage(reason)));
  const attach = useEffectEvent((paths: string[]) => {
    if (!listen) return;
    const unique = [...new Set(paths.filter(Boolean))];
    if (unique.length) receive(unique);
    else error('没有收到文件路径，请通过「＋」选择文件。');
  });

  useEffect(() => {
    const target = ref.current;
    if (!listen || !target) return;
    let cancelled = false;
    let stop: (() => void) | undefined;
    // Only the native driver consumes a drop. The composer decides how to attach it.
    void watchMaterialDrop(target, (event) => {
      if (cancelled || target !== ref.current) return;
      setOver(event.type === 'enter' || event.type === 'over');
      if (event.type === 'drop') attach(event.paths);
    })
      .then((unlisten) => {
        if (cancelled) unlisten();
        else stop = unlisten;
      })
      .catch((reason) => {
        if (!cancelled) report(reason);
      });
    return () => {
      cancelled = true;
      stop?.();
      setOver(false);
    };
  }, [listen, ref]);

  return listen && over;
}
