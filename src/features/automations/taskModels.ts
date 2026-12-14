import { modelChat } from '../../services/modelChat';
import { agentTasks } from '../../platform/agentTasks';
import { labels, type Provider } from '../research/research';

export async function taskProviders() {
  return Promise.all(
    (await agentTasks.providers()).map(async (provider) => {
      const name = labels[provider as Provider] || provider;
      try {
        return { provider, name, access: await modelChat.status(provider), issue: false };
      } catch {
        return { provider, name, access: null, issue: true };
      }
    }),
  );
}
