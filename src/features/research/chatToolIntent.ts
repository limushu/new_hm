import type { WechatIntent } from '../../services/modelChat';

/** The composer asks for an explicit wider scope when a question spans cases. */
export function asksForCaseRegister(text: string) {
  return (
    /在办案件|进行中.{0,8}案件|所有.{0,8}案件|全部.{0,8}案件|案件台账|各案进展/.test(text) &&
    !asksForHelp(text)
  );
}
export function asksForHelp(text: string) {
  return /什么是|是什么|在哪|哪里|入口|(?:怎么|如何|怎样).{0,10}(?:使用|用|开|配|查|设|绑|发|推|连接|切换|启用|添加|创建|恢复|找回|核销|备份|登录|查看|操作)|是否支持|支持哪些|能做什么|有什么用|有什么功能|介绍一下|教我|使用方法|使用说明/.test(
    text,
  );
}
export function wechatIntent(text: string): WechatIntent | undefined {
  if (!/微信|wechat|clawbot|chatrob/i.test(text)) return;
  const sending =
    /发送|推送|转发|通知我|发(?:到|给|往|送|条|一|个|下|我)|发.{0,12}(?:早安|晚安|简报)|给我.{0,8}发|send/i;
  const explanation =
    /(?:不要|不用|无需|不必|不能).{0,8}(?:发|推)|(?:如何|怎么|为什么|是否支持).{0,12}(?:发|推)|(?:发给|推给)(?:客户|对方|同事|朋友)/;
  return sending.test(text) && !asksForHelp(text) && !explanation.test(text) ? 'draft' : 'describe';
}
