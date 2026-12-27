import { useEffect, useState } from 'react';
import { AssistantConnections } from '../../services/assistantConnections';
import { harness, type Route } from '../../services/dsh';
import { modelChat, officialChat } from '../../services/modelChat';
import { nativeRuntime } from '../../services/repository';
import { generalChatId } from './caseAssistant';
import {
  modelProfile,
  primaryModels,
  type ModelProfile,
  type ModelProvider,
} from '../../services/research';

export function chatProvider(id?: string) {
  return primaryModels.find((p) => p === id);
}
export type AssistantProfile = ModelProfile & { historyScope?: string; canPrepare?: boolean };

export async function bindProfile(
  caseId: string,
  installed: boolean,
  provider: ModelProvider,
  profile: ModelProfile | null,
): Promise<AssistantProfile | null> {
  if (!installed || !profile) return profile;
  const { model, connection } = profile;
  return {
    ...profile,
    ...(await harness.historyScope(caseId, { provider, model, connection })),
  };
}

export const primaryPreference = 'anjian.assistant.primaryProvider';
export function savedPrimary() {
  try {
    return localStorage.getItem(primaryPreference);
  } catch {
    return null;
  }
}

export const effortLabels: Record<string, string> = {
  none: '关闭',
  minimal: '最低',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '极高',
  max: '最大',
};

export function effortPreferenceKey(route: Route) {
  return JSON.stringify(['assistant.effort', route.provider, route.connection, route.model]);
}

export function savedEffort(key: string) {
  try {
    return localStorage.getItem(key) ?? '';
  } catch {
    return '';
  }
}

export function assistantScope(
  id: string,
  route: Route,
  historyScope?: string,
  sessionId?: string,
) {
  return JSON.stringify([
    id,
    route.provider,
    route.kind ?? 'agent',
    !route.kind || (route.kind === 'direct' && historyScope) ? historyScope : route.connection,
    ...(route.kind === 'direct' && sessionId ? [sessionId] : []),
  ]);
}

// Probe only local capability and connection metadata. Never open a website,
// examine a transcript or load a tool catalog to predict the user's next action.
export async function standbyRoute(caseId: string) {
  const selected = savedPrimary();
  if (selected === officialChat.id || selected === 'zhihe' || !(await harness.installed())) return;
  const preferred = chatProvider(selected ?? undefined);
  for (const provider of preferred ? [preferred] : primaryModels) {
    if (
      provider === 'chatgpt' &&
      !(await modelChat.catalog()).some(([id, c]) => id === provider && c.installed)
    )
      continue;
    const profile = await modelProfile(provider);
    if (!profile) continue;
    const { model, connection, windowTokens } = profile;
    const route: Route = { provider, model, connection, windowTokens };
    const { historyScope, canPrepare } = await harness.historyScope(caseId, route);
    if (!canPrepare) return;
    const effort = savedEffort(effortPreferenceKey(route));
    if (Object.hasOwn(effortLabels, effort) && profile.reasoningEfforts?.includes(effort))
      route.reasoningEffort = effort;
    return { route, scope: assistantScope(caseId, route, historyScope) };
  }
}

// One owner per surface. Opening the UI cancels only outstanding discovery;
// the matching chat claims an in-flight or prepared process in connect().
export function useAssistantStandby(caseId: string | undefined, opened: boolean) {
  const [connections] = useState(() => new AssistantConnections(harness));
  useEffect(() => () => connections.discardStandby(), [caseId, connections]);
  useEffect(() => {
    if (!nativeRuntime || !caseId || opened) return;
    let live = true;
    const timer = setTimeout(
      () => {
        if (document.hidden) return;
        void standbyRoute(caseId)
          .then((target) => {
            if (live && !document.hidden && target)
              connections.prime(caseId, target.route, target.scope);
          })
          .catch(() => {
            // A normal foreground open checks configuration afresh and reports errors.
          });
      },
      caseId === generalChatId ? 2500 : 240,
    );
    const hide = () => {
      if (document.hidden) connections.discardStandby();
    };
    document.addEventListener('visibilitychange', hide);
    return () => {
      live = false;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', hide);
    };
  }, [caseId, opened, connections]);
  return connections;
}
