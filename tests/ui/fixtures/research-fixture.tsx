import { createRoot } from 'react-dom/client';
import type { CaseFile, Workspace } from '../../../src/domain/types';
const calls: unknown[] = [];
Object.assign(window, {
  isTauri: true,
  researchCalls: calls,
  __TAURI_INTERNALS__: {
    invoke: async (name: string, args: Record<string, unknown>) => {
      if (name === 'research_status') return { installed: true, configured: true };
      if (name === 'research_thread') return null;
      if (name === 'research_model_status')
        return args.provider === 'deepseek' ? 'synthetic-chat' : null;
      if (name === 'research_tools')
        return {
          connection: 'fixture',
          tools: [
            {
              name: 'dispatch_task',
              description: '',
              inputSchema: {
                type: 'object',
                properties: { question: { type: 'string' } },
                required: ['question'],
              },
            },
          ],
        };
      if (name === 'research_call' || name === 'research_answer') {
        calls.push({ name, args });
        return '虚构研究答复，请核验。';
      }
      throw Error('Unexpected ' + name);
    },
  },
});
const CaseResearch = (await import('../../../src/features/research/CaseResearch')).default;
createRoot(document.getElementById('root')!).render(
  <CaseResearch
    item={{ id: 'case-fixture', title: '不应披露的案名' } as CaseFile}
    data={{ materials: [] } as unknown as Workspace}
    save={async (name, args) => {
      calls.push({ name, args });
      return undefined as never;
    }}
  />,
);
