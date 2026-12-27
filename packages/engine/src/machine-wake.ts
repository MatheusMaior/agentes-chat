import type { PubSub } from "@agenteschat/adapters";
import { and, type Database, eq, isNotNull, isNull, schema, sql } from "@agenteschat/db";
import { getAgentCached } from "./agents";
import { runBrainOf } from "./brains/select";
import { type MachineRow, machineOnline, publishMachineUpdated, shownStandby, TASK_OFFLINE_GRACE_MS } from "./machines";
import { recordWakeWanted } from "./operator-events";
import { enqueue } from "./outbox";
import { isRightHand, RIGHT_HAND, rightHandPerson, thinkingAgent } from "./right-hand";
import { routineFiresAt } from "./routines";
import { agentsOn, openOrg, standingRefusal } from "./standing";

const {
  machines,
  agents,
  agentRuns,
  machineTasks,
  machineHolds,
  browserHandoffs,
  organizationMembers,
  organizations,
  routines,
} = schema;

/**
 * The workspace's own computer asleep when nobody uses it (ADR 0161). The operator puts it in standby
 * (`setMachineStandby`) from what `machineActivity` says, and is asked to wake it (`machine.wake_wanted`) whenever
 * something wants it (`wantMachine`): a run, a person looking at it, a request sent to it. Its runner's hello clears
 * the standby (`machine-hub.ts`).
 */

/**
 * What wants the computer: a run (its turn, or its wait for the computer), a person's view of it, a request to it, or a
 * guess that a run comes soon (`intent`, `wake-intent.ts`).
 */
export type WakeWhy = "run" | "view" | "call" | "intent";

/** A computer is woken on a guess at most once this often, and at most `INTENT_WAKES_PER_HOUR` times an hour. */
export const INTENT_WAKE_EVERY_MS = 2 * 60_000;
export const INTENT_WAKES_PER_HOUR = 10;
// ponytail: per process; a workspace's people may sit on two replicas, each with its own count.
const intentWakes = new Map<string, number[]>();

/** `wanted_at` is written at most this often per computer and server process. */
export const WANTED_WRITE_MS = 30_000;
/** Wanted this recently, it is busy: an open view of the computer asks every few seconds. */
export const WANTED_BUSY_MS = 2 * 60_000;
/** Only runs and tasks created this recently count toward its last use: never a workspace's whole history. */
const ACTIVITY_WINDOW_MS = 7 * 86_400_000;

// ponytail: per process; each replica writes `wanted_at` at most every 30 seconds. A shared table if that ever matters.
const wantedWrites = new Map<string, number>();

const managedRow = (machineId: string) =>
  and(eq(machines.id, machineId), eq(machines.kind, "managed"), isNull(machines.deletedAt));

/**
 * Something wants this computer now: the workspace's own computer keeps when (`wanted_at`), and one in standby asks the
 * operator to wake it (`machine.wake_wanted`). Any other computer: nothing.
 */
export async function wantMachine(db: Database, machineId: string, why: WakeWhy, now = Date.now()) {
  if (why === "intent") return guessWake(db, machineId, now);
  const last = wantedWrites.get(machineId);
  const write = last === undefined || now - last >= WANTED_WRITE_MS;
  if (write) {
    if (wantedWrites.size >= 10_000) wantedWrites.clear();
    wantedWrites.set(machineId, now);
  }
  const columns = { orgId: machines.orgId, standbyAt: machines.standbyAt };
  const [row] = write
    ? await db
        .update(machines)
        .set({ wantedAt: new Date(now) })
        .where(managedRow(machineId))
        .returning(columns)
    : await db.select(columns).from(machines).where(managedRow(machineId));
  if (!row?.standbyAt) return;
  await recordWakeWanted(db, { orgId: row.orgId, machineId, why }, now);
  // The first want since it slept starts the wake's clock (`shownStandby`): past it, the apps hear it is down.
  const [first] = await db
    .update(machines)
    .set({ wakeWantedAt: new Date(now) })
    .where(and(managedRow(machineId), isNotNull(machines.standbyAt), isNull(machines.wakeWantedAt)))
    .returning({ id: machines.id });
  if (first) await checkWakeLater(db, row.orgId, machineId, new Date(now));
}

let wakeAtRunStart = false;
/** `WAKE_AT_RUN_START`, set at boot. */
export const setWakeAtRunStart = (on: boolean) => {
  wakeAtRunStart = on;
};

/**
 * Runs just written (committed) for these agents, or just picked up (`executor.ts`): with `WAKE_AT_RUN_START`, the
 * computer each one thinks on is asked to wake now (`run`), so the wake overlaps the run's wait for a job slot and its
 * context build instead of following them; the run asks again where it lines up for the computer. Never for an agent
 * that thinks with the API (its run never waits on the computer), nor a run `standingRefusal` fails (a workspace that
 * can't work, a held agent). Reads go through the per-process caches, so a warm server adds no statement for an API
 * agent. The right hand is on no computer: its run's is where the plan that thinks for its person is signed in
 * (`thinkingAgent`). Never throws: callers don't wait for it.
 */
export function wakeForRuns(
  db: Database,
  orgId: string,
  triggerMessageId: string,
  runs: readonly { id: string; agentId: string }[],
): Promise<void> {
  if (!wakeAtRunStart || runs.length === 0) return Promise.resolve();
  const wake = async () => {
    const machineIds = new Set<string>();
    for (const { id, agentId } of runs) {
      const stored = await getAgentCached(db, orgId, agentId);
      const agent =
        stored && isRightHand(stored)
          ? await thinkingAgent(db, stored, await rightHandPerson(db, stored, { id, orgId, triggerMessageId }))
          : stored;
      if (!agent?.machineId || runBrainOf({}, agent) === "model") continue;
      // A plan that doesn't serve the person: the run is refused (`rightHandPlanRefusal`).
      if (isRightHand(stored) && !agent.planForOthers) continue;
      if (await standingRefusal(db, orgId, agentId)) continue;
      machineIds.add(agent.machineId);
    }
    await Promise.all([...machineIds].map((machineId) => wantMachine(db, machineId, "run")));
  };
  return wake().catch(() => {});
}

/**
 * A guess that a run comes soon: one in standby, and not waking already, is asked back (`machine.wake_wanted` with
 * `why: intent`). Nothing else is written: no `wanted_at`, so the guess never counts as use and never keeps it awake,
 * and no wake's clock, so a guess that fails never shows the computer down.
 */
async function guessWake(db: Database, machineId: string, now: number) {
  const recent = (intentWakes.get(machineId) ?? []).filter((at) => now - at < 60 * 60_000);
  const last = recent.at(-1);
  if ((last !== undefined && now - last < INTENT_WAKE_EVERY_MS) || recent.length >= INTENT_WAKES_PER_HOUR) return;
  const [row] = await db
    .select({ orgId: machines.orgId, standbyAt: machines.standbyAt, wakeWantedAt: machines.wakeWantedAt })
    .from(machines)
    .where(managedRow(machineId));
  if (!row?.standbyAt || row.wakeWantedAt) return;
  if (intentWakes.size >= 10_000) intentWakes.clear();
  intentWakes.set(machineId, [...recent, now]);
  await recordWakeWanted(db, { orgId: row.orgId, machineId, why: "intent" }, now);
}

/** Tests: forgets the guesses' wakes. */
export const resetIntentWakes = () => intentWakes.clear();

/** One `machine.wake_overdue` per wake's clock: it is due when the clock runs out. */
const checkWakeLater = (db: Database, orgId: string, machineId: string, wakeWantedAt: Date) =>
  enqueue(db, {
    orgId,
    kind: WAKE_OVERDUE_JOB,
    payload: { machineId },
    dedupeKey: `${WAKE_OVERDUE_JOB}:${machineId}:${wakeWantedAt.getTime()}`,
    runAt: new Date(wakeWantedAt.getTime() + TASK_OFFLINE_GRACE_MS),
  });

export const WAKE_OVERDUE_JOB = "machine.wake_overdue";

/**
 * `machine.wake_overdue`: a computer wanted awake a grace ago. Still asleep, it no longer reads online to people
 * (`shownStandby`), and their apps refetch it (`standby: false`).
 */
export async function wakeOverdue(deps: { db: Database; pubsub?: PubSub }, machineId: string, now = new Date()) {
  const [row] = await deps.db.select().from(machines).where(managedRow(machineId));
  if (!row?.wakeWantedAt || machineOnline(row, now) || shownStandby(row, now)) return;
  await publishMachineUpdated(deps.pubsub, row.orgId, machineId, { standby: false });
}

/**
 * `PUT …/machines/{machineId}/standby`: the operator put the workspace's own computer in standby (`standby_at` keeps
 * the first time), or took it out; its people's apps read it again. Null: the workspace has no such managed computer.
 * The wake's clock (`wake_wanted_at`) survives a standby said again. Taken out while asleep, the computer is starting:
 * it reads waking until its runner's hello clears the clock, or the clock runs out (`shownStandby`).
 */
export async function setMachineStandby(
  deps: { db: Database; pubsub?: PubSub },
  orgId: string,
  machineId: string,
  standby: boolean,
) {
  const [row] = await deps.db
    .update(machines)
    .set(
      standby
        ? {
            standbyAt: sql`coalesce(${machines.standbyAt}, now())`,
            wakeWantedAt: sql`case when ${machines.standbyAt} is null then null else ${machines.wakeWantedAt} end`,
          }
        : {
            standbyAt: null,
            // Asleep (in standby, its runner gone): it is starting now.
            wakeWantedAt: sql`case when ${machines.standbyAt} is not null and not ${machines.online}
              then coalesce(${machines.wakeWantedAt}, now()) else ${machines.wakeWantedAt} end`,
          },
    )
    .where(and(eq(machines.orgId, orgId), managedRow(machineId)))
    .returning();
  if (!row) return null;
  if (!standby && row.wakeWantedAt) await checkWakeLater(deps.db, orgId, machineId, row.wakeWantedAt);
  // What people see: still waking (or asleep), or not.
  await publishMachineUpdated(deps.pubsub, orgId, machineId, { standby: shownStandby(row) });
  return { standby };
}

/**
 * Whether the workspace's own computer is in use now (`busy`) and when it last was (`lastUsedAt`), for the operator to
 * decide when it sleeps. Busy: a run of the workspace queued or running, a run waiting for this computer, a task
 * running on it, something an agent keeps running on it (a live hold, ADR 0176), someone in control of one of its
 * agents' screens, or someone wanting it in the last `WANTED_BUSY_MS`.
 * Last used: the latest of the workspace's runs and this computer's tasks (of the last 7 days), `wanted_at`, and its
 * people's last visit; last worked (`workedAt`): the same without the visit. Next routine (`routineDueAt`): when the
 * soonest routine that starts a run of an agent working on this computer fires, so the operator has it awake by then.
 * One query.
 */
export async function machineActivity(
  db: Database,
  machine: Pick<MachineRow, "id" | "orgId">,
  now = new Date(),
): Promise<{ busy: boolean; lastUsedAt: Date | null; workedAt: Date | null; routineDueAt: Date | null }> {
  const { id, orgId } = machine;
  const since = sql`${new Date(now.getTime() - ACTIVITY_WINDOW_MS).toISOString()}::timestamptz`;
  const nowAt = sql`${now.toISOString()}::timestamptz`;
  // A null never reaches a decoder: the type says it may still come back.
  const at = (v: string | Date): Date | null => new Date(v);
  const [row] = await db
    .select({
      wantedAt: machines.wantedAt,
      working: sql<boolean>`exists (select 1 from ${agentRuns}
          where ${agentRuns.orgId} = ${orgId} and ${agentRuns.status} in ('queued', 'running'))
        or exists (select 1 from ${agentRuns}
          where ${agentRuns.waitingMachineId} = ${id} and ${agentRuns.status} = 'waiting_input')
        or exists (select 1 from ${machineTasks}
          where ${machineTasks.machineId} = ${id} and ${machineTasks.status} = 'running')
        or exists (select 1 from ${machineHolds}
          where ${machineHolds.machineId} = ${id} and ${machineHolds.endedAt} is null
            and (${machineHolds.until} is null or ${machineHolds.until} > ${nowAt}))
        or exists (select 1 from ${browserHandoffs}
          where ${browserHandoffs.orgId} = ${orgId} and ${browserHandoffs.machineId} = ${id}
            and ${browserHandoffs.status} = 'active')`,
      // The last run finished and the active ones (a run has `finished_at` once it isn't active), each on its own partial
      // index: never every run of the window, thousands in a busy workspace.
      runAt: sql<Date | null>`greatest(
        (select max(r.finished_at) from ${agentRuns} r where r.org_id = ${orgId} and r.finished_at > ${since}),
        (select max(r.updated_at) from ${agentRuns} r where r.org_id = ${orgId} and r.created_at > ${since}
          and r.status in ('queued', 'running', 'waiting_approval', 'waiting_input')))`.mapWith(at),
      // Agent by agent, on the (org_id, agent_id, created_at) index.
      taskAt: sql<Date | null>`(select max(t.updated_at) from ${agents} a
        join ${machineTasks} t on t.org_id = a.org_id and t.agent_id = a.id and t.created_at > ${since}
        where a.org_id = ${orgId} and t.machine_id = ${id})`.mapWith(at),
      seenAt: sql<Date | null>`(select max(${organizationMembers.lastSeenAt}) from ${organizationMembers}
        where ${organizationMembers.orgId} = ${orgId})`.mapWith(at),
      // Paused, deleted and fired-once routines have no next slot, and a reminder only posts. A slot of a workspace
      // that can't work or has all its agents paused, or of a held agent, passes without a run (`standingRefusal` in `fireClaimedRun`). The right hand
      // works on the workspace's own computer, the only one this is read for. Inner names are aliased: unqualified ones
      // here resolve to `routines`.
      routineDueAt: sql<Date | null>`(select min(${routineFiresAt}) from ${routines}
        where ${routines.orgId} = ${orgId} and ${routines.active} and ${routines.deletedAt} is null
          and ${routines.nextRunAt} is not null and ${routines.triggerType} in ('schedule', 'once')
          and coalesce(${routines.target}->>'reminder', 'false') <> 'true'
          and exists (select 1 from ${organizations} where ${organizations.id} = ${orgId} and ${openOrg} and ${agentsOn})
          and ${routines.agentId} in (select ra.id from ${agents} ra where ra.org_id = ${orgId}
            and ra.operator_hold_at is null
            and (ra.machine_id = ${id} or (ra.machine_id is null and ra.builtin = ${RIGHT_HAND}))))`.mapWith(at),
    })
    .from(machines)
    .where(eq(machines.id, id));
  if (!row) return { busy: false, lastUsedAt: null, workedAt: null, routineDueAt: null };
  const wanted = row.wantedAt !== null && now.getTime() - row.wantedAt.getTime() < WANTED_BUSY_MS;
  const latest = (...ds: (Date | null)[]) => {
    const times = ds.filter((d): d is Date => d !== null).map((d) => d.getTime());
    return times.length ? new Date(Math.max(...times)) : null;
  };
  return {
    busy: row.working || wanted,
    lastUsedAt: latest(row.runAt, row.taskAt, row.wantedAt, row.seenAt),
    workedAt: latest(row.runAt, row.taskAt, row.wantedAt),
    routineDueAt: row.routineDueAt,
  };
}
