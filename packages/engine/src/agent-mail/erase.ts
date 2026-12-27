import {
  and,
  type Database,
  type Executor,
  eq,
  inArray,
  isNotNull,
  isNull,
  lt,
  or,
  type SQL,
  schema,
  sql,
} from "@agenteschat/db";
import { markChannelsDeleted } from "../channel-deletion";
import { ACTIVE_RUN_STATUSES } from "../run-inbox";
import { heldAddresses, releaseAddresses } from "./addresses";

const { agentAddresses, agentMailItems, agentMailSpamSenders, agentMailThreads, agentRuns, channels } = schema;

const DAY_MS = 86_400_000;
/** What a deleted agent sent still counts for the workspace's bounces and complaints this long. */
export const SENT_KEPT_DAYS = 7;
/** A room nobody wrote to in this long leaves the agent's channels; its next email opens it again. */
const ROOM_IDLE_DAYS = 7;
/** An email conversation with nothing new in this long is deleted. */
export const MAIL_KEPT_DAYS = 180;
const THREADS_PER_TURN = 200;

const daysBefore = (now: Date, days: number) => new Date(now.getTime() - days * DAY_MS);

/**
 * Everything an agent has of email, in the transaction that deletes it: its addresses and conversations, their rooms
 * (their purge is queued, and takes what search and memory hold of them), what it received and what it sent. Of the
 * last days' sent emails a row without words or recipients stays, or deleting an agent would clear its bounces.
 */
export async function eraseAgentMail(tx: Executor, orgId: string, agentId: string, now = new Date()): Promise<void> {
  const its = and(eq(agentAddresses.orgId, orgId), eq(agentAddresses.agentId, agentId)) as SQL;
  // Held first: an email being filed right now holds its address too, so its room is there to be found below.
  const held = await heldAddresses(tx, { id: agentId, orgId });
  if (held.length === 0) return;
  const rooms = tx
    .select({ id: agentMailThreads.roomId })
    .from(agentMailThreads)
    .where(and(eq(agentMailThreads.agentId, agentId), isNotNull(agentMailThreads.roomId)));
  await markChannelsDeleted(tx, and(eq(channels.orgId, orgId), inArray(channels.id, rooms)) as SQL);
  const items = eq(agentMailItems.agentId, agentId);
  await tx
    .delete(agentMailItems)
    .where(and(items, or(eq(agentMailItems.direction, "in"), lt(agentMailItems.at, daysBefore(now, SENT_KEPT_DAYS)))));
  const unsent = sql`${agentMailItems.state} = 'sending'`;
  await tx
    .update(agentMailItems)
    .set({
      // Not left to the foreign keys: deleting the address clears both at once, and each is checked against the other.
      threadId: null,
      addressId: null,
      fromAddress: null,
      fromName: null,
      toAddresses: [],
      // What says it was an answer to its sender alone stays: its bounce counts no more than before (`emailHealth`).
      answersId: sql`case when cardinality(${agentMailItems.ccAddresses} || ${agentMailItems.bccAddresses}) = 0
        then ${agentMailItems.answersId} end`,
      ccAddresses: [],
      bccAddresses: [],
      replyTo: [],
      flags: [],
      memberId: null,
      subject: null,
      text: null,
      attachments: [],
      draftId: null,
      state: sql`case when ${unsent} then 'failed' else ${agentMailItems.state} end`,
      reason: sql`case when ${unsent} then 'agent_deleted' else ${agentMailItems.reason} end`,
    })
    .where(items);
  await tx.delete(agentMailSpamSenders).where(eq(agentMailSpamSenders.agentId, agentId));
  await releaseAddresses(tx, its);
  // Its conversations go with it (cascade).
  await tx.delete(agentAddresses).where(its);
}

/** Once a day: archives idle rooms and deletes the email past its time. Returns how many conversations went. */
export async function cleanAgentMail(db: Database, now = new Date()): Promise<number> {
  await db
    .update(channels)
    .set({ archivedAt: now })
    .from(agentMailThreads)
    .where(
      and(
        eq(channels.id, agentMailThreads.roomId),
        isNull(channels.archivedAt),
        lt(agentMailThreads.lastAt, daysBefore(now, ROOM_IDLE_DAYS)),
        sql`not exists (select 1 from ${agentRuns} r where r.org_id = ${channels.orgId} and r.channel_id = ${channels.id}
          and ${inArray(sql`r.status`, [...ACTIVE_RUN_STATUSES])})`,
      ),
    );
  const keptSince = daysBefore(now, MAIL_KEPT_DAYS);
  let deleted = 0;
  for (;;) {
    const old = await db.transaction(async (tx) => {
      const threads = await tx
        .select({ id: agentMailThreads.id, roomId: agentMailThreads.roomId })
        .from(agentMailThreads)
        .where(
          and(
            lt(agentMailThreads.lastAt, keptSince),
            // The provider's thread goes as one: the room of a conversation still at work may hold what another one
            // was told, and only its row says who got it (`holdsInside`).
            sql`not exists (select 1 from agent_mail_threads o where o.agent_id = ${agentMailThreads.agentId}
              and o.provider_thread_id = ${agentMailThreads.providerThreadId}
              and o.last_at >= ${keptSince.toISOString()}::timestamptz)`,
          ),
        )
        .limit(THREADS_PER_TURN)
        .for("update");
      if (threads.length === 0) return 0;
      const rooms = threads.flatMap((t) => t.roomId ?? []);
      if (rooms.length > 0) await markChannelsDeleted(tx, inArray(channels.id, rooms));
      const ids = threads.map((t) => t.id);
      await tx.delete(agentMailItems).where(inArray(agentMailItems.threadId, ids));
      await tx.delete(agentMailThreads).where(inArray(agentMailThreads.id, ids));
      return threads.length;
    });
    deleted += old;
    if (old < THREADS_PER_TURN) break;
  }
  // In no conversation: an email that never went out, or, with no address either, what a deleted agent sent.
  await db
    .delete(agentMailItems)
    .where(
      and(
        isNull(agentMailItems.threadId),
        or(
          lt(agentMailItems.at, keptSince),
          and(isNull(agentMailItems.addressId), lt(agentMailItems.at, daysBefore(now, SENT_KEPT_DAYS))),
        ),
      ),
    );
  return deleted;
}
