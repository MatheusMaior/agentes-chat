import { and, type Executor, eq, inArray, isNull, schema, sql, type Transaction } from "@agenteschat/db";
import { sha256 } from "../crypto";
import { canonicalJson } from "../tools/json-schema";

const { routines, routineScripts, approvals } = schema;

type Work = Pick<
  typeof routines.$inferSelect,
  "agentId" | "createdByUserId" | "triggerType" | "target" | "prompt" | "report" | "access" | "ownActions"
>;

/** The assignment as it fired. Run counters, the next slot and the invitation itself also change updatedAt. */
export function scriptWork(r: Work): string {
  return sha256(
    canonicalJson({
      agent: r.agentId,
      creator: r.createdByUserId,
      trigger: r.triggerType,
      target: r.target,
      prompt: r.prompt,
      report: r.report,
      access: r.access,
      actions: r.ownActions,
    }),
  );
}

/** A slot with an action prepared for it always belongs to the agent, even if the usual work is only a read. */
export async function hasPreparedAction(db: Executor, orgId: string, routineId: string, at: Date) {
  const [action] = await db
    .select({ id: approvals.id })
    .from(approvals)
    .where(
      and(
        eq(approvals.orgId, orgId),
        eq(approvals.routineId, routineId),
        eq(approvals.runAt, at),
        isNull(approvals.executedAt),
        inArray(approvals.status, ["pending", "approved", "refused"]),
      ),
    )
    .limit(1);
  return !!action;
}

/** Only hold locks while committing. A slow read or a judgment never holds the routine open. */
export async function lockScriptWork(tx: Transaction, orgId: string, routineId: string, work: string) {
  const [routine] = await tx
    .select()
    .from(routines)
    .where(and(eq(routines.orgId, orgId), eq(routines.id, routineId)))
    .for("update");
  return routine?.active && !routine.deletedAt && routine.scriptsAllowed && scriptWork(routine) === work
    ? routine
    : null;
}

/** Passed only by the executor to the two built-in delivery tools. */
export interface ScriptDelivery {
  work: string;
  scriptId: string;
  previous: Date | null;
  readAt: Date;
  state: Record<string, unknown>;
  widgetUpdatedAt?: Date;
}

/** Check the very script and input cursor that produced this result inside the transaction applying it. */
export async function lockScriptDelivery(
  tx: Transaction,
  orgId: string,
  routineId: string,
  expected: Pick<ScriptDelivery, "scriptId" | "work" | "previous">,
) {
  if (!(await lockScriptWork(tx, orgId, routineId, expected.work))) return false;
  const [live] = await tx
    .select({ at: routineScripts.lastRunAt })
    .from(routineScripts)
    .where(
      and(
        eq(routineScripts.orgId, orgId),
        eq(routineScripts.routineId, routineId),
        eq(routineScripts.id, expected.scriptId),
        eq(routineScripts.status, "active"),
      ),
    )
    .for("update");
  return !!live && live.at?.getTime() === expected.previous?.getTime();
}

/** An active report and its cursor commit together. A blocked delivery or a rollback consumes no news. */
export async function commitScriptReport(tx: Transaction, orgId: string, delivery: ScriptDelivery) {
  await tx
    .update(routineScripts)
    .set({
      state: delivery.state,
      lastRunAt: delivery.readAt,
      updatedAt: new Date(),
      finished: sql`${routineScripts.finished} + 1`,
      failuresInRow: 0,
    })
    .where(and(eq(routineScripts.id, delivery.scriptId), eq(routineScripts.orgId, orgId)));
}
