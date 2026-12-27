import { type Executor, rowsOf, schema, sql } from "@agenteschat/db";
import { caches } from "./cache";
import { rightHandReaches } from "./right-hand";
import { type AgentRun, replyThreadOf } from "./runs";

const { agents, channelMembers, channels } = schema;

type RunPlace = Pick<AgentRun, "orgId" | "agentId" | "channelId">;

/**
 * Whether a run answers in a channel its agent isn't in: asked there once (`NewMessage.askOnce`), or taken out since.
 * It reads the message that asked it and that thread, nothing else of the channel (`readThreadOf` in what it reads,
 * the search reach of `agentSearchChannels`). Told by membership, not by the message, so whatever goes on from that run
 * (a retry, Continue, an answer it waited for) reads no more than it did. Never the right hand, in no channel by nature.
 */
export function askedFromOutside(db: Executor, run: RunPlace): Promise<boolean> {
  // Under the prefix a change of the agent's channels clears.
  const key = `${run.orgId}:${run.agentId}:visible-outside:${run.channelId}`;
  return caches.scopes.getOrLoad(key, async () => {
    const found = await db.execute(sql`select 1 from ${channels} c join ${agents} a on a.org_id = c.org_id
      where c.org_id = ${run.orgId}::uuid and c.id = ${run.channelId}::uuid and c.kind = 'channel'
        and a.id = ${run.agentId}::uuid and ${rightHandReaches(sql`a`, sql`c.id`)} is not true
        and not exists (select 1 from ${channelMembers} cm where cm.channel_id = c.id and cm.agent_id = a.id)`);
    return rowsOf(found).length > 0;
  }) as Promise<boolean>;
}

/**
 * The thread a run reads (null: its channel's main timeline). Where it answers (`replyThreadOf`), but for an agent
 * asked from outside the channel, which answers in the timeline and reads only what is under the message that asked it.
 */
export async function readThreadOf(
  db: Executor,
  run: Parameters<typeof replyThreadOf>[0] & RunPlace,
): Promise<string | null> {
  return replyThreadOf(run) ?? ((await askedFromOutside(db, run)) ? run.threadRootId : null);
}
