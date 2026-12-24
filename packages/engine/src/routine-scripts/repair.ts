import { and, desc, type Executor, eq, gte, lte, schema, sql } from "@agenteschat/db";
import { firingsPerWeek, firingWork, SCRIPT_ASK_AGAIN, SCRIPT_ASK_RETRY, SCRIPT_INVITE_PER_WEEK } from "./store";

const { routines, routineRuns, routineScripts } = schema;

/** Only these fixed hints cross from a failed proof to another firing. Never replay code, data or an error. */
const HINTS = {
  widget_note: "the widget note differed. Include it only when a rule can reproduce the same words",
  widget_number: "a number differed. Check the source, units, time window and rounding",
  widget_text: "the wording differed. Check labels, units and ordering",
  widget_structure: "the data had different fields or items. Check missing values, filters and ordering",
  widget_data: "the data differed. Check every field, including labels, units and any note",
  report:
    "its message told people something else than yours. Check what counts as news, the numbers and what it leaves out",
  delivery:
    "it stayed silent where you reported, or reported where you stayed silent. Check the rule for what is news, and hand over what the rule can't settle",
  acted:
    "you did something on a firing it didn't hand to you. A script never acts: it hands over (escalate) whatever may need an action",
  unjudged:
    "you used your computer on that firing, and its result was never compared with yours. Nothing was found wrong with it: the same script may do",
  read: "a source read failed. Check the read and hand the update back on missing or partial data",
  invalid: "the script failed during validation. Check the source format and handle unexpected data",
};

type ProofLine = Pick<schema.RoutineRunScript, "mismatch" | "verdict" | "outcome" | "code">;

/** `unjudged`: retired by the rule before ADR 0330, for work of its agent's computer alone (`firingWork`: `own`). */
function hint(line: ProofLine, unjudged: boolean, ofWidget: boolean) {
  // An agent that acts while it updates its widget does so on every update: no rewording of the script ends that.
  if (line.mismatch === "agent_action") return unjudged ? HINTS.unjudged : ofWidget ? null : HINTS.acted;
  if (line.verdict === "disagreed") {
    switch (line.mismatch) {
      case "report":
      case "delivery":
      case "widget_note":
      case "widget_text":
      case "widget_number":
      case "widget_structure":
        return HINTS[line.mismatch];
      case undefined: // Older proofs recorded only the verdict.
        return ofWidget ? HINTS.widget_data : HINTS.report;
    }
  }
  if (line.outcome === "error") {
    if (line.code === "script.tool") return HINTS.read;
    if (line.code === "script.threw" || line.code === "script.data" || line.code === "script.ending")
      return HINTS.invalid;
  }
  return null;
}

/**
 * One early chance to correct an invited script that never reached active (ADR 0325, a conversation's too since ADR
 * 0330). The offer reserves the failed comparison, so even a declined proposal, an interrupted question or concurrent
 * firings cannot repeat it. The question reads that reservation only after the agent's own successful firing.
 * `fingerprint`: the widget's now (`widgetFingerprint`), null for a routine of a conversation.
 */
export async function scriptRepair(
  db: Executor,
  routine: Pick<
    typeof routines.$inferSelect,
    "orgId" | "id" | "agentId" | "scriptAskedAt" | "cron" | "rule" | "timezone"
  >,
  fingerprint: string | null,
  runId: string,
  now: Date,
  phase: "offer" | "ask",
): Promise<string | null> {
  const { orgId, id, scriptAskedAt } = routine;
  if (!scriptAskedAt) return null;
  const since = now.getTime() - scriptAskedAt.getTime();
  if (since < SCRIPT_ASK_RETRY || since >= SCRIPT_ASK_AGAIN) return null;
  const [last, previous] = await db
    .select({
      id: routineScripts.id,
      agentId: routineScripts.agentId,
      status: routineScripts.status,
      widget: routineScripts.widgetFingerprint,
      createdAt: routineScripts.createdAt,
      promotedAt: routineScripts.promotedAt,
      retiredAt: routineScripts.retiredAt,
      reason: routineScripts.retiredReason,
    })
    .from(routineScripts)
    .where(and(eq(routineScripts.orgId, orgId), eq(routineScripts.routineId, id)))
    .orderBy(desc(routineScripts.createdAt), desc(routineScripts.id))
    .limit(2);
  if (
    last?.status !== "retired" ||
    last.promotedAt ||
    !last.retiredAt ||
    last.agentId !== routine.agentId ||
    last.widget !== fingerprint ||
    (last.reason !== "disagreed" && last.reason !== "failing") ||
    scriptAskedAt > last.createdAt ||
    now.getTime() - last.retiredAt.getTime() < SCRIPT_ASK_RETRY ||
    firingsPerWeek(routine, now, SCRIPT_INVITE_PER_WEEK) < SCRIPT_INVITE_PER_WEEK
  )
    return null;

  // Bound the lookup by this version's lifetime, using the routine's (routine_id, created_at) index.
  const [proof] = await db
    .select({
      id: routineRuns.id,
      agentRunId: routineRuns.agentRunId,
      status: routineRuns.status,
      line: routineRuns.script,
    })
    .from(routineRuns)
    .where(
      and(
        eq(routineRuns.orgId, orgId),
        eq(routineRuns.routineId, id),
        gte(routineRuns.createdAt, last.createdAt),
        lte(routineRuns.createdAt, last.retiredAt),
        sql`${routineRuns.script}->>'scriptId' = ${last.id}`,
      ),
    )
    .orderBy(desc(routineRuns.createdAt), desc(routineRuns.id))
    .limit(1);
  if (
    !proof?.agentRunId ||
    !proof.line?.settled ||
    proof.line.mode !== "shadow" ||
    (proof.status !== "reported" && proof.status !== "silent")
  )
    return null;
  const unjudged =
    proof.line.mismatch === "agent_action" && (await firingWork(db, orgId, proof.agentRunId)) !== "acted";
  // A replacement that fails too must wait for the ordinary invitation. One that was never compared didn't fail.
  if (!unjudged && previous?.retiredAt && last.createdAt.getTime() - previous.retiredAt.getTime() < SCRIPT_ASK_AGAIN)
    return null;
  const why = hint(proof.line, unjudged, fingerprint !== null);
  if (!why) return null;
  if (proof.line.repairRunId) return proof.line.repairRunId === runId ? why : null;
  if (phase !== "offer") return null;
  const [reserved] = await db
    .update(routineRuns)
    .set({ script: sql`${routineRuns.script} || jsonb_build_object('repairRunId', ${runId}::text)` })
    .where(
      and(
        eq(routineRuns.orgId, orgId),
        eq(routineRuns.routineId, id),
        eq(routineRuns.id, proof.id),
        sql`${routineRuns.script}->>'scriptId' = ${last.id} and not (${routineRuns.script} ? 'repairRunId')`,
      ),
    )
    .returning({ id: routineRuns.id });
  return reserved ? why : null;
}
