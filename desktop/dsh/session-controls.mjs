// Cordis binding for the pinned Web commands. This plugin owns no queue and
// admits no prompts. Only this SDK process's live root session is addressable.
import { request } from 'node:http';
import { createInterface } from 'node:readline';
const { SessionCommandController } = await import(
  new URL('./types/commands.js', import.meta.resolve('@deepseek-ai/dsh-api-session-controller'))
);

export const name = 'anjian-session-controls';
export const inject = ['agents'];
export function apply(ctx, { port, sessionId }) {
  const controller = new SessionCommandController(
    ctx,
    {
      // Do not resurrect any other (or already closed) agent on a stale click.
      async resolveAgent() {
        return { error: Error('closed') };
      },
    },
    process.cwd(),
  );
  const req = request({
    host: '127.0.0.1',
    port,
    path: '/controls',
    agent: false,
    headers: {
      Connection: 'Upgrade',
      Upgrade: 'anjian',
      Authorization: 'Bearer ' + process.env.ANJIAN_CONTROL,
    },
  });
  let link;
  req.on('error', () => {});
  req.on('upgrade', (_response, socket) => {
    link = socket;
    socket.on('error', () => {});
    const lines = createInterface({ input: socket });
    lines.on('error', () => socket.destroy());
    lines.on('line', async (line) => {
      let id;
      try {
        const input = JSON.parse(line);
        id = input.id;
        if (input.action.kind === 'page') {
          // No package path, title or model text comes from the WebView. Resolve
          // the durable proposal in this live root before asking the SDK to act.
          const agent = ctx.agents.get(sessionId);
          const cards = ctx.get('actionCards');
          const card = agent && cards?.view(agent.session).proposals[input.message];
          const { verb, slot } = input.action;
          const result =
            card?.action === 'create_personalized_page' &&
            ['create', 'cancel', 'restore', 'undo', 'dismiss'].includes(verb) &&
            ['sidebar-left', 'page', 'sidebar-right'].includes(slot)
              ? await cards.act(agent, card.cardId, verb, { slot })
              : { status: 'refused', reason: 'unknown' };
          socket.write(
            JSON.stringify({
              id,
              accepted: ['accepted', 'settled'].includes(result.status),
              reason: result.reason,
            }) + '\n',
          );
          return;
        }
        const result =
          input.action.kind === 'cancel'
            ? controller.cancel({ sessionId })
            : await controller.updateQueue({
                sessionId,
                itemId: input.message,
                action: input.action,
              });
        socket.write(JSON.stringify({ id, accepted: result.accepted }) + '\n');
      } catch {
        socket.write(JSON.stringify({ id, accepted: false }) + '\n');
      }
    });
  });
  req.end();
  ctx.on('dispose', () => {
    link?.destroy();
    req.destroy();
  });
}
