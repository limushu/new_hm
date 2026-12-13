import { mkdirSync, copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const output = resolve(process.argv[2] ?? join(root, 'artifacts/identity'));
mkdirSync(output, { recursive: true });
const files = [
  ['supabase/client.public.json', 'client.public.json'],
  ['supabase/migrations/202611160001_account_catalog.sql', 'account-catalog.sql'],
  ['supabase/functions/delete-account/handler.ts', 'delete-account/handler.ts'],
  ['supabase/functions/delete-account/index.ts', 'delete-account/index.ts'],
  ['supabase/migrations/202612130001_digest_sms.sql', 'digest-sms.sql'],
  ['supabase/functions/digest-sms/handler.ts', 'digest-sms/handler.ts'],
  ['supabase/functions/digest-sms/tencent.ts', 'digest-sms/tencent.ts'],
  ['supabase/functions/digest-sms/index.ts', 'digest-sms/index.ts'],
  ['supabase/migrations/202612130002_digest_wechat.sql', 'digest-wechat.sql'],
  ['supabase/digest-wechat-cron.sql', 'digest-wechat-cron.sql'],
  ...['callback', 'channel', 'handler', 'index'].map((name) => [
    `supabase/functions/digest-wechat/${name}.ts`,
    `digest-wechat/${name}.ts`,
  ]),
  ['docs/managed-identity.md', 'READ-ME.zh-CN.md'],
];
for (const [source, destination] of files) {
  const path = join(output, destination);
  mkdirSync(resolve(path, '..'), { recursive: true });
  if (source.endsWith('.md')) {
    const links = new Map(files);
    const content = readFileSync(join(root, source), 'utf8').replace(
      /\]\(([^)]+)\)/g,
      (match, target) => {
        if (/^(?:[a-z][a-z0-9+.-]*:|#|\/)/i.test(target)) return match;
        const repositoryPath = relative(
          root,
          resolve(dirname(join(root, source)), target),
        ).replaceAll('\\', '/');
        return `](${links.get(repositoryPath) ?? `https://github.com/limushu/new_hm/blob/main/${repositoryPath}`})`;
      },
    );
    writeFileSync(path, content);
  } else copyFileSync(join(root, source), path);
}
const packageJson = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
writeFileSync(
  join(output, 'status.json'),
  JSON.stringify(
    {
      version: packageJson.version,
      status: 'prepared-not-deployed',
      providers: ['apple', 'google', 'azure'],
      storesCaseContent: false,
      realLoginVerified: false,
      cloudSyncAvailable: false,
    },
    null,
    2,
  ) + '\n',
);
console.log(
  'Prepared hosted identity deployment material. No project, account, provider login or cloud sync has been activated.',
);
