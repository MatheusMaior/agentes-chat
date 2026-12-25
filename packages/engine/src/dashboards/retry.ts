import type { PubSub } from "@agenteschat/adapters";
import { and, asc, type Database, desc, eq, gt, isNotNull, isNull, lt, schema, sql } from "@agenteschat/db";
import { PERSON_RUN_ERRORS } from "../routine-ledger";
import { ROUTINE_FATIGUE_LIMIT } from "../routine-state";
import { resumeRoutineBySystem } from "../routines";
import { runErrorDetail } from "../runs";
import { openOrg } from "../standing";

const { agentRuns, agentRunSteps, organizations, organizationSettings, routineRuns, routines } = schema;

/** Longer than most outages and a day's limits, and still before a daily widget's next slot. */
const RETRY_AFTER_MS = 20 * 3600_000;
/** A widget stopped for longer was left behind: nobody's AI is spent on it. */
const RETRY_WITHIN_MS = 30 * 86_400_000;
/** Most looked at in one pass, so many stopped at once start again over hours. */
const RETRY_A_PASS = 10;

/** Whether what a routine's last failure ran into is a person's to fix: a key, an app to connect, an access to give. */
async function waitsForPerson(db: Database, routineId: string): Promise<boolean> {
  const [last] = await db
    .select({ runId: routineRuns.agentRunId, error: agentRuns.error })
    .from(routineRuns)
    .leftJoin(agentRuns, eq(agentRuns.id, routineRuns.agentRunId))
    .where(and(eq(routineRuns.routineId, routineId), eq(routineRuns.status, "failed")))
    .orderBy(desc(routineRuns.finishedAt))
    .limit(1);
  if (PERSON_RUN_ERRORS.has(runErrorDetail(last?.error)?.errorCode ?? "")) return true;
  if (!last?.runId) return false;
  const data = sql`${agentRunSteps.data} -> 'data'`;
  const [step] = await db
    .select({ id: agentRunSteps.id })
    .from(agentRunSteps)
    .where(
      and(
        eq(agentRunSteps.runId, last.runId),
        eq(agentRunSteps.kind, "tool_result"),
        sql`(${data} ?| array['widgetGrant', 'needsReconnect', 'needsPerson']
          or ${data} ->> 'code' = 'connector.needs_reconnect'
          or ${data} ->> 'refusal' in ('noAccess', 'repo'))`,
      ),
    )
    .limit(1);
  return Boolean(step);
}

/**
 * One more try for scheduled widgets that stopped after failing in a row (ADR 0135 §6), where "Look after the team" is
 * on. The routine keeps its failure count: a good update clears it, and one more failure stops it again past the limit,
 * where nothing but a person resumes it. A failure only a person can fix gets no try, and its count moves past the
 * limit too, so it is read once. Returns how many try again.
 */
export async function retryStoppedWidgets(
  deps: { db: Database; pubsub?: PubSub },
  now: Date = new Date(),
): Promise<number> {
  const { db } = deps;
  const stopped = and(
    eq(routines.active, false),
    eq(routines.pausedReason, "failing"),
    eq(routines.failuresInRow, ROUTINE_FATIGUE_LIMIT),
  );
  const rows = await db
    .select({ id: routines.id, orgId: routines.orgId })
    .from(routines)
    .innerJoin(organizations, eq(organizations.id, routines.orgId))
    .leftJoin(organizationSettings, eq(organizationSettings.orgId, routines.orgId))
    .where(
      and(
        stopped,
        sql`${routines.target} ->> 'type' = 'widget'`,
        isNotNull(routines.cron),
        isNull(routines.deletedAt),
        lt(routines.updatedAt, new Date(now.getTime() - RETRY_AFTER_MS)),
        gt(routines.updatedAt, new Date(now.getTime() - RETRY_WITHIN_MS)),
        sql`coalesce(${organizationSettings.teamWatch}, true)`,
        openOrg,
      ),
    )
    .orderBy(asc(routines.updatedAt))
    .limit(RETRY_A_PASS);
  let tried = 0;
  for (const r of rows) {
    if (await waitsForPerson(db, r.id)) {
      await db
        .update(routines)
        .set({ failuresInRow: ROUTINE_FATIGUE_LIMIT + 1 })
        .where(and(eq(routines.id, r.id), stopped));
    } else if (await resumeRoutineBySystem(deps, r.orgId, r.id, { type: "system", id: null }, now)) tried++;
  }
  return tried;
}
