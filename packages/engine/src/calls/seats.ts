import { and, type Executor, eq, inArray, schema, sql } from "@agenteschat/db";
import { confidentialThreadSql } from "../confidential";
import { personAgentDmKey } from "../dms";

/** Who is in a call, read by what loads before the call engine (`calls.ts`). */

const { agentRuns, calls, callMeetings, callParticipants, channels, users } = schema;

/**
 * A call whose last person dropped (the voice service saw them go, they never pressed Leave) stays live this long, so
 * their app can rejoin it. Mirrors `RECONNECT_LIMIT_MS` in `packages/client/src/lib/call-reconnect.ts`.
 */
export const REJOIN_GRACE_MS = 120_000;
/**
 * A person handed a join counts as on their way this long; the media server's word that they arrived makes them in.
 * Past it they never arrived (a dropped network, a closed app): no leave will ever come for them, so the sweep says so.
 */
export const JOIN_GRACE_MS = 60_000;

/** A row that counts as in the call at `now`: connected, or on its way for less than `graceMs`. */
export const present = (now: Date, graceMs: number) =>
  sql`(${callParticipants.state} = 'in' or (${callParticipants.state} = 'joining' and ${callParticipants.updatedAt} > ${new Date(now.getTime() - graceMs).toISOString()}::timestamptz))`;

/** Not an outside meeting's call, which nobody joins from here. */
export const heldHere = sql`not exists (select 1 from ${callMeetings} where ${callMeetings.callId} = ${calls.id})`;

/** Whether they were brought into this call from outside its conversation. */
export async function isGuest(db: Executor, callId: string, userId: string): Promise<boolean> {
  const [seat] = await db
    .select({ guest: callParticipants.guest })
    .from(callParticipants)
    .where(and(eq(callParticipants.callId, callId), eq(callParticipants.userId, userId)));
  return seat?.guest === true;
}

/**
 * The guests who hear the call, or heard it a moment ago and may be back without anyone letting them in. One on their way
 * counts until the sweep says they never came: until then their device may still open its session. One rung again counts
 * too: the media server may still be letting their last session go.
 */
export async function guestsHere(db: Executor, callId: string, now: Date): Promise<{ id: string; name: string }[]> {
  const lately = sql`${new Date(now.getTime() - REJOIN_GRACE_MS).toISOString()}::timestamptz`;
  return db
    .select({ id: users.id, name: users.name })
    .from(callParticipants)
    .innerJoin(users, eq(users.id, callParticipants.userId))
    .where(
      and(
        eq(callParticipants.callId, callId),
        eq(callParticipants.guest, true),
        sql`(${callParticipants.state} in ('in', 'joining') or (${callParticipants.state} = 'left' and ${callParticipants.updatedAt} > ${lately}) or ${callParticipants.leftAt} > ${lately})`,
      ),
    );
}

/** Whether a guest is there: the agents are then told nothing of the conversation, and say nothing of it. */
export const guestHere = async (db: Executor, callId: string, now: Date) =>
  (await guestsHere(db, callId, now)).length > 0;

/**
 * The conversations the agent's work for this call may be in: the call's own, and with the agent, each guest's and, of an
 * outside meeting, each member's who was there (`askPlace`).
 */
export async function workChannels(db: Executor, callId: string, agentId: string): Promise<string[]> {
  const rows = await db
    .select({
      orgId: calls.orgId,
      channelId: calls.channelId,
      guestId: callParticipants.userId,
      people: callMeetings.people,
    })
    .from(calls)
    .leftJoin(callMeetings, eq(callMeetings.callId, calls.id))
    .leftJoin(callParticipants, and(eq(callParticipants.callId, calls.id), eq(callParticipants.guest, true)))
    .where(eq(calls.id, callId));
  const [call] = rows;
  if (!call) return [];
  const theirs = [...rows.map((r) => r.guestId), ...(call.people?.items ?? []).map((p) => p.userId)];
  const keys = [...new Set(theirs)].flatMap((id) => (id ? [personAgentDmKey(id, agentId)] : []));
  if (keys.length === 0) return [call.channelId];
  const dms = await db
    .select({ id: channels.id })
    .from(channels)
    .where(and(eq(channels.orgId, call.orgId), inArray(channels.dmKey, keys)));
  return [call.channelId, ...dms.map((d) => d.id)];
}

/** The agent's work begun and not over, wherever it is: what its screen may show. One that waits left its half there. */
export const startedRuns = (db: Executor, orgId: string, agentId: string) =>
  db
    .select({
      id: agentRuns.id,
      orgId: agentRuns.orgId,
      agentId: agentRuns.agentId,
      channelId: agentRuns.channelId,
      triggerMessageId: agentRuns.triggerMessageId,
      confidential: confidentialThreadSql(sql`${agentRuns.orgId}`, sql`${agentRuns.threadRootId}`).mapWith(Boolean),
    })
    .from(agentRuns)
    .where(
      and(
        eq(agentRuns.orgId, orgId),
        eq(agentRuns.agentId, agentId),
        inArray(agentRuns.status, ["running", "waiting_approval", "waiting_input"]),
      ),
    );
