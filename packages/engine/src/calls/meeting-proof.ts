import { and, type Executor, eq, inArray, ne, schema } from "@agenteschat/db";
import { enqueue } from "../outbox";

const { callMeetings, organizationMembers, users } = schema;

/** What somebody had shown and asked for in a meeting ends once nobody there is them any more (`endProven`). */
export const MEETING_UNPROVEN_JOB = "meeting.unproven";

/**
 * Nobody in the outside meetings going on is this person from here on, in one workspace or in all of theirs: at once, in
 * the caller's transaction, whatever made them no longer sure. The job does the rest, and Google is asked again.
 */
export async function unproveInMeetings(tx: Executor, userId: string, orgId?: string): Promise<void> {
  const theirs = tx
    .select({ id: organizationMembers.orgId })
    .from(organizationMembers)
    .where(eq(organizationMembers.userId, userId));
  // Every live one is locked, not those that show them now: a reading of Google's under way may be about to.
  const rows = await tx
    .select({ id: callMeetings.id, orgId: callMeetings.orgId, people: callMeetings.people })
    .from(callMeetings)
    .where(
      and(ne(callMeetings.state, "ended"), orgId ? eq(callMeetings.orgId, orgId) : inArray(callMeetings.orgId, theirs)),
    )
    .for("update");
  for (const { id: meetingId, orgId, people } of rows) {
    if (!people?.items.some((p) => p.sure && p.userId === userId)) continue;
    const items = people.items.map((p) => (p.userId === userId ? { ...p, sure: null } : p));
    await tx
      .update(callMeetings)
      .set({ people: { ...people, items } })
      .where(eq(callMeetings.id, meetingId));
    await enqueue(tx, { orgId, kind: MEETING_UNPROVEN_JOB, payload: { meetingId, userId } });
  }
}

/** The Google account a person connected for meetings is theirs no more, and nobody in a meeting is them. */
export const dropMeetingGoogle = (db: Executor, userId: string): Promise<void> =>
  db.transaction(async (tx) => {
    await tx.update(users).set({ meetingGoogleId: null, meetingGoogleEmail: null }).where(eq(users.id, userId));
    await unproveInMeetings(tx, userId);
  });
