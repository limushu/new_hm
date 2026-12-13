import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { identityMigrationSql } from './identity-migration.mjs';
import { projectIdentityConfig } from './identity-config.mjs';
import { identityProjectReadiness } from './identity-project-readiness.mjs';

if (!process.argv.includes('--apply')) {
  console.log(
    'Dry run: prepare account catalog, SMS and WeChat delivery schemas, functions and scheduler.',
  );
} else {
  const root = resolve(import.meta.dirname, '..');
  const config = projectIdentityConfig(
    JSON.parse(readFileSync(resolve(root, 'supabase/client.public.json'), 'utf8')),
  );
  const project = process.env.SUPABASE_PROJECT_REF || config.projectRef;
  const access = process.env.SUPABASE_ACCESS_TOKEN;
  if (!project || !/^[a-z0-9]{20}$/.test(project) || !access)
    throw new Error('Set SUPABASE_PROJECT_REF and SUPABASE_ACCESS_TOKEN before deployment');
  if (project !== config.projectRef)
    throw new Error('Deployment target must match the reviewed public client project');
  const migrations = [
    '202611160001_account_catalog',
    '202612130001_digest_sms',
    '202612130002_digest_wechat',
  ];
  const query = migrations
    .map((name) =>
      identityMigrationSql(
        readFileSync(resolve(root, 'supabase/migrations/' + name + '.sql'), 'utf8'),
        name.split('_')[0],
      ),
    )
    .join('\n');
  const response = await fetch(`https://api.supabase.com/v1/projects/${project}/database/query`, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(60000),
    headers: { authorization: `Bearer ${access}`, 'content-type': 'application/json' },
    body: JSON.stringify({ query, read_only: false }),
  });
  if (!response.ok)
    throw new Error(
      `Account migration failed (HTTP ${response.status}); inspect the project schema before retrying. No existing data was reset.`,
    );
  console.log('Account catalog migration applied or already present.');
  await identityProjectReadiness({ projectRef: project, token: access, initializeSmsProof: true });
  for (const functionName of ['delete-account', 'digest-sms', 'digest-wechat']) {
    const result = spawnSync(
      process.platform === 'win32' ? 'npx.cmd' : 'npx',
      [
        '--yes',
        'supabase@3.1.0',
        'functions',
        'deploy',
        functionName,
        '--use-api',
        '--no-verify-jwt',
        `--remote=${project}`,
        '--yes',
      ],
      { cwd: root, stdio: 'inherit', env: process.env },
    );
    if (result.error || result.status !== 0)
      throw new Error(
        'Edge Function deployment failed. Catalog migration remains applied and can be retried.',
      );
  }
  const schedule = readFileSync(
    resolve(root, 'supabase/digest-wechat-cron.sql'),
    'utf8',
  ).replaceAll('__PROJECT_REF__', project);
  const cron = await fetch(`https://api.supabase.com/v1/projects/${project}/database/query`, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(60000),
    headers: { authorization: `Bearer ${access}`, 'content-type': 'application/json' },
    body: JSON.stringify({ query: schedule, read_only: false }),
  });
  if (!cron.ok)
    throw Error(
      `WeChat scheduler deployment failed (HTTP ${cron.status}); re-run the hosted deployment.`,
    );
  const statusPath = resolve(root, 'artifacts/identity/status.json');
  if (existsSync(statusPath)) {
    const status = JSON.parse(readFileSync(statusPath, 'utf8'));
    Object.assign(status, {
      projectRef: config.projectRef,
      status: 'backend-deployed-client-integration-pending',
      backendSchemaDeployed: true,
      deleteFunctionDeployed: true,
      smsFunctionDeployed: true,
      wechatFunctionDeployed: true,
      wechatRealDeliveryVerified: false,
    });
    writeFileSync(statusPath, JSON.stringify(status, null, 2) + '\n');
  }
  console.log(
    'Hosted reminder functions and scheduler deployed. Check provider permissions, approved templates and real-device receipts before enabling general delivery.',
  );
}
