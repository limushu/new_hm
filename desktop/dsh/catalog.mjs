// The picker must work before the first prompt. Use the upstream providers and
// registry here too, without starting a conversation or connecting a model.
import { restoreView, usageMeter, pendingMessages } from './session-view.mjs';
import { Context } from '@deepseek-ai/cordis';
import SkillRegistry from '@deepseek-ai/dsh-skill';
import * as Filesystem from '@deepseek-ai/dsh-skill-filesystem';
import * as Office from '@deepseek-ai/dsh-skill-office';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { writeSync } from 'node:fs';
const require = createRequire(import.meta.url);
const ctx = new Context();
async function readSkills() {
  await ctx.plugin(SkillRegistry);
  await ctx.plugin(Filesystem, {
    dshHome: process.env.DSH_HOME,
    customSkillDirs: [
      join(dirname(require.resolve('@deepseek-ai/dsh-agent-preset/package.json')), 'skills'),
    ],
    watch: false,
  });
  await ctx.plugin(Office, {
    pythonEnvironment: process.env.DSH_PRIMARY_RUNTIME ? 'workspace-dependencies' : 'user',
  });
  const all = await ctx.skills.list({ cwd: process.cwd() });
  const rows = all
    .filter((s) => s.invocation.userInvocable)
    .map(({ name, description }) => ({ name, description }));
  return rows;
}
try {
  const id = process.argv[2];
  writeSync(
    1,
    JSON.stringify(
      id
        ? await restoreView(process.env.DSH_HOME, usageMeter(id), pendingMessages())
        : await readSkills(),
    ),
  );
} finally {
  await ctx.fiber.dispose();
}
