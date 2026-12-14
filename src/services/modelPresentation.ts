import { chatGptPlan } from './modelChat';

type ModelActions = {
  refreshWindow?: () => Promise<boolean>;
  usage?: () => Promise<void>;
};

const actions: Record<string, ModelActions | undefined> = {
  chatgpt: {
    usage: chatGptPlan.usage,
    async refreshWindow() {
      if ((await chatGptPlan.settings()).catalogMetadataCurrent !== false) return false;
      await chatGptPlan.models();
      return true;
    },
  },
};

export function modelActions(provider: string): ModelActions {
  return actions[provider] ?? {};
}
