import { useLayoutEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import {
  InputTriggerController,
  type InputTriggerControllerDeps,
} from '@deepseek-ai/dsh-client-ui-input-trigger/src/client/controller.ts';
import type {
  InputTriggerSource,
  InputTriggerPick,
  InputTriggerCandidate,
} from '@deepseek-ai/dsh-client-ui-input-trigger/src/types.ts';
import { zh as menuZh } from '@deepseek-ai/dsh-client-ui-input-trigger/src/client/locales.ts';
import { zh as commands } from '@deepseek-ai/dsh-client-ui-commands/src/client/locales.ts';
import { TextSearchIndex } from '@deepseek-ai/dsh-util-text-search';
import { MenuView } from '../../../../desktop/dsh/ui/MenuView';
import { sectionRows } from '../../../../desktop/dsh/ui/command-sections';
import type { MenuItem } from './ComposerMenu';

type Span = { start: number; end: number; draftRev: number };
type Bindings = {
  commands: () => MenuItem[];
  skills: () => Promise<MenuItem[]>;
  references: () => MenuItem[];
  choose: (item: MenuItem, span: Span) => void;
  insert: (text: string, span: Span) => void;
};
function connect(session: string, get: () => Bindings) {
  // The controller owns hit detection, request generations, dismissals, highlighting
  // and key arbitration. Keep material IDs in the binding, outside the visible row.
  const items = new WeakMap<InputTriggerCandidate, MenuItem>();
  const select = ({ candidate, span }: InputTriggerPick) => {
    const item = items.get(candidate);
    if (item && !item.disabled) get().choose(item, span);
    return 'handled' as const;
  };
  const sources: InputTriggerSource[] = [
    {
      trigger: '/',
      name: 'command',
      showGroupTitle: false,
      async candidates(_, req) {
        const rows = get()
          .commands()
          .filter((row) => !(req.position !== 'leading' && row.name === 'goal'));
        const visible =
          req.query === ''
            ? sectionRows(rows, (key) => commands[key])
            : new TextSearchIndex(rows, (row) => ({ fuzzy: [row.name, row.label] })).search(
                req.query,
              );
        for (const value of visible) {
          const item = rows.find((r) => r.name === value.name);
          if (item) items.set(value, item);
        }
        return visible;
      },
      onPick: select,
    },
    {
      trigger: '/',
      name: 'skill',
      order: 2,
      async candidates(_, { query, signal }) {
        const skills = await get().skills();
        if (signal.aborted) return [];
        return new TextSearchIndex(skills, (skill) => ({ fuzzy: [skill.label] }))
          .search(query)
          .map((item) => ({ name: item.label, description: item.description }));
      },
      onPick({ candidate }) {
        // Plain-text-reference decision (web-input-machine note): the pick
        // lands plain text and the prompt ships the same
        // literal. Determinism lives host-side — the host's
        // pre-step boundary (dsh-tool-skill) recognizes the leading /name and
        // injects the rendered body for every entry point. A name shared with a
        // host command still resolves to the command: adjudication claims the
        // line client-side before it ever becomes a prompt.
        return { text: `/${candidate.name} ` };
      },
    },
    ...['材料', '案件'].map(
      (section): InputTriggerSource => ({
        trigger: '@',
        name: section,
        async candidates(_, { query }) {
          const refs = get()
            .references()
            .filter((r) => r.section === section);
          return new TextSearchIndex(refs, (r) => ({ fuzzy: [r.label, r.description] }))
            .search(query)
            .map((item) => {
              const candidate = {
                name: item.label,
                description: item.description,
                icon: item.icon,
              };
              items.set(candidate, item);
              return candidate;
            });
        },
        onPick: select,
      }),
    ),
  ];
  // The mounted SDK does not create a second Web application. Bind the one
  // scoped plain-text insertion event used by the upstream skill source.
  const actx = {
    bail(_: unknown, event: string, payload: { text: string; span: Span }) {
      if (event !== 'slash/input-insert-text') return false;
      get().insert(payload.text, payload.span);
      return true;
    },
  } as InputTriggerControllerDeps['actx'];
  return new InputTriggerController({
    actx,
    sessionId: session as InputTriggerControllerDeps['sessionId'],
    roster: {
      all: () => sources,
      sources: (trigger) => sources.filter((s) => s.trigger === trigger),
    },
  });
}

export function useTriggers(session: string, draft: string, bindings: Bindings) {
  const latest = useRef(bindings);
  const doc = useRef({ draft, rev: 0 });
  const control = useMemo(() => connect(session, () => latest.current), [session]);
  useLayoutEffect(() => {
    latest.current = bindings;
    if (doc.current.draft !== draft) {
      doc.current = { draft, rev: doc.current.rev + 1 };
      control.dismiss();
    }
  });
  useLayoutEffect(() => () => control.dismiss(), [control]);
  const state = useSyncExternalStore(
    (f) => control.menu.subscribe(f),
    () => control.menu.getSnapshot(),
  );
  const launcher = useSyncExternalStore(
    (f) => control.launcher.subscribe(f),
    () => control.launcher.getSnapshot(),
  );
  function toggleSource(source: 'command' | 'skill', el: HTMLTextAreaElement | null) {
    const start = el?.selectionStart ?? draft.length;
    const end = el?.selectionEnd ?? start;
    control.toggleSource(source, {
      trigger: '/',
      query: '',
      quoted: false,
      position: draft.slice(0, start).trim() === '' ? 'leading' : 'inline',
      span: { start, end, draftRev: doc.current.rev },
    });
  }
  function track(text: string, caret: number, frozen = false) {
    if (doc.current.draft !== text) doc.current = { draft: text, rev: doc.current.rev + 1 };
    control.track(text, caret, { tier: frozen ? 'frozen' : 'plain' }, doc.current.rev);
  }
  return {
    track,
    launcher,
    toggleSource,
    valid: (span: Span) => span.draftRev === doc.current.rev && doc.current.draft === draft,
    open: state.open,
    slash: state.open && state.hit?.trigger === '/',
    dismiss: () => control.dismiss(),
    arbitrate: (key: Parameters<InputTriggerController['arbitrate']>[0]) =>
      control.arbitrate(key, false) !== 'pass',
    refresh: () => control.refreshOpenMenu(),
    view: (
      <MenuView
        menu={control.menu}
        headers={control.headers}
        onPick={(...args) => control.pick(...args)}
        onCrumb={(...args) => control.pickCrumb(...args)}
        onDismiss={() => control.dismiss()}
        onHover={(...args) => control.hover(...args)}
        t={(key) => menuZh[key] ?? key}
      />
    ),
  };
}
