import { useEffect, useMemo, useState } from 'react';
import { callPanel, slots, type ComponentEntry, type Place } from '../../services/localPanels';

const changeEvent = 'anjian-local-panels-changed';
export function refreshPanels() {
  // Never broadcast the active account, matter, extension data or input.
  window.dispatchEvent(new Event(changeEvent));
}
export type PanelIntent =
  | { type: 'manage' }
  | { type: 'run'; place: Place; input: string; choices: ComponentEntry[] };
export function useLocalPanels(caseId: string, session: string | null, visible: boolean) {
  const [data, setData] = useState<{ caseId: string; rows: ComponentEntry[] }>();
  const [dialog, show] = useState<{
    caseId: string;
    session: string | null;
    intent: PanelIntent;
  }>();
  useEffect(() => {
    show(undefined);
  }, [caseId, session, visible]);
  useEffect(() => {
    if (!visible) return;
    let sequence = 0;
    const reload = () => {
      const next = ++sequence;
      void callPanel(caseId, { type: 'list' }).then(
        (result) => {
          if (next === sequence) setData({ caseId, rows: result?.rows ?? [] });
        },
        () => {
          if (next === sequence) setData(undefined);
        },
      );
    };
    reload();
    window.addEventListener(changeEvent, reload);
    return () => {
      sequence++;
      window.removeEventListener(changeEvent, reload);
      setData(undefined);
    };
  }, [caseId, visible]);
  const rows = useMemo(
    () => slots(visible && data?.caseId === caseId ? data.rows : []),
    [caseId, data, visible],
  );
  const run = (place: Place, input: string, choices: ComponentEntry[]) => {
    if (choices.length) show({ caseId, session, intent: { type: 'run', place, input, choices } });
  };
  return {
    intent:
      visible && dialog?.caseId === caseId && dialog.session === session
        ? dialog.intent
        : undefined,
    close: () => show(undefined),
    manage: () => show({ caseId, session, intent: { type: 'manage' } }),
    answer: { rows: rows.answer, open: (input: string) => run('answer', input, rows.answer) },
    composer: {
      rows: rows.composer,
      open: (entry: ComponentEntry, input: string) => run('composer', input, [entry]),
    },
  };
}
