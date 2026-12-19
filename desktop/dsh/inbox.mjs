// From @deepseek-ai/dsh-agent-loop/src/inbox.ts (0.3.0-rc.2), MIT. Projection only.
import { z } from 'zod';
const messages = z
  .array(
    z.custom(
      (value) =>
        typeof value === 'object' && value !== null && typeof Reflect.get(value, 'id') === 'string',
    ),
  )
  .readonly();
const inboxProjectionSchema = z
  .object({
    'next-turn': messages,
    'next-step': messages,
  })
  .readonly();
const inboxClaimSchema = z
  .object({
    pending: messages,
    interrupted: messages,
  })
  .readonly();
const inboxStateSchema = z
  .object({
    queues: inboxProjectionSchema,
    claim: inboxClaimSchema,
  })
  .readonly();
function spliceQueue(inbox, splice, removedCount) {
  const { target, start, inserted } = splice;
  const queue = inbox[target].slice();
  const removed = queue.splice(start, removedCount, ...inserted);
  const queues = {
    ...inbox,
    [target]: queue,
  };
  const ids = new Set();
  for (const pending of [queues['next-turn'], queues['next-step']]) {
    for (const { id } of pending) {
      if (ids.has(id)) throw new Error(`message "${id}" is already pending`);
      ids.add(id);
    }
  }
  return {
    queues,
    removed,
  };
}
function foldInboxSplice(state, event) {
  const { data: splice, seq } = event;
  try {
    const { start, target, inserted, outcome } = splice;
    const removedCount = splice.removedCount ?? 0;
    const length = state.queues[target].length;
    if (
      !Number.isSafeInteger(start) ||
      start < 0 ||
      start > length ||
      !Number.isSafeInteger(removedCount) ||
      removedCount < 0 ||
      start + removedCount > length
    ) {
      throw new Error('invalid inbox splice');
    }
    const { queues, removed } = spliceQueue(state.queues, splice, removedCount);
    if (removed.length === 0)
      return {
        ...state,
        queues,
      };
    const { claim } = state;
    if (outcome !== 'canceled') {
      return {
        queues,
        claim: {
          ...claim,
          pending: [...claim.pending, ...removed],
        },
      };
    }
    const discarded = new Set(removed.map((message) => message.id));
    for (const { id } of inserted) discarded.delete(id);
    const keep = (message) => !discarded.has(message.id);
    return {
      queues,
      claim: {
        pending: claim.pending.filter(keep),
        interrupted: claim.interrupted.filter(keep),
      },
    };
  } catch (error) {
    throw new Error(`invalid persisted inbox splice at session seq ${seq}`, {
      cause: error,
    });
  }
}
function toInboxWireState(state) {
  return state;
}
export const inboxProjectionDefinition = {
  key: 'inbox',
  stateSchema: inboxStateSchema,
  init: () => ({
    queues: {
      'next-turn': [],
      'next-step': [],
    },
    claim: {
      pending: [],
      interrupted: [],
    },
  }),
  apply(state, event) {
    switch (event.type) {
      case 'agent/inbox/spliced':
        return foldInboxSplice(state, event);
      case 'step/start':
        if (state.claim.pending.length === 0) return state;
        return {
          ...state,
          claim: {
            ...state.claim,
            pending: [],
          },
        };
      case 'turn/end': {
        const { pending, interrupted } = state.claim;
        if (pending.length === 0 && interrupted.length === 0) return state;
        return {
          ...state,
          claim: {
            pending: [],
            interrupted: event.data.reason.kind === 'interrupted' ? pending : [],
          },
        };
      }
      case 'session/end-seed': {
        const { pending, interrupted } = state.claim;
        if (event.data.inherited !== true || (pending.length === 0 && interrupted.length === 0))
          return state;
        return {
          ...state,
          claim: {
            pending: [],
            interrupted: [],
          },
        };
      }
      default:
        return state;
    }
  },
  wire: {
    viewSchema: inboxProjectionSchema,
    view: ({ queues }) => toInboxWireState(queues),
  },
  stateVersion: 3,
};
