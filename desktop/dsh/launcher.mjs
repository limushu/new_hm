// Use the same pinned package manager for the standard CLI and the settings panel.
// The SDK owns profile files, install checks, script approvals and reloads.
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';

const bin = join(dirname(createRequire(import.meta.url).resolve('pnpm')), 'bin', 'pnpm.mjs');
export const packageManager = {
  command: process.execPath,
  args: [bin],
  env: { PNPM_HOME: join(process.env.DSH_HOME, 'pnpm'), npm_config_update_notifier: 'false' },
};
if (import.meta.main) {
  const { runCli } = await import('@deepseek-ai/dsh/lib/bin.js');
  await runCli({ packageManager });
}
