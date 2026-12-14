import { modelChat } from '../../services/modelChat';
import { agentTasks } from '../../platform/agentTasks';
import { labels, type Provider } from '../research/research';

export async function connectedTaskModels() {
  const providers = await agentTasks.providers();
  const profiles = await Promise.allSettled(
    providers.map(async (provider) => {
      const access = await modelChat.status(provider);
      return access.status === 'ready' && access.connection
        ? {
            provider,
            connection: access.connection,
            name: access.model || labels[provider as Provider] || provider,
          }
        : null;
    }),
  );
  return profiles.flatMap((row) => (row.status === 'fulfilled' && row.value ? [row.value] : []));
}
