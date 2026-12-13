import { createHash, createHmac } from 'node:crypto';

export interface SmsChannel {
  send(
    phone: string,
    purpose: 'verify' | 'digest',
    values: string[],
    ticket: string,
  ): Promise<{ state: 'accepted' | 'failed' | 'checking' | 'retry'; serial?: string }>;
  receipt(
    phone: string,
    ticket: string,
    serial: string | undefined,
    created: string,
  ): Promise<'accepted' | 'checking' | 'delivered' | 'failed'>;
}
type Env = (key: string) => string | undefined;
type SendRow = { Code: string; SerialNo?: string; PhoneNumber?: string };
type Receipt = {
  SerialNo: string;
  SessionContext?: string;
  PhoneNumber: string;
  ReportStatus: string;
};
const host = 'sms.tencentcloudapi.com';
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const sign = (key: string | Uint8Array, value: string) =>
  createHmac('sha256', key).update(value).digest();

export function tencentChannel(
  env: Env,
  http: typeof fetch,
  clock: () => number = Date.now,
): SmsChannel | undefined {
  const id = env('TENCENT_SMS_SECRET_ID'),
    secret = env('TENCENT_SMS_SECRET_KEY'),
    app = env('TENCENT_SMS_APP_ID'),
    name = env('TENCENT_SMS_SIGN'),
    otp = env('TENCENT_SMS_OTP_TEMPLATE'),
    digest = env('TENCENT_SMS_DIGEST_TEMPLATE');
  if (!id || !secret || !app || !name || !otp || !digest) return;
  async function call(action: string, params: object) {
    const timestamp = Math.floor(clock() / 1000),
      date = new Date(timestamp * 1000).toISOString().slice(0, 10);
    const type = 'application/json; charset=utf-8',
      body = JSON.stringify(params);
    const canonical = [
      'POST',
      '/',
      '',
      'content-type:' + type + '\nhost:' + host + '\n',
      'content-type;host',
      hash(body),
    ].join('\n');
    const scope = date + '/sms/tc3_request',
      stringToSign = ['TC3-HMAC-SHA256', timestamp, scope, hash(canonical)].join('\n');
    const signature = sign(
      sign(sign(sign('TC3' + secret, date), 'sms'), 'tc3_request'),
      stringToSign,
    ).toString('hex');
    const response = await http('https://' + host, {
      method: 'POST',
      body,
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
      headers: {
        'Content-Type': type,
        Authorization:
          'TC3-HMAC-SHA256 Credential=' +
          id +
          '/' +
          scope +
          ', SignedHeaders=content-type;host, Signature=' +
          signature,
        'X-TC-Action': action,
        'X-TC-Version': '2021-01-11',
        'X-TC-Timestamp': String(timestamp),
        'X-TC-Region': env('TENCENT_SMS_REGION') || 'ap-guangzhou',
      },
    });
    if (!response.ok) throw Error('sms_transport');
    const { Response } = await response.json();
    if (!Response) throw Error('sms_transport');
    return Response;
  }
  return {
    async send(phone, purpose, values, ticket) {
      const res = await call('SendSms', {
        PhoneNumberSet: [phone],
        SmsSdkAppId: app,
        SignName: name,
        TemplateId: purpose === 'verify' ? otp : digest,
        TemplateParamSet: values,
        SessionContext: ticket,
      });
      const row: SendRow | undefined = res.SendStatusSet?.[0];
      if (row?.Code === 'Ok' && row.SerialNo && row.PhoneNumber === phone)
        return { state: 'accepted', serial: row.SerialNo };
      const code = row?.Code || res.Error?.Code || '';
      // Only a documented pre-accept throttling response is eligible for re-submission.
      if (code === 'RequestLimitExceeded') return { state: 'retry' };
      if (
        /^(InvalidParameter|UnauthorizedOperation|AuthFailure|FailedOperation\.(?:Template|Signature|PhoneNumber|ContainSensitiveWord)|LimitExceeded)/.test(
          code,
        )
      )
        return { state: 'failed' };
      return { state: 'checking' };
    },
    async receipt(phone, ticket, serial, created) {
      const end = Math.floor(clock() / 1000),
        start = Math.max(end - 6 * 86400, Math.floor(Date.parse(created) / 1000) - 120);
      const res = await call('PullSmsSendStatusByPhoneNumber', {
        SmsSdkAppId: app,
        PhoneNumber: phone,
        BeginTime: start,
        EndTime: end,
        Limit: 100,
        Offset: 0,
      });
      if (res.Error || !Array.isArray(res.PullSmsSendStatusSet))
        throw Error('sms_receipt_unavailable');
      const rows: Receipt[] = res.PullSmsSendStatusSet;
      const row = rows.find(
        (r) =>
          r.PhoneNumber === phone &&
          (r.SessionContext === ticket || (serial && r.SerialNo === serial)),
      );
      if (row?.ReportStatus === 'SUCCESS') return 'delivered';
      if (row?.ReportStatus === 'FAIL') return 'failed';
      return serial ? 'accepted' : 'checking';
    },
  };
}
