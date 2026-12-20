import { and, desc, type Executor, eq, inArray, schema } from "@agenteschat/db";
import {
  firingsPerWeek,
  PROMOTE_AFTER,
  type RoutineRunScript,
  type RoutineScriptRow,
  SCRIPT_INVITE_PER_WEEK,
  scriptableKind,
} from "./store";

/**
 * What the apps see of a routine's script (ADR 0317 §5): on the routine, whether it runs as a script, since when, how
 * often it went to the agent, and its description to who reads the routine's instructions; its code on a read of its
 * own; on each run, whether the script did it.
 */

const { routineScripts, routines } = schema;

/** How long a retired script stays on its routine's page, saying why it went. */
export const RETIRED_SHOWN_MS = 7 * 86_400_000;

export interface RoutineScriptView {
  id: string;
  /** `shadow`: proving itself beside the agent; `active`: does the scheduled firings; `retired`: runs no more. */
  status: "shadow" | "active" | "retired";
  /** What it does, in its agent's words; null for who may not read the routine's instructions. */
  summary: string | null;
  /** Firings it agreed with the agent on in shadow, of `needed`. */
  agreements: number;
  needed: number;
  /** While active: firings it finished alone, and firings it handed to the agent. */
  finished: number;
  escalated: number;
  createdAt: string;
  promotedAt: string | null;
  lastRunAt: string | null;
  /** Why it was retired (a code the app translates), when, and the person who did it, if one did. */
  retired: { reason: string; at: string; byUserId: string | null } | null;
}

/** The live script, for people who read the current routine's instructions. */
export interface RoutineScriptDetail extends RoutineScriptView {
  code: string;
  /** The reads its code names: the only tools it may call. */
  tools: string[];
}

/** The run history includes model choices, with no private state, message, timing or tool arguments. */
export interface RoutineRunScriptMark {
  mode: RoutineRunScript["mode"];
  outcome: RoutineRunScript["outcome"];
  choices?: number;
  verdict?: "agreed" | "disagreed";
}

// Routine lists and cards never need the program, its tools or its private state.
const listColumns = {
  routineId: routineScripts.routineId,
  id: routineScripts.id,
  status: routineScripts.status,
  summary: routineScripts.summary,
  agreements: routineScripts.agreements,
  finished: routineScripts.finished,
  escalated: routineScripts.escalated,
  createdAt: routineScripts.createdAt,
  updatedAt: routineScripts.updatedAt,
  promotedAt: routineScripts.promotedAt,
  lastRunAt: routineScripts.lastRunAt,
  retiredAt: routineScripts.retiredAt,
  retiredReason: routineScripts.retiredReason,
  retiredByUserId: routineScripts.retiredByUserId,
};
type ListedScript = Pick<RoutineScriptRow, keyof typeof listColumns>;

/** Each routine's latest script, live or not. */
export async function latestScripts(
  db: Executor,
  orgId: string,
  routineIds: string[],
): Promise<Map<string, ListedScript>> {
  if (routineIds.length === 0) return new Map();
  const rows = await db
    .selectDistinctOn([routineScripts.routineId], listColumns)
    .from(routineScripts)
    .where(and(eq(routineScripts.orgId, orgId), inArray(routineScripts.routineId, routineIds)))
    .orderBy(routineScripts.routineId, desc(routineScripts.createdAt), desc(routineScripts.id));
  return new Map(rows.map((r) => [r.routineId, r]));
}

const STATUSES: readonly RoutineScriptView["status"][] = ["shadow", "active", "retired"];

/**
 * Whether a habit fits the routine (ADR 0317 §5), allowed or not: of a kind that takes one, firing at least
 * `SCRIPT_INVITE_PER_WEEK` times a week by its schedule (paused too), a widget's only on a widget a script may redo.
 * Its page shows the switch that allows one then, and while it has one.
 */
export function habitFits(
  routine: Pick<typeof routines.$inferSelect, "triggerType" | "target" | "rule" | "cron" | "timezone"> & {
    ownActions?: readonly string[];
  },
  now: Date,
  widgetRedoable = true,
): boolean {
  return (
    scriptableKind(routine) &&
    widgetRedoable &&
    firingsPerWeek(routine, now, SCRIPT_INVITE_PER_WEEK) >= SCRIPT_INVITE_PER_WEEK
  );
}

/**
 * A routine's script as its page shows it: live, or retired in the last `RETIRED_SHOWN_MS`; else null. One retired
 * because its people turned habits off is not shown: the switch says it.
 */
export function scriptViewOf(
  row: ListedScript | null | undefined,
  readsInstructions: boolean,
  now = new Date(),
): RoutineScriptView | null {
  if (!row || row.retiredReason === "off") return null;
  const status = STATUSES.find((s) => s === row.status) ?? "retired";
  if (status === "retired" && (!row.retiredAt || now.getTime() - row.retiredAt.getTime() > RETIRED_SHOWN_MS))
    return null;
  return {
    id: row.id,
    status,
    // The current audience can differ from the one the retired code was written for.
    summary: readsInstructions && status !== "retired" ? row.summary : null,
    agreements: row.agreements,
    needed: PROMOTE_AFTER,
    finished: row.finished,
    escalated: row.escalated,
    createdAt: row.createdAt.toISOString(),
    promotedAt: row.promotedAt?.toISOString() ?? null,
    lastRunAt: row.lastRunAt?.toISOString() ?? null,
    retired:
      status === "retired"
        ? {
            reason: row.retiredReason ?? "replaced",
            at: (row.retiredAt ?? row.updatedAt).toISOString(),
            byUserId: row.retiredByUserId,
          }
        : null,
  };
}

/** The script with its code, as the routine's page shows it (`scriptViewOf`), for who reads its instructions. */
export function scriptDetailOf(row: RoutineScriptRow | null | undefined, now = new Date()): RoutineScriptDetail | null {
  const view = scriptViewOf(row, true, now);
  return view && row && view.status !== "retired" ? { ...view, code: row.code, tools: row.tools } : null;
}

export const runScriptMark = (line: RoutineRunScript): RoutineRunScriptMark => ({
  mode: line.mode,
  outcome: line.outcome,
  ...(line.choices ? { choices: line.choices } : {}),
  ...(line.verdict ? { verdict: line.verdict } : {}),
});
