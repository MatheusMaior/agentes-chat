import type { PubSub } from "@agenteschat/adapters";
import { and, asc, type Database, type Executor, eq, isNotNull, isNull, schema, sql } from "@agenteschat/db";
import { recordAudit } from "./audit";
import { caches } from "./cache";
import { RUN_PAUSE_TOPIC, stopRun } from "./cancel";
import { requirePermission } from "./organizations";
import { enqueue } from "./outbox";
import { missStaleRoutineRun } from "./routine-firing";
import { ROUTINE_CATCH_UP_MS } from "./routine-state";
import { runState } from "./run-state";
import { pausedByAdminSql } from "./runs";
import { AgentsPausedError, orgStanding, workRefusal } from "./standing";

const { agentRuns, agentRunSteps, channels, organizations, users } = schema;

/**
 * An admin's pause of every agent and routine of the workspace (ADR 0340), from the task manager. The people's own
 * switch, never the operator's hold (`standing.ts`): each has its columns, its words and who may lift it.
 *
 * - A run at work is checkpointed as at a server's stop and parked (`parkForPause` in the executor), and so is any
 *   other when its job comes: the wait `AGENTS_PAUSED_WAIT`, which no job ends.
 * - Resume queues those runs alone, the oldest first, `PAUSE_RESUME_GAP_MS` apart. A routine someone paused stays so.
 * - One parked longer than `PAUSED_RUN_MAX_MS`, or a routine's that never began and whose slot is too old, never runs.
 */
export const PAUSE_RESUME_GAP_MS = 2_000;
export const PAUSED_RUN_MAX_MS = 7 * 24 * 3600_000;

/**
 * It had done something before the pause: a routine's then finishes it, however old its slot. A computer's turn that
 * failed counts no turn, but the calls it made here are steps, one that waits for an approval too. `agent_runs.id` is
 * spelled out, as in `passedSql`.
 */
const begunSql = sql<boolean>`(${agentRuns.turns} > 0 or coalesce(${agentRuns.transcript} ? 'interruptedTurn', false)
  or exists (select 1 from ${agentRunSteps} where ${agentRunSteps.runId} = agent_runs.id
    and ${agentRunSteps.kind} in ('tool_call', 'tool_result')))`;

interface PauseDeps {
  db: Database;
  pubsub?: PubSub;
}

export interface AgentsPause {
  at: Date;
  /** Null: their account is gone. */
  by: { userId: string; name: string } | null;
}

/** The pause as the task manager says it; null while the agents work. */
export async function agentsPauseOf(db: Executor, orgId: string): Promise<AgentsPause | null> {
  const [row] = await db
    .select({ at: organizations.agentsPausedAt, userId: users.id, name: users.name })
    .from(organizations)
    .leftJoin(users, eq(users.id, organizations.agentsPausedByUserId))
    .where(eq(organizations.id, orgId));
  if (!row?.at) return null;
  return { at: row.at, by: row.userId ? { userId: row.userId, name: row.name ?? "" } : null };
}

/** Pauses them all, for an admin. Already paused, it keeps who did and since when. */
export async function pauseAgents(deps: PauseDeps, userId: string, orgId: string): Promise<AgentsPause | null> {
  const { db, pubsub } = deps;
  await requirePermission(db, userId, orgId, "administrator");
  await db.transaction(async (tx) => {
    const [paused] = await tx
      .update(organizations)
      .set({ agentsPausedAt: new Date(), agentsPausedByUserId: userId })
      .where(and(eq(organizations.id, orgId), isNull(organizations.agentsPausedAt)))
      .returning({ id: organizations.id });
    if (paused)
      await recordAudit(tx, {
        orgId,
        actor: { type: "person", id: userId },
        action: "organization.agents_paused",
        target: { type: "organization", id: orgId },
      });
  });
  caches.standing.delete(`${orgId}:`);
  // Told to the processes running them; one that misses it sees the pause at the run's next beat (`executeRun`), and a
  // run whose worker is gone parks once the sweep hands it on.
  const running = await db
    .select({ id: agentRuns.id })
    .from(agentRuns)
    .where(and(eq(agentRuns.orgId, orgId), eq(agentRuns.status, "running")));
  for (const { id } of running)
    await pubsub?.publish(RUN_PAUSE_TOPIC, { type: "run.pause", runId: id }).catch(() => undefined);
  return agentsPauseOf(db, orgId);
}

/** What a run parked by the pause goes on with: one job per park. */
export const wakePausedRun = (db: Executor, run: { id: string; orgId: string }, waitId: string, runAt?: Date) =>
  enqueue(db, {
    orgId: run.orgId,
    kind: "agent_run.execute",
    payload: { runId: run.id, wait: waitId },
    dedupeKey: `agent_run.execute:${run.id}:resume:${waitId}`,
    maxAttempts: 4,
    ...(runAt ? { runAt } : {}),
  });

/**
 * Whether the pause still holds, read from the database for a run that just parked: Resume may have come between its
 * look and its park. This process then forgets what it had cached, or the run would park again at once.
 */
export async function stillPaused(db: Executor, orgId: string) {
  if (await agentsPauseOf(db, orgId)) return true;
  caches.standing.delete(`${orgId}:`);
  return false;
}

/**
 * Lets them go on, for an admin: what the pause parked is queued again, and nothing else is touched. Refused while the
 * workspace is on hold or suspended by whoever runs the server, with that refusal's own words: each run would only
 * fail at it.
 */
export async function resumeAgents(
  deps: PauseDeps,
  userId: string,
  orgId: string,
  now = new Date(),
): Promise<{ resumed: number }> {
  const { db } = deps;
  await requirePermission(db, userId, orgId, "administrator");
  const held = workRefusal(await orgStanding(db, orgId));
  if (held) throw held;
  const lifted = await db.transaction(async (tx) => {
    const [row] = await tx
      .update(organizations)
      .set({ agentsPausedAt: null, agentsPausedByUserId: null })
      .where(and(eq(organizations.id, orgId), isNotNull(organizations.agentsPausedAt)))
      .returning({ id: organizations.id });
    if (row)
      await recordAudit(tx, {
        orgId,
        actor: { type: "person", id: userId },
        action: "organization.agents_resumed",
        target: { type: "organization", id: orgId },
      });
    return Boolean(row);
  });
  caches.standing.delete(`${orgId}:`);
  if (!lifted) return { resumed: 0 };
  await endLatePausedRuns(deps, { orgId, now });
  const parked = await db
    .select({
      id: agentRuns.id,
      orgId: agentRuns.orgId,
      unbegun: sql<boolean>`${agentRuns.background} and not ${begunSql}`,
      waitId: sql<string>`${runState}->'waitingForBrain'->>'waitId'`,
    })
    .from(agentRuns)
    .where(and(eq(agentRuns.orgId, orgId), pausedByAdminSql))
    .orderBy(asc(agentRuns.createdAt), asc(agentRuns.id));
  let resumed = 0;
  for (const run of parked) {
    // A routine's slot too old to start is missed, as after its computer was away.
    if (run.unbegun && (await missStaleRoutineRun(deps, run.id, now, "org_paused"))) continue;
    await wakePausedRun(db, run, run.waitId, new Date(now.getTime() + resumed * PAUSE_RESUME_GAP_MS));
    resumed++;
  }
  return { resumed };
}

/**
 * Ends what a pause has held for too long: a routine's run that never began is missed once held as long as its slot is
 * good for (`ROUTINE_CATCH_UP_MS`), any other stops past `PAUSED_RUN_MAX_MS`. On the sweeper's tick for every workspace, and at Resume before anything goes on. Returns
 * how many ended.
 */
export async function endLatePausedRuns(
  deps: PauseDeps,
  { orgId, now = new Date() }: { orgId?: string; now?: Date } = {},
): Promise<number> {
  const rows = await deps.db
    .select({ run: agentRuns, channelKind: channels.kind })
    .from(agentRuns)
    .leftJoin(channels, eq(channels.id, agentRuns.channelId))
    .where(
      and(
        orgId ? eq(agentRuns.orgId, orgId) : undefined,
        pausedByAdminSql,
        sql`(${runState}->'waitingForBrain'->>'since')::bigint < (case when ${agentRuns.background} and not ${begunSql}
          then ${now.getTime() - ROUTINE_CATCH_UP_MS}::bigint else ${now.getTime() - PAUSED_RUN_MAX_MS}::bigint end)`,
      ),
    )
    .limit(200);
  let ended = 0;
  for (const { run, channelKind } of rows) {
    if (run.background && (await missStaleRoutineRun(deps, run.id, now, "org_paused"))) ended++;
    else {
      // With the pause's own words, as a workspace's stop has: what waited behind the run isn't handed on to a new one.
      const reason = new AgentsPausedError(now).message;
      const done = await stopRun(deps, run.orgId, run, channelKind, { type: "system", reason }).catch(() => null);
      if (done) ended++;
    }
  }
  return ended;
}
