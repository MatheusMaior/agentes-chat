import type { PubSub } from "@agenteschat/adapters";
import { and, type Database, desc, type Executor, eq, inArray, isNull, lt, schema, sql } from "@agenteschat/db";
import { routineBriefOfRun, routineOfRun } from "./background";
import { confidentialThreadSql } from "./confidential";
import { widgetRoutineEnded } from "./dashboards/refresh-ledger";
import { publishDelivery } from "./delivery";
import { publishRoutineRuns } from "./events";
import { deliverRoutineReport, routineDeliveryBlock } from "./hand-off";
import type { Judge } from "./judge";
import { releaseRoutineEmails } from "./mail/inbound";
import {
  notifyRoutineFailed,
  notifyRoutineFinished,
  notifyRoutineScriptActive,
  resolveRoutineTrouble,
} from "./notification-producers";
import { settleRoutinePlanWaits } from "./notifications";
import { enqueue } from "./outbox";
import { lodiFor, lodiSwitches, saidKey, saidOnce } from "./right-hand-proactive";
import { startGatheredRun } from "./routine-events";
import { releaseHookCalls, WEBHOOK_EVENT } from "./routine-hooks";
import { type ScriptLineOfRun, settleFiring } from "./routine-scripts/store";
import { pauseRoutine, ROUTINE_FATIGUE_LIMIT, routineJobAlive } from "./routine-state";
import { type AgentRun, canceledBy, runErrorDetail } from "./runs";

const { routineRuns, routines, agentRuns, outbox } = schema;

/** What a background run's record keeps of its final text (the routine's history, read by its next run). */
export const MAX_RUN_RECORD = 4000;

/** How a routine's background run ended, on any path (ADR 0053). */
export type RoutineRunEnd =
  /** Its final answer: the run's own record (empty when it had nothing to say). */
  | { status: "done"; text: string }
  /** It failed: `code` is the coded reason the app translates (a run error code, `no_report`…). */
  | { status: "failed"; code: string; detail?: string }
  /** A person stopped it, or the next slot replaced it (`superseded`), or it gave way (`missed`). */
  | { status: "canceled" | "superseded" | "missed"; code: string; byUserId?: string | null };

/** A routine run's end state (`routine_runs.status`); `skipped` when its report could no longer be delivered. */
export type RoutineRunEndStatus = "reported" | "silent" | "failed" | "canceled" | "superseded" | "missed" | "skipped";

/** Statuses a routine run can still end from. */
const OPEN = ["queued", "starting", "started", "reported"];

/** `judge`: what tells a routine script's report from its agent's when code can't (`settleFiring`, ADR 0317 §3). */
type LedgerDeps = { db: Database; pubsub?: PubSub; judge?: Judge | null };

/** A routine run's ids. */
interface RoutineRunRef {
  orgId: string;
  routineId: string;
  routineRunId: string;
}

/** The record a final text leaves (routines written for the old protocol may still answer the bare word NO_REPLY). */
const recordOf = (text: string) => {
  const said = text.trim();
  return /^[`*]*NO_REPLY[`*]*\.?$/.test(said) ? "" : said.slice(0, MAX_RUN_RECORD);
};

/** The coded reason of a run error (`budget_exceeded`, `provider_error`, `runner_outdated`…), for a failed routine run. */
export function routineFailureCode(error: string | null | undefined): string {
  const coded = runErrorDetail(error)?.errorCode.replace(/^run\./, "");
  // A computer's failure reads as one, whatever its own code (`runner_error`, `timeout`); a CLI's too, whatever its
  // brain's (`claude_failed`, `codex_failed`) and whether it said why.
  if (coded === "computer_failed" || coded === "computer_timeout") return coded;
  if (coded === "computer_recovering") return "computer_failed";
  if (coded?.startsWith("cli_")) return "cli_failed";
  const plain = /^([a-z][a-z_]*)(?::|$)/.exec(error ?? "");
  if (plain?.[1]) return plain[1];
  return coded && coded !== "failed" ? coded : "error";
}

/** A failed run's end for its routine's ledger: the coded reason, with the run error's detail when it has one. */
export function routineFailureEnd(error: string): { code: string; detail?: string } {
  const detail = runErrorDetail(error)?.errorParams?.detail;
  return detail ? { code: routineFailureCode(error), detail } : { code: routineFailureCode(error) };
}

/**
 * Run errors (`runErrorDetail`'s codes) whose cause is outside the routine and passes by itself: its AI provider was
 * down, slow, out of reach or over its rate, an error of ours, its computer failed or took too long, the server
 * restarted in the middle. A refused key, no credit, a budget used up, a tool loop and a missing report are left out:
 * trying again changes nothing until a person does something.
 */
export const OUTSIDE_RUN_ERRORS: ReadonlySet<string> = new Set([
  "run.provider_down",
  "run.provider_timeout",
  "run.provider_unreachable",
  "run.provider_rate_limit",
  "run.provider_unavailable",
  "run.our_error",
  "run.computer_failed",
  "run.computer_timeout",
  "run.computer_recovering",
  "run.brain_interrupted",
  "run.interrupted",
]);

/** Run errors (`runErrorDetail`'s codes) that stay until a person does something: a key, a plan, a model, a budget. */
export const PERSON_RUN_ERRORS: ReadonlySet<string> = new Set([
  "run.no_ai",
  "run.missing_credential",
  "run.credential_revoked",
  "run.credential_unreadable",
  "run.credential_wrong_provider",
  "run.provider_account",
  "run.provider_no_credit",
  "run.provider_invalid_key",
  "run.provider_no_access",
  "run.provider_plan_no_access",
  "run.provider_model_unavailable",
  "run.model_unlisted",
  "run.account_missing",
  "run.plan_not_shared",
  "run.budget_exceeded",
  "run.person_limit",
]);

/**
 * Whether a failed routine run failed for a cause outside the routine: it never started (`lost`), or its agent run's
 * stored error is one of `OUTSIDE_RUN_ERRORS`. The routine run's own code is too coarse to tell (`provider_error` is
 * an outage and a refused key alike).
 */
export const outsideRoutineFailure = (code: string | null, runError: string | null | undefined) =>
  code === "lost" || OUTSIDE_RUN_ERRORS.has(runErrorDetail(runError)?.errorCode ?? "");

/** How long after an outside failure a scheduled routine gets its one more try. */
export const ROUTINE_RETRY_AFTER_MS = 15 * 60_000;
/** The next slot must be at least this far for that try: closer, the slot itself is the retry. */
export const ROUTINE_RETRY_ROOM_MS = 3600_000;

/**
 * When the routine last ran well (ms), 0 when it never did. What the right hand fixes by itself is done once between
 * two good runs (`routineRetryKey`, `routineResumeKey`), so a routine that keeps failing is never retried or resumed
 * in a loop.
 */
export async function lastGoodRun(db: Executor, routineId: string): Promise<number> {
  const [row] = await db
    .select({ at: sql<Date | string | null>`max(${routineRuns.finishedAt})` })
    .from(routineRuns)
    .where(and(eq(routineRuns.routineId, routineId), inArray(routineRuns.status, ["reported", "silent"])));
  return row?.at ? new Date(row.at).getTime() : 0;
}

/** `saidOnce` keys of the right hand's fixes: one retry and one resume of a routine since its last good run. */
export const routineRetryKey = (routineId: string, lastGood: number) => `team_watch.retry:${routineId}:${lastGood}`;
export const routineResumeKey = (routineId: string, lastGood: number) => `team_watch.resume:${routineId}:${lastGood}`;
/** The failure that retry held back was told. */
const heldToldKey = (routineId: string, lastGood: number) => `${routineRetryKey(routineId, lastGood)}:told`;

/** Whether `saidOnce` was already asked for this key (without asking). */
export async function wasSaid(db: Executor, orgId: string, key: string): Promise<boolean> {
  const [row] = await db
    .select({ id: outbox.id })
    .from(outbox)
    .where(eq(outbox.dedupeKey, saidKey(orgId, key)))
    .limit(1);
  return Boolean(row);
}

/**
 * The first failure after a good run, for an outside cause, of a scheduled routine whose next slot is far: the right
 * hand queues it once more in a while, as that routine's own run on its agent's budget, when the workspace has
 * "Cuidar da equipe" on. True when it queued the retry, so nobody is told of a failure that may heal by itself.
 */
async function retryOutsideFailure(
  deps: LedgerDeps,
  ended: RoutineRunRef & { code: string | null },
  lastGood: number,
): Promise<boolean> {
  const { db } = deps;
  const [row] = await db
    .select({ routine: routines, error: agentRuns.error })
    .from(routineRuns)
    .innerJoin(routines, eq(routines.id, routineRuns.routineId))
    .leftJoin(agentRuns, eq(agentRuns.id, routineRuns.agentRunId))
    .where(and(eq(routineRuns.id, ended.routineRunId), eq(routineRuns.orgId, ended.orgId)));
  const r = row?.routine;
  if (!r?.active || r.deletedAt || r.triggerType !== "schedule" || !r.nextRunAt) return false;
  if (r.nextRunAt.getTime() - Date.now() < ROUTINE_RETRY_ROOM_MS) return false;
  if (!outsideRoutineFailure(ended.code, row?.error)) return false;
  if (!(await lodiSwitches(db, ended.orgId)).teamWatch || !(await lodiFor(db, ended.orgId))) return false;
  const at = new Date(Date.now() + ROUTINE_RETRY_AFTER_MS);
  return db.transaction(async (tx) => {
    if (!(await saidOnce(tx, ended.orgId, routineRetryKey(r.id, lastGood)))) return false;
    const [run] = await tx
      .insert(routineRuns)
      .values({ orgId: r.orgId, routineId: r.id, at, trigger: "schedule" })
      .onConflictDoNothing()
      .returning();
    if (!run) return false;
    await enqueue(tx, {
      orgId: r.orgId,
      kind: "routine.run",
      payload: { routineRunId: run.id },
      dedupeKey: `routine.run:${run.id}`,
      runAt: at,
      maxAttempts: 3,
    });
    return true;
  });
}

/** A scheduled run that found no AI waits for it only when its next slot is at least this far (weekly, monthly). */
export const ROUTINE_AI_WAIT_GAP_MS = 6 * 86_400_000;
/** The longest it waits. */
export const ROUTINE_AI_WAIT_MAX_MS = 14 * 86_400_000;
/** Its wait ends this long before the next slot: later, the two would do the same work one after the other. */
export const ROUTINE_AI_WAIT_CLEAR_MS = 86_400_000;
/** How often it looks whether its agent can think again. */
export const ROUTINE_AI_WAIT_POLL_MS = 3600_000;

/** The next look of a run that waits for its agent's AI, never past the end of its wait. */
export async function enqueueAiLook(
  tx: Executor,
  run: { id: string; orgId: string },
  until: Date,
  now: Date,
  after = ROUTINE_AI_WAIT_POLL_MS,
) {
  await enqueue(tx, {
    orgId: run.orgId,
    kind: "routine.run",
    payload: { routineRunId: run.id },
    dedupeKey: `routine.run:${run.id}:ai:${now.getTime()}`,
    runAt: new Date(Math.min(now.getTime() + after, until.getTime())),
    maxAttempts: 3,
  });
}

/**
 * The slot a run works for: its own time, but for one that waited for its agent's AI (`event.waitedSince`), whose `at`
 * is when it started. What was approved ahead is bound to the slot, and its lateness counts from it.
 */
export const slotOf = (run: Pick<typeof routineRuns.$inferSelect, "at" | "event">): Date =>
  typeof run.event?.waitedSince === "string" ? new Date(run.event.waitedSince) : run.at;

/**
 * A scheduled run found no AI and its next slot is days away: beside its failure, one run waits (`event.waitingAi`:
 * until when; `event.waitedSince`: its slot) and starts once the agent can think again (`holdForAi`). Once per slot,
 * so a sign-in that comes and goes never starts it over and over. Never after a run that did something before it lost
 * its AI: starting over would do it twice. A run by hand that took a waiting run's place and found no AI either leaves
 * that same wait behind.
 */
async function waitForAi(deps: LedgerDeps, ended: RoutineRunRef, now = new Date()) {
  const { db } = deps;
  const [row] = await db
    .select({ run: routineRuns, routine: routines })
    .from(routineRuns)
    .innerJoin(routines, eq(routines.id, routineRuns.routineId))
    .where(and(eq(routineRuns.id, ended.routineRunId), eq(routineRuns.orgId, ended.orgId)));
  if (row?.routine.triggerType !== "schedule") return;
  const { run, routine } = row;
  const { didWork } = await import("./no-ai");
  if (run.agentRunId && (await didWork(db, run.agentRunId))) return;
  const event =
    run.trigger === "manual"
      ? await waitItReplaced(db, run)
      : run.trigger === "schedule"
        ? waitOfSlot(run, routine.nextRunAt)
        : null;
  if (!event || new Date(event.waitingAi) <= now) return;
  await db.transaction(async (tx) => {
    const [waiting] = await tx
      .insert(routineRuns)
      .values({ orgId: ended.orgId, routineId: ended.routineId, at: now, trigger: "schedule", event })
      .onConflictDoNothing()
      .returning();
    if (waiting) await enqueueAiLook(tx, waiting, new Date(event.waitingAi), now);
  });
}

type AiWait = { waitingAi: string; waitedSince: string };

function waitOfSlot(run: typeof routineRuns.$inferSelect, next: Date | null): AiWait | null {
  const slot = run.at.getTime();
  if (run.event?.waitedSince || !next || next.getTime() - slot < ROUTINE_AI_WAIT_GAP_MS) return null;
  const until = Math.min(next.getTime() - ROUTINE_AI_WAIT_CLEAR_MS, slot + ROUTINE_AI_WAIT_MAX_MS);
  return { waitingAi: new Date(until).toISOString(), waitedSince: run.at.toISOString() };
}

/** The wait of the run just before this one, when this one ended it. */
async function waitItReplaced(db: Executor, run: typeof routineRuns.$inferSelect): Promise<AiWait | null> {
  const [before] = await db
    .select({ status: routineRuns.status, event: routineRuns.event })
    .from(routineRuns)
    .where(and(eq(routineRuns.routineId, run.routineId), lt(routineRuns.createdAt, run.createdAt)))
    .orderBy(desc(routineRuns.createdAt))
    .limit(1);
  const { waitingAi, waitedSince } = before?.event ?? {};
  return before?.status === "superseded" && typeof waitingAi === "string" && typeof waitedSince === "string"
    ? { waitingAi, waitedSince }
    : null;
}

/**
 * Whether a routine's failure is told now. The first of a streak is, unless the right hand tries it once more first
 * (`retryOutsideFailure`). A failure held back so is told at the streak's next one, whichever run that is (the
 * retry, the run a person started in its place, the next slot when the retry never ran), once. A good run in
 * between leaves nothing to tell. A run a person started by hand is told every time and never tried again by itself:
 * they are waiting for its answer.
 */
async function tellsRoutineFailure(
  deps: LedgerDeps,
  ended: RoutineRunRef & { code: string | null },
  failures: number,
  active: boolean,
  /** A widget's failure is its widget's to say, and its refresh is tried again whoever started it. */
  widget: boolean,
): Promise<boolean> {
  const [run] = await deps.db
    .select({ trigger: routineRuns.trigger })
    .from(routineRuns)
    .where(and(eq(routineRuns.id, ended.routineRunId), eq(routineRuns.orgId, ended.orgId)));
  const byHand = !widget && run?.trigger === "manual";
  const lastGood = await lastGoodRun(deps.db, ended.routineId);
  if (failures === 1) return byHand || !(active && (await retryOutsideFailure(deps, ended, lastGood)));
  const held =
    (await wasSaid(deps.db, ended.orgId, routineRetryKey(ended.routineId, lastGood))) &&
    (await saidOnce(deps.db, ended.orgId, heldToldKey(ended.routineId, lastGood)));
  return byHand || held;
}

/**
 * Closes the routine run of a background run, on every ending (ADR 0053 §5): its answer, a failure,
 * a stop, a deploy, a computer cut off, a supersede. The one place a routine's ledger moves to its
 * end, so the run strip, the failure streak and the next run's "last time" all read one truth. A run
 * that already handed off stays `reported` whatever happens after (people heard it).
 *
 * A routine that reports every time (`always`, §7) and ended with a final text but no `hand_off`
 * delivers that text as its report (`auto_report`); with no text it fails (`no_report`). Then
 * `afterRoutineRunEnded`: the failure streak, emails released, the gathered event run started.
 * Returns the routine run and its end status, or null when the run is not a routine's or its row
 * already ended.
 */
export async function closeRoutineRun(
  deps: LedgerDeps,
  run: Pick<AgentRun, "id" | "orgId" | "triggerMessageId" | "background">,
  end: RoutineRunEnd,
): Promise<{ routineId: string; routineRunId: string; status: RoutineRunEndStatus } | null> {
  if (!run.background) return null;
  const routine = await routineOfRun(deps.db, run);
  if (!routine?.routineRunId) return null;
  const ref = { orgId: run.orgId, routineId: routine.routineId, routineRunId: routine.routineRunId };
  const [agentRun] = await deps.db
    .select({
      agentId: agentRuns.agentId,
      brain: agentRuns.brain,
      confidential: sql<boolean>`${confidentialThreadSql(sql`${agentRuns.orgId}`, sql`${agentRuns.threadRootId}`)}`,
    })
    .from(agentRuns)
    .where(and(eq(agentRuns.id, run.id), eq(agentRuns.orgId, run.orgId)));
  // A run of a confidential thread (ADR 0190) leaves no record and delivers no report: the record is handed to the
  // routine's next run and the report is read where the routine reports, both outside that thread.
  const sealed = agentRun?.confidential === true;
  let final: RoutineRunEnd = sealed && end.status === "done" ? { status: "done", text: "" } : end;
  if (end.status === "done" && agentRun && !sealed) {
    const reported = await reportEveryTime(deps, run, agentRun.agentId, ref, recordOf(end.text));
    if (reported === "no_report") final = { status: "failed", code: "no_report" };
    // As the pause ends its open runs: what it was given waits for a resume.
    else if (reported === "paused") final = { status: "canceled", code: "paused" };
    else if (reported) {
      await afterRoutineRunEnded(deps, { ...ref, status: "skipped", code: reported, event: null });
      return { routineId: ref.routineId, routineRunId: ref.routineRunId, status: "skipped" };
    }
  }
  const row = await finishRoutineRow(deps, ref, final, agentRun?.brain ?? null);
  if (!row) {
    // Ended already (a stop, a report that couldn't be delivered): a run gathered meanwhile still starts.
    await startGatheredRun(deps, ref.routineId).catch(() => false);
    return null;
  }
  return { routineId: ref.routineId, routineRunId: ref.routineRunId, status: row.status as RoutineRunEndStatus };
}

/**
 * `always`: a run that ended without handing off delivers its final text as the report. Returns null
 * when nothing else is needed, `no_report` when there was no text, or the block code when the report
 * could no longer be delivered (the row then ended `skipped`; `paused` leaves it open for its caller to end).
 */
async function reportEveryTime(
  deps: LedgerDeps,
  run: Pick<AgentRun, "id" | "orgId" | "triggerMessageId">,
  agentId: string,
  ref: RoutineRunRef,
  record: string,
): Promise<string | null> {
  const brief = await routineBriefOfRun(deps.db, run);
  if (brief?.report !== "always") return null;
  const [row] = await deps.db
    .select({ status: routineRuns.status, finishedAt: routineRuns.finishedAt })
    .from(routineRuns)
    .where(and(eq(routineRuns.id, ref.routineRunId), eq(routineRuns.orgId, ref.orgId)));
  if (!row || row.finishedAt || row.status === "reported" || !OPEN.includes(row.status)) return null;
  if (!record) return "no_report";
  const outcome = await deps.db.transaction(async (tx) => {
    const block = await routineDeliveryBlock(tx, brief);
    if (block === "paused") return { block };
    if (block) {
      await tx
        .update(routineRuns)
        .set({ status: "skipped", code: block, summary: record, finishedAt: new Date() })
        .where(
          and(eq(routineRuns.id, ref.routineRunId), inArray(routineRuns.status, ["queued", "starting", "started"])),
        );
      return { block };
    }
    return {
      delivered: await deliverRoutineReport(tx, {
        run: { id: run.id, orgId: run.orgId, agentId },
        brief,
        text: record,
        code: "auto_report",
        // Its final text is its record, written for the next run, not for people: the agent tells them.
        wake: true,
      }),
    };
  });
  if (outcome.block) return outcome.block;
  if (outcome.delivered) await publishDelivery(deps.pubsub, outcome.delivered).catch(() => {});
  return null;
}

/**
 * Moves a routine run to its end (while still open) and runs what follows an ending. `brain`: the
 * brain the run really thought with, when known (else the one recorded when it started).
 */
async function finishRoutineRow(deps: LedgerDeps, ref: RoutineRunRef, end: RoutineRunEnd, brain: string | null) {
  const reported = sql`${routineRuns.status} = 'reported'`;
  let set: Record<string, unknown>;
  if (end.status === "done") {
    const record = recordOf(end.text);
    set = {
      status: sql`case when ${reported} then 'reported' else 'silent' end`,
      // No final text: a hand-off keeps its report as the record; silence keeps nothing.
      summary: record ? record : sql`case when ${reported} then ${routineRuns.summary} else '' end`,
    };
  } else {
    // A failure keeps its detail; a stop keeps who stopped it (the app shows "Stopped by …").
    const note = end.status === "failed" ? end.detail?.slice(0, 500) : (end.byUserId ?? undefined);
    set = {
      status: sql`case when ${reported} then 'reported' else ${end.status} end`,
      code: sql`case when ${reported} then ${routineRuns.code} else ${end.code} end`,
      ...(note ? { summary: sql`case when ${reported} then ${routineRuns.summary} else ${note} end` } : {}),
    };
  }
  const [row] = await deps.db
    .update(routineRuns)
    .set({ ...set, brain: sql`coalesce(${brain}::text, ${routineRuns.brain})`, finishedAt: new Date() })
    .where(
      and(
        eq(routineRuns.id, ref.routineRunId),
        eq(routineRuns.orgId, ref.orgId),
        inArray(routineRuns.status, OPEN),
        // A reported run that already ended keeps its ending.
        isNull(routineRuns.finishedAt),
      ),
    )
    .returning({
      status: routineRuns.status,
      code: routineRuns.code,
      event: routineRuns.event,
      // What a script did beside it (ADR 0317 §3), for its settling to read nothing again.
      script: routineRuns.script,
      agentRunId: routineRuns.agentRunId,
    });
  if (!row) return null;
  const line = { script: row.script, agentRunId: row.agentRunId };
  await afterRoutineRunEnded(deps, { ...ref, status: row.status, code: row.code, event: row.event, line });
  return row;
}

/**
 * Ends a routine run that has no agent run (it never started one: stopped while queued, lost, …)
 * through the same ledger. Null when it already ended.
 */
export async function endRoutineRun(
  deps: LedgerDeps,
  ref: RoutineRunRef,
  end: Exclude<RoutineRunEnd, { status: "done" }>,
) {
  return finishRoutineRow(deps, ref, end, null);
}

/**
 * What follows a routine run's end (ADR 0053 §6): a good run (reported or silent) resets the failure
 * streak and resolves its failure and outage notifications; a failure counts in `failures_in_row`
 * (the first after a good run notifies once, with its coded reason for the app to say, unless the right hand tries
 * it once more first, and every one of a run started by hand: `tellsRoutineFailure`; the fifth in a row pauses the routine: `failing`); the emails of an email run that didn't finish are released to
 * the next run (§6.8), a webhook run's calls go back to its line (`releaseHookCalls`); and the event run gathered while it worked starts (§6.3). A widget's routine (ADR 0135 §5)
 * tells its widget first (`widgetRoutineEnded`): an end without data counts as a failure, and its widget's own
 * `widget_failed` replaces the routine's notification. Never throws into the ending.
 */
export async function afterRoutineRunEnded(
  deps: LedgerDeps,
  ended: RoutineRunRef & {
    status: string;
    code: string | null;
    event: Record<string, unknown> | null;
    /** Its script line as the statement that ended it returned it (`settleFiring`); without it, read again. */
    line?: ScriptLineOfRun;
  },
) {
  const { db } = deps;
  try {
    const widget = await widgetRoutineEnded(deps, {
      ...ended,
      agentRunId: null,
      status: ended.status as RoutineRunEndStatus,
    });
    const status: string = widget ?? ended.status;
    // A firing its script did in shadow or at a recheck, compared with what the agent did (ADR 0317 §3).
    const settled = await settleFiring(deps, { ...ended, status }).catch(() => null);
    if (settled?.promoted) {
      const { id: scriptId, summary } = settled.promoted;
      await notifyRoutineScriptActive(deps, {
        orgId: ended.orgId,
        routineId: ended.routineId,
        scriptId,
        summary,
      }).catch(() => {});
    }
    if (status === "reported" || status === "silent") {
      await db.update(routines).set({ failuresInRow: 0 }).where(eq(routines.id, ended.routineId));
      await resolveRoutineTrouble(deps, ended.orgId, ended.routineId).catch(() => {});
    } else if (status === "failed") {
      const [r] = await db
        .update(routines)
        .set({ failuresInRow: sql`${routines.failuresInRow} + 1` })
        .where(and(eq(routines.id, ended.routineId), isNull(routines.deletedAt)))
        .returning({
          id: routines.id,
          orgId: routines.orgId,
          active: routines.active,
          failures: routines.failuresInRow,
        });
      // A widget's routine is retried the same way: its own notice is its widget's, done by its next good update.
      const tell = r
        ? await tellsRoutineFailure(deps, ended, r.failures, r.active, widget !== null).catch(() => r.failures === 1)
        : false;
      if (tell && !widget) {
        await notifyRoutineFailed(deps, {
          orgId: ended.orgId,
          routineId: ended.routineId,
          streakKey: ended.routineRunId,
          reason: ended.code,
        }).catch(() => {});
      }
      if (r?.active && r.failures >= ROUTINE_FATIGUE_LIMIT) await pauseRoutine(deps, r, "failing");
      else if (r?.active && !widget && ended.code === "no_ai") await waitForAi(deps, ended).catch(() => {});
    } else if (status === "missed" && ended.code === "waiting_plan_late" && !widget) {
      // Its plan reset too late for its slot: told once, where its wait on the plan stayed in the inbox.
      await notifyRoutineFailed(deps, {
        orgId: ended.orgId,
        routineId: ended.routineId,
        streakKey: ended.routineRunId,
        reason: ended.code,
      }).catch(() => {});
    }
    if (
      ["failed", "canceled", "superseded", "missed"].includes(ended.status) &&
      ended.event?.type === "email.received"
    ) {
      await releaseRoutineEmails(deps, ended.routineRunId);
    }
    if (["failed", "canceled", "superseded", "missed"].includes(ended.status) && ended.event?.type === WEBHOOK_EVENT) {
      await releaseHookCalls(deps, ended.routineRunId, ended);
    }
  } finally {
    // One that gave way to the next slot leaves its routine waiting: that slot's run goes on from there.
    if (ended.status !== "superseded")
      await settleRoutinePlanWaits(deps, ended.orgId, ended.routineId, ended.line?.agentRunId).catch(() => {});
    await startGatheredRun(deps, ended.routineId).catch(() => false);
    await publishRoutineRuns(deps.pubsub, ended.orgId, ended.routineId);
  }
}

/**
 * The agent told people what a routine found (§7): its message (`meta.routine`, posted by the run
 * the report woke) is the routine run's `message_id`, and the routine's creator hears it, opening it
 * (unless they are in that conversation). Once per routine run.
 */
export async function recordRoutineReportMessage(
  deps: LedgerDeps,
  input: {
    orgId: string;
    routineRunId: string;
    messageId: string;
    channelId: string;
    threadId: string | null;
    text?: string;
  },
) {
  const [row] = await deps.db
    .update(routineRuns)
    .set({ messageId: input.messageId })
    .where(
      and(eq(routineRuns.id, input.routineRunId), eq(routineRuns.orgId, input.orgId), isNull(routineRuns.messageId)),
    )
    .returning({ routineId: routineRuns.routineId });
  if (!row) return false;
  await notifyRoutineFinished(deps, {
    orgId: input.orgId,
    routineId: row.routineId,
    routineRunId: input.routineRunId,
    messageId: input.messageId,
    channelId: input.channelId,
    threadId: input.threadId,
    text: input.text,
  }).catch(() => {});
  return true;
}

/** An ended agent run's ending, as the ledger reads it. */
function endOfAgentRun(status: string, error: string | null): RoutineRunEnd {
  if (status === "done") return { status: "done", text: "" };
  if (status === "failed") return { status: "failed", code: routineFailureCode(error), detail: error ?? undefined };
  return { status: "canceled", code: "stopped", byUserId: canceledBy(error) };
}

/** The reaper leaves an ending this long to its own path before closing it. */
const REAPER_GRACE_MS = 2 * 60_000;

/**
 * Safety net for the ledger (§5), on the sweeper's tick: open routine runs whose agent run already
 * ended are closed from it; runs queued or being started whose `routine.run` job is gone (it failed
 * for good) fail as `lost`; a run gathered while another worked starts when nothing works anymore.
 * Returns how many rows it closed.
 */
export async function reapRoutineRuns(deps: LedgerDeps, now = new Date()): Promise<number> {
  const { db } = deps;
  const before = new Date(now.getTime() - REAPER_GRACE_MS);
  let closed = 0;
  const ended = await db
    .select({
      routineRunId: routineRuns.id,
      orgId: routineRuns.orgId,
      routineId: routineRuns.routineId,
      status: agentRuns.status,
      error: agentRuns.error,
      brain: agentRuns.brain,
    })
    .from(routineRuns)
    .innerJoin(agentRuns, eq(agentRuns.id, routineRuns.agentRunId))
    .where(
      and(
        inArray(routineRuns.status, ["starting", "started", "reported"]),
        isNull(routineRuns.finishedAt),
        inArray(agentRuns.status, ["done", "failed", "canceled"]),
        lt(agentRuns.updatedAt, before),
      ),
    )
    .limit(200);
  for (const r of ended) {
    if (await finishRoutineRow(deps, r, endOfAgentRun(r.status, r.error), r.brain)) closed++;
  }
  const lost = await db
    .select({ routineRunId: routineRuns.id, orgId: routineRuns.orgId, routineId: routineRuns.routineId })
    .from(routineRuns)
    .where(
      and(
        inArray(routineRuns.status, ["queued", "starting"]),
        // Always true of these states: it lets the open runs' partial index serve the sweep.
        isNull(routineRuns.finishedAt),
        isNull(routineRuns.agentRunId),
        lt(routineRuns.createdAt, before),
        // Waiting to start (gathered while another worked, or held emails): no job yet, on purpose.
        sql`coalesce(${routineRuns.event}->>'gathered', '') <> 'true'`,
        sql`coalesce(${routineRuns.event}->>'held', '') <> 'true'`,
        sql`not ${routineJobAlive(routineRuns.id)}`,
      ),
    )
    .limit(200);
  for (const r of lost) {
    if (await finishRoutineRow(deps, r, { status: "failed", code: "lost" }, null)) closed++;
  }
  // A run left working with nothing moving for `ROUTINE_STALL_MS` is let go, its slot with it (§6.3):
  // loaded here, since the firing rules import this file.
  const { releaseStalledRoutineRuns } = await import("./routine-firing");
  closed += await releaseStalledRoutineRuns(deps, now).catch(() => 0);
  const gathered = await db
    .selectDistinct({ routineId: routineRuns.routineId })
    .from(routineRuns)
    .where(
      and(
        eq(routineRuns.status, "queued"),
        isNull(routineRuns.finishedAt),
        sql`${routineRuns.event}->>'gathered' = 'true'`,
      ),
    )
    .limit(100);
  for (const g of gathered) await startGatheredRun(deps, g.routineId).catch(() => false);
  return closed;
}
