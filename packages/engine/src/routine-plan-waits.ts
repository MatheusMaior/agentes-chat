import { and, type Executor, eq, inArray, schema, sql } from "@agenteschat/db";
import { runState } from "./run-state";

const { agentRuns, routineRuns } = schema;

/** The inbox row of the routines waiting on one plan sign-in (`usageWaitKey`). */
export const routinePlanWaitGroup = (waitKey: string) => `routine_waiting_plan:${waitKey}`;

/**
 * The routines' runs that wait on a plan or a budget now (one routine's with `routineId`). `group`: the inbox row of
 * the plan it is parked on (`routinePlanWaitGroup`), null while it asks a plan again (woken, no turn through yet):
 * refused there it parks again, so its routine still counts as waiting.
 */
export async function routinePlanWaits(db: Executor, orgId: string, routineId?: string) {
  const wait = sql`${runState}->'waitingForBrain'`;
  const rows = await db
    .select({
      runId: agentRuns.id,
      routineId: routineRuns.routineId,
      parked: sql<boolean>`${agentRuns.status} = 'waiting_input'`,
      waitKey: sql<string | null>`${wait}->>'waitKey'`,
    })
    .from(agentRuns)
    .innerJoin(routineRuns, eq(routineRuns.agentRunId, agentRuns.id))
    .where(
      and(
        eq(agentRuns.orgId, orgId),
        routineId ? eq(routineRuns.routineId, routineId) : undefined,
        inArray(agentRuns.status, ["queued", "running", "waiting_input"]),
        sql`${runState} ? 'usageWait'`,
      ),
    );
  return rows.map(({ parked, waitKey, ...r }) => ({
    ...r,
    group: parked ? routinePlanWaitGroup(waitKey ?? "") : null,
  }));
}

/** Whether a run of one of these routines is open, waiting or not: a slot that just replaced a parked one says nothing yet. */
export async function routineRunsOpen(db: Executor, orgId: string, routineIds: string[]) {
  if (routineIds.length === 0) return false;
  const [row] = await db
    .select({ id: routineRuns.id })
    .from(routineRuns)
    .where(
      and(
        eq(routineRuns.orgId, orgId),
        inArray(routineRuns.routineId, routineIds),
        inArray(routineRuns.status, ["queued", "starting", "started"]),
      ),
    )
    .limit(1);
  return Boolean(row);
}
