import { createHash } from "node:crypto";
import type { CalendarAnswer, CalendarEvent, MeetingCalendar, MeetingPlatform } from "@agenteschat/adapters";
import { and, type Executor, eq, gt, isNull, lt, lte, ne, not, or, schema, sql } from "@agenteschat/db";
import { serverText } from "@agenteschat/i18n";
import type { AppLocale } from "@agenteschat/i18n/locale";
import { type MeetingLink, meetingLink, meetingLinksIn } from "@agenteschat/ui/meeting-link";
import { openPersonAgentDm, personAgentDmKey } from "../dms";
import { ConflictError, ForbiddenError, failureWords, NotFoundError, ValidationError } from "../errors";
import { publishChannelEvent } from "../events";
import { cutText, dayAndTime, decodeXmlEntities, getOrMake, groupBy, pgSafeText } from "../format";
import { isEmailAddress } from "../mail/text";
import { can, getMembership } from "../organizations";
import { enqueue, PermanentJobError } from "../outbox";
import { memberKeysSql, resolvePermissions } from "../permissions";
import { RIGHT_HAND } from "../right-hand";
import { lodiFor, postFromLodi } from "../right-hand-proactive";
import { routineTimezone } from "../routines";
import { oneAtATime } from "../server-tasks";
import { accountInUse, closedOrg } from "../standing";
import { cleanOutside } from "../untrusted";
import type { CallsEngine } from "./bridge";
import { outsideLodi } from "./calls";
import {
  liveMeetings,
  MEETING_PLATFORM,
  type MeetingSettings,
  meetingForbidden,
  meetingPlatforms,
  startMeeting,
} from "./meetings";

const { agents, channels, meetingInvites, messages, organizationMembers, organizations, users } = schema;

/** Each minute with no payload: the calendar is read. With `inviteId`: a yes that came as its meeting begins. */
export const MEETING_INVITES_JOB = "meeting.invites";

type InviteRow = typeof meetingInvites.$inferSelect;
type InviteState = InviteRow["state"];
type InviteRole = InviteRow["role"];

export const MEETING_INVITE_ANSWERS = ["yes", "no", "always", "undo", "skip", "ask_first"] as const;
export type MeetingInviteAnswer = (typeof MEETING_INVITE_ANSWERS)[number];

/** `meta.meetingInvite` of its message, and what every route and event gives: never the meeting's address. */
export type MeetingInviteCard = {
  inviteId: string;
  platform: MeetingPlatform;
  /** The event's, a stranger's words: shown as plain text only. "" when it has none. */
  title: string;
  startsAt: string;
  endsAt: string | null;
  repeats: boolean;
  role: InviteRole;
  /** The organizer's address, for a guest. */
  organizer: string | null;
  state: InviteState;
  /** What makes it go: this event's yes, or the person's standing one. */
  by: "yes" | "always" | null;
  /** The line just before the start rather than the question. */
  soon: boolean;
  /** Lodi was sent for this date: it's in the meeting, or on its way, and no answer changes that. */
  joined: boolean;
  /** Why it couldn't, when `failed`; null then: no cause the person can act on. */
  error: { code: string; params?: Record<string, unknown> } | null;
};

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 3600_000;
/** How long before the start the line comes, and how long after it a refusal that may pass is tried again. */
export const SOON_MS = 10 * MINUTE_MS;
/** How far ahead the calendar is read, and how long an event stays in it past its end. */
const AHEAD_MS = 30 * DAY_MS;
const BEHIND_MS = 15 * MINUTE_MS;
/**
 * Question cards a person gets in a day about meetings they organize, and as many about those they are a guest of, so
 * no stranger's events hide their own. The others wait for the next day, or for their last minutes, up to twice as many.
 */
export const MEETING_ASKS_A_DAY = 5;
/** Those about one organizer's events, for a guest. */
export const MEETING_ASKS_BY_ONE = 2;
/** Guests of one event asked, when nobody here organizes it. */
const GUESTS = 5;
const TITLE_CHARS = 80;
/** Google's own limit for an event's id. In bytes: an index takes no longer key. */
const ID_BYTES = 1024;
const ADDRESS_CHARS = 254;
/** Google's own limit for a description. */
const TEXT_CHARS = 8192;
/** Events read between yields to the event loop: strangers write them, as many and as long as they like. */
const EVENTS_PER_YIELD = 50;
/** One repeating at most monthly outlives the wait for its next date to come into the read. */
const KEPT_MS = DAY_MS;
const REPEATS_KEPT_MS = 35 * DAY_MS;
export const LEASE_MS = 2 * MINUTE_MS;
/** Sent this long ago with nothing heard of it: the worker that sent it died. */
export const SENT_MS = 2 * MINUTE_MS;
export const AT_ONCE = 8;
/** Refusals that pass by themselves. */
export const PASSES = new Set(["meeting.workspace_full", "meeting.call_live", "meeting.busy", "meeting.already_there"]);

const nowOf = (deps: Pick<CallsEngine, "now">) => deps.now?.() ?? new Date();
const same = (a: Date | null, b: Date | null) => a?.getTime() === b?.getTime();
const isSoon = (r: Pick<InviteRow, "soonFor" | "startsAt">) => same(r.soonFor, r.startsAt);
const isSent = (r: Pick<InviteRow, "joinedFor" | "startsAt">) => same(r.joinedFor, r.startsAt);

const inviteCard = (r: InviteRow): MeetingInviteCard => ({
  inviteId: r.id,
  platform: r.platform,
  title: r.title,
  startsAt: r.startsAt.toISOString(),
  endsAt: r.endsAt.toISOString(),
  repeats: r.repeats,
  role: r.role,
  organizer: r.role === "guest" ? r.organizer : null,
  state: r.state,
  by: r.by,
  soon: isSoon(r),
  joined: isSent(r),
  error: r.error,
});

/** Who an event names. All of it is typed by others. */
interface Parties {
  organizer: string;
  /** Addresses of who accepted; none when the event doesn't show everyone. */
  guests: string[];
}

/** What the event says of a date Lodi could go to. */
interface Invitation extends Pick<Parties, "guests"> {
  facts: Pick<
    InviteRow,
    "eventId" | "icalUid" | "organizer" | "linkHash" | "platform" | "title" | "startsAt" | "endsAt" | "repeats"
  >;
  link: MeetingLink;
}

const hashOf = (key: string) => createHash("sha256").update(key).digest("hex");
/** One organizer's event, with all its dates: a stranger's may carry the same `iCalUID`. */
const eventOf = (r: Pick<InviteRow, "icalUid" | "organizer">) => `${r.icalUid} ${r.organizer}`;
const storableId = (id: string) => Buffer.byteLength(id) <= ID_BYTES && pgSafeText(id) === id;
const plainAddress = (a: string) => a.length <= ADDRESS_CHARS && isEmailAddress(a) && pgSafeText(cleanOutside(a)) === a;

/** Who an event Lodi was put on by someone else names; null for any other. */
function partiesOf(e: CalendarEvent, address: string): Parties | null {
  const organizer = e.organizer?.email?.toLowerCase();
  if (e.status === "cancelled" || !organizer || e.organizer?.self || organizer === address) return null;
  if (!plainAddress(organizer) || !storableId(e.id) || !storableId(e.iCalUID)) return null;
  if (!e.attendees?.some((a) => a.self)) return null;
  const everyone = !e.attendeesOmitted && e.guestsCanSeeOtherGuests !== false;
  const guests = (everyone ? e.attendees : []).flatMap((a) =>
    a.email && !a.self && !a.resource && a.responseStatus === "accepted" ? [a.email.toLowerCase()] : [],
  );
  return { organizer, guests: guests.filter(plainAddress) };
}

/** The meetings an event's text links to. */
function linksIn(text = ""): MeetingLink[] {
  const plain = decodeXmlEntities(text.slice(0, TEXT_CHARS));
  if (!/meet\.google\.|teams\./i.test(plain)) return [];
  return meetingLinksIn(plain);
}

/** An event Lodi was put on, with one Google Meet or Teams meeting and a time; null for any other. */
function readInvitation(e: CalendarEvent, address: string, parties = partiesOf(e, address)): Invitation | null {
  const startsAt = new Date(e.start?.dateTime ?? Number.NaN);
  if (!parties || Number.isNaN(startsAt.getTime())) return null;
  const video = e.conferenceData?.entryPoints?.filter((p) => p.entryPointType === "video").map((p) => p.uri) ?? [];
  const links = new Map<string, MeetingLink & { platform: MeetingPlatform }>();
  for (const link of [
    ...[e.hangoutLink, ...video].map((uri) => (uri ? meetingLink(uri) : null)),
    ...linksIn(e.location),
    ...linksIn(e.description),
  ]) {
    if (link && link.platform !== "zoom") links.set(link.key, { ...link, platform: link.platform });
  }
  const [link] = links.values();
  if (!link || links.size > 1) return null;
  const end = new Date(e.end?.dateTime ?? Number.NaN);
  return {
    link,
    guests: parties.guests,
    facts: {
      eventId: e.id,
      icalUid: e.iCalUID,
      organizer: parties.organizer,
      linkHash: hashOf(link.key),
      platform: link.platform,
      title: cutText(
        pgSafeText(cleanOutside(e.summary ?? ""))
          .replace(/\s+/g, " ")
          .trim(),
        TITLE_CHARS,
      ),
      startsAt,
      endsAt: end > startsAt ? end : new Date(startsAt.getTime() + 60 * MINUTE_MS),
      repeats: Boolean(e.recurringEventId),
    },
  };
}

/** A person in a workspace they may send Lodi to meetings from, or not (`may`). */
interface Place {
  orgId: string;
  userId: string;
  may: boolean;
  lodiId: string | null;
  always: Date | null;
}
interface People {
  /** Confirmed addresses and whose they are. */
  accounts: Map<string, string>;
  /** Each one's workspaces, the one they used last first. */
  places: Map<string, Place[]>;
}

/** Who these addresses are, and where they and these people are members now. */
async function peopleOf(deps: CallsEngine, parties: Parties[], userIds: string[]): Promise<People> {
  const { db } = deps;
  const addresses = [...new Set(parties.flatMap((p) => [p.organizer, ...p.guests]))];
  const found = addresses.length
    ? await db
        .select({ id: users.id, email: users.email })
        .from(users)
        .where(and(oneOf(users.email, addresses), eq(users.emailVerified, true), accountInUse))
    : [];
  const ids = [...new Set([...userIds, ...found.map((u) => u.id)])];
  const members = ids.length
    ? await db
        .select({
          orgId: organizationMembers.orgId,
          userId: organizationMembers.userId,
          role: organizationMembers.role,
          always: organizationMembers.alwaysMeetingsAt,
          keys: memberKeysSql({ orgId: organizationMembers.orgId, userId: organizationMembers.userId }),
          lodiId: agents.id,
        })
        .from(organizationMembers)
        .innerJoin(organizations, eq(organizations.id, organizationMembers.orgId))
        .innerJoin(users, eq(users.id, organizationMembers.userId))
        .leftJoin(
          agents,
          and(
            eq(agents.orgId, organizationMembers.orgId),
            eq(agents.builtin, RIGHT_HAND),
            isNull(agents.archivedAt),
            isNull(agents.deletedAt),
            not(closedOrg),
          ),
        )
        .where(and(oneOf(organizationMembers.userId, ids), accountInUse))
        .orderBy(sql`${organizationMembers.lastSeenAt} desc nulls last`, organizations.createdAt)
    : [];
  return {
    accounts: new Map(found.map((u) => [u.email.toLowerCase(), u.id])),
    places: groupBy(
      members.map(({ role, keys, ...m }) => ({
        ...m,
        may: resolvePermissions(role === "owner", keys).has("bring_agents_out"),
      })),
      (p) => p.userId,
    ),
  };
}

const placeOf = (people: People, r: InviteRow) => people.places.get(r.userId)?.find((p) => p.orgId === r.orgId);

/** `column = any(…)` as one parameter: a minute's addresses may be more than a statement takes one by one. */
const oneOf = (column: typeof users.email | typeof organizationMembers.userId, values: string[]) =>
  sql`${column} in (select jsonb_array_elements_text(${JSON.stringify(values)}::jsonb))`;

/** Whose yes counts for this date: its organizer's when their account is here, else its guests' who accepted it. */
function askedOn(d: Invitation, { accounts }: People): Map<string, InviteRole> {
  const organizer = accounts.get(d.facts.organizer);
  if (organizer) return new Map([[organizer, "organizer"]]);
  return new Map(d.guests.flatMap((address) => accounts.get(address) ?? []).map((userId) => [userId, "guest"]));
}

/** What a yes was for: this organizer and this link, asked as this person's role. */
const sameMeeting = (r: InviteRow, d: Invitation, role: InviteRole | undefined) =>
  r.role === role && r.organizer === d.facts.organizer && r.linkHash === d.facts.linkHash;

/** Still as this worker read it: an answer, or another worker, may have come in between. */
const unchanged = (r: InviteRow) =>
  and(
    eq(meetingInvites.id, r.id),
    eq(meetingInvites.state, r.state),
    eq(meetingInvites.startsAt, r.startsAt),
    ...(["by", "messageId", "soonFor", "joinedFor"] as const).map(
      (key) => sql`${meetingInvites[key]} is not distinct from ${sql.param(r[key], meetingInvites[key])}`,
    ),
  );

type Change = Partial<Omit<InviteRow, "id" | "orgId" | "userId" | "messageId" | "createdAt" | "updatedAt">>;

/**
 * Changes an invitation and its card in place; null: it moved on meanwhile. `leave`: its card stays behind with this
 * last state, and the next thing said of the invitation is a new message.
 */
async function change(
  deps: CallsEngine,
  row: InviteRow,
  set: Change,
  { leave, also }: { leave?: InviteState | undefined; also?: (tx: Executor) => Promise<unknown> } = {},
): Promise<InviteRow | null> {
  const { messageId } = row;
  const changed = await deps.db.transaction(async (tx) => {
    const [next] = await tx
      .update(meetingInvites)
      .set({ ...set, ...(leave ? { messageId: null } : {}), updatedAt: nowOf(deps) })
      .where(unchanged(row))
      .returning();
    if (!next) return null;
    await also?.(tx);
    const invite = leave ? { ...inviteCard(row), state: leave } : inviteCard(next);
    const [message] =
      messageId && JSON.stringify(invite) !== JSON.stringify(inviteCard(row))
        ? await tx
            .update(messages)
            .set({ meta: sql`jsonb_set(${messages.meta}, '{meetingInvite}', ${JSON.stringify(invite)}::jsonb)` })
            .where(eq(messages.id, messageId))
            .returning({ channelId: messages.channelId, threadId: messages.threadId })
        : [];
    return { next, invite, message };
  });
  if (changed?.message && messageId) {
    const { message, invite } = changed;
    await publishChannelEvent(deps.pubsub, { type: "meeting_invite.updated", ...message, messageId, invite });
  }
  return changed?.next ?? null;
}

/** Changes an invitation with a new message, which its person hears of; null: it moved on, or Lodi may not write to them. */
async function say(deps: CallsEngine, row: InviteRow, set: Change): Promise<InviteRow | null> {
  const { db, pubsub } = deps;
  const lodi = await lodiFor(db, row.orgId, row.userId);
  if (!lodi) return null;
  const next = { ...row, ...set };
  const zone = await routineTimezone(db, row.userId, row.orgId);
  let said: InviteRow | undefined;
  await postFromLodi({ db, pubsub }, row.orgId, row.userId, {
    bodyCode: "meeting_invite",
    bodyParams: { name: outsideLodi().name },
    body: (locale) => inviteWords(locale, next, zone),
    meta: { meetingInvite: inviteCard(next) },
    push: true,
    lodi,
    posted: async (tx) => {
      const rows = await tx
        .update(meetingInvites)
        .set({ ...set, updatedAt: nowOf(deps) })
        .where(unchanged(row))
        .returning({ id: meetingInvites.id });
      return rows.length === 0;
    },
    saved: async (tx, messageId) => {
      [said] = await tx.update(meetingInvites).set({ messageId }).where(eq(meetingInvites.id, row.id)).returning();
    },
  });
  return said ?? null;
}

/**
 * The message's own text: pushes quote it and agents read it, so what a stranger wrote, the event's title and its
 * organizer's address, is on the card alone.
 */
function inviteWords(locale: AppLocale, r: InviteRow, zone: string) {
  const { day, time } = dayAndTime(r.startsAt, zone, locale);
  const vars = { title: MEETING_PLATFORM[r.platform], when: `${day}, ${time}`, time };
  if (r.role === "guest" && !isSoon(r)) {
    const invitation = serverText(locale, "chat.body.meeting_invite", { name: outsideLodi().name });
    return `${invitation} (${vars.title}, ${vars.when})`;
  }
  const key = isSoon(r) ? "meetingInvite.soon" : "meetingInvite.asked.organizer";
  return serverText(locale, key, vars).replace(/<\/?b>/g, "");
}

/** Its answer on the calendar, a courtesy to whoever organizes: nothing waits on it. A yes for every date answers them all. */
function answerCalendar(
  calendar: MeetingCalendar,
  r: Pick<InviteRow, "eventId" | "repeats" | "role">,
  answer: CalendarAnswer,
) {
  const every = r.repeats && r.role === "organizer";
  // A date's id is its event's and that date's own start.
  const id = every ? r.eventId.replace(/_\d{8}(?:T\d{6}Z)?$/, "") : r.eventId;
  void calendar.respond(id, answer).catch(() => {});
}

/** Job `meeting.invites`. */
export async function runMeetingInvites(deps: CallsEngine, inviteId?: string): Promise<void> {
  const { meetings } = deps;
  const calendar = meetings?.calendar;
  if (!calendar) return;
  try {
    if (!inviteId) {
      await oneAtATime(deps.db, MEETING_INVITES_JOB, LEASE_MS, () => syncInvites(deps, meetings, calendar));
      return;
    }
    const [row] = await deps.db.select().from(meetingInvites).where(eq(meetingInvites.id, inviteId));
    if (row) await go(deps, meetings, calendar, row);
  } catch (error) {
    // A failed query's message holds its values, here addresses and titles: a job's error is logged and stored.
    const words = failureWords(error);
    // The next minute's job reads it all again: this one tried again would only be one read more.
    throw inviteId ? new Error(words) : new PermanentJobError(words);
  }
}

/** What is due to be joined, then one read of the calendar: what changed on it, and what is due to be asked and said. */
async function syncInvites(deps: CallsEngine, meetings: MeetingSettings, calendar: MeetingCalendar) {
  const { db } = deps;
  const now = nowOf(deps);
  const failed: unknown[] = [];
  const each = async <T>(items: T[], act: (item: T) => Promise<unknown>) => {
    // One that fails never keeps the others.
    for (const item of items) await act(item).catch((error) => failed.push(error));
  };
  const tried = new Set<string>();
  const join = async () => {
    const due = (
      await db
        .select()
        .from(meetingInvites)
        .where(and(going, lte(meetingInvites.startsAt, now)))
    ).filter((r) => !tried.has(`${r.id} ${r.startsAt.getTime()}`));
    for (const r of due) tried.add(`${r.id} ${r.startsAt.getTime()}`);
    for (let i = 0; i < due.length; i += AT_ONCE) {
      const done = await Promise.allSettled(due.slice(i, i + AT_ONCE).map((row) => go(deps, meetings, calendar, row)));
      for (const d of done) if (d.status === "rejected") failed.push(d.reason);
    }
  };
  // Before the read, and without one: no stranger's events hold up a meeting that starts, and `go` reads its own again.
  await join();

  const rows = await db.select().from(meetingInvites);
  const followed = new Set(rows.map((r) => r.eventId));
  const byId = new Map<string, Invitation | null>();
  const people: People = { accounts: new Map(), places: new Map() };
  const ahead = new Date(now.getTime() + AHEAD_MS);
  const until = await calendar
    .list(new Date(now.getTime() - BEHIND_MS), ahead, async (events) => {
      const named = events.map((event) => ({ event, parties: partiesOf(event, calendar.address) }));
      const { accounts, places } = await peopleOf(
        deps,
        named.flatMap(({ parties }) => parties ?? []),
        rows.map((r) => r.userId),
      );
      for (const [address, userId] of accounts) people.accounts.set(address, userId);
      for (const [userId, theirs] of places) people.places.set(userId, theirs);
      for (const [i, { event, parties }] of named.entries()) {
        if (i % EVENTS_PER_YIELD === 0) await new Promise((resolve) => setImmediate(resolve));
        // Read whole only for somebody here.
        const ours =
          followed.has(event.id) ||
          (parties && [parties.organizer, ...parties.guests].some((address) => accounts.has(address)));
        byId.set(event.id, ours ? readInvitation(event, calendar.address, parties) : null);
      }
    })
    .catch((error) => {
      failed.push(error);
      return null;
    });
  if (until) {
    const dates = [...byId.values()]
      .flatMap((d) => (d && d.facts.endsAt > now ? [d] : []))
      .sort((a, b) => a.facts.startsAt.getTime() - b.facts.startsAt.getTime());
    const byUid = groupBy(dates, (d) => eventOf(d.facts));
    const at: Read = { calendar, byId, byUid, until, people };
    await each(rows, (row) => follow(deps, at, row));
    await each(await newInvites(deps, at, dates, rows), (row) =>
      db.insert(meetingInvites).values(row).onConflictDoNothing(),
    );
    const open = await db
      .select()
      .from(meetingInvites)
      .where(or(eq(meetingInvites.state, "asked"), going))
      .orderBy(meetingInvites.startsAt);
    const lately: Lately = new Map();
    await each(open, (row) => sayDue(deps, row, now, lately));
    const over = (ms: number) => lt(meetingInvites.endsAt, new Date(now.getTime() - ms));
    await db
      .delete(meetingInvites)
      .where(or(and(eq(meetingInvites.repeats, false), over(KEPT_MS)), over(REPEATS_KEPT_MS)));
    // Found as it starts, or moved to now.
    await join();
    // Whoever runs the server has to clear it: past what one read takes, nobody's invitation is seen.
    if (until < ahead) failed.push(new Error("The meetings calendar has more dates than one read takes"));
  }
  if (failed.length) throw failed[0];
}

const going = eq(meetingInvites.state, "going");

/** One read of the calendar and who it names. */
interface Read {
  calendar: MeetingCalendar;
  /** Null: an event there Lodi has no way to go to. */
  byId: Map<string, Invitation | null>;
  /** The dates not over yet of each `eventOf`, the next one first. */
  byUid: Map<string, Invitation[]>;
  until: Date;
  people: People;
}

/** What an invitation is once its date is behind it. */
const endedAs = (r: InviteRow): InviteState =>
  r.state === "asked" ? "past" : r.state === "going" ? (r.meetingId ? "past" : "failed") : r.state;

/** Brings one invitation to what the calendar says now: its next date, its new time, a new question, or nothing more. */
async function follow(deps: CallsEngine, read: Read, row: InviteRow): Promise<unknown> {
  const now = nowOf(deps);
  const place = placeOf(read.people, row);
  // Everything they said dies with their membership.
  if (!place) return deps.db.delete(meetingInvites).where(eq(meetingInvites.id, row.id));
  const roleAt = (d: Invitation) => askedOn(d, read.people).get(row.userId);
  const dates = read.byUid.get(eventOf(row))?.filter(roleAt) ?? [];
  const next = dates.find((d) => d.facts.eventId !== row.eventId);
  const date = (d: Invitation, leave?: InviteState, again = true) =>
    toDate(deps, row, d, { role: roleAt(d) as InviteRole, always: place.always, leave, again });

  const at = read.byId.get(row.eventId);
  if (row.endsAt <= now && !(at && at.facts.endsAt > now)) {
    const ended = endedAs(row);
    if (next) return date(next, ended, false);
    return ended === row.state ? null : change(deps, row, { state: ended });
  }
  // Its date was moved past the next one, or another before it. One already said to be about to start is seen through.
  const start = at?.facts.startsAt ?? row.startsAt;
  const [first] = dates;
  const under = same(row.soonFor, start) || same(row.joinedFor, start);
  if (first && first !== at && first.facts.startsAt > now && first.facts.startsAt < start && !under) {
    return date(first, isOpen(row) && !isSent(row) ? "changed" : undefined, false);
  }
  if (at === undefined)
    return gone(deps, read, row, next && (() => date(next, isOpen(row) ? "off" : undefined, false)));

  const role = at ? roleAt(at) : undefined;
  if (at && sameMeeting(row, at, role)) {
    const { facts } = at;
    const moved = !same(facts.startsAt, row.startsAt);
    // Its start was corrected while Lodi is in it.
    const within = moved && isSent(row) && facts.startsAt <= now;
    if (["off", "changed"].includes(row.state) || (moved && ["skipped", "past", "failed"].includes(row.state))) {
      return date(at);
    }
    // Been to already: a yes sends Lodi to one meeting, however often its organizer moves it.
    if (moved && !within && isSent(row)) return date(at);
    // Nor does a stranger who keeps moving it ring its guest each time.
    if (moved && !within && role === "guest" && isSoon(row)) return date(at, "changed");
    const always = row.state === "asked" && role === "organizer" && standing(row, place.always);
    const stopped = row.state === "going" && row.by === "always" && !place.always && !isSoon(row);
    const differs = Object.entries(facts).some(([k, v]) => String(v) !== String(row[k as keyof typeof facts]));
    if (!always && !stopped && !differs) return null;
    return change(deps, row, {
      ...facts,
      ...(within ? { soonFor: facts.startsAt, joinedFor: facts.startsAt } : moved ? { meetingId: null } : {}),
      ...(always ? { state: "going", by: "always" } : stopped ? { state: "asked", by: null } : {}),
    });
  }
  if (row.state === "no") return at && role ? change(deps, row, { ...at.facts, role }) : null;
  if (at && role) return date(at, isOpen(row) ? "changed" : undefined);
  // Still on, for a guest who hasn't accepted it as it is now.
  return callOff(deps, row, at?.facts.organizer === row.organizer ? "changed" : "off");
}

const isOpen = (r: InviteRow) => r.state === "asked" || r.state === "going";

/** The person's standing yes, unless they were asked about this one since. */
const standing = (r: InviteRow, always: Date | null) =>
  Boolean(always && !(r.state === "asked" && r.askedAt && r.askedAt >= always));

const callOff = (deps: CallsEngine, row: InviteRow, state: "off" | "changed") =>
  isOpen(row) && !isSent(row) ? change(deps, row, { state }) : null;

/** A date the calendar no longer has. */
async function gone(deps: CallsEngine, read: Read, row: InviteRow, toNext: (() => Promise<unknown>) | undefined) {
  if (row.startsAt >= read.until || isSent(row)) return null;
  if (toNext) return toNext();
  if (!isOpen(row)) return null;
  // Nobody was asked yet, so there is no card to correct, and strangers may leave any number of these.
  if (row.state === "asked" && !row.messageId) return deps.db.delete(meetingInvites).where(unchanged(row));
  // Asked for by its id: it may only have moved out of what is read.
  const event = await read.calendar.get(row.eventId);
  if (!event) return callOff(deps, row, "off");
  const d = readInvitation(event, read.calendar.address);
  return d && sameMeeting(row, d, row.role) ? change(deps, row, d.facts) : callOff(deps, row, d ? "changed" : "off");
}

/**
 * Puts an invitation on another date, or on a meeting that changed: Lodi goes there only for a standing yes, an
 * organizer's no to a repeating event stands, and the rest is asked. A link or an organizer that changed since their
 * card is asked about whatever they said of all of theirs. `again`: at once, not a day before.
 */
function toDate(
  deps: CallsEngine,
  row: InviteRow,
  d: Invitation,
  to: { role: InviteRole; always: Date | null; leave: InviteState | undefined; again: boolean },
) {
  const kept = sameMeeting(row, d, to.role);
  const refused = kept && to.role === "organizer" && row.state === "no";
  const every = kept && d.facts.repeats && row.by === "yes";
  const always = (kept || !row.messageId) && standing(row, to.always);
  const by = to.role === "guest" || refused ? null : every ? "yes" : always ? "always" : null;
  const state = by ? "going" : refused ? "no" : "asked";
  // A question nobody answered, or a yes nothing was said for yet, goes on in the card it has.
  const stays = kept && to.role === "organizer" && state === row.state && !isSoon(row);
  // Going on to this one with no question: only the date its card named is off.
  const leave = by && (to.leave === "off" || to.leave === "changed") ? "skipped" : (to.leave ?? row.state);
  return change(
    deps,
    row,
    {
      ...d.facts,
      role: to.role,
      state,
      by,
      error: null,
      soonFor: null,
      joinedFor: null,
      meetingId: null,
      ...(to.again ? { askedAt: nowOf(deps) } : {}),
    },
    stays ? {} : { leave },
  );
}

/** The invitations nobody was asked about yet, each on its next date, in the workspace the person used last. */
async function newInvites(deps: CallsEngine, read: Read, dates: Invitation[], rows: InviteRow[]) {
  const now = nowOf(deps);
  const { people } = read;
  const known = new Set(rows.map((r) => `${r.userId} ${eventOf(r)}`));
  const guests = new Map<string, number>();
  const count = (event: string) => guests.set(event, (guests.get(event) ?? 0) + 1);
  for (const r of rows) if (r.role === "guest") count(eventOf(r));
  const offered = new Map<string, Promise<MeetingPlatform[]>>();
  const offers = (orgId: string) => getOrMake(offered, orgId, () => meetingPlatforms(deps, orgId));
  const made: (typeof meetingInvites.$inferInsert)[] = [];
  for (const d of dates) {
    const event = eventOf(d.facts);
    for (const [userId, role] of askedOn(d, people)) {
      const key = `${userId} ${event}`;
      if (known.has(key)) continue;
      if (role === "guest" && (guests.get(event) ?? 0) >= GUESTS) break;
      known.add(key);
      for (const p of people.places.get(userId) ?? []) {
        if (!p.may || !p.lodiId || !(await offers(p.orgId)).includes(d.facts.platform)) continue;
        const always = role === "organizer" && p.always;
        if (always) answerCalendar(read.calendar, { ...d.facts, role }, "accepted");
        made.push({
          ...d.facts,
          orgId: p.orgId,
          userId,
          agentId: p.lodiId,
          role,
          ...(always ? { state: "going", by: "always" } : { state: "asked" }),
          createdAt: now,
          updatedAt: now,
        });
        if (role === "guest") count(event);
        break;
      }
    }
  }
  return made;
}

/** Whose events each person was asked about in the last day, null for their own. */
type Lately = Map<string, (string | null)[]>;

/** Posts what is due of an invitation: its question, or the line just before the start. */
async function sayDue(deps: CallsEngine, row: InviteRow, now: Date, lately: Lately) {
  const left = row.startsAt.getTime() - now.getTime();
  if (row.endsAt <= now) return;
  if (row.state === "going") {
    if (left > SOON_MS || isSoon(row) || isSent(row)) return;
    // Moved by little since that line: its card has the new time, and nobody is rung again.
    const told = row.soonFor && row.startsAt.getTime() - row.soonFor.getTime() < SOON_MS;
    await (told ? change : say)(deps, row, { soonFor: row.startsAt });
    return;
  }
  // Another date of what they were asked about before waits for the day before it.
  if (row.messageId || (row.askedAt && row.askedAt < now && left > DAY_MS)) return;
  const person = `${row.orgId} ${row.userId}`;
  const asked = lately.get(person) ?? (await askedLately(deps, row, now));
  lately.set(person, asked);
  const times = left <= SOON_MS ? 2 : 1;
  const guest = row.role === "guest";
  if (asked.filter((by) => (by !== null) === guest).length >= MEETING_ASKS_A_DAY * times) return;
  if (guest && asked.filter((by) => by === row.organizer).length >= MEETING_ASKS_BY_ONE * times) return;
  if (await say(deps, row, { askedAt: now })) asked.push(guest ? row.organizer : null);
}

async function askedLately(deps: CallsEngine, row: InviteRow, now: Date) {
  const asked = await deps.db
    .select({ organizer: sql<string | null>`${messages.meta}->'meetingInvite'->>'organizer'` })
    .from(messages)
    .innerJoin(channels, eq(channels.id, messages.channelId))
    .where(
      and(
        eq(channels.orgId, row.orgId),
        eq(channels.dmKey, personAgentDmKey(row.userId, row.agentId)),
        gt(messages.createdAt, new Date(now.getTime() - DAY_MS)),
        sql`${messages.meta}->'meetingInvite'->>'soon' = 'false'`,
      ),
    );
  return asked.map((a) => a.organizer);
}

/**
 * Sends Lodi to a meeting it has a yes for. The event is read once more and every rule holds again, or nobody goes: the
 * next read says what changed. A refusal that may pass is tried again until ten minutes after the start; any other,
 * and the last one, is on the card.
 */
async function go(
  deps: CallsEngine,
  meetings: MeetingSettings,
  calendar: MeetingCalendar,
  row: InviteRow,
): Promise<unknown> {
  const { db } = deps;
  const now = nowOf(deps);
  if (row.state !== "going" || row.endsAt <= now) return null;
  /** Changes it as it is by now: the person may have answered since. Null once it's another date's, or Lodi isn't to go. */
  const since = async (set: Change) => {
    const [r] = await db.select().from(meetingInvites).where(eq(meetingInvites.id, row.id));
    return r?.state === "going" && same(r.startsAt, row.startsAt) ? change(deps, r, set) : null;
  };
  const fail = (error: InviteRow["error"]) => since({ state: "failed", error });
  const isIn = (meetingId: string) => db.update(meetingInvites).set({ meetingId }).where(eq(meetingInvites.id, row.id));
  /** The meeting itself, when the workspace's Lodi is in it, whoever sent it there. */
  const held = async () =>
    (await liveMeetings(db, meetings, row.orgId)).find((m) => m.key && hashOf(m.key) === row.linkHash)?.meeting.id;
  const late = now.getTime() >= row.startsAt.getTime() + SOON_MS;
  if (isSent(row)) {
    if (row.meetingId || now.getTime() - row.updatedAt.getTime() < SENT_MS) return null;
    const there = await held();
    if (there) return isIn(there);
    if (late) return fail(null);
    const freed = await change(deps, row, { joinedFor: null });
    return freed && go(deps, meetings, calendar, freed);
  }
  let event: CalendarEvent | null;
  try {
    event = await calendar.get(row.eventId);
  } catch (error) {
    if (late) await fail(null);
    throw error;
  }
  const at = event && readInvitation(event, calendar.address);
  if (!at) return null;
  const people = await peopleOf(deps, [{ organizer: at.facts.organizer, guests: at.guests }], [row.userId]);
  const place = placeOf(people, row);
  if (!place || !same(at.facts.startsAt, row.startsAt)) return null;
  // Turned off since, with no line said of this date yet.
  if (row.by === "always" && !place.always && !isSoon(row)) return null;
  if (!sameMeeting(row, at, askedOn(at, people).get(row.userId))) return null;

  if (!(await change(deps, row, { joinedFor: row.startsAt }))) return null;
  try {
    const dm = await openPersonAgentDm(db, row.orgId, row.userId, row.agentId);
    const { meetingId } = await startMeeting(deps, row.userId, row.orgId, dm.id, { link: at.link.url });
    return await isIn(meetingId);
  } catch (error) {
    const refusal = refusalOf(error);
    // A colleague's yes, or a pasted link, took it there first.
    const there = refusal?.code === "meeting.already_there" && (await held());
    if (there) return isIn(there);
    if (!late && (!refusal || PASSES.has(refusal.code))) {
      await since({ joinedFor: null });
    } else {
      await fail(refusal);
    }
    if (!refusal) throw error;
    return null;
  }
}

export const refusalOf = (error: unknown): InviteRow["error"] =>
  error instanceof ConflictError ||
  error instanceof ForbiddenError ||
  error instanceof NotFoundError ||
  error instanceof ValidationError
    ? { code: error.code, ...(error.params ? { params: error.params } : {}) }
    : null;

/** An invitation, for the one person it asks. */
async function inviteFor(deps: CallsEngine, userId: string, orgId: string, inviteId: string) {
  const [row] = await deps.db
    .select()
    .from(meetingInvites)
    .where(and(eq(meetingInvites.orgId, orgId), eq(meetingInvites.id, inviteId), eq(meetingInvites.userId, userId)));
  const membership = row && (await getMembership(deps.db, userId, orgId));
  if (!membership) throw new NotFoundError("Invitation not found", "meeting.not_found");
  return { row, membership };
}

/** What an answer changes now; null: it no longer fits. `always`: the person's standing yes, turned on or off. */
function answered(r: InviteRow, answer: MeetingInviteAnswer, now: Date): (Change & { always?: boolean }) | null {
  const over = r.endsAt <= now;
  const started = r.startsAt <= now || isSent(r);
  // Answered in the last minutes, the card is the line itself: no second message says the same.
  const soonFor = now.getTime() >= r.startsAt.getTime() - SOON_MS ? { soonFor: r.startsAt } : {};
  const asked = { state: "asked" as const, by: null, askedAt: now, soonFor: null };
  switch (answer) {
    case "yes":
      return r.state === "asked" && !over ? { state: "going", by: "yes", ...soonFor } : null;
    case "always":
      if (r.state !== "asked" || r.role !== "organizer" || over) return null;
      return { state: "going", by: "always", always: true, ...soonFor };
    case "no":
      return r.state === "asked" && !over ? { state: "no" } : null;
    case "skip":
      return r.state === "going" && isSoon(r) && !started ? { state: "skipped" } : null;
    case "ask_first":
      if (r.state !== "going" || !isSoon(r) || started || !(r.by === "always" || (r.by && r.repeats))) return null;
      return { by: null, always: false };
    case "undo":
      if (r.state === "no") return over ? null : asked;
      if (started) return null;
      if (r.state === "skipped") return { state: "going" };
      if (r.state !== "going" || isSoon(r)) return null;
      return { ...asked, ...(r.by === "always" ? { always: false } : {}) };
  }
}

const ON_CALENDAR: Partial<Record<MeetingInviteAnswer, CalendarAnswer>> = {
  yes: "accepted",
  always: "accepted",
  no: "declined",
  undo: "needsAction",
};

/** The asked person's answer. One that no longer fits is refused, and the card says what it is now. */
export async function answerMeetingInvite(
  deps: CallsEngine,
  userId: string,
  orgId: string,
  inviteId: string,
  answer: MeetingInviteAnswer,
): Promise<MeetingInviteCard> {
  const { row, membership } = await inviteFor(deps, userId, orgId, inviteId);
  const now = nowOf(deps);
  const changed = () => new ConflictError("This invitation changed meanwhile.", "meeting.invite_changed");
  const to = deps.meetings?.calendar ? answered(row, answer, now) : null;
  if (!to) throw changed();
  if ((answer === "yes" || answer === "always") && !can(membership, "bring_agents_out")) throw meetingForbidden();
  const { always, ...set } = to;
  const next = await change(deps, row, set, {
    also: async (tx) => {
      if (always !== undefined) {
        await tx
          .update(organizationMembers)
          .set({ alwaysMeetingsAt: always ? now : null })
          .where(and(eq(organizationMembers.orgId, orgId), eq(organizationMembers.userId, userId)));
      }
      // Asked as it was about to start, or later: they are in it by now, and nothing is left to wait for.
      const lastMinute = row.askedAt && row.askedAt.getTime() >= row.startsAt.getTime() - SOON_MS;
      if (set.state === "going" && answer !== "undo" && (row.startsAt <= now || lastMinute)) {
        const dedupeKey = `${MEETING_INVITES_JOB}:${row.id}:${now.getTime()}`;
        await enqueue(tx, { orgId, kind: MEETING_INVITES_JOB, payload: { inviteId }, dedupeKey });
      }
    },
  });
  if (!next) throw changed();
  deps.wake?.();
  const status = row.state === "skipped" ? undefined : ON_CALENDAR[answer];
  // One guest's no isn't Lodi's while it goes for another.
  const [other] =
    status && status !== "accepted"
      ? await deps.db
          .select({ id: meetingInvites.id })
          .from(meetingInvites)
          .where(and(eq(meetingInvites.eventId, row.eventId), going, ne(meetingInvites.id, row.id)))
          .limit(1)
      : [];
  if (status && !other && deps.meetings?.calendar) answerCalendar(deps.meetings.calendar, row, status);
  return inviteCard(next);
}
