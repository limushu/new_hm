import { expect, test } from 'vitest';
import { findCapabilities, productHint } from './caseCapabilities';
import { asksForCaseRegister, wechatIntent } from './chatToolIntent';

test('功能入口与操作请求分离', () => {
  expect(productHint('微信在哪里配置？')?.path).toBe('自动化任务 → 微信提醒');
  expect(productHint('ChatRob 能做什么')?.path).toBe('自动化任务 → 微信提醒');
  expect(productHint('请说明费用核销的入口')?.path).toBe('案件 → 费用');
  expect(productHint('怎么切换模型供应商？')?.path).toContain('管理模型连接');
  expect(productHint('汇总所有在办案件')).toBeUndefined();
  expect(productHint('怎么起诉对方？')).toBeUndefined();
  expect(findCapabilities('智和研究').map((row) => row[0])).toContain('research');
  expect(wechatIntent('发送微信的功能在哪里')).toBe('describe');
  expect(wechatIntent('发一条微信给我说早安')).toBe('draft');
  expect(asksForCaseRegister('在办案件台账在哪里')).toBe(false);
  expect(asksForCaseRegister('汇总所有在办案件')).toBe(true);
});
