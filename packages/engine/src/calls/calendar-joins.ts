import { and, type Database, eq, gt, gte, inArray, isNull, lt, lte, ne, or, schema, sql } from "@agenteschat/db";
import { eventMeeting } from "@agenteschat/ui/meeting-link";
import { type AttendeeRow, CALL_EARLY_MS, type EventRow, expandEvents, sentTo } from "../calendar";
import { readableChannelIds } from "../channels";
import { openPersonAgentDm } from "../dms";
import { ForbiddenError, failureWords } from "../errors";
import { publishListChanged } from "../events";
import { getOrMake, groupBy } from "../format";
import { can, getMembership } from "../organizations";
import { PermanentJobError } from "../outbox";
import { RIGHT_HAND } from "../right-hand";
import { oneAtATime } from "../server-tasks";
import type { CallsEngine } from "./bridge";
import { CALENDAR_JOINS_JOB, inviteAgent } from "./calls";
import { AT_ONCE, LEASE_MS, PASSES, refusalOf, SENT_MS, SOON_MS } from "./meeting-invites";
import { liveMeetings, meetingPlatforms, startMeeting } from "./meetings";

const { agents, calendarAttendees, calendarEvents, callMeetings, callParticipants, calls } = schema;

const nowOf = (deps: Pick<CallsEngine, "now">) => deps.now?.() ?? new Date();

/**
 * Job `calendar.joins`: nothing is scheduled ahead. Each minute reads what the calendar holds now, so an event that
 * moved, ended, was deleted or lost its guest since is never gone to, and a server that was down joins what still runs.
 */
export async function runCalendarJoins(deps: CallsEngine, callId?: string): Promise<void> {
  try {
    if (callId) return await inBatches(await guestsToBring(deps, callId));
    await oneAtATime(deps.db, CALENDAR_JOINS_JOB, LEASE_MS, async () =>
      inBatches([...(await meetingsToJoin(deps)), ...(await guestsToBring(deps))]),
    );
  } catch (error) {
    // A failed query's message holds its values; the next minute reads it all again.
    const words = failureWords(error);
    throw callId ? new Error(words) : new PermanentJobError(words);
  }
}

/** One that fails never keeps the others. */
async function inBatches(tasks: (() => Promise<unknown>)[]) {
  const failed: unknown[] = [];
  for (let i = 0; i < tasks.length; i += AT_ONCE) {
    const done = await Promise.allSettled(tasks.slice(i, i + AT_ONCE).map((task) => task()));
    for (const d of done) if (d.status === "rejected") failed.push(d.reason);
  }
  if (failed.length) throw failed[0];
}

/** Whose rights a guest agent goes with: an event nobody of the workspace put it in takes it nowhere. */
const senderOf = (guest: AttendeeRow, event: EventRow) =>
  guest.addedById ?? (event.createdByType === "person" ? event.createdById : null);

const notDeleted = isNull(calendarEvents.deletedAt);
/** Not over for good: a repeating event's row keeps its first date. */
const goesOn = (now: Date) =>
  or(ne(calendarEvents.recurrence, "none"), sql`${calendarEvents.rule} is not null`, gt(calendarEvents.endAt, now));

type Going = { event: EventRow; guest: AttendeeRow };

/** Each guest with its event's dates between two instants. */
async function datesOf<T extends Going>(db: Database, rows: T[], from: Date, to: Date) {
  const out: (T & { start: Date; end: Date })[] = [];
  for (const [orgId, theirs] of groupBy(rows, (r) => r.event.orgId)) {
    const events = [...new Map(theirs.map((r) => [r.event.id, r.event])).values()];
    for (const { row, start, end } of await expandEvents(db, orgId, events, from, to))
      for (const r of theirs) if (r.event.id === row.id) out.push({ ...r, start, end });
  }
  return out;
}

const rightHandGuests = (db: Database, now: Date, guestId?: string) =>
  db
    .select({ event: calendarEvents, guest: calendarAttendees })
    .from(calendarAttendees)
    .innerJoin(calendarEvents, eq(calendarEvents.id, calendarAttendees.eventId))
    .innerJoin(agents, sql`${agents.id}::text = ${calendarAttendees.attendeeId}`)
    .where(
      and(
        guestId ? eq(calendarAttendees.id, guestId) : undefined,
        eq(calendarAttendees.attendeeType, "agent"),
        eq(agents.builtin, RIGHT_HAND),
        eq(agents.orgId, calendarAttendees.orgId),
        isNull(agents.archivedAt),
        notDeleted,
        // A whole day has no moment to knock at.
        eq(calendarEvents.allDay, false),
        sql`${calendarEvents.location} ~* 'meet[.]google[.]com|teams[.]'`,
        lte(calendarEvents.startAt, now),
        goesOn(now),
      ),
    );

/** The dates on now whose outside meeting the right hand is to be in, and isn't known to have been sent to. */
async function meetingsToJoin(deps: CallsEngine) {
  const { db } = deps;
  const now = nowOf(deps);
  if (!deps.meetings) return [];
  const offered = new Map<string, ReturnType<typeof meetingPlatforms>>();
  const out: (() => Promise<unknown>)[] = [];
  for (const d of await datesOf(db, await rightHandGuests(db, now), now, new Date(now.getTime() + 1))) {
    const link = eventMeeting(d.event.location);
    if (!link || (sentTo(d.guest, d) && !isLost(d.guest, now))) continue;
    const { orgId } = d.event;
    if (!(await getOrMake(offered, orgId, () => meetingPlatforms(deps, orgId))).includes(link.platform)) continue;
    out.push(() => knock(deps, d.guest.id));
  }
  return out;
}

/** Sent a while ago with nothing heard of it: the worker that sent it died. */
const isLost = (g: AttendeeRow, now: Date) =>
  !!g.joinedAt && !g.meetingId && !g.joinError && now.getTime() - g.joinedAt.getTime() >= SENT_MS;

/**
 * Sends the right hand to its event's meeting, as its sender asking for it in their DM with it would. Read once more
 * first: others were sent before this one, and the event may have changed since. A refusal that may pass is tried again
 * until ten minutes after the start; any other stays on the event.
 */
async function knock(deps: CallsEngine, guestId: string) {
  const { db, meetings } = deps;
  const now = nowOf(deps);
  const [d] = await datesOf(db, await rightHandGuests(db, now, guestId), now, new Date(now.getTime() + 1));
  const link = d && eventMeeting(d.event.location);
  if (!d || !link || !meetings) return;
  const { event, guest } = d;
  const late = now.getTime() >= d.start.getTime() + SOON_MS;
  const held = async () => (await liveMeetings(db, meetings, event.orgId)).find((m) => m.key === link.key)?.meeting.id;
  /** Only as it was read: two workers never both change it, and a place that changed starts it anew. */
  const change = (from: Date | null, set: Partial<AttendeeRow>) =>
    db
      .update(calendarAttendees)
      .set(set)
      .where(
        and(
          eq(calendarAttendees.id, guest.id),
          from ? eq(calendarAttendees.joinedAt, from) : isNull(calendarAttendees.joinedAt),
        ),
      )
      .returning({ id: calendarAttendees.id });

  if (sentTo(guest, d)) {
    if (!isLost(guest, now)) return;
    const there = await held();
    if (there) return change(guest.joinedAt, { meetingId: there });
    if (late) return change(guest.joinedAt, { joinError: "internal" });
  }
  if (!(await change(guest.joinedAt, { joinedAt: now, meetingId: null, joinError: null })).length) return;
  try {
    const sender = senderOf(guest, event);
    if (!sender || !(await stillSees(db, sender, event))) throw new ForbiddenError();
    const dm = await openPersonAgentDm(db, event.orgId, sender, guest.attendeeId);
    const { meetingId } = await startMeeting(deps, sender, event.orgId, dm.id, { link: link.url });
    await change(now, { meetingId });
  } catch (error) {
    const refusal = refusalOf(error);
    // Someone took it there first: it is in.
    const there = refusal?.code === "meeting.already_there" && (await held());
    if (there) await change(now, { meetingId: there });
    else if (!late && (!refusal || PASSES.has(refusal.code))) await change(now, { joinedAt: null });
    else if ((await change(now, { joinError: refusal?.code ?? "internal" })).length)
      await publishListChanged(deps.pubsub, event.orgId, "calendar");
    if (!refusal) throw error;
  }
}

/** Whether who sent the right hand is still of the workspace and may still open the event. */
async function stillSees(db: Database, userId: string, event: EventRow) {
  const membership = await getMembership(db, userId, event.orgId);
  if (!membership) return false;
  if (can(membership, "configure") || (event.createdByType === "person" && event.createdById === userId)) return true;
  if (event.channelId && (await readableChannelIds(db, event.orgId, userId, [event.channelId])).size > 0) return true;
  const [invited] = await db
    .select({ id: calendarAttendees.id })
    .from(calendarAttendees)
    .where(
      and(
        eq(calendarAttendees.eventId, event.id),
        eq(calendarAttendees.attendeeType, "person"),
        eq(calendarAttendees.attendeeId, userId),
      ),
    );
  return !!invited;
}

/**
 * The guest agents of the calls events hold, brought in while a person is in them. Once each: any trace of an agent in
 * the call, however it went, is its turn taken, and one that left a call of this date before that call ended stays out
 * of the next.
 */
async function guestsToBring(deps: CallsEngine, callId?: string) {
  const { db } = deps;
  const now = nowOf(deps);
  const soon = new Date(now.getTime() + CALL_EARLY_MS + 1);
  const seat = sql`${callParticipants.agentId}::text = ${calendarAttendees.attendeeId}`;
  const rows = await db
    .select({ event: calendarEvents, guest: calendarAttendees, call: { id: calls.id, channelId: calls.channelId } })
    .from(calls)
    .innerJoin(calendarEvents, and(eq(calendarEvents.channelId, calls.channelId), calendarEvents.call, notDeleted))
    .innerJoin(
      calendarAttendees,
      and(eq(calendarAttendees.eventId, calendarEvents.id), eq(calendarAttendees.attendeeType, "agent")),
    )
    .where(
      and(
        eq(calls.state, "live"),
        callId ? eq(calls.id, callId) : undefined,
        lte(calendarEvents.startAt, soon),
        goesOn(now),
        sql`exists (select 1 from ${callParticipants} where ${callParticipants.callId} = ${calls.id} and ${callParticipants.kind} = 'person' and ${callParticipants.state} = 'in')`,
        sql`not exists (select 1 from ${callParticipants} where ${callParticipants.callId} = ${calls.id} and ${seat})`,
        // Only the right hand is in an outside meeting's.
        sql`not exists (select 1 from ${callMeetings} where ${callMeetings.callId} = ${calls.id})`,
      ),
    );
  const dates = await datesOf(db, rows, now, soon);
  if (dates.length === 0) return [];
  const opened = (d: { start: Date }) => d.start.getTime() - CALL_EARLY_MS;
  const left = await db
    .select({ channelId: calls.channelId, agentId: callParticipants.agentId, leftAt: callParticipants.leftAt })
    .from(callParticipants)
    .innerJoin(calls, eq(calls.id, callParticipants.callId))
    .where(
      and(
        inArray(calls.channelId, [...new Set(dates.map((d) => d.call.channelId))]),
        eq(callParticipants.kind, "agent"),
        eq(callParticipants.state, "left"),
        gte(callParticipants.leftAt, new Date(Math.min(...dates.map(opened)))),
        lt(callParticipants.leftAt, calls.endedAt),
      ),
    );
  const bring = new Map<string, () => Promise<unknown>>();
  for (const d of dates) {
    const { event, guest, call } = d;
    const wentOut = left.some(
      (l) =>
        l.channelId === call.channelId && l.agentId === guest.attendeeId && (l.leftAt?.getTime() ?? 0) >= opened(d),
    );
    const sender = senderOf(guest, event);
    if (wentOut || !sender) continue;
    // What an invite from its sender would be refused, it is refused: they may invite it themselves and read why.
    bring.set(`${call.id} ${guest.attendeeId}`, () =>
      inviteAgent(deps, sender, event.orgId, call.id, guest.attendeeId, { firstOnly: true }).catch((error) => {
        if (!refusalOf(error)) throw error;
      }),
    );
  }
  return [...bring.values()];
}
