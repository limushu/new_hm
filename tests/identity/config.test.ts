import { expect, test } from 'vitest';
import { identityConfig, projectIdentityConfig } from '../../scripts/identity-config.mjs';
import { identityProjectReadiness } from '../../scripts/identity-project-readiness.mjs';
import {
  identityAuthPatch,
  nativeAuthCallback,
  windowsAuthCallback,
} from '../../scripts/identity-auth-config.mjs';

test('未配置托管服务时不宣告登录可用；只接受公开客户端 key', () => {
  expect(identityConfig({})).toEqual({ configured: false });
  const origin = 'https://project.supabase.co';
  const key = 'sb_publishable_abcdefghijklmnopqrstuvwxyz0123456789';
  expect(identityConfig({ ANJIAN_AUTH_URL: origin, ANJIAN_AUTH_PUBLIC_KEY: key })).toEqual({
    configured: true,
    origin,
    publicKey: key,
  });
  const jwt = (role: string) =>
    `header.${Buffer.from(JSON.stringify({ role })).toString('base64url')}.signature`;
  expect(
    identityConfig({ ANJIAN_AUTH_URL: origin, ANJIAN_AUTH_PUBLIC_KEY: jwt('anon') }),
  ).toMatchObject({ configured: true });
  for (const secret of [
    'sb_secret_do-not-bundle',
    jwt('service_role'),
    jwt('authenticated'),
    'private-key',
  ]) {
    expect(() =>
      identityConfig({ ANJIAN_AUTH_URL: origin, ANJIAN_AUTH_PUBLIC_KEY: secret }),
    ).toThrow('cannot be bundled');
  }
  for (const url of [
    'http://project.supabase.co',
    'https://user:password@project.supabase.co',
    'https://project.supabase.co/auth/v1',
    'https://project.supabase.co?key=secret',
  ]) {
    expect(() => identityConfig({ ANJIAN_AUTH_URL: url, ANJIAN_AUTH_PUBLIC_KEY: key })).toThrow(
      'HTTPS origin',
    );
  }
  expect(() => identityConfig({ ANJIAN_AUTH_URL: origin })).toThrow('needs both');
});

test('部署目标与公开客户端配置必须指向同一项目', () => {
  const key = 'sb_publishable_abcdefghijklmnopqrstuvwxyz0123456789';
  const ref = 'abcdefghijklmnopqrst';
  expect(
    projectIdentityConfig({ projectRef: ref, url: `https://${ref}.supabase.co`, publicKey: key }),
  ).toMatchObject({ projectRef: ref, configured: true });
  expect(() =>
    projectIdentityConfig({ projectRef: ref, url: 'https://other.supabase.co', publicKey: key }),
  ).toThrow('do not match');
  expect(() =>
    projectIdentityConfig({ projectRef: '', url: `https://${ref}.supabase.co`, publicKey: key }),
  ).toThrow('explicit project reference');
});

test('公开域名离线时仍可核对暂停状态，只有显式恢复才发送一次恢复请求', async () => {
  const projectRef = 'abcdefghijklmnopqrst';
  const options = { projectRef, token: 'test-token' };
  const calls: string[] = [];
  const states = ['INACTIVE', 'INACTIVE', 'RESTORING', 'ACTIVE_HEALTHY'];
  const request = async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname;
    calls.push(`${init.method} ${path}`);
    if (path.endsWith('/restore')) return Response.json({});
    if (path.endsWith('/secrets'))
      return Response.json([{ name: 'TENCENT_SMS_APP_ID', value: 'private-test-value' }]);
    return Response.json({ id: projectRef, status: states.shift() });
  };
  expect(await identityProjectReadiness(options, request)).toMatchObject({
    projectStatus: 'INACTIVE',
    missingSmsSecrets: null,
  });
  expect(calls).toEqual([`GET /v1/projects/${projectRef}`]);
  const ready = await identityProjectReadiness(
    { ...options, resumePaused: true },
    request,
    async () => {},
  );
  expect(ready.projectStatus).toBe('ACTIVE_HEALTHY');
  expect(calls.filter((call) => call.startsWith('POST'))).toEqual([
    `POST /v1/projects/${projectRef}/restore`,
  ]);
  expect(ready.missingSmsSecrets).toContain('TENCENT_SMS_SIGN');
  expect(ready.missingSmsSecrets).not.toContain('TENCENT_SMS_APP_ID');
  expect(JSON.stringify(ready)).not.toContain('private-test-value');

  for (const response of [
    new Response(null, { status: 403 }),
    Response.json({ id: 'other', status: 'INACTIVE' }),
  ]) {
    let count = 0;
    await expect(
      identityProjectReadiness({ ...options, resumePaused: true }, async () => {
        count++;
        return response;
      }),
    ).rejects.toThrow('Cannot recover');
    expect(count).toBe(1);
  }
});

test('正式部署只初始化案笺的校验密钥，重跑保留已绑定账号所用的密钥', async () => {
  const projectRef = 'abcdefghijklmnopqrst';
  const stored: { name: string; value: string }[] = [];
  const actions: string[] = [];
  const request = async (url: string, init: RequestInit) => {
    if (!url.endsWith('/secrets'))
      return Response.json({ id: projectRef, status: 'ACTIVE_HEALTHY' });
    if (init.method === 'POST') {
      const values = JSON.parse(String(init.body));
      expect(values).toHaveLength(1);
      expect(values[0].name).toBe('DIGEST_SMS_OTP_SECRET');
      expect(Buffer.from(values[0].value, 'base64url')).toHaveLength(32);
      stored.push(values[0]);
    }
    actions.push(init.method!);
    return Response.json(stored);
  };
  const deploy = () =>
    identityProjectReadiness({ projectRef, token: 'test', initializeSmsProof: true }, request);
  const ready = await deploy();
  expect(ready.missingSmsSecrets).not.toContain('DIGEST_SMS_OTP_SECRET');
  expect(ready.missingSmsSecrets).toContain('TENCENT_SMS_DIGEST_TEMPLATE');
  expect(JSON.stringify(ready)).not.toContain(stored[0].value);
  expect(await deploy()).toEqual(ready);
  expect(actions).toEqual(['GET', 'POST', 'GET']);
});

test('原生回调配置保留现有应用网址和提供器密钥，重复应用不产生更改', () => {
  const current = {
    site_url: 'https://existing.example',
    uri_allow_list: 'https://existing.example/callback',
    security_manual_linking_enabled: false,
    external_google_enabled: true,
    external_google_secret: 'must-not-copy',
  };
  const patch = identityAuthPatch(current);
  expect(patch).toEqual({
    uri_allow_list: `https://existing.example/callback,${nativeAuthCallback},${windowsAuthCallback}`,
    security_manual_linking_enabled: true,
  });
  expect(identityAuthPatch({ ...current, ...patch })).toEqual({});
  expect(
    identityAuthPatch({
      site_url: 'http://localhost:3000',
      uri_allow_list: '',
      security_manual_linking_enabled: false,
    }),
  ).toEqual({
    site_url: nativeAuthCallback,
    uri_allow_list: `${nativeAuthCallback},${windowsAuthCallback}`,
    security_manual_linking_enabled: true,
  });
});
