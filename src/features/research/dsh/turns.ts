import type { Entry, EventData } from '../../../services/dsh';

// Old chat logs predate file cards. Recover just the missing declarations from
// the SDK's event log, keeping host receipts and messages in their original order.
export function restoredRows(rows: Entry[], view: EventData[]) {
  const entries = [...rows];
  const seen = new Set(entries.filter((e) => e.kind === 'artifacts').map((e) => e.seq));
  for (const row of view) {
    if (row.type !== 'entry' || row.kind !== 'artifacts' || seen.has(row.seq)) continue;
    seen.add(row.seq);
    const next = entries.findIndex((e) =>
      e.seq != null && row.seq != null ? e.seq > row.seq : e.time > row.time,
    );
    entries.splice(next < 0 ? entries.length : next, 0, row);
  }
  return entries;
}

// todo/write replaces the list for this turn. A history item is a projection,
// never a new SDK task or a replay of any operation.
export function turnView(rows: Entry[], since: number, running: boolean) {
  const history: Entry[] = [];
  let plan: Entry | undefined;
  const settle = () => {
    if (plan?.items?.length) history.push({ ...plan, kind: 'tasks', todos: plan.items });
    plan = undefined;
  };
  for (const row of rows) {
    if (row.kind === 'user' && !row.answer) settle();
    if (row.kind === 'plan') plan = row;
    else history.push(row);
  }
  if (!running || !plan || plan.time < since) settle();
  return { history, active: plan?.items };
}
