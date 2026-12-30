import { harness, type Entry, type Route } from './dsh';
import { modelHistory, type SessionSummary, type FileRef } from './modelChat';

// A topic is a sequence of visits to channels. The SDK log and the website
// receipt store remain authoritative. This local index stores only references
// and cumulative question counts, never text, files, permissions or credentials.
export type Channel = { key: string; route: Route; historyScope?: string };
export type Address = { channel: string; session: string };
export type Visit = Address & { end: number };
export type TopicRow = Address & { title: string; time: number };
export type Frame = Address & { rows: Entry[]; workspace?: string };
export type Topic = { visits: Visit[]; frames: Map<string, Frame> };
export type DraftFiles = { selected: FileRef[]; paths: string[] };
export type SwitchState = Topic & {
  caseId: string;
  channel: string;
  draft: string;
  // In-memory and private to the originating service. In particular, selecting
  // a local SDK file is not permission to upload it to the website.
  files: Map<string, DraftFiles>;
};

export function channelFor(route: Route, historyScope?: string): Channel {
  return {
    key: JSON.stringify([route.provider, route.kind ?? 'agent', historyScope ?? route.connection]),
    route,
    historyScope,
  };
}

export function sameAddress(a: Address, b: Address) {
  return a.channel === b.channel && a.session === b.session;
}

const indexKey = (caseId: string) => 'anjian.assistant.topics.v1.' + caseId;
function loadIndex(caseId: string): Visit[][] {
  try {
    const data: unknown = JSON.parse(localStorage.getItem(indexKey(caseId)) ?? '[]');
    if (Array.isArray(data))
      return data.filter((list) => {
        if (!Array.isArray(list) || list.length < 2) return false;
        const seen = new Map<string, Visit>();
        for (const row of list) {
          if (
            !row ||
            typeof row.channel !== 'string' ||
            typeof row.session !== 'string' ||
            !row.session ||
            !Number.isSafeInteger(row.end) ||
            row.end < 1
          )
            return false;
          const old = seen.get(row.channel);
          if (old && (old.session !== row.session || old.end >= row.end)) return false;
          seen.set(row.channel, row);
        }
        return true;
      });
  } catch {
    // Individual histories remain accessible when device storage is unavailable.
  }
  return [];
}

export function savedVisits(caseId: string, selected: Address) {
  return loadIndex(caseId).find((list) => list.some((v) => sameAddress(v, selected))) ?? [];
}

export function saveVisits(caseId: string, visits: Visit[]) {
  if (visits.length < 2) return;
  const index = loadIndex(caseId).filter((list) => !list.some((v) => sameAddress(v, visits[0])));
  localStorage.setItem(indexKey(caseId), JSON.stringify([...index, visits]));
}

export function recordVisit(visits: Visit[], active: Address, end: number) {
  if (!end) return visits;
  const previous = [...visits].reverse().find((v) => sameAddress(v, active));
  if (previous && previous.end >= end) return visits;
  const next = { channel: active.channel, session: active.session, end };
  return previous && previous === visits.at(-1)
    ? [...visits.slice(0, -1), next]
    : [...visits, next];
}

export function topicRows(caseId: string, records: TopicRow[]) {
  const key = (a: Address) => JSON.stringify([a.channel, a.session]);
  const visible = new Map(records.map((row) => [key(row), row]));
  const topics: TopicRow[] = [];
  for (const visits of loadIndex(caseId)) {
    const links = visits.flatMap((v) => visible.get(key(v)) ?? []);
    const latest = links.at(-1);
    if (!latest) continue;
    for (const link of links) visible.delete(key(link));
    topics.push({ ...latest, title: links[0].title, time: Math.max(...links.map((l) => l.time)) });
  }
  return [...topics, ...visible.values()].sort((a, b) => b.time - a.time);
}

function belongs(s: SessionSummary, caseId: string, route: Route) {
  return (
    !s.archived &&
    s.caseId === caseId &&
    s.provider === route.provider &&
    s.connection === route.connection
  );
}

// Listing a workspace reads local headings only. The caller can reuse one
// owner-filtered list across all expanded cases in a search.
export async function listTopics(
  caseId: string,
  channels: Channel[],
  saved: Promise<SessionSummary[]>,
) {
  const results = await Promise.allSettled(
    channels.map(async ({ key, route }): Promise<TopicRow[]> => {
      if (route.kind) {
        return (await saved)
          .filter((row) => belongs(row, caseId, route))
          .map((row) => ({ channel: key, session: row.id, title: row.title, time: row.updated }));
      }
      const { rows } = await harness.history(caseId, route, true);
      return rows.map((row) => ({ ...row, channel: key }));
    }),
  );
  return {
    rows: topicRows(
      caseId,
      results.flatMap((r) => (r.status === 'fulfilled' ? r.value : [])),
    ),
    partial: results.some((r) => r.status === 'rejected'),
  };
}

export async function loadLinked(caseId: string, channel: Channel, session: string) {
  if (!channel.route.kind) return harness.load(caseId, channel.route, session, true);
  const listing = await modelHistory.list();
  if (!listing.some((s) => s.id === session && belongs(s, caseId, channel.route)))
    throw Error('会话已不可用');
  return { turns: await modelHistory.open(session) };
}

export function isQuestion(row: Entry) {
  return row.kind === 'user' && !row.answer;
}

// Slice by original user turns. Tool rows, approvals and generated artifacts
// stay attached to the originating driver, even when returning to it later.
export function timeline({ visits, frames }: Topic) {
  const offsets = new Map<string, number[]>();
  const previous = new Map<string, number>();
  for (const [key, frame] of frames) {
    const starts: number[] = [];
    frame.rows.forEach((e, i) => {
      if (isQuestion(e)) starts.push(starts.length ? i : 0);
    });
    offsets.set(key, starts);
  }
  return visits.flatMap((visit) => {
    const frame = frames.get(visit.channel);
    if (!frame || !sameAddress(frame, visit)) return [];
    const boundaries = offsets.get(visit.channel)!;
    const start = previous.get(visit.channel) ?? 0;
    previous.set(visit.channel, visit.end);
    if (start && boundaries[start] === undefined) return [];
    const rows = frame.rows.slice(boundaries[start] ?? 0, boundaries[visit.end]);
    return [{ ...frame, rows }];
  });
}

// This is the equivalent of selecting text and quoting it into the editor.
// The user can read, edit or delete the quote before sending. Never change a
// request payload or replay an earlier attachment, invocation or decision.
const quoteStart = '【引用上一轮问答】';
const quoteEnd = '【引用结束】';
export function lastExchange(rows: Entry[]) {
  let answer = '';
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i];
    if (row.kind === 'assistant' && !answer) answer = row.text?.trim() ?? '';
    if (!isQuestion(row)) continue;
    const text = row.text?.trim() ?? '';
    const question =
      text.startsWith(quoteStart) && text.includes(quoteEnd)
        ? text.slice(text.indexOf(quoteEnd) + quoteEnd.length).trim()
        : text;
    if (!question || !answer) return;
    const clip = (text: string, limit: number) => {
      const chars = Array.from(text);
      return chars.length > limit ? chars.slice(0, limit).join('') + '…' : text;
    };
    return [
      quoteStart,
      '问　' + clip(question, 450),
      '答　' + clip(answer, 900),
      quoteEnd,
      '',
      '',
    ].join('\n');
  }
}

export const generalChatId = '00000000-0000-0000-0000-000000000000';
