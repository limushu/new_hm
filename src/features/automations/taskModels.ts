import { modelChat, officialChat } from '../../services/modelChat';
import { agentTasks } from '../../platform/agentTasks';
import { labels } from '../research/research';
import type { Provider } from '../../services/research';

export function taskProviderName(provider: string) {
  return provider === officialChat.id
    ? officialChat.label
    : labels[provider as Provider] || provider;
}

export function taskModelName(provider: string, model?: string | null) {
  return provider === officialChat.id ? '主站自动选择' : model || '原任务连接';
}

export async function taskProviders(digest: boolean) {
  return Promise.all(
    (await agentTasks.providers(digest)).map(async (provider) => {
      const name = taskProviderName(provider);
      try {
        return { provider, name, access: await modelChat.status(provider), issue: false };
      } catch {
        return { provider, name, access: null, issue: true };
      }
    }),
  );
}
