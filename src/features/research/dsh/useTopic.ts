import { useEffect, useLayoutEffect, useMemo, useState, type RefObject } from 'react';
import {
  isQuestion,
  loadLinked,
  recordVisit,
  savedVisits,
  saveVisits,
  timeline,
  type Channel,
  type DraftFiles,
  type Frame,
  type SwitchState,
} from '../../../services/assistantTopics';
import type { Entry } from '../../../services/dsh';
import type { useChatDocuments } from '../chatDocuments';
import { savedTranscript } from './providerTranscript';

export type TopicNavigation = {
  channel: Channel;
  channels: Channel[];
  snapshot: RefObject<SwitchState | undefined>;
  initial?: SwitchState;
};

// A switch keeps the displayed topic in memory while the newly selected
// driver restores only its own handle. A history click rebuilds it from local
// references. Reading a different driver's transcript must never start it.
export function useTopic(
  { channel, channels, snapshot, initial }: TopicNavigation,
  {
    caseId,
    session,
    rows,
    workspace,
    draft,
    selected,
    paths,
    transfer,
    opening,
    saved,
    report,
  }: DraftFiles & {
    caseId: string;
    session?: string;
    rows: Entry[];
    workspace?: string;
    draft: string;
    transfer: ReturnType<typeof useChatDocuments>;
    opening: boolean;
    saved: boolean;
    report: (error: string) => void;
  },
) {
  const key = channel.key;
  const [origin, setOrigin] = useState(initial);
  const prior = useMemo(
    () => origin?.visits ?? (session ? savedVisits(caseId, { channel: key, session }) : []),
    [origin, caseId, key, session],
  );
  const [restored, setRestored] = useState<{ visits: typeof prior; frames: Map<string, Frame> }>();
  const linked = prior.some((v) => v.channel !== key);
  const loading = linked && !origin && restored?.visits !== prior;
  useEffect(() => {
    if (!loading) return;
    let live = true;
    const others = new Map(prior.filter((v) => v.channel !== key).map((v) => [v.channel, v]));
    const frames = new Map<string, Frame>();
    void Promise.allSettled(
      [...others.values()].map(async (v) => {
        const source = channels.find((c) => c.key === v.channel);
        if (!source) return;
        const loaded = await loadLinked(caseId, source, v.session);
        frames.set(
          v.channel,
          'turns' in loaded
            ? { ...v, rows: savedTranscript(v.session, transfer, loaded.turns) }
            : { ...v, rows: loaded.rows, workspace: loaded.workspace },
        );
      }),
    ).then((results) => {
      if (!live) return;
      if (results.some((r) => r.status === 'rejected'))
        report('部分历史消息未能读取，原记录已保留。');
      setRestored({ visits: prior, frames });
    });
    return () => {
      live = false;
    };
  }, [loading, caseId, key, prior, channels, transfer, report]);

  const count = rows.filter(isQuestion).length;
  const visits = useMemo(
    () => (session && !opening ? recordVisit(prior, { channel: key, session }, count) : prior),
    [prior, session, key, count, opening],
  );
  useLayoutEffect(() => {
    if (!saved || visits === prior || visits.length < 2) return;
    try {
      saveVisits(caseId, visits);
    } catch {
      report('未能保存会话关联，重新打开后各段记录可分别查看。');
    }
  }, [caseId, prior, visits, saved, report]);
  const frames = useMemo(() => {
    const result = new Map(origin?.frames ?? (restored?.visits === prior ? restored.frames : []));
    for (const id of result.keys())
      if (id !== key && !channels.some((c) => c.key === id)) result.delete(id);
    if (session && rows.length && !opening)
      result.set(key, { channel: key, session, rows, workspace });
    return result;
  }, [origin, restored, prior, session, rows, opening, key, workspace, channels]);
  const files = useMemo(() => {
    const result = new Map(origin?.files);
    if (selected.length || paths.length) result.set(key, { selected, paths });
    else result.delete(key);
    return result;
  }, [origin, key, selected, paths]);
  useLayoutEffect(() => {
    if (channel.route.kind === 'research') return;
    snapshot.current = { caseId, channel: key, visits, frames, files, draft };
    return () => {
      snapshot.current = undefined;
    };
  }, [snapshot, key, caseId, frames, visits, files, draft, channel.route.kind]);
  const parts = useMemo(() => {
    if (!linked) return [];
    const order = timeline({ visits, frames });
    if (rows.length && !opening && order.at(-1)?.channel !== key && (!session || !count))
      order.push({ channel: key, session: session ?? '', rows, workspace });
    return order;
  }, [linked, visits, frames, rows, key, session, opening, workspace]);
  const first = parts[0]?.rows ?? rows;
  const title = first.find((r) => r.kind === 'title')?.text ?? first.find(isQuestion)?.text;
  function receipt(part: Frame, row: Entry) {
    const source = frames.get(part.channel);
    if (!source || source.session !== part.session) return;
    const updated = new Map(frames);
    updated.set(part.channel, { ...source, rows: [...source.rows, row] });
    setOrigin({ caseId, channel: key, visits, frames: updated, files, draft });
  }
  return {
    loading,
    parts,
    frames,
    title,
    active: visits.at(-1),
    receipt,
    reset: () => setOrigin(undefined),
  };
}
