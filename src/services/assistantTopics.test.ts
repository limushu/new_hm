import { afterEach, expect, test, vi } from 'vitest';
import type { Entry } from './dsh';
import {
  channelFor,
  lastExchange,
  recordVisit,
  savedVisits,
  saveVisits,
  timeline,
  topicRows,
  type Visit,
} from './assistantTopics';

const sdk = { channel: 'sdk', session: 'one' };
const site = { channel: 'site', session: 'two' };
const message = (kind: Entry['kind'], text: string): Entry => ({
  type: 'entry',
  kind,
  text,
  time: 1,
});
const turns = [
  message('user', '问题一'),
  message('tool', '工具信息'),
  { ...message('user', '互动答复'), answer: true },
  message('assistant', '回答一'),
  message('user', '问题三'),
  message('assistant', '回答三'),
];
const website = [message('user', '问题二'), message('assistant', '回答二')];
const visits = [
  { ...sdk, end: 1 },
  { ...site, end: 1 },
  { ...sdk, end: 2 },
];

afterEach(() => vi.unstubAllGlobals());

test('route identity uses account scope across model changes', () => {
  const model = { provider: 'chatgpt', model: 'a', connection: 'route-a' };
  const next = { ...model, model: 'b', connection: 'route-b' };
  expect(channelFor(model, 'account').key).toBe(channelFor(next, 'account').key);
  expect(channelFor(model, 'account').key).not.toBe(channelFor(model, 'other').key);
});

test('dialogue order does not depend on timestamps or additional choice answers', () => {
  let refs: Visit[] = [];
  for (const v of visits) refs = recordVisit(refs, v, v.end);
  expect(recordVisit(refs, site, 1)).toBe(refs);
  expect(refs).toEqual(visits);
  const parts = timeline({
    visits: refs,
    frames: new Map([
      [sdk.channel, { ...sdk, rows: turns }],
      [site.channel, { ...site, rows: website }],
    ]),
  });
  expect(parts.flatMap((p) => p.rows)).toEqual([
    ...turns.slice(0, 4),
    ...website,
    ...turns.slice(4),
  ]);
  expect(lastExchange(parts[0].rows)).not.toMatch(/工具信息|互动答复/);
  expect(lastExchange([message('user', '未完成')])).toBeUndefined();
});

test('local membership is case scoped, only resolves visible records and never groups by title', () => {
  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key),
    setItem: (k: string, v: string) => storage.set(k, v),
  });
  saveVisits('A', visits);
  expect(savedVisits('A', site)).toEqual(visits);
  expect(savedVisits('B', site)).toEqual([]);
  expect(savedVisits('A', { ...sdk, channel: 'different' })).toEqual([]);
  const records = [
    { ...sdk, title: '相同标题', time: 5 },
    { ...site, title: '网页', time: 4 },
    { ...site, session: 'unrelated', title: '相同标题', time: 1 },
  ];
  expect(topicRows('A', records)).toEqual([records[0], records[2]]);
  expect(topicRows('B', records)).toEqual(records);
  expect(topicRows('A', records.slice(1))).toEqual(records.slice(1));
  for (const key of storage.keys()) storage.set(key, 'bad-index');
  expect(topicRows('A', records)).toEqual(records);
});
