import type { AgentScope } from "@agenteschat/adapters";
import { and, asc, type Database, desc, type Executor, eq, isNotNull, isNull, schema, sql } from "@agenteschat/db";
import { getAgentCached, workspaceHomeId } from "./agents";
import { actsForNobody, fromApp, runAuthorityById, UUID } from "./authority";
import { BROWSER_SCOPE, DESKTOP_SCOPE } from "./browser/types";
import { ForbiddenError, NotFoundError } from "./errors";
import type { MachineCaller } from "./machine-hub";
import { can, getMembership } from "./organizations";
import { place } from "./places";
import { personBehindCall } from "./requester";
import { isRightHand, isRightHandId, RIGHT_HAND, rightHandReader, soleReader } from "./right-hand";
import { SANDBOX_SCOPE } from "./sandbox-scope";
import { grantedScopeKeys, grantKey } from "./tools/scopes";
import type { ToolContext } from "./tools/types";

const { agents, organizationMembers, rightHandSeats, users } = schema;

/**
 * The right hand's computer (ADR 0175). One agents row answers everyone, so on the workspace's own computer each
 * person has a seat: a stored random id the computer takes for an agent's, which gives that person's right hand its
 * own OS user, home, browser profile and sign-ins there. Where others read what it does (a channel, a widget, a
 * routine that reports outside its creator's own conversation) it works in one more seat, the workspace's shared one,
 * with an id, a user and a home of its own (`runSeat`). On a computer that runs every agent as one OS user, the
 * workspace's only person's seat works in the agent's own folder instead (`seatFolder`). The agent's own id never goes to a
 * computer for anything but its locked
 * chat turn (the hub refuses it), so a request built without a seat fails instead of landing every member in one home.
 *
 * A person's own seat may instead sit on a computer that person connected (ADR 0175, amendment of 2026-12-02), as any
 * agent of theirs does: `seatPlaceOf` says where each seat is. The shared seat never leaves the workspace's computer.
 * Another computer a run names (`computer`) takes the same seat's id, as it takes any agent's: whether the run may use
 * that computer is its rule's call (`checkDeviceUse`), made before the request is built (amendment of 2026-12-19).
 */

/**
 * Whose seat the shared one is, where a seat's person is kept (`right_hand_seats.user_id`, a run's seat): no
 * person's id is this, and no membership matches it, so nothing that looks a person's seat up can answer with it.
 */
export const SHARED_SEAT = "shared";

/** Whose seat a person's own request reaches: their own, or with `shared` the workspace's shared one. */
export const viewerSeat = (viewer: { userId: string; shared?: boolean }) =>
  viewer.shared ? SHARED_SEAT : viewer.userId;

/** The person a seat's owner is, for what is kept per person (a handoff's `seat_user_id`): null for the shared one. */
export const seatUserOf = (owner: string | null | false | undefined): string | null =>
  owner && owner !== SHARED_SEAT ? owner : null;

/**
 * Loaded on first use: both modules import this one, and a static import back would
 * run their importers before they have finished loading.
 */
const machines = () => import("./machines");
const sandbox = () => import("./sandbox");

/** A call with no place on the workspace's computer: no conversation behind it, or a person who is not a member. */
export const NO_SEAT_MESSAGE =
  "You have no computer for this: the person behind it is not a member of this workspace, or the call belongs to no conversation. Hand this to an agent that has a computer (ask_agent, tell_agent, or create_issue assigned to it), and never ask the person to try again here.";

/** The workspace has no computer of its own connected: the right hand has none either. */
export const NO_HOME_MESSAGE = `You have no computer of your own here: this workspace has no computer of its own connected. Another computer computer_status lists as one you may use works when you name it with \`computer\`. Otherwise an admin connects one in ${place("devices")}, or makes one an admin connected there the workspace's own: on its page, "Belongs to the workspace" on and open to everyone in the workspace. Say so, and until then hand this to an agent that has a computer (ask_agent, tell_agent, or create_issue assigned to it) when one does; never ask the person to try again.`;

/**
 * A new seat's id. The computer names an OS user from an id's first 8 letters and digits and never frees one, so the
 * id starts like no agent's and no seat's there has, gone ones included: a clash would leave the person with no seat.
 */
async function newSeatId(db: Executor): Promise<string> {
  for (let tries = 0; tries < 8; tries++) {
    const id = crypto.randomUUID();
    const starts = (table: typeof agents | typeof rightHandSeats) =>
      db
        .select({ id: table.id })
        .from(table)
        .where(sql`left(${table.id}::text, 8) = ${id.slice(0, 8)}`)
        .limit(1);
    if ((await starts(agents)).length + (await starts(rightHandSeats)).length === 0) return id;
  }
  throw new Error("No free id for a seat");
}

/** A seat that is still someone's: a member's, or the workspace's shared one. */
const seatKept = sql`(${organizationMembers.userId} is not null or ${rightHandSeats.userId} = ${SHARED_SEAT})`;
const seatMember = and(
  eq(organizationMembers.orgId, rightHandSeats.orgId),
  eq(organizationMembers.userId, rightHandSeats.userId),
);

/**
 * `userId`'s live seat in the workspace, or with `SHARED_SEAT` the workspace's shared one, made on first use; null
 * for someone who isn't a member, and with `make` off for a seat that doesn't exist yet. One live row per owner: the
 * table's unique index keeps two first uses at once to one seat.
 */
export async function seatOf(
  db: Executor,
  orgId: string,
  userId: string,
  make = true,
  /** Where a person's seat made now is (`seatPlaceOf`'s pick): a computer they connected, or null for the workspace's. */
  machineId: string | null = null,
): Promise<{ id: string; made: boolean } | null> {
  const live = () =>
    db
      .select({ id: rightHandSeats.id })
      .from(rightHandSeats)
      .leftJoin(organizationMembers, seatMember)
      .where(
        and(
          eq(rightHandSeats.orgId, orgId),
          eq(rightHandSeats.userId, userId),
          isNull(rightHandSeats.removedAt),
          seatKept,
        ),
      );
  const [had] = await live();
  if (had) return { id: had.id, made: false };
  if (!make) return null;
  const id = await newSeatId(db);
  await db.execute(
    userId === SHARED_SEAT
      ? sql`insert into ${rightHandSeats} (id, org_id, user_id) values (${id}::uuid, ${orgId}::uuid, ${SHARED_SEAT})
          on conflict do nothing`
      : sql`insert into ${rightHandSeats} (id, org_id, user_id, machine_id)
          select ${id}::uuid, om.org_id, om.user_id, ${machineId}::uuid from ${organizationMembers} om
          where om.org_id = ${orgId}::uuid and om.user_id = ${userId}
          on conflict do nothing`,
  );
  const [made] = await live();
  // Another first use made it meanwhile: this one found it, and only the one that made it tells the computers.
  return made ? { id: made.id, made: made.id === id } : null;
}

/**
 * A seat is gone: a person's with their membership, the shared one (`SHARED_SEAT`) with the workspace's computer or
 * with every computer grant of the right hand. The computer hears its id is deleted, and the next use starts anew.
 */
export async function removeSeat(db: Executor, orgId: string, userId: string) {
  await db
    .update(rightHandSeats)
    .set({ removedAt: new Date() })
    .where(and(eq(rightHandSeats.orgId, orgId), eq(rightHandSeats.userId, userId), isNull(rightHandSeats.removedAt)));
}

/**
 * The live seats of the workspace: its members', with each person's name and language for the computer's own lists,
 * and the shared one, which has neither.
 */
export async function liveSeats(db: Executor, orgId: string) {
  return db
    .select({
      id: rightHandSeats.id,
      userId: rightHandSeats.userId,
      machineId: rightHandSeats.machineId,
      person: users.name,
      locale: users.locale,
    })
    .from(rightHandSeats)
    .leftJoin(organizationMembers, seatMember)
    .leftJoin(users, eq(users.id, organizationMembers.userId))
    .where(and(eq(rightHandSeats.orgId, orgId), isNull(rightHandSeats.removedAt), seatKept))
    .orderBy(rightHandSeats.createdAt);
}

/**
 * Seats that are gone, the latest first: removed ones, and a person's whose membership is gone whatever removed it.
 * The shared seat has no membership to lose: only its removal ends it.
 */
export async function removedSeatIds(db: Executor, orgId: string, limit: number): Promise<string[]> {
  const rows = await db
    .select({ id: rightHandSeats.id })
    .from(rightHandSeats)
    .where(
      and(
        eq(rightHandSeats.orgId, orgId),
        sql`(${isNotNull(rightHandSeats.removedAt)} or (${rightHandSeats.userId} <> ${SHARED_SEAT}
          and not exists (select 1 from ${organizationMembers} om
            where om.org_id = ${rightHandSeats.orgId} and om.user_id = ${rightHandSeats.userId})))`,
      ),
    )
    .orderBy(desc(sql`coalesce(${rightHandSeats.removedAt}, ${rightHandSeats.createdAt})`))
    .limit(limit);
  return rows.map((r) => r.id);
}

/** What a computer's own lists call the shared seat beside the right hand's name, where a person's seat has theirs. */
const SHARED_SEAT_LABEL = "shared";

/** A seat's name on a computer (its OS user's description): the right hand's, and whose seat it is. */
export const seatName = (agentName: string, seat: { userId: string; person: string | null }) => {
  const whose = seat.userId === SHARED_SEAT ? SHARED_SEAT_LABEL : seat.person;
  return whose ? `${agentName} (${whose})` : agentName;
};

/** The seat as the computer names it: the right hand's handle, and whose it is in the OS user's description. */
const seatScope = (
  seatId: string,
  agent: { handle: string; name: string },
  seat: { userId: string; person: string | null },
): AgentScope => ({ id: seatId, handle: agent.handle, name: seatName(agent.name, seat) });

/**
 * Every live seat as a request names it, each on the computer it sits on (`seatPlaces`): what stops the right hand's
 * work on a computer (its hold, its workspace's) stops each of them, since nothing there goes by the agent's own id.
 */
export async function seatScopes(db: Executor, orgId: string): Promise<{ machineId: string; agent: AgentScope }[]> {
  const [rightHand] = await db
    .select({ handle: agents.handle, name: agents.name })
    .from(agents)
    .where(and(eq(agents.orgId, orgId), eq(agents.builtin, RIGHT_HAND)));
  if (!rightHand) return [];
  return (await seatPlaces(db, orgId)).flatMap((s) =>
    s.place ? [{ machineId: s.place, agent: seatScope(s.id, rightHand, s) }] : [],
  );
}

/** Whether a seat is still there: not removed, and a person's while they are still a member. */
export async function seatLive(db: Executor, seatId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: rightHandSeats.id })
    .from(rightHandSeats)
    .leftJoin(organizationMembers, seatMember)
    .where(and(eq(rightHandSeats.id, seatId), isNull(rightHandSeats.removedAt), seatKept));
  return Boolean(row);
}

/**
 * Why a person's place went back to the workspace's computer: the computer they picked is `gone` (removed, unpaired,
 * marked the workspace's or set up to keep many users apart), or their `role` no longer lets them use their own
 * agents' computers (`own_computers`).
 */
export type PlaceFallback = "gone" | "role";

/**
 * The computers a person may put their own place on: ones they connected and still have paired, not marked the
 * workspace's, where every agent is the computer's one OS user, and only where any agent may live on one
 * (`mayBeHome`). A Linux server set up to keep users apart (`system` mode) and the workspace's own computers never
 * are: a place there is the workspace's computer's to give. Most recently seen first.
 */
export async function ownPlaceComputers(db: Executor, orgId: string, userId: string) {
  const m = schema.machines;
  // Where workspaces have their own computer (Cloud), no agent lives on one a person brought (`mayBeHome`).
  const { mayBeHome } = await machines();
  const rows = await db
    .select()
    .from(m)
    .where(
      and(
        eq(m.orgId, orgId),
        eq(m.kind, "connected"),
        eq(m.pairedByUserId, userId),
        eq(m.belongsToWorkspace, false),
        isNotNull(m.tokenHash),
        isNull(m.deletedAt),
        sql`coalesce(${m.executors}->>'mode', '') <> 'system'`,
      ),
    )
    .orderBy(sql`${m.lastSeenAt} desc nulls last`, asc(m.createdAt));
  return rows.filter(mayBeHome);
}

/** Whether a person's role lets them put their own place on a computer of theirs: the key of their agents' computers. */
const mayOwnPlace = async (db: Executor, orgId: string, userId: string) =>
  can(await getMembership(db, userId, orgId), "own_computers");

/**
 * Where `owner`'s seat works (`SHARED_SEAT`: the shared one, always the workspace's computer): `machineId`, null when
 * there is none, and `own` when it is a computer that person connected. A person's choice stands while the computer is
 * still theirs to use (`ownPlaceComputers`, `own_computers`); otherwise the workspace's computer, with `fallback` saying
 * why and `chosen` the computer they had picked. With no seat yet, the pick its first use saves (`seatOf`): the
 * workspace's computer when there is one, else the most recently seen of theirs that is online and that nobody else
 * may use. Saved then, the place never moves by itself: a workspace computer added later takes nothing away.
 */
export async function seatPlaceOf(
  db: Executor,
  orgId: string,
  owner: string,
): Promise<{ machineId: string | null; own: boolean; fallback: PlaceFallback | null; chosen: string | null }> {
  const home = async () => ({
    machineId: await workspaceHomeId(db, orgId),
    own: false,
    fallback: null,
    chosen: null,
  });
  if (owner === SHARED_SEAT) return home();
  const [seat] = await db
    .select({ machineId: rightHandSeats.machineId })
    .from(rightHandSeats)
    .leftJoin(organizationMembers, seatMember)
    .where(
      and(
        eq(rightHandSeats.orgId, orgId),
        eq(rightHandSeats.userId, owner),
        isNull(rightHandSeats.removedAt),
        seatKept,
      ),
    );
  if (seat && !seat.machineId) return home();
  const allowed = await mayOwnPlace(db, orgId, owner);
  const theirs = await ownPlaceComputers(db, orgId, owner);
  if (seat?.machineId) {
    const chosen = seat.machineId;
    if (allowed && theirs.some((m) => m.id === chosen)) return { machineId: chosen, own: true, fallback: null, chosen };
    const fallback = !allowed && theirs.some((m) => m.id === chosen) ? "role" : "gone";
    return { ...(await home()), fallback, chosen };
  }
  const workspace = await home();
  if (workspace.machineId || !allowed) return workspace;
  const { machineOnline } = await machines();
  const pick = theirs.find((m) => m.audienceMode === "owner" && machineOnline(m));
  return { machineId: pick?.id ?? null, own: Boolean(pick), fallback: null, chosen: null };
}

/**
 * A person puts their own place on a computer they connected (`ownPlaceComputers`, with `own_computers`), or with null
 * back on the workspace's. Only for themselves: nobody, an admin included, places another person's. Their seat is made
 * now when it isn't yet. Moving copies no files or sign-ins: the old place stays as it was. `told`: the workspace's
 * computers hear who they serve now.
 */
export async function setSeatPlace(
  db: Executor,
  orgId: string,
  userId: string,
  machineId: string | null,
  told?: (orgId: string) => Promise<void>,
) {
  if (!(await getMembership(db, userId, orgId))) throw new ForbiddenError("You are not a member of this workspace");
  if (machineId) {
    if (!(await mayOwnPlace(db, orgId, userId))) {
      throw new ForbiddenError("Your role doesn't let you use your own agents' computers");
    }
    if (!(await ownPlaceComputers(db, orgId, userId)).some((m) => m.id === machineId)) {
      throw new NotFoundError("Not a computer you connected here");
    }
  }
  const seat = await seatOf(db, orgId, userId, true, machineId);
  if (!seat) throw new ForbiddenError("You are not a member of this workspace");
  if (!seat.made) {
    await db.update(rightHandSeats).set({ machineId }).where(eq(rightHandSeats.id, seat.id));
  }
  await told?.(orgId);
}

/**
 * Every live seat (`liveSeats`) with the computer it sits on now (`place`, `seatPlaceOf`'s rule): the shared one and a
 * person's with no computer of their own on the workspace's, a person's on the computer they picked while it is still
 * theirs to use.
 */
export async function seatPlaces(db: Executor, orgId: string) {
  const seats = await liveSeats(db, orgId);
  const home = await workspaceHomeId(db, orgId);
  return Promise.all(
    seats.map(async (seat) => ({
      ...seat,
      place: seat.machineId ? (await seatPlaceOf(db, orgId, seat.userId)).machineId : home,
    })),
  );
}

/**
 * Whether `machineId` is one of the right hand's places: the workspace's computer, or one a person's seat sits on.
 * What a request from a computer under the right hand's name (its git credential) is checked against.
 */
export async function rightHandPlaceOn(db: Executor, orgId: string, machineId: string) {
  return (
    (await seatPlaces(db, orgId)).some((s) => s.place === machineId) || (await workspaceHomeId(db, orgId)) === machineId
  );
}

/** A computer as a seat's rules read it. */
type SeatMachine = { id: string; orgId: string };

/** Why the right hand has no seat: no computer to put it on (`no_home`), or the person isn't a member (`no_seat`). */
export type SeatRefusal = "no_home" | "no_seat";

/**
 * `userId`'s seat (or with `SHARED_SEAT` the shared one) on `machine` as a request's agent, or why there is none. The
 * one place a seat is given. A seat made now is kept where it sits (`seatPlaceOf`), the workspace's own computer unless
 * its person picked one they connected; on any other computer of the workspace it is the same id, as an agent's is on a
 * computer it names (whose rule the caller checked). Where every agent there is the same OS user, a
 * seat is a folder and a browser profile of that user, as any agent's there is (ADR 0175, amendment of 2026-11-22).
 * `told`: tells the workspace's computers of a seat just made, which they list like an agent (its containers, its
 * desktop kept), before its first request. `make` off (reading a screen's state): a seat that doesn't exist yet is
 * not made, and its scope is null.
 */
async function seatOn(
  db: Executor,
  agent: { orgId: string; handle: string; name: string },
  userId: string,
  machine: SeatMachine | null,
  told?: (orgId: string) => Promise<void>,
  make = true,
): Promise<{ ok: true; scope: AgentScope | null } | { ok: false; reason: SeatRefusal; message: string }> {
  if (!machine || machine.orgId !== agent.orgId) return { ok: false, reason: "no_home", message: NO_HOME_MESSAGE };
  const place = await seatPlaceOf(db, agent.orgId, userId);
  const seat = await seatOf(db, agent.orgId, userId, make, place.own ? place.machineId : null);
  if (!seat) return make ? { ok: false, reason: "no_seat", message: NO_SEAT_MESSAGE } : { ok: true, scope: null };
  if (seat.made) await told?.(agent.orgId);
  const [person] =
    userId === SHARED_SEAT ? [] : await db.select({ name: users.name }).from(users).where(eq(users.id, userId));
  return { ok: true, scope: seatScope(seat.id, agent, { userId, person: person?.name ?? null }) };
}

/** A run of the right hand as its seat is chosen from it. */
type SeatRun = Pick<ToolContext, "orgId" | "agentId" | "channelId" | "runId" | "triggerMessageId"> & { db: Executor };

/**
 * Whose seat a run of the right hand works in: a person's user id, or `SHARED_SEAT`. The one place it is decided, from
 * who is behind the run and where its work is read, never from what the model says (ADR 0175, addendum of 2026-12-04).
 *
 * - A person's own seat for every run of theirs: in their own DM with it, whatever started the run (what they typed, a
 *   routine's report, another agent's note, a connected app's event, a hand-off), unless another person or someone
 *   outside is behind it; and a routine's own run that only they read (`rightHandReader`).
 * - The shared seat for everything others read: a channel and any thread in one, a widget, a routine that reports where
 *   others read, a run another person is behind in someone's DM, and one fed by someone outside the workspace (a
 *   webhook's calls, an integration app's message: ADR 0251), who writes what it reads and may read what it says.
 *
 * So what one person's seat holds is never worked on where another person reads or by a run another person is behind,
 * and a run in the shared seat is never given a person's.
 */
export async function runSeat(ctx: SeatRun): Promise<string> {
  // Ids the database would refuse are no run's: nobody is behind them, and a failed read fails the call instead of
  // choosing a seat.
  const run = {
    ...ctx,
    runId: UUID.test(ctx.runId ?? "") ? ctx.runId : "",
    triggerMessageId: UUID.test(ctx.triggerMessageId ?? "") ? ctx.triggerMessageId : "",
  };
  const reader = await soleReader(ctx.db, ctx.channelId, ctx.agentId);
  if (reader) {
    const behind = await personBehindCall(run);
    if (behind) return behind === reader ? reader : SHARED_SEAT;
    const authority = run.runId ? await runAuthorityById(ctx.db, ctx.orgId, run.runId) : null;
    return actsForNobody(authority) || fromApp(authority) ? SHARED_SEAT : reader;
  }
  return (await rightHandReader(run)) ?? SHARED_SEAT;
}

/**
 * Whether a run of the right hand works in the workspace's shared seat (`runSeat`), for a caller that holds only the
 * run's id (the Vault): a run that is gone reads as shared. False for any other agent.
 */
export async function inSharedSeat(db: Executor, run: { orgId: string; agentId: string; runId: string }) {
  if (!(await isRightHandId(db, run.orgId, run.agentId))) return false;
  const [row] = UUID.test(run.runId)
    ? await db
        .select({ channelId: schema.agentRuns.channelId, triggerMessageId: schema.agentRuns.triggerMessageId })
        .from(schema.agentRuns)
        .where(and(eq(schema.agentRuns.orgId, run.orgId), eq(schema.agentRuns.id, run.runId)))
    : [];
  return !row || (await runSeat({ db, ...run, ...row })) === SHARED_SEAT;
}

/** The id of the seat a run works in, when it exists (nothing is made): what a row kept for a seat is checked against. */
export async function runSeatId(ctx: SeatRun): Promise<string | null> {
  const owner = await runSeat(ctx);
  return (await seatOf(ctx.db, ctx.orgId, owner, false))?.id ?? null;
}

/**
 * What a run of the right hand has of a computer: a person's own `seat` on the workspace's, their place on a computer
 * of their `own`, the workspace's `shared` one, or `none` at all.
 */
export type SeatState = "seat" | "own" | "shared" | "none";

/**
 * A computer that runs every agent as one OS user, where a seat is only a folder of that user. A managed computer
 * counts as one that keeps users apart even before its runner's first hello reports it.
 */
export const oneUserComputer = (m: { kind: string; executors?: { mode?: string } | null }) =>
  m.kind !== "managed" && m.executors?.mode !== "system";

/**
 * The folder a seat works in on a computer that runs every agent as one OS user (ADR 0175, addendum of 2026-12-04),
 * as fields of its request's `agent`; null for its own folder (`<handle>-<first 8 of the seat's id>`).
 *
 * - The right hand's own folder (`<handle>-<first 8 of the agent's id>`, where its locked turn already thinks) is one
 *   person's: the seat that holds it (`right_hand_seats.agent_folder`). The workspace's only member takes it with their
 *   seat's first request there while no other person has ever had a seat; it never passes to anyone else, a removed
 *   seat's included, so one person's notes never reach another's runs.
 * - Every other seat keeps its own folder: each other person's, one per person, and the shared seat, always. The
 *   shared place is the workspace's, there for whoever joins; and the runner keys a browser session by the seat's id
 *   while its profile lives in the folder, so two seats in one folder would start two Chromes on one profile.
 *
 * `mergeFolders`: the holder's seats, removed ones too, the live one first (its browser profile is the one kept whole).
 * `mergeNotes`: once, with the request that takes the folder, the shared seat's, whose notes (`MEMORY.md`, `memory/`)
 * the runner moves in: the person's routines kept their day logs there before (every run there was theirs, as they
 * were the only member and no one else ever had a seat). Never another person's.
 */
export async function seatFolder(
  db: Executor,
  orgId: string,
  machineId: string,
  seatId: string,
): Promise<{ folder: string; mergeFolders: string[]; mergeNotes?: string[] } | null> {
  if (!UUID.test(seatId)) return null;
  const [seat] = await db
    .select({ userId: rightHandSeats.userId })
    .from(rightHandSeats)
    .where(and(eq(rightHandSeats.orgId, orgId), eq(rightHandSeats.id, seatId), isNull(rightHandSeats.removedAt)));
  if (!seat || seat.userId === SHARED_SEAT) return null;
  const [machine] = await db
    .select({ kind: schema.machines.kind, executors: schema.machines.executors })
    .from(schema.machines)
    .where(and(eq(schema.machines.orgId, orgId), eq(schema.machines.id, machineId)));
  if (!machine || !oneUserComputer(machine)) return null;
  const took = await db
    .update(rightHandSeats)
    .set({ agentFolder: true })
    .where(
      and(
        eq(rightHandSeats.id, seatId),
        sql`(select count(*) from ${organizationMembers} m where m.org_id = ${orgId}::uuid) = 1`,
        sql`exists (select 1 from ${organizationMembers} m where m.org_id = ${orgId}::uuid and m.user_id = ${seat.userId})`,
        sql`not exists (select 1 from ${rightHandSeats} o where o.org_id = ${orgId}::uuid
          and (o.agent_folder or o.user_id not in (${seat.userId}, ${SHARED_SEAT})))`,
      ),
    )
    .returning({ id: rightHandSeats.id });
  const [holder] = await db
    .select({ id: rightHandSeats.id })
    .from(rightHandSeats)
    .where(and(eq(rightHandSeats.orgId, orgId), eq(rightHandSeats.agentFolder, true)));
  if (holder?.id !== seatId) return null;
  const [agent] = await db
    .select({ id: agents.id })
    .from(agents)
    .where(and(eq(agents.orgId, orgId), eq(agents.builtin, RIGHT_HAND)));
  if (!agent) return null;
  const seats = (userId: string) =>
    db
      .select({ id: rightHandSeats.id })
      .from(rightHandSeats)
      .where(and(eq(rightHandSeats.orgId, orgId), eq(rightHandSeats.userId, userId)))
      .orderBy(sql`${rightHandSeats.removedAt} is not null`, desc(rightHandSeats.createdAt));
  const mergeFolders = (await seats(seat.userId)).map((row) => row.id);
  // ponytail: only the request that takes the folder carries them; one that never opens the folder (a Vault key, a
  // task's status) leaves those notes where they were. A column marking the move done would retry it.
  const mergeNotes = took.length ? (await seats(SHARED_SEAT)).map((row) => row.id) : [];
  return { folder: agent.id, mergeFolders, ...(mergeNotes.length ? { mergeNotes } : {}) };
}

type SeatRunRow = { orgId: string; agentId: string; channelId: string; id: string; triggerMessageId: string };

/**
 * What a run of the right hand has of a computer, for what its prompt says: its `state`, and `oneUser` when the
 * workspace's computer runs every agent as one OS user, so a seat there is a folder the other agents' commands can
 * read. It makes no seat: the first request does. `none` too while every tool of a computer is off for it (its
 * grants, the workspace's switch for commands): a prompt never names a computer the run can't use.
 */
export async function seatPlace(db: Database, run: SeatRunRow): Promise<{ state: SeatState; oneUser: boolean }> {
  const owner = await runSeat({ db, ...run, runId: run.id });
  const place = await seatPlaceOf(db, run.orgId, owner);
  const machine = place.machineId ? await (await machines()).getMachine(db, run.orgId, place.machineId) : null;
  if (!machine) return { state: "none", oneUser: false };
  const oneUser = oneUserComputer(machine);
  const keys = await grantedScopeKeys(db, run.orgId, run.agentId);
  const has = (scope: string) => keys.has(grantKey(null, scope));
  const commands = has(SANDBOX_SCOPE) && (await (await sandbox()).getSandboxSettings(db, run.orgId)).enabled;
  if (!commands && !has(BROWSER_SCOPE) && !has(DESKTOP_SCOPE)) return { state: "none", oneUser };
  if (place.own) return { state: "own", oneUser };
  return { state: owner === SHARED_SEAT ? "shared" : "seat", oneUser };
}

/** `seatPlace`'s state alone. */
export const seatState = async (db: Database, run: SeatRunRow): Promise<SeatState> => (await seatPlace(db, run)).state;

/**
 * Whose screen a run's tools act on: nobody's in particular for an agent (its screen is one), and for the right hand
 * the owner of the seat the run uses (a person, or `SHARED_SEAT`), or `false` for a call with no conversation, which
 * has no screen at all.
 */
export async function screenPersonOf(
  db: Executor,
  ctx: Pick<ToolContext, "orgId" | "agentId"> & Partial<Pick<ToolContext, "channelId" | "runId" | "triggerMessageId">>,
): Promise<string | null | false> {
  if (!(await isRightHandId(db, ctx.orgId, ctx.agentId))) return null;
  if (!ctx.channelId) return false;
  return runSeat({
    db,
    orgId: ctx.orgId,
    agentId: ctx.agentId,
    channelId: ctx.channelId,
    runId: ctx.runId ?? "",
    triggerMessageId: ctx.triggerMessageId ?? "",
  });
}

export type ScopeContext = Pick<ToolContext, "orgId" | "agentId"> &
  Partial<Pick<ToolContext, "channelId" | "runId" | "triggerMessageId">> & { db: Database };

/** The conversation, run and message behind a tool's call, from which the right hand's seat is chosen (`runSeat`). */
export type RunRef = Partial<Pick<ToolContext, "channelId" | "runId" | "triggerMessageId">> & {
  /** This run's `toolMachineId`, shared by the sources of one listing (`ListedFor.computer`). */
  computer?: () => Promise<string | null>;
  /** This run's `runBrowserMachine`, shared the same way (`ListedFor.browserMachine`). */
  browserMachine?: () => Promise<string | null>;
};

/**
 * The computer an agent's tools act on: its own, or for the right hand, which is on none (ADR 0137 §1), the one the
 * seat of `run` sits on (`seatPlaceOf`): a person's own computer in their own conversation when they picked it, else
 * the workspace's. Without a conversation, the workspace's.
 */
export async function toolMachineId(
  db: Executor,
  agent: { id?: string; orgId: string; machineId: string | null; builtin?: string | null } | null | undefined,
  run?: RunRef,
): Promise<string | null> {
  if (!agent) return null;
  if (agent.machineId || !isRightHand(agent)) return agent.machineId;
  if (run?.computer) return run.computer();
  if (!agent.id || !run?.channelId) return workspaceHomeId(db, agent.orgId);
  const owner = await runSeat({
    db,
    orgId: agent.orgId,
    agentId: agent.id,
    channelId: run.channelId,
    runId: run.runId ?? "",
    triggerMessageId: run.triggerMessageId ?? "",
  });
  return (await seatPlaceOf(db, agent.orgId, owner)).machineId;
}

/**
 * The language an agent's browser speaks to sites: its person's (the owner's app language), so every agent of theirs
 * on a computer reads the same pages, never what one profile picked up. Null without an owner who chose one.
 */
export async function agentLang(db: Executor, agent: { ownerUserId: string | null } | null | undefined) {
  if (!agent?.ownerUserId) return null;
  const [row] = await db.select({ locale: users.locale }).from(users).where(eq(users.id, agent.ownerUserId));
  return row?.locale ?? null;
}

/**
 * The agent a request to `machineId` is for, built from a tool call: the agent itself, or for the right hand the seat
 * its run works in (`runSeat`: a person's own, or the shared one), on whichever computer of the workspace the call is
 * for: whether it may use that one is checked before (`checkDeviceUse` for a computer it names). Throws what the agent
 * reads when the right hand has no seat: a call with no conversation, a person who isn't a member, a computer gone.
 */
export async function machineScope(
  hub: Pick<MachineCaller, "status" | "agentsChanged">,
  ctx: ScopeContext,
  machineId: string,
): Promise<AgentScope> {
  const agent = await getAgentCached(ctx.db, ctx.orgId, ctx.agentId);
  if (!isRightHand(agent)) {
    const lang = await agentLang(ctx.db, agent);
    return {
      id: ctx.agentId,
      handle: agent?.handle ?? "agent",
      ...(agent?.name ? { name: agent.name } : {}),
      ...(lang ? { lang } : {}),
    };
  }
  const owner =
    agent && ctx.channelId
      ? await runSeat({
          ...ctx,
          channelId: ctx.channelId,
          runId: ctx.runId ?? "",
          triggerMessageId: ctx.triggerMessageId ?? "",
        })
      : null;
  if (!agent || !owner) throw new (await sandbox()).SandboxUnavailableError(NO_SEAT_MESSAGE);
  const status = await hub.status(machineId);
  const seat = await seatOn(ctx.db, agent, owner, status && { id: machineId, orgId: status.orgId }, async (orgId) =>
    hub.agentsChanged?.(orgId),
  );
  if (!seat.ok) throw new (await sandbox()).SandboxUnavailableError(seat.message);
  if (!seat.scope) throw new (await sandbox()).SandboxUnavailableError(NO_SEAT_MESSAGE);
  return seat.scope;
}

/**
 * What the server remembers of an agent's screen is kept under this: the agent, and for the right hand whose seat the
 * run works in too, since each seat is another screen and one must never be compared with another's.
 */
export async function screenKey(
  ctx: Pick<ToolContext, "db" | "orgId" | "agentId" | "channelId" | "runId" | "triggerMessageId">,
) {
  const key = `${ctx.orgId}:${ctx.agentId}`;
  return isRightHand(await getAgentCached(ctx.db, ctx.orgId, ctx.agentId)) ? `${key}:${await runSeat(ctx)}` : key;
}

/** A scope's id when it is a seat, for rows that keep which seat their work runs in; null for the agent's own. */
export const seatIdOf = (ctx: { agentId: string }, scope: AgentScope) => (scope.id === ctx.agentId ? null : scope.id);

/**
 * The agent a person's own request reaches on a computer (watching, driving, a terminal, its files): the agent, or
 * for the right hand that person's own seat and no other person's, admins included; with `shared`, the workspace's
 * shared seat, which whoever may reach an agent's computer may (the caller checks that). Everything that opens
 * something of an agent on a computer for a signed-in person goes through here: it takes who asks and never whose
 * seat, so nothing can name another person's. `reason`: why the right hand has no seat for them. `make` off (a
 * screen's state, not opening it): a seat that doesn't exist yet stays unmade, and its scope is null.
 */
export async function viewerScope(
  db: Database,
  orgId: string,
  agentId: string,
  viewerId: string,
  told?: (orgId: string) => Promise<void>,
  make = true,
  shared = false,
): Promise<
  | { machineId: string | null; scope: AgentScope | null; seat: boolean }
  | { reason: SeatRefusal; message: string }
  | null
> {
  const [agent] = await db
    .select({
      orgId: agents.orgId,
      handle: agents.handle,
      name: agents.name,
      machineId: agents.machineId,
      builtin: agents.builtin,
    })
    .from(agents)
    .where(and(eq(agents.orgId, orgId), eq(agents.id, agentId)));
  if (!agent) return null;
  if (!isRightHand(agent)) {
    return { machineId: agent.machineId, scope: { id: agentId, handle: agent.handle, name: agent.name }, seat: false };
  }
  const { machineId } = await seatPlaceOf(db, orgId, shared ? SHARED_SEAT : viewerId);
  const machine = machineId ? await (await machines()).getMachine(db, orgId, machineId) : null;
  const seat = await seatOn(
    db,
    agent,
    shared ? SHARED_SEAT : viewerId,
    machine && { id: machine.id, orgId: machine.orgId },
    told,
    make,
  );
  return seat.ok ? { machineId, scope: seat.scope, seat: true } : { reason: seat.reason, message: seat.message };
}
