import { setTimeout as delay } from 'node:timers/promises';
import { randomBytes } from 'node:crypto';

const smsSecrets = [
  'TENCENT_SMS_SECRET_ID',
  'TENCENT_SMS_SECRET_KEY',
  'TENCENT_SMS_APP_ID',
  'TENCENT_SMS_SIGN',
  'TENCENT_SMS_OTP_TEMPLATE',
  'TENCENT_SMS_DIGEST_TEMPLATE',
  'DIGEST_SMS_OTP_SECRET',
];

export async function identityProjectReadiness(
  { projectRef, token, resumePaused = false, initializeSmsProof = false },
  http = fetch,
  wait = delay,
) {
  const result = { managementAccess: 'missing', projectStatus: null, missingSmsSecrets: null };
  if (!token) {
    if (resumePaused || initializeSmsProof) throw Error('Project management access is required');
    return result;
  }
  if (!/^[a-z0-9]{20}$/.test(projectRef)) throw Error('Invalid hosted project');
  const origin = `https://api.supabase.com/v1/projects/${projectRef}`;
  const request = (path = '', method = 'GET', body) =>
    http(origin + path, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
    });
  async function readProject() {
    const response = await request();
    if (!response.ok) {
      result.managementAccess = `rejected-${response.status}`;
      result.projectStatus = null;
      return;
    }
    const project = await response.json();
    result.managementAccess = project.id === projectRef ? 'ready' : 'project-mismatch';
    result.projectStatus = result.managementAccess === 'ready' ? project.status : null;
  }
  await readProject();
  if (resumePaused && result.managementAccess !== 'ready')
    throw Error(`Cannot recover the configured project (${result.managementAccess})`);
  if (resumePaused && result.projectStatus === 'INACTIVE') {
    const response = await request('/restore', 'POST');
    if (!response.ok) throw Error(`Resuming the existing project failed (HTTP ${response.status})`);
    console.log('Supabase accepted a resume request for the configured, paused project.');
  }
  const starting = ['INACTIVE', 'RESTORING', 'COMING_UP', 'ACTIVE_UNHEALTHY'];
  for (
    let attempt = 0;
    resumePaused && starting.includes(result.projectStatus) && attempt < 36;
    attempt++
  ) {
    await wait(10000);
    await readProject();
  }
  if (initializeSmsProof && result.projectStatus !== 'ACTIVE_HEALTHY')
    throw Error('The configured identity project must be healthy to initialize SMS verification');
  if (result.projectStatus === 'ACTIVE_HEALTHY') {
    const response = await request('/secrets');
    if (response.ok) {
      const names = new Set((await response.json()).map((entry) => entry.name));
      const proofSecret = 'DIGEST_SMS_OTP_SECRET';
      if (initializeSmsProof && !names.has(proofSecret)) {
        const created = await request('/secrets', 'POST', [
          { name: proofSecret, value: randomBytes(32).toString('base64url') },
        ]);
        if (!created.ok)
          throw Error(`Initializing SMS verification failed (HTTP ${created.status})`);
        names.add(proofSecret);
      }
      result.missingSmsSecrets = smsSecrets.filter((name) => !names.has(name));
    } else if (initializeSmsProof)
      throw Error(`Checking SMS configuration failed (HTTP ${response.status})`);
  }
  return result;
}
