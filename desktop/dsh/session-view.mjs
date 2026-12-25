import { inboxProjectionDefinition } from './inbox.mjs';

// The SDK persists inbox events even when a turn is stopped. Read the same
// projection as the agent loop. Keep paths in the host, expose basenames only.
export function pendingMessages() {
  let state = inboxProjectionDefinition.init();
  return {
    apply(event) {
      state = inboxProjectionDefinition.apply(state, event);
    },
    view(refs) {
      const items = [];
      for (const row of state.queues['next-turn']) {
        if (row.source.kind !== 'user') continue;
        const lines = row.content
          .filter((b) => b.type === 'text')
          .map((b) => b.text)
          .join('\n')
          .split('\n');
        const mentions = [];
        const files = [];
        while (/^@"(?:[a-z]:\/|\/)[^"\n]+"$/i.test(lines.at(-1) ?? '')) {
          const mention = lines.pop();
          mentions.unshift(mention);
          files.unshift(mention.slice(2, -1).split('/').at(-1));
        }
        if (mentions.length && !refs?.has(row.id)) {
          refs?.set(row.id, {
            mentions,
            attachments: files.map((name, i) => ({ name, key: row.id + ':' + i })),
          });
        }
        items.push({ message: row.id, text: lines.join('\n'), files });
      }
      return { type: 'inbox', items };
    },
  };
}

import { join } from 'node:path';
import { appendFileSync, readFileSync } from 'node:fs';
import { Context } from '@deepseek-ai/cordis';
// Only project public SDK events. A view is never replayed as commands or model input.
export function sessionView({ type, data, seq, time }) {
  if (type === 'action-cards/decision' && data.action === 'create_personalized_page')
    return {
      type: 'page-status',
      cardId: data.cardId,
      phase: data.phase,
      slot: data.data?.slot,
      bundleName: data.data?.bundleName,
      application: data.data?.application,
    };
  // The native present tool appends this durable event only after success.
  // Its resolved paths also cover nested calls, unlike parsing tool arguments.
  if (type === 'deliverables/presented' && Array.isArray(data?.files)) {
    const paths = data.files
      .map((file) => file?.path)
      .filter((path) => typeof path === 'string' && path.trim() && !/[\0\r\n]/.test(path));
    if (paths.length)
      return { type: 'entry', kind: 'artifacts', seq, time, paths: [...new Set(paths)] };
    return;
  }

  if (type === 'permission/preset') return { type: 'permission', text: data.preset };
  if (type === 'plan/mode') return { type: 'plan-mode', text: data.active ? 'on' : 'off' };
  if (type === 'goal/change')
    return {
      type: 'goal',
      goal: data.goal,
      // edit preserves the process-local activation. Restoring a session
      // disarms the live agent even when the durable phase remains active.
      activation:
        data.operation === 'edit'
          ? undefined
          : data.goal?.phase === 'active'
            ? 'armed'
            : 'disarmed',
      text: data.goal?.objective ?? '',
      status: data.goal?.phase ?? 'clear',
      reason: data.goal?.blockedReason?.message,
    };
}

// Use the projections shipped in the pinned SDK. The package entry registers a
// service, while the pure event reducers live next to it in lib/types.
const projections = await import(
  new URL('./types/usage-projection.js', import.meta.resolve('@deepseek-ai/dsh-token-meter')).href
).catch(() => null);
// The pinned adapter folds reasoning into output but omits its breakdown.
// Observe only terminal usage fields on the already-open SSE stream. Never
// modify or replay a chunk. The SDK remains the source for totals and retries.
export function observeUsage(record) {
  const decoder = new TextDecoder();
  let line = '',
    discard = false,
    done = false;
  function parse(raw) {
    if (!raw.startsWith('data:') || !raw.includes('reasoning_tokens')) return;
    try {
      const packet = JSON.parse(raw.slice(5));
      const usage = packet.response?.usage ?? packet.usage;
      const output = usage?.output_tokens ?? usage?.completion_tokens;
      const input = usage?.input_tokens ?? usage?.prompt_tokens;
      const details = usage?.output_tokens_details ?? usage?.completion_tokens_details;
      const reasoning = details?.reasoning_tokens;
      if (
        [input, output, reasoning].every((n) => Number.isSafeInteger(n) && n >= 0) &&
        reasoning <= output
      ) {
        done = true;
        record({ input, output, reasoning });
      }
    } catch {
      /* Invalid or incomplete usage never interrupts the response. */
    }
  }
  return (chunk) => {
    if (done) return;
    const lines = decoder.decode(chunk, { stream: !!chunk }).split('\n');
    for (let i = 0; i < lines.length && !done; i++) {
      const part = lines[i];
      if (line.length + part.length > 8 * 1024 * 1024) discard = true;
      if (!discard) line += part;
      if (i === lines.length - 1 && chunk) break;
      if (!discard) parse(line);
      line = '';
      discard = false;
    }
  };
}
export function usageMeter(root, home) {
  const samples = [];
  const recorded = new Map();
  // Numeric breakdowns only. Associate each sample with a settled SDK event,
  // including child sessions, so reloads and retries cannot double-count.
  const file = (dir) => join(dir, 'anjian-usage-' + root + '.jsonl');
  function breakdown(id, event, buckets) {
    const key = JSON.stringify([id, event.seq]);
    if (recorded.has(key)) return recorded.get(key);
    const input = buckets.uncachedInputTokens + buckets.cacheReadTokens + buckets.cacheWriteTokens;
    const pos = samples.findIndex(
      (s) =>
        (!s.session || s.session === id) && s.input === input && s.output === buckets.outputTokens,
    );
    if (pos === -1) return;
    const { reasoning } = samples.splice(pos, 1)[0];
    if (home) {
      try {
        appendFileSync(file(home), JSON.stringify([id, event.seq, reasoning]) + '\n');
      } catch {
        partial = true;
      }
    }
    return reasoning;
  }
  const totals = projections?.tokenUsageProjectionDefinition;
  const context = projections?.contextPressureProjectionDefinition;
  const sessions = new Map();
  let partial = !totals || !context;
  let start = -1,
    pressure = context?.init();
  const period = () => ({
    state: totals?.init(),
    compaction: { ...totals.wire.view(totals.init()) },
    compactionCalls: 0,
    calls: 0,
    retries: 0,
    tools: 0,
    failures: 0,
    reasoningTokens: 0,
    reasoningCalls: 0,
    lastReasoning: undefined,
  });
  function addReasoning(group, tokens) {
    if (tokens === undefined) return;
    group.reasoningTokens += tokens;
    group.reasoningCalls++;
  }
  function fold(group, event, readReasoning) {
    const { type, data } = event;
    // The SDK assistant projection only counts assistant settlements. A
    // compaction can call the same model independently between two attempts.
    // Keep its usage separate from the replaceable assistant step.
    if (type === 'compaction/summary' && data.llmStreamCall === true) {
      const usage = data.usage;
      const buckets = {
        uncachedInputTokens: usage?.inputTokens,
        cacheReadTokens: usage?.cacheReadTokens ?? 0,
        cacheWriteTokens: usage?.cacheWriteTokens ?? 0,
        outputTokens: usage?.outputTokens,
      };
      if (!Object.values(buckets).every((n) => Number.isSafeInteger(n) && n >= 0)) {
        partial = true;
        return;
      }
      for (const key of Object.keys(buckets)) group.compaction[key] += buckets[key];
      group.compactionCalls++;
      group.calls++;
      addReasoning(group, readReasoning(buckets));
      return;
    }
    if (type === 'tool/result') {
      group.tools++;
      if (data.message?.isError) group.failures++;
    }
    if (type === 'llm/retry-started') group.retries++;
    const before = group.state;
    group.state = totals.apply(before, event);
    const last = group.state.last;
    if (group.state === before || !last) return;
    const replace = last.turn === before.last?.turn && last.step === before.last?.step;
    if (!replace) group.calls++;
    else if (group.lastReasoning !== undefined) {
      group.reasoningTokens -= group.lastReasoning;
      group.reasoningCalls--;
    }
    group.lastReasoning = readReasoning(last.buckets);
    addReasoning(group, group.lastReasoning);
  }
  function push(id, event) {
    if (!totals || !context) return false;
    try {
      let s = sessions.get(id);
      if (!s) {
        s = { seq: -1, all: period(), recent: period() };
        sessions.set(id, s);
      }
      if (event.seq <= s.seq) return false;
      s.seq = event.seq;
      const { type, data, time } = event;
      const next = id === root && type === 'user/message' && data.source?.kind === 'user';
      if (next) {
        start = time;
        for (const value of sessions.values()) value.recent = period();
      }
      if (id === root) pressure = context.apply(pressure, event);
      let sample;
      const readReasoning = (buckets) => (sample ??= breakdown(id, event, buckets));
      fold(s.all, event, readReasoning);
      if (time >= start) fold(s.recent, event, readReasoning);
      return (
        next ||
        [
          'assistant/message',
          'assistant/attempt',
          'compaction/summary',
          'turn/end',
          'request/context',
          'tool/result',
          'llm/retry',
          'llm/retry-started',
        ].includes(type)
      );
    } catch {
      partial = true;
      return false;
    }
  }
  function summary(period) {
    const values = {
      uncachedInputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 0,
      calls: 0,
      childCalls: 0,
      compactionCalls: 0,
      reasoningTokens: 0,
      reasoningCalls: 0,
      retries: 0,
      tools: 0,
      failures: 0,
    };
    for (const [id, s] of sessions) {
      const group = s[period];
      const buckets = totals.wire.view(group.state);
      for (const k of Object.keys(buckets)) values[k] += buckets[k] + group.compaction[k];
      for (const k of [
        'calls',
        'compactionCalls',
        'retries',
        'tools',
        'failures',
        'reasoningTokens',
        'reasoningCalls',
      ])
        values[k] += group[k];
      if (id !== root) values.childCalls += group.calls;
    }
    return values;
  }
  function view() {
    if (!context || !totals) return { type: 'usage', usage: null };
    return {
      type: 'usage',
      usage: {
        session: summary('all'),
        turn: summary('recent'),
        context: context.wire.view(pressure),
        partial,
      },
    };
  }
  async function restore(home, visit) {
    try {
      for (const line of readFileSync(file(home), 'utf8').split('\n')) {
        if (!line) continue;
        const [id, seq, n] = JSON.parse(line);
        if (
          typeof id === 'string' &&
          Number.isSafeInteger(seq) &&
          Number.isSafeInteger(n) &&
          n >= 0
        )
          recorded.set(JSON.stringify([id, seq]), n);
      }
    } catch (e) {
      if (e.code !== 'ENOENT') partial = true;
    }
    const ctx = new Context();
    const seen = new Set();
    async function read(id, parent) {
      if (seen.has(id)) return;
      seen.add(id);
      const log = await ctx.sessionPersistence.open(id, 'read');
      const children = new Set();
      try {
        if (parent && (log.header.origin !== 'subagent' || log.header.parentSession !== parent)) {
          partial = true;
          return;
        }
        const { events } = await log.read(log.inheritedEventCount ?? 0);
        for (const event of events) {
          push(id, event);
          if (id === root) visit?.(event);
          if (event.type === 'subagent/catalog' && typeof event.data.childId === 'string')
            children.add(event.data.childId);
        }
      } finally {
        await log.close();
      }
      for (const child of children)
        await read(child, id).catch(() => {
          partial = true;
        });
    }
    try {
      const storage = await import('@deepseek-ai/dsh-session-persistence-jsonl');
      await ctx.plugin(storage, { root: join(home, 'sessions') });
      await read(root);
    } catch {
      partial = true;
    } finally {
      await ctx.fiber.dispose();
    }
  }
  return {
    push,
    view,
    restore,
    observe: (session) =>
      observeUsage((sample) => {
        samples.push({ ...sample, session });
        if (samples.length > 128) samples.shift();
      }),
  };
}

export async function restoreView(home, meter, inbox, refs) {
  const latest = new Map();
  await meter.restore(home, (event) => {
    inbox.apply(event);
    const row = sessionView(event);
    if (row?.type === 'goal') row.activation = 'disarmed';
    if (row)
      latest.set(
        row.type === 'entry'
          ? 'files:' + event.seq
          : row.type === 'page-status'
            ? 'page:' + row.cardId
            : row.type,
        row,
      );
  });
  return [...latest.values(), inbox.view(refs), meter.view()];
}
