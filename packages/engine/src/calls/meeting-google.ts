import { setTimeout as sleep } from "node:timers/promises";
import { GoogleMeetError } from "@agenteschat/adapters";
import { and, type Executor, eq, inArray, isNull, ne, or, schema } from "@agenteschat/db";
import { type BridgeDeps, warmFor } from "./bridge";
import { keepMeetingPeople, type SeatPeopleEvent } from "./meeting-people";
import { hideUnproven, liveMeetings, type MeetingRow } from "./meetings";

const { accounts, callMeetings, organizationMembers, users } = schema;

type Meeting = Pick<MeetingRow, "id" | "orgId">;

/** The waits before each reading once somebody comes in: at once, then 1, 3 and 8 seconds after. */
const TRIES_MS = [0, 1000, 2000, 5000];
/** The least time between two readings somebody's ask brings, and the longest an ask waits for one. */
const REST_MS = 3000;
const ASK_WAIT_MS = 2000;

/**
 * ponytail: each process reads for itself. Two at once for one meeting cost a few more calls to Google and write the same
 * thing, one after the other.
 */
const reading = new Map<string, Promise<boolean>>();
const resting = new Set<string>();
const watching = new Map<string, symbol>();

/** Who the meeting's page shows now, what is shown with it, and Google asked who the new ones are. */
export async function seatPeople(deps: BridgeDeps, event: SeatPeopleEvent) {
  const kept = await keepMeetingPeople(deps, event);
  if (!kept) return null;
  await hideUnproven(deps, event.seatId);
  if (kept.came) void watchAccounts(deps, { id: event.seatId, orgId: kept.orgId });
  return kept.seen;
}

/** Google is asked until it says who everyone there is, or the tries are over: most are of no workspace of ours. */
export async function watchAccounts(deps: BridgeDeps, meeting: Meeting): Promise<void> {
  if (!deps.meetings?.google) return;
  const turn = Symbol();
  watching.set(meeting.id, turn);
  for (const wait of TRIES_MS) {
    await sleep(wait, undefined, { ref: false });
    if (watching.get(meeting.id) !== turn) return;
    if (!(await readOnce(deps, meeting))) break;
  }
  if (watching.get(meeting.id) === turn) watching.delete(meeting.id);
}

/** The meetings going on of this person's workspaces are read again: which account is theirs changed. */
export async function watchForPerson(deps: BridgeDeps, userId: string): Promise<void> {
  if (!deps.meetings?.google) return;
  const rows = await deps.db
    .select({ id: callMeetings.id, orgId: callMeetings.orgId })
    .from(callMeetings)
    .innerJoin(organizationMembers, eq(organizationMembers.orgId, callMeetings.orgId))
    .where(and(eq(organizationMembers.userId, userId), ne(callMeetings.state, "ended")));
  await Promise.all(rows.map((m) => watchAccounts(deps, m)));
}

/** Once more, as somebody unknown asks for something of the workspace: a member never has to ask twice. */
export async function readForAsk(deps: BridgeDeps, meeting: Meeting): Promise<void> {
  if (resting.has(meeting.id) && !reading.has(meeting.id)) return;
  await Promise.race([readOnce(deps, meeting), sleep(ASK_WAIT_MS, undefined, { ref: false })]);
}

/** One reading at a time for a meeting: whoever comes meanwhile waits for that one. True: somebody has no answer yet. */
function readOnce(deps: BridgeDeps, meeting: Meeting): Promise<boolean> {
  const { id } = meeting;
  const now = reading.get(id);
  if (now) return now;
  resting.add(id);
  setTimeout(() => resting.delete(id), REST_MS).unref();
  const read = readAccounts(deps, meeting)
    .catch((error) => {
      // Google's words may name people or the meeting: its status alone.
      deps.meetings?.log?.warn("meeting accounts unread", {
        status: error instanceof GoogleMeetError ? error.status : null,
      });
      return true;
    })
    .finally(() => reading.delete(id));
  reading.set(id, read);
  return read;
}

/**
 * Whose each tile is, by the Google account behind it: a tile and that account's device in the meeting carry the same
 * number. Whatever Google doesn't answer whole leaves everything as it was.
 */
async function readAccounts(deps: BridgeDeps, { id, orgId }: Meeting): Promise<boolean> {
  const { db, meetings } = deps;
  if (!meetings?.google) return false;
  const live = (await liveMeetings(db, meetings, orgId)).find((m) => m.meeting.id === id);
  const code = live?.key?.startsWith("meet:/") && live.key.slice("meet:/".length);
  if (!code || !live?.meeting.people?.items.some(unanswered)) return false;
  const { google } = meetings;
  const there = await google.signedIn(code);
  const ours = await membersBehind(
    db,
    orgId,
    there.map((p) => p.accountId),
  );
  const accountOf = new Map<number, string>();
  await Promise.all(
    there
      .filter((p) => ours.has(p.accountId))
      .map(async (p) => {
        for (const number of await google.devices(p.participant)) accountOf.set(number, p.accountId);
      }),
  );
  const { proven, lost, left } = await db.transaction(async (tx) => {
    const [row] = await tx
      .select({ people: callMeetings.people })
      .from(callMeetings)
      .where(and(eq(callMeetings.id, id), ne(callMeetings.state, "ended")))
      .for("update");
    const proven: string[] = [];
    if (!row?.people?.fresh) return { proven, lost: 0, left: false };
    // Whose the accounts are is read again under the lock: one unlinked meanwhile is nobody's.
    const members = await membersBehind(tx, orgId, [...new Set(accountOf.values())]);
    let lost = 0;
    const items = row.people.items.map((p) => {
      const account = p.here && p.session !== undefined ? accountOf.get(p.session) : undefined;
      if (!account) return p;
      const [userId, another] = members.get(account) ?? [];
      const is = userId && !another ? userId : null;
      if (p.sure && p.userId !== is) lost++;
      if (is && !(p.sure && p.userId === is)) proven.push(is);
      return is ? { ...p, userId: is, sure: "google" as const } : { ...p, sure: null };
    });
    if (proven.length || lost) {
      await tx
        .update(callMeetings)
        .set({ people: { ...row.people, items } })
        .where(eq(callMeetings.id, id));
    }
    return { proven, lost, left: items.some(unanswered) };
  });
  meetings.log?.info("meeting accounts", {
    signedIn: there.length,
    members: ours.size,
    devices: accountOf.size,
    proven: proven.length,
  });
  if (lost) await hideUnproven(deps, id);
  // Their first answer starts a process of its own.
  for (const userId of proven) void warmFor(deps, live.meeting.callId, userId).catch(() => {});
  return left;
}

/** A tile there now that Google can say something of, and hasn't. */
const unanswered = (p: NonNullable<MeetingRow["people"]>["items"][number]) =>
  p.here && p.session !== undefined && !p.sure;

/** The members of the workspace behind each of these Google accounts: the one they sign in with, or one they connected. */
async function membersBehind(db: Executor, orgId: string, ids: string[]): Promise<Map<string, string[]>> {
  const found = new Map<string, string[]>();
  if (!ids.length) return found;
  const rows = await db
    .select({ userId: users.id, connected: users.meetingGoogleId, signsIn: accounts.accountId })
    .from(organizationMembers)
    .innerJoin(users, eq(users.id, organizationMembers.userId))
    .leftJoin(accounts, and(eq(accounts.userId, users.id), eq(accounts.providerId, "google")))
    .where(
      and(
        eq(organizationMembers.orgId, orgId),
        isNull(users.blockedAt),
        or(inArray(users.meetingGoogleId, ids), inArray(accounts.accountId, ids)),
      ),
    );
  for (const id of new Set(ids)) {
    const whose = rows.filter((r) => r.connected === id || r.signsIn === id).map((r) => r.userId);
    if (whose.length) found.set(id, [...new Set(whose)]);
  }
  return found;
}
