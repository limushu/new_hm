import { expect, test } from 'vitest';
import { tencentChannel } from '../../supabase/functions/digest-sms/tencent';
const cfg: Record<string, string> = {
  TENCENT_SMS_SECRET_ID: 'fixture-id',
  TENCENT_SMS_SECRET_KEY: 'fixture-secret',
  TENCENT_SMS_APP_ID: 'app',
  TENCENT_SMS_SIGN: '样例',
  TENCENT_SMS_OTP_TEMPLATE: '11',
  TENCENT_SMS_DIGEST_TEMPLATE: '22',
};
test('发送已受理与实际回执分别处理，同手机号其他短信不能误记为已送达', async () => {
  const phone = '+8613800000000',
    ticket = 'fixture-ticket';
  const calls: { action: string; body: Record<string, unknown> }[] = [];
  const http: typeof fetch = async (url, init) => {
    const h = new Headers(init?.headers),
      action = h.get('X-TC-Action')!,
      body = JSON.parse(String(init?.body));
    expect(url).toBe('https://sms.tencentcloudapi.com');
    expect(h.get('authorization')).toMatch(
      /^TC3-HMAC-SHA256 Credential=fixture-id\/2026-12-13\/sms\/tc3_request, SignedHeaders=content-type;host, Signature=[0-9a-f]{64}$/,
    );
    if (action === 'PullSmsSendStatusByPhoneNumber') expect(body.Offset).toBe(0);
    calls.push({ action, body });
    const data =
      action === 'SendSms'
        ? { SendStatusSet: [{ Code: 'Ok', SerialNo: 'a', PhoneNumber: phone }] }
        : {
            PullSmsSendStatusSet: [
              {
                SerialNo: 'wrong',
                SessionContext: 'another',
                PhoneNumber: phone,
                ReportStatus: 'SUCCESS',
              },
              { SerialNo: 'a', SessionContext: ticket, PhoneNumber: phone, ReportStatus: 'FAIL' },
            ],
          };
    return Response.json({ Response: data });
  };
  const channel = tencentChannel(
    (k) => cfg[k],
    http,
    () => Date.parse('2026-12-13T08:00:00Z'),
  )!;
  expect(await channel.send(phone, 'digest', ['0', '1', '2', '3'], ticket)).toEqual({
    state: 'accepted',
    serial: 'a',
  });
  expect(calls[0].body).toMatchObject({
    SignName: '样例',
    TemplateId: '22',
    SessionContext: ticket,
    TemplateParamSet: ['0', '1', '2', '3'],
  });
  expect(await channel.receipt(phone, ticket, 'a', '2026-12-13T07:00:00Z')).toBe('failed');
  expect(await channel.receipt(phone, 'missing', undefined, '2026-12-13T07:00:00Z')).toBe(
    'checking',
  );
  expect(tencentChannel(() => undefined, http)).toBeUndefined();
});
