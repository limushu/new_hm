// DSH extension point. The SDK audits the request and owns the one-shot decision.
// The Anjian MCP tools have their own exact-data or exact-target review.
export const name = 'anjian-approval';
export const inject = ['tools'];
const internal = new Set([
  'ask_user_question',
  'todo_write',
  'create_goal',
  'update_goal',
  'get_goal',
  'skill',
  'list_agents',
  'subagent',
  'subagent_fork',
  'wait_agent',
  'send_message',
  'exit_plan_mode',
  'list_mcp_resources',
  'list_mcp_resource_templates',
]);
export function apply(ctx) {
  ctx.on('tools/pre-execute', async (exec, next) => {
    const decision = await next();
    if (
      decision.kind !== 'allow' ||
      internal.has(exec.name) ||
      exec.name.startsWith('mcp__anjian__')
    )
      return decision;
    return {
      kind: 'ask',
      reason:
        '该操作可能访问本机文件、执行命令或访问网络。请核对完整参数，只允许你认可的本次操作。',
    };
  });
}
