import { and, type Database, desc, type Executor, eq, isNull, ne, schema, sql } from "@agenteschat/db";
import { cronOccurrences } from "../cron";
import type { Judge } from "../judge";
import { ruleOccurrences, type ScheduleRule } from "../rrule";
import { firingNoteVerdict, firingReportVerdict, type ReportVerdict } from "./compare";
import { lockScriptDelivery, lockScriptWork } from "./guards";
import { ownUpdate, widgetFingerprint, widgetMismatch } from "./widget";

/**
 * A routine's script on record (ADR 0317 §3, §4): saving a proposal, the mode each scheduled firing runs it in, what a
 * firing leaves on the script and on its routine run, the comparison with the agent that proves it in shadow, when
 * its agent may be asked for one, and every way it is retired. Pure bookkeeping: running it is `run.ts`, proposing it
 * `tool.ts`.
 */

const { routineScripts, routineRuns, routines, agentRunSteps } = schema;

export type RoutineScriptRow = typeof routineScripts.$inferSelect;
export type RoutineRunScript = schema.RoutineRunScript;
export type ScriptMode = RoutineRunScript["mode"];
export type ScriptOutcome = RoutineRunScript["outcome"];

/** Confirmed agreements for promotion, and consecutive failures or inconclusive attempts before retirement. */
export const PROMOTE_AFTER = 3;
export const RETIRE_AFTER_FAILURES = 3;

/** Why a script was retired, a code the app translates. */
export const RETIRE_REASONS = [
  /** It broke in shadow, or reached the consecutive failure limit. */
  "failing",
  /** Its ending didn't match the agent's in shadow or at a recheck. */
  "disagreed",
  /** Its routine's instructions, report policy or destination changed. */
  "edited",
  /** Its routine changed agent. */
  "agent_changed",
  /** A new proposal took its place. */
  "replaced",
  /** A person sent the routine back to its agent. */
  "undone",
  /** A person turned habits off for its routine (`routines.scripts_allowed`): it never has one while they are. */
  "off",
] as const;
export type RetireReason = (typeof RETIRE_REASONS)[number];

const DAY = 86_400_000;

/** How many times a schedule fires in the week after `now`, counted up to `most` (200). */
export function firingsPerWeek(
  r: { rule: Record<string, unknown> | null; cron: string | null; timezone: string | null },
  now: Date,
  most = 200,
): number {
  const to = new Date(now.getTime() + 7 * DAY);
  if (r.rule) return ruleOccurrences(r.rule as unknown as ScheduleRule, now, to, most).length;
  if (!r.cron) return 0;
  return cronOccurrences(r.cron, r.timezone ?? "UTC", now, to, most).length;
}

/**
 * Whether a routine's kind takes a script (ADR 0317 §3): on a schedule, reporting in a conversation or redoing a
 * widget, never a reminder nor a file's routine.
 */
export function scriptableKind(
  routine: Pick<typeof routines.$inferSelect, "triggerType" | "target"> & { ownActions?: readonly string[] },
): boolean {
  const target = routine.target as { type?: unknown; reminder?: unknown };
  return (
    routine.triggerType === "schedule" &&
    !routine.ownActions?.length &&
    target.type !== "artifact" &&
    target.reminder !== true
  );
}

/** After a person sent the routine back to its agent, how long it stays the agent's: no script, nor an invitation. */
export const SENT_BACK_HOLD = 30 * DAY;

/**
 * What a run did that a script can't repeat (ADR 0330): `acted` for a write, an approval or a call of unknown effect;
 * `own` when all there is are its computer's own calls that may have left something behind (nothing says they did);
 * null for neither. The gateway marks the calls a script can reproduce and the executor the computer's calls that left
 * nothing behind (`leavesNothing`). Fail closed on the rest, those of older workers included.
 */
export type FiringWork = "acted" | "own" | null;
export async function firingWork(db: Executor, orgId: string, runId: string): Promise<FiringWork> {
  const unmarked = sql`${agentRunSteps.data}->>'scriptCompatible' is distinct from 'true'`;
  const [did] = await db
    .select({
      acted: sql<boolean | null>`bool_or(
        (${agentRunSteps.kind} = 'tool_call' and ${agentRunSteps.data}->>'byScript' is distinct from 'true' and ${unmarked})
        or ${agentRunSteps.kind} = 'approval'
        or (${agentRunSteps.kind} = 'tool_result' and ${agentRunSteps.data} ? 'approvalId')
      )`,
      own: sql<
        boolean | null
      >`bool_or(${agentRunSteps.kind} = 'context' and ${agentRunSteps.data} ? 'cliTool' and ${unmarked})`,
    })
    .from(agentRunSteps)
    .where(and(eq(agentRunSteps.orgId, orgId), eq(agentRunSteps.runId, runId)));
  return did?.acted ? "acted" : did?.own ? "own" : null;
}

/** A firing whose work is no source for a script: nothing is asked, tried or saved from it. */
export const requiresAgent = async (db: Executor, orgId: string, runId: string) =>
  (await firingWork(db, orgId, runId)) !== null;

/** A routine is asked for a script when it fires at least this often in a week (weekday mornings and up). */
export const SCRIPT_INVITE_PER_WEEK = 5;

/**
 * After its agent was asked and wrote none, how long before the routine asks again: an agent that said no on a
 * firing says the same on the next, and every question is a turn. An edit of the routine's work asks sooner.
 */
export const SCRIPT_ASK_AGAIN = 14 * DAY;

/**
 * After a question that got no answer (its turn failed, waited on a limit or an outage, or lost its computer before the
 * agent said anything), how long before the routine asks again: that is no "no", but a question is a turn all the same.
 */
export const SCRIPT_ASK_RETRY = DAY;

/** After a script was retired for these, how long before the routine asks for another. */
const COOL_DOWN: Partial<Record<RetireReason, number>> = {
  disagreed: 7 * DAY,
  failing: 7 * DAY,
  undone: SENT_BACK_HOLD,
};

/**
 * Whether the routine's agent may be asked for a script now (ADR 0317 §3): it fires at least `SCRIPT_INVITE_PER_WEEK` times a
 * week, wasn't asked in `SCRIPT_ASK_AGAIN`, has no live script, and its last one didn't go lately for a cause that still holds.
 * The question itself is claimed apart (`scriptAsk`).
 */
export async function askable(
  db: Executor,
  routine: Pick<typeof routines.$inferSelect, "id" | "orgId" | "rule" | "cron" | "timezone" | "scriptAskedAt">,
  now: Date,
): Promise<boolean> {
  if (routine.scriptAskedAt && now.getTime() - routine.scriptAskedAt.getTime() < SCRIPT_ASK_AGAIN) return false;
  if (firingsPerWeek(routine, now, SCRIPT_INVITE_PER_WEEK) < SCRIPT_INVITE_PER_WEEK) return false;
  const last = await latestScript(db, routine.orgId, routine.id);
  if (!last) return true;
  if (last.status !== "retired") return false;
  const coolDown = COOL_DOWN[last.retiredReason as RetireReason];
  return !(coolDown && last.retiredAt && now.getTime() - last.retiredAt.getTime() < coolDown);
}

/** Whether the routine's latest script is one a person sent back less than `SENT_BACK_HOLD` ago. */
export const sentBackLately = (last: Pick<RoutineScriptRow, "retiredReason" | "retiredAt"> | null, now: Date) =>
  last?.retiredReason === "undone" && !!last.retiredAt && now.getTime() - last.retiredAt.getTime() < SENT_BACK_HOLD;

/** How long an active script runs before one firing goes back to shadow (ADR 0317 §4). */
export const recheckAfter = (perWeek: number) => (perWeek >= 7 * 24 ? 7 : perWeek >= 7 ? 14 : 28) * DAY;

/** The mode a scheduled firing runs the live script in: proving itself, rechecked, or in the agent's place. */
export function firingMode(
  script: Pick<RoutineScriptRow, "status" | "reviewedAt">,
  perWeek: number | (() => number),
  now: Date,
): ScriptMode {
  if (script.status === "shadow") return "shadow";
  const age = now.getTime() - script.reviewedAt.getTime();
  // Only count the schedule between the shortest and the longest review interval.
  if (age < recheckAfter(7 * 24)) return "active";
  if (age >= recheckAfter(0)) return "recheck";
  return age >= recheckAfter(typeof perWeek === "function" ? perWeek() : perWeek) ? "recheck" : "active";
}

/** The routine's live script (`shadow` or `active`), or null. */
export async function liveScript(db: Executor, orgId: string, routineId: string): Promise<RoutineScriptRow | null> {
  const [row] = await db
    .select()
    .from(routineScripts)
    .where(
      and(
        eq(routineScripts.orgId, orgId),
        eq(routineScripts.routineId, routineId),
        ne(routineScripts.status, "retired"),
      ),
    );
  return row ?? null;
}

/** The routine's latest script, live or not: what its page shows, and why the last one went. */
export async function latestScript(db: Executor, orgId: string, routineId: string): Promise<RoutineScriptRow | null> {
  const [row] = await db
    .select()
    .from(routineScripts)
    .where(and(eq(routineScripts.orgId, orgId), eq(routineScripts.routineId, routineId)))
    .orderBy(desc(routineScripts.createdAt), desc(routineScripts.id))
    .limit(1);
  return row ?? null;
}

/**
 * A proposal that passed its trial: in shadow, the live script before it retired as `replaced`, in one transaction.
 * Check the same work, widget and previous script under lock. An edit, a switch or a replacement
 * either comes first and invalidates the proposal, or retires the new script after it commits.
 */
export async function saveScript(
  db: Database,
  input: {
    orgId: string;
    routineId: string;
    agentId: string;
    code: string;
    summary: string;
    tools: string[];
    state: Record<string, unknown>;
    sourceRunId: string;
    /** The assignment and live script this proposal started with. */
    work: string;
    replaces: string | null;
    /** A widget's script: what its widget was when proved (`widgetFingerprint`). */
    widgetFingerprint?: string | null;
  },
  now = new Date(),
): Promise<RoutineScriptRow | null> {
  return db.transaction(async (tx) => {
    const { work, replaces, ...proposal } = input;
    const routine = await lockScriptWork(tx, input.orgId, input.routineId, work);
    if (!routine || routine.agentId !== input.agentId) return null;
    const [last] = await tx
      .select({
        id: routineScripts.id,
        status: routineScripts.status,
        retiredReason: routineScripts.retiredReason,
        retiredAt: routineScripts.retiredAt,
      })
      .from(routineScripts)
      .where(and(eq(routineScripts.orgId, input.orgId), eq(routineScripts.routineId, input.routineId)))
      .orderBy(desc(routineScripts.createdAt), desc(routineScripts.id))
      .limit(1)
      .for("update");
    const liveId = last && last.status !== "retired" ? last.id : null;
    if (liveId !== replaces || sentBackLately(last ?? null, now)) return null;
    const target = routine.target as { type?: string; widgetId?: string };
    if (target.type === "widget") {
      if (!target.widgetId || !input.widgetFingerprint) return null;
      const w = schema.dashboardWidgets;
      const [widget] = await tx
        .select()
        .from(w)
        .where(and(eq(w.id, target.widgetId), eq(w.orgId, input.orgId), eq(w.routineId, input.routineId)))
        .for("update");
      if (!widget || widgetFingerprint(widget) !== input.widgetFingerprint) return null;
    }
    await tx
      .update(routineScripts)
      .set({ status: "retired", retiredReason: "replaced", retiredAt: now, updatedAt: now })
      .where(
        and(
          eq(routineScripts.orgId, input.orgId),
          eq(routineScripts.routineId, input.routineId),
          ne(routineScripts.status, "retired"),
        ),
      );
    const [row] = await tx
      .insert(routineScripts)
      .values({ ...proposal, status: "shadow", reviewedAt: now, createdAt: now, updatedAt: now })
      .returning();
    if (!row) throw new Error("routine script not saved");
    return row;
  });
}

/** Retires the routine's live script (that one only, with `scriptId`); null when there was none. */
export async function retireScript(
  db: Executor,
  input: { orgId: string; routineId: string; reason: RetireReason; byUserId?: string | null; scriptId?: string },
  now = new Date(),
): Promise<RoutineScriptRow | null> {
  const [row] = await db
    .update(routineScripts)
    .set({
      status: "retired",
      retiredReason: input.reason,
      retiredAt: now,
      retiredByUserId: input.byUserId ?? null,
      updatedAt: now,
    })
    .where(
      and(
        eq(routineScripts.orgId, input.orgId),
        eq(routineScripts.routineId, input.routineId),
        ne(routineScripts.status, "retired"),
        ...(input.scriptId ? [eq(routineScripts.id, input.scriptId)] : []),
      ),
    )
    .returning();
  return row ?? null;
}

/**
 * A widget changed (ADR 0317 §6), as `syncWidgetRoutine` brings its routine in line: a script proved on what it was
 * retires now (`edited`; another agent, `agent_changed`), and, as when a routine's work changes (`updateRoutine`), new
 * instructions, another agent or a retired script let its next update ask for another. `before` is the routine as it
 * was. Each firing checks the same before a script runs (`runRoutineScript`), whatever changed the widget.
 */
export async function widgetChanged(
  db: Executor,
  before: Pick<typeof routines.$inferSelect, "id" | "orgId" | "agentId" | "prompt" | "scriptAskedAt">,
  after: { prompt: string; widget: Parameters<typeof widgetFingerprint>[0] },
  now = new Date(),
): Promise<void> {
  const { orgId, id: routineId } = before;
  const live = await liveScript(db, orgId, routineId);
  const retired =
    live && live.widgetFingerprint !== widgetFingerprint(after.widget)
      ? await retireScript(
          db,
          {
            orgId,
            routineId,
            reason: live.agentId !== after.widget.agentId ? "agent_changed" : "edited",
            scriptId: live.id,
          },
          now,
        )
      : null;
  const newWork = before.agentId !== after.widget.agentId || before.prompt !== after.prompt;
  if (before.scriptAskedAt && (retired || newWork))
    await db
      .update(routines)
      .set({ scriptAskedAt: null })
      .where(and(eq(routines.id, routineId), eq(routines.orgId, orgId)));
}

/**
 * Record the attempt. Active reports already committed their cursor with delivery. Other successful endings
 * only propose a cursor until the routine closes. A failed read may recover on the next scheduled firing.
 * A stale silence must hand the firing to the agent.
 */
export async function recordFiring(
  db: Database,
  input: {
    script: Pick<RoutineScriptRow, "id" | "orgId" | "routineId" | "lastRunAt">;
    work: string;
    routineRunId: string;
    mode: ScriptMode;
    outcome: ScriptOutcome;
    code?: string;
    /** A read failed in the host, as distinct from a script ignoring the source or throwing its own error. */
    readFailed?: boolean;
    calls: number;
    choices: number;
    ms: number;
    /** Its state after the firing; null keeps the one it had. */
    state: Record<string, unknown> | null;
    /** A widget's update in shadow or at a recheck: its checked data, to compare with the agent's. */
    data?: Record<string, unknown>;
    /** Another script's report in shadow or at a recheck: its message, to compare with what the agent posts. */
    message?: string;
  },
  now = new Date(),
): Promise<boolean> {
  const { script, mode, outcome } = input;
  const line: RoutineRunScript = {
    scriptId: script.id,
    mode,
    outcome,
    ...(input.code ? { code: input.code } : {}),
    calls: input.calls,
    ...(input.choices ? { choices: input.choices } : {}),
    ms: input.ms,
    ...(input.state && !(mode === "active" && outcome === "report")
      ? {
          pending: { previous: script.lastRunAt?.toISOString() ?? null, readAt: now.toISOString(), state: input.state },
        }
      : {}),
    ...(input.data && mode !== "active" ? { data: input.data } : {}),
    ...(input.message && mode !== "active" ? { message: input.message } : {}),
  };
  return db.transaction(async (tx) => {
    if (
      mode === "active" &&
      (outcome === "silent" || outcome === "escalate") &&
      !(await lockScriptDelivery(tx, script.orgId, script.routineId, {
        scriptId: script.id,
        work: input.work,
        previous: script.lastRunAt,
      }))
    )
      return false;
    // A cancellation while the read was in flight must not leave pending state on a closed run.
    // An active report can itself close the run when delivery is blocked. It has no pending state.
    const [written] = await tx
      .update(routineRuns)
      .set({ script: line })
      .where(
        and(
          eq(routineRuns.id, input.routineRunId),
          eq(routineRuns.orgId, script.orgId),
          eq(routineRuns.routineId, script.routineId),
          isNull(routineRuns.script),
          mode === "active" && outcome === "report" ? undefined : isNull(routineRuns.finishedAt),
        ),
      )
      .returning({ id: routineRuns.id });
    if (!written) return false;
    if (outcome !== "error") return true;
    const [row] = await tx
      .update(routineScripts)
      .set({
        updatedAt: now,
        failuresInRow: sql`${routineScripts.failuresInRow} + 1`,
      })
      .where(
        and(
          eq(routineScripts.orgId, script.orgId),
          eq(routineScripts.id, script.id),
          ne(routineScripts.status, "retired"),
        ),
      )
      .returning({ failures: routineScripts.failuresInRow });
    // A failed answer throws a ToolError in the VM. A rejected host call throws a plain Error there.
    const failedRead = input.readFailed && (input.code === "script.tool" || input.code === "script.threw");
    if (row && ((mode === "shadow" && !failedRead) || row.failures >= RETIRE_AFTER_FAILURES)) {
      await retireScript(
        tx,
        { orgId: script.orgId, routineId: script.routineId, reason: "failing", scriptId: script.id },
        now,
      );
    }
    return true;
  });
}

/** A routine run's script line and its agent run, as the statement that ended the routine run returned them. */
export interface ScriptLineOfRun {
  script: RoutineRunScript | null;
  agentRunId: string | null;
}

/** The line of a routine run no script ran beside (a reminder's): nothing to settle. */
export const NO_SCRIPT_LINE: ScriptLineOfRun = { script: null, agentRunId: null };

/** What settling a shadow or recheck firing did to the script. */
export interface Settled {
  verdict: "agreed" | "disagreed" | null;
  /** The script became active with this firing (its creator is told). */
  promoted: RoutineScriptRow | null;
  /** The script was retired with this firing. */
  retired: RoutineScriptRow | null;
}

/**
 * Confirm the cursor only when the work really finished. In shadow and rechecks compare what the two firings came to
 * (ADR 0330): the script's ending with the agent's, its handover with whether the agent was needed. An action the
 * script didn't hand over is news it missed; its computer's work of unknown effect proves nothing, whatever matches.
 * The judge runs outside the transaction. The line is consumed once under lock, even when there was no verdict (and
 * thus no evidence for promotion).
 */
export async function settleFiring(
  deps: { db: Database; judge?: Judge | null },
  ended: { orgId: string; routineRunId: string; status: string; line?: ScriptLineOfRun },
  now = new Date(),
): Promise<Settled> {
  const { db } = deps;
  const none: Settled = { verdict: null, promoted: null, retired: null };
  const runWhere = and(eq(routineRuns.id, ended.routineRunId), eq(routineRuns.orgId, ended.orgId));
  const [peek] = ended.line
    ? [ended.line]
    : await db
        .select({ script: routineRuns.script, agentRunId: routineRuns.agentRunId })
        .from(routineRuns)
        .where(runWhere);
  if (!peek?.script || peek.script.verdict || peek.script.settled) return none;
  const attempted = peek.script;
  const active = attempted.mode === "active";
  // A script's own report committed with the message or widget. A refused one has no state to confirm.
  if (active && attempted.outcome === "report") return none;
  // An active script that handed the firing over or failed it is measured by nothing the agent then did.
  const work = !active && peek.agentRunId ? await firingWork(db, ended.orgId, peek.agentRunId) : null;
  const completed = ended.status === "reported" || ended.status === "silent";
  const held = attempted.message;
  const said: ReportVerdict =
    work !== "acted" && held && attempted.outcome === "report" && ended.status === "reported" && peek.agentRunId
      ? await firingReportVerdict(deps, { orgId: ended.orgId, agentRunId: peek.agentRunId, message: held })
      : null;
  const sameNote =
    work !== "acted" && attempted.data && completed && peek.agentRunId
      ? await firingNoteVerdict(deps, {
          orgId: ended.orgId,
          routineRunId: ended.routineRunId,
          agentRunId: peek.agentRunId,
          data: attempted.data,
        })
      : null;
  return db.transaction(async (tx) => {
    const [run] = await tx
      .select({
        script: routineRuns.script,
        routineId: routineRuns.routineId,
        target: routines.target,
        report: routines.report,
      })
      .from(routineRuns)
      .innerJoin(routines, and(eq(routines.id, routineRuns.routineId), eq(routines.orgId, ended.orgId)))
      .where(runWhere)
      .for("update", { of: routineRuns });
    const line = run?.script;
    if (!run || !line || line.verdict || line.settled || line.scriptId !== attempted.scriptId) return none;
    const { data, message, pending, ...kept } = line;
    const [script] = await tx
      .select()
      .from(routineScripts)
      .where(
        and(
          eq(routineScripts.id, line.scriptId),
          eq(routineScripts.orgId, ended.orgId),
          eq(routineScripts.routineId, run.routineId),
          ne(routineScripts.status, "retired"),
        ),
      )
      .for("update");
    const current = !!script && (!pending || (script.lastRunAt?.toISOString() ?? null) === pending.previous);
    const target = run.target as { type?: unknown; widgetId?: unknown };
    const ofWidget = target.type === "widget";
    let verdict: Settled["verdict"] = null;
    let mismatch: RoutineRunScript["mismatch"];
    const measured = !active && completed && current;
    const did = line.outcome === "report" || line.outcome === "silent";
    if (did && work === "acted") mismatch = "agent_action";
    else if (measured && line.outcome === "escalate") {
      // Right to hand over: the agent acted, or had news where it may stay silent. Else nothing says it was needed.
      const news = !ofWidget && ended.status === "reported" && run.report !== "always";
      if (work === "acted" || news) verdict = "agreed";
    } else if (measured && did) {
      if (ofWidget) {
        const theirs =
          data && typeof target.widgetId === "string"
            ? await ownUpdate(tx, ended.orgId, target.widgetId, ended.routineRunId)
            : null;
        if (theirs && data) {
          mismatch = widgetMismatch(data, theirs, sameNote === "agreed");
          if (!mismatch) verdict = "agreed";
        }
      } else {
        const reported = line.outcome === "report";
        if (reported !== (ended.status === "reported")) mismatch = "delivery";
        else verdict = reported ? (message === held ? said : null) : "agreed";
        if (verdict === "disagreed") mismatch = "report";
      }
      if (verdict === "agreed" && work) verdict = null;
    }
    if (mismatch) {
      verdict = "disagreed";
      kept.mismatch = mismatch;
    }
    await tx
      .update(routineRuns)
      .set({ script: { ...kept, settled: true, ...(verdict ? { verdict } : {}) } })
      .where(runWhere);
    if (!script) return none;
    const retire = async (reason: "disagreed" | "failing") => ({
      ...none,
      verdict,
      retired: await retireScript(
        tx,
        { orgId: ended.orgId, routineId: run.routineId, reason, scriptId: script.id },
        now,
      ),
    });
    // The script and the agent read moments apart: a number that moved between them starts the proof over, and only
    // `RETIRE_AFTER_FAILURES` in a row say that the script works it out otherwise.
    const moved = mismatch === "widget_number";
    if (verdict === "disagreed" && !moved) return retire("disagreed");
    if (!current || !completed || line.outcome === "error") return none;
    const cursor = pending ? { state: pending.state, lastRunAt: new Date(pending.readAt) } : {};
    const where = and(eq(routineScripts.orgId, ended.orgId), eq(routineScripts.id, script.id));
    if (active) {
      await tx
        .update(routineScripts)
        .set({
          ...cursor,
          updatedAt: now,
          failuresInRow: 0,
          ...(line.outcome === "silent" ? { finished: script.finished + 1 } : { escalated: script.escalated + 1 }),
        })
        .where(where);
      return none;
    }
    const recheck = line.mode === "recheck" || script.status === "active";
    if (verdict !== "agreed") {
      // Uncertain comparisons, auto-delivery and repeated escalations must not pay for both paths indefinitely.
      const failuresInRow = script.failuresInRow + 1;
      await tx
        .update(routineScripts)
        .set({ ...cursor, updatedAt: now, failuresInRow, ...(moved && !recheck ? { agreements: 0 } : {}) })
        .where(where);
      if (failuresInRow >= RETIRE_AFTER_FAILURES) return retire(moved ? "disagreed" : "failing");
      return { ...none, verdict };
    }
    // Handovers count, but the firing that promotes a script is one it did itself: one that only ever hands over
    // spares its agent nothing, and leaves room for a better one after `SCRIPT_ASK_AGAIN`.
    const handed = line.outcome === "escalate";
    if (handed && !recheck && now.getTime() - script.createdAt.getTime() >= SCRIPT_ASK_AGAIN) return retire("failing");
    const agreements = recheck
      ? script.agreements
      : handed
        ? Math.min(script.agreements + 1, PROMOTE_AFTER - 1)
        : script.agreements + 1;
    const promote = !recheck && agreements >= PROMOTE_AFTER;
    const [row] = await tx
      .update(routineScripts)
      .set({
        ...cursor,
        agreements,
        failuresInRow: 0,
        updatedAt: now,
        ...(recheck || promote ? { reviewedAt: now } : {}),
        ...(promote ? { status: "active", promotedAt: now } : {}),
      })
      .where(where)
      .returning();
    return { verdict, promoted: promote ? (row ?? null) : null, retired: null };
  });
}
