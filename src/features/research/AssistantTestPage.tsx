import { useEffect, useState } from 'react';
import type { Workspace } from '../../domain/types';
import { command } from '../../services/repository';
import { workspaceChanged } from '../../platform/syncActivity';
import CaseResearch from './CaseResearch';
import { officialChat } from '../../services/modelChat';

// The test launcher creates a separate portable workspace. Production cases are never seeded here.
const id = 'af46b9c9-2e64-45b8-b8ea-023798e70191';
export default function AssistantTestPage() {
  const [data, setData] = useState<Workspace | null>(null),
    [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    async function reload() {
      const next = await command('load_workspace', {});
      if (live) setData(next);
    }
    async function setup() {
      const location = await command('storage_info', {});
      if (
        location.portable &&
        /[\\/]zhihe-interactive(?:-v\d+)?[\\/]data$/i.test(location.dataDirectory)
      )
        await command('seed_example', { id });
      await reload();
    }
    const refresh = () => void reload().catch((e) => live && setError(String(e)));
    void setup().catch((e) => live && setError(String(e)));
    window.addEventListener(workspaceChanged, refresh);
    return () => {
      live = false;
      window.removeEventListener(workspaceChanged, refresh);
    };
  }, []);
  const item = data?.cases.find((c) => c.id === id && !c.deletedAt);
  return (
    <main className="ca-demo-page">
      {error && (
        <p role="alert" className="ca-error">
          {error}
        </p>
      )}
      {item && data && (
        <CaseResearch
          embedded
          item={item}
          data={data}
          save={command}
          entry={{ provider: officialChat.id, connection: officialChat.profile }}
        />
      )}
    </main>
  );
}
