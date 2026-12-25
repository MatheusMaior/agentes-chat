import { and, type Database, eq, schema, sql } from "@agenteschat/db";
import { isRightHandId, soleReader } from "../right-hand";
import { SHARED_SEAT, screenPersonOf, viewerSeat } from "../right-hand-seats";
import { accountInUse } from "../standing";
import { heldHere, startedRuns } from "./seats";

const { calls, callParticipants, organizationMembers, users } = schema;

/**
 * A person in a live call with an agent, and what that alone lets them see of its desktop. `shown`: they watch it.
 * `hidden`: not now, a confidential thread's work is on that same screen. `soon`: nothing, its screen isn't shared (or
 * they aren't through the door yet), which the apps may hear before it is written here.
 */
export interface CallWatch {
  callId: string;
  now: "shown" | "hidden" | "soon";
}

/**
 * Whether someone with no right to an agent's computer watches its desktop because the agent shares it in a call they
 * are in, a guest too (ADR 0298): watch only, and only while all of it holds. A film (`recording`: its call) shows what
 * the people there see, so it needs any of them there and not who started it. Never an outside meeting's call. The right
 * hand shares the place its work in that conversation is on: whoever asks for another place, their own or somebody
 * else's, gets nothing here.
 */
export async function watchesInCall(
  db: Database,
  viewer: { userId: string; orgId: string; agentId: string; shared?: boolean; recording?: string },
): Promise<CallWatch | null> {
  const { orgId, agentId, userId, recording } = viewer;
  const who = recording ? sql`p.user_id is not null` : sql`p.user_id = ${userId}`;
  const seated = (states: "in" | "coming") =>
    sql<boolean>`exists (select 1 from call_participants p where p.call_id = ${calls.id} and ${who}
      and p.state in ${states === "in" ? sql`('in')` : sql`('in', 'joining')`})`;
  const rows = await db
    .select({
      callId: calls.id,
      channelId: calls.channelId,
      shown: sql<boolean>`coalesce(${callParticipants.screenOn}, false) and ${seated("in")}`,
    })
    .from(calls)
    .innerJoin(callParticipants, eq(callParticipants.callId, calls.id))
    .innerJoin(
      organizationMembers,
      and(eq(organizationMembers.orgId, calls.orgId), eq(organizationMembers.userId, userId)),
    )
    .innerJoin(users, and(eq(users.id, organizationMembers.userId), accountInUse))
    .where(
      and(
        eq(calls.orgId, orgId),
        eq(calls.state, "live"),
        recording ? eq(calls.id, recording) : undefined,
        eq(callParticipants.agentId, agentId),
        eq(callParticipants.state, "in"),
        seated("coming"),
        heldHere,
      ),
    );
  const seat = viewerSeat(viewer);
  const seats = rows.length > 0 && (await isRightHandId(db, orgId, agentId));
  const here: typeof rows = [];
  for (const row of rows) {
    if (!seats || ((await soleReader(db, row.channelId, agentId)) ?? SHARED_SEAT) === seat) here.push(row);
  }
  const on = here.find((row) => row.shown);
  if (!on) return here[0] ? { callId: here[0].callId, now: "soon" } : null;
  for (const run of await startedRuns(db, orgId, agentId)) {
    if (!run.confidential) continue;
    const place = await screenPersonOf(db, { ...run, runId: run.id });
    if (!place || place === seat) return { callId: on.callId, now: "hidden" };
  }
  return { callId: on.callId, now: "shown" };
}
