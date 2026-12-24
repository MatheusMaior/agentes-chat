import type { CaptchaSolver, PubSub } from "@agenteschat/adapters";
import { and, type Database, eq, schema } from "@agenteschat/db";
import { NotFoundError } from "../errors";
import { type CaptchaAttemptView, publishChannelEvent } from "../events";
import type { Judge } from "../judge";
import type { MachineCaller } from "../machine-hub";
import {
  BusyJobError,
  enqueue,
  isHandback,
  isRetryable,
  type JobContext,
  type JobHandlers,
  PermanentJobError,
} from "../outbox";
import { resumeRunWithResult } from "../run-resume";
import { runWhere } from "../run-tools";
import {
  advanceCaptchaAttempt,
  type CaptchaAttemptRow,
  type CaptchaRecoveryDeps,
  cancelCaptchaAttempt,
  captchaProvidersOf,
  createCaptchaFallback,
  endUnsubmittedCaptchaAttempt,
  getCaptchaAttempt,
  pollCaptchaAttempt,
} from "./captcha";
import { captchaFormOf, captchaInstruction, decideCaptchaSubmit } from "./captcha-decision";
import { captchaDisabledByManagedPolicy } from "./captcha-policy";
import {
  type CaptchaOperation,
  type CaptchaReports,
  captchaEndFailure,
  captchaFactsOf,
  captchaReason,
  noCaptchaReports,
} from "./captcha-reports";
import { type CaptchaFreshRead, captchaAgentScope, captchaRunnerOperations } from "./captcha-runner";

export const CAPTCHA_POLL_JOB = "captcha.poll";
export const CAPTCHA_ADVANCE_JOB = "captcha.advance";
const { captchaAttempts } = schema;

export interface CaptchaJobDeps {
  db: Database;
  pubsub?: PubSub;
  hub: Pick<MachineCaller, "call">;
  solvers: Record<string, CaptchaSolver>;
  providerOrder(kind: CaptchaAttemptRow["kind"]): string[];
  freshRead(row: CaptchaAttemptRow, scope: Awaited<ReturnType<typeof captchaAgentScope>>): Promise<CaptchaFreshRead>;
  report?(
    provider: string,
    providerAttemptId: string,
    outcome: "accepted" | "rejected" | "unknown" | "unused" | "error",
  ): Promise<void>;
  /**
   * Jev, which reads the request behind the run for a "don't send it yet" (`decideCaptchaSubmit`) before any provider
   * is asked; without it, a form with one ordinary way to send it is still sent.
   */
  judge?: Judge;
  /** The decision's bound (`CAPTCHA_DECISION_TIMEOUT_MS` when absent). */
  decisionTimeoutMs?: number;
  now?: () => Date;
  /** Technical failures, to the error reports (`createCaptchaReports`); expected ends stay on the attempt. */
  reports?: CaptchaReports;
}

/**
 * The control the solving step sent the form through, by position only: the page's own labels never reach the note.
 */
function sentThrough(row: CaptchaAttemptRow): string {
  const control = row.descriptor.decision?.control;
  if (control === null) return "the form itself (it has no submit button)";
  if (typeof control !== "number") return "the chosen submit button";
  const count = captchaFormOf(row.descriptor.form)?.submits.length ?? 0;
  return count > 1 ? `submit button ${control + 1} of ${count} in the form` : "the form's submit button";
}

/**
 * Whether the target got the form: `appliedAt` is set just after the runner sent it; an attempt cut off while applying
 * can't say.
 */
function sentText(row: CaptchaAttemptRow): string {
  if (row.appliedAt) {
    return `The form was sent once by the solving step through ${sentThrough(row)}. It was not sent again: don't press its submit button yourself.`;
  }
  if (row.errorClass === "artifact_lost_on_recovery") {
    return "The form may have been sent once by the solving step (it was interrupted while sending). It was not sent again: read the page before sending anything.";
  }
  return "The form was not sent.";
}

export function captchaResultText(row: CaptchaAttemptRow): { content: string; isError: boolean } {
  if (row.state === "accepted") {
    const answered =
      row.descriptor.submission === "navigated"
        ? " by opening a new page"
        : row.descriptor.submission === "changed"
          ? " by changing the page"
          : "";
    const score = row.kind === "recaptcha_v3" ? " and its score meets this site's policy" : "";
    return {
      content: `The form was sent once by the solving step through ${sentThrough(row)}; the site answered${answered} and a fresh read confirms the page is still on ${row.origin} and its verification is gone${score}. That send was browser_solve's, made for you: don't send the form again. Read the page to see the site's answer before reporting it; ordinary approvals still apply.`,
      isError: false,
    };
  }
  const messages: Record<string, string> = {
    ...(row.state === "manual_required" ? manualText(row) : {}),
    ...(row.state === "score_too_low" ? { score_too_low: scoreText(row) } : {}),
    rejected: "The target did not accept the automatic verification.",
    stale: row.appliedAt
      ? "The site's answer couldn't be confirmed."
      : "The challenge changed or its application expired. Detect it again before deciding whether to ask a person.",
    submit_unknown: "The provider outcome is uncertain and needs reconciliation; no second submission was made.",
    cancelled: "Automatic verification was cancelled.",
    budget_exceeded: "The workspace verification allowance is exhausted.",
  };
  return {
    content: `${sentText(row)} ${messages[row.state] ?? `Automatic verification could not complete (${row.state}).`} Use browser_read to check the page, then browser_ask_person if you still need help.`,
    isError: true,
  };
}

/** Why the form wasn't sent (`decision_<reason>`), for the agent. Every reason but the last two ends before solving. */
const DECISION_TEXT: Record<string, string> = {
  held: "Nothing was solved or paid for: the request behind this task says not to send this form yet (the person sends it, or reviews it first). Leave it filled in and tell them it's ready for them to check and send.",
  ambiguous:
    "Nothing was solved or paid for: the form has more than one way to send it and the request doesn't say which. Ask the person which one.",
  no_instruction:
    "Nothing was solved or paid for: this task isn't anyone's to finish here (it was stopped, or text from outside the team started it: an outside app's message or a webhook's call), so this form isn't sent automatically.",
  no_enabled_control:
    "Nothing was solved or paid for: every button that sends this form is disabled. Check the form with browser_read.",
  no_form: "Nothing was solved or paid for: the browser gave no summary of the form to decide on.",
  too_long:
    "Nothing was solved or paid for: the request behind this task is too long to check whether it says to wait before sending this form. Ask the person.",
  timeout:
    "Nothing was solved or paid for: checking the request behind this task took too long, and this form pays with a card or has more than one way to send it. Ask the person.",
  unavailable:
    "Nothing was solved or paid for: the request behind this task couldn't be checked right now, and this form pays with a card or has more than one way to send it. Ask the person.",
  unsure:
    "Nothing was solved or paid for: it isn't clear whether the request behind this task lets this form go ahead (it pays with a card or has more than one way to send it). Ask the person.",
  invalid:
    "Nothing was solved or paid for: whether this form may go ahead couldn't be decided (it pays with a card or has more than one way to send it). Ask the person.",
  cancelled: "Automatic verification was cancelled or turned off for this attempt.",
  undecided:
    "The verification was solved, but no decision to send this form was recorded before it, so it wasn't used. Ask the person.",
};

/**
 * A reCAPTCHA v3 send whose score or action didn't meet the policy: what the provider and the site did, in words the
 * agent can pass on, then the same facts structured. No token, no user agent.
 */
function scoreText(row: CaptchaAttemptRow): string {
  const score = row.descriptor.score;
  const minimum = score?.minimum ?? row.minScore;
  const why =
    score?.actionMatched === false
      ? "the site read the token as made for another action than this page's"
      : `the site's score was ${typeof score?.value === "number" ? `${score.value}, ` : ""}below this site's minimum of ${minimum}`;
  const facts = {
    score: score?.value ?? null,
    minimum,
    action_matched: score?.actionMatched ?? null,
    token_applied: !!row.appliedAt,
    form_submitted: !!row.appliedAt,
    further_attempts: 0,
  };
  return `The provider returned a token and ${row.appliedAt ? "the form was submitted once with it" : "it was not used"}, but ${why}. No further attempt was made: no new token was asked for and the form was not sent again. Tell your person plainly: the provider returned a token and it was submitted, the site's score or action didn't meet the policy, nothing more was tried, and they need to complete this step themselves. Verification: ${JSON.stringify(facts)}.`;
}

function manualText(row: CaptchaAttemptRow): Record<string, string> {
  const decided = row.errorClass?.startsWith("decision_") ? row.errorClass.slice("decision_".length) : null;
  const text = decided
    ? (DECISION_TEXT[decided] ??
      "The verification was solved, but whether to send the form couldn't be decided automatically.")
    : row.errorClass === "form"
      ? "The browser couldn't send the page's form through the chosen control (it changed or can't be used)."
      : row.errorClass === "score_unread"
        ? "The form was sent once with the provider's token, but the page gave no verification score, so whether the site's score met this site's policy is unknown. Don't send the form again: tell your person, who checks the result and finishes this step."
        : row.errorClass === "verification_unclear"
          ? "The page didn't clearly show whether the site accepted it."
          : row.errorClass?.startsWith("detect_")
            ? "The browser couldn't read the page afterwards, so whether the site accepted it is unconfirmed."
            : row.providerAttemptId && !row.appliedAt
              ? "The browser couldn't put the verification into the page."
              : null;
  return text ? { manual_required: text } : {};
}

type CaptchaFeedback = "accepted" | "rejected" | "unknown" | "unused" | "error";

/**
 * What the provider is told: `rejected` only when the target answered the submission with the challenge again (or a
 * low score), never for the browser's own failure (`error`) or an artifact the target never got (`unused`).
 */
export function captchaFeedback(row: CaptchaAttemptRow): CaptchaFeedback | null {
  if (row.state === "accepted") return "accepted";
  if (row.state === "rejected" || row.state === "score_too_low") return "rejected";
  if (row.state !== "stale" && row.state !== "manual_required") return null;
  // A restart mid-application can't say whether the form went.
  if (row.appliedAt || row.errorClass === "artifact_lost_on_recovery") return "unknown";
  return row.state === "stale" || row.errorClass === "form" || row.errorClass?.startsWith("decision_")
    ? "unused"
    : "error";
}

/** A person's Cancel: before a fresh verification, or after a solve that wasn't applied yet. */
const CANCELLED_BY_PERSON = new Set(["decision_cancelled", "cancelled_before_fresh_verification"]);

/**
 * `solving` until the attempt ends; `failed` covers every end that neither sent the form, handed it to a person, nor
 * was cancelled.
 */
export function captchaPhaseOf(row: CaptchaAttemptRow): CaptchaAttemptView["phase"] {
  if (row.state === "accepted") return "passed";
  if (row.state === "cancelled" || (row.errorClass && CANCELLED_BY_PERSON.has(row.errorClass))) return "cancelled";
  if (row.state === "manual_required") return "needs_person";
  return row.completedAt ? "failed" : "solving";
}

/**
 * Tells the run's conversation where its attempt stands: the run waits meanwhile (no live block), so this is what keeps
 * its browser card there.
 */
export async function publishCaptchaAttempt(
  deps: Pick<CaptchaJobDeps, "db" | "pubsub">,
  row: CaptchaAttemptRow,
  sent = false,
): Promise<void> {
  if (!row.runId || !deps.pubsub) return;
  const [run] = await deps.db
    .select()
    .from(schema.agentRuns)
    .where(and(eq(schema.agentRuns.id, row.runId), eq(schema.agentRuns.orgId, row.orgId)));
  if (!run) return;
  // A run sealed into a confidential thread mid-run answers under its root, which the row doesn't say: the apps keep
  // the place its start was heard in (`noteCaptchaAttempt`).
  const where = runWhere(run);
  await publishChannelEvent(deps.pubsub, {
    type: "browser.captcha.updated",
    channelId: where.channelId,
    threadId: where.threadId,
    captcha: {
      attemptId: row.id,
      runId: run.id,
      agentId: row.agentId,
      phase: captchaPhaseOf(row),
      ...(sent ? { sent: true as const } : {}),
    },
  });
}

/**
 * The computer said the attempt's form just went (`browser.captcha.sent`): its conversation hears it at once, though the
 * attempt waits for the site's answer before it ends. Only an attempt of that computer's, being applied.
 */
export async function noteCaptchaSent(
  deps: Pick<CaptchaJobDeps, "db" | "pubsub">,
  at: { orgId: string; machineId: string; attemptId: string },
): Promise<void> {
  const [row] = await deps.db
    .select()
    .from(captchaAttempts)
    .where(
      and(
        eq(captchaAttempts.id, at.attemptId),
        eq(captchaAttempts.orgId, at.orgId),
        eq(captchaAttempts.machineId, at.machineId),
        eq(captchaAttempts.state, "applying"),
      ),
    );
  if (row) await publishCaptchaAttempt(deps, row, true);
}

export async function resumeCaptchaRun(
  deps: Pick<CaptchaJobDeps, "db" | "pubsub">,
  row: CaptchaAttemptRow,
): Promise<void> {
  if (!row.runId) return;
  await publishCaptchaAttempt(deps, row).catch(() => {});
  await resumeRunWithResult(deps.db, {
    runId: row.runId,
    waitId: row.id,
    result: captchaResultText(row),
    pubsub: deps.pubsub,
  });
}

export async function enqueueCaptchaAttempt(db: Database, row: CaptchaAttemptRow, delayMs = 0): Promise<void> {
  await enqueue(db, {
    orgId: row.orgId,
    kind: CAPTCHA_ADVANCE_JOB,
    payload: { orgId: row.orgId, attemptId: row.id },
    dedupeKey: `captcha.advance:${row.id}`,
    runAt: new Date(Date.now() + delayMs),
    maxAttempts: 8,
  });
}

/** Reports what `work` throws for `row`'s `operation`, then throws it on: the attempt's own handling is unchanged. */
function reported<T>(
  deps: CaptchaJobDeps,
  row: CaptchaAttemptRow,
  operation: CaptchaOperation,
  work: () => Promise<T>,
) {
  return work().catch((error: unknown) => {
    (deps.reports ?? noCaptchaReports).failure({ ...captchaFactsOf(row), operation, reason: captchaReason(error) });
    throw error;
  });
}

async function recoveryDeps(deps: CaptchaJobDeps, row: CaptchaAttemptRow): Promise<CaptchaRecoveryDeps> {
  const scope = await captchaAgentScope(deps.db, row.orgId, row.agentId);
  const runner = captchaRunnerOperations({ hub: deps.hub, freshRead: deps.freshRead });
  return {
    db: deps.db,
    solvers: deps.solvers,
    providerOrder: deps.providerOrder,
    decide: (attempt) =>
      reported(deps, attempt, "decide", async () =>
        decideCaptchaSubmit(deps.judge, {
          orgId: attempt.orgId,
          agentId: attempt.agentId,
          runId: attempt.runId,
          pageUrl: attempt.pageUrl,
          instruction: await captchaInstruction(deps.db, attempt.orgId, attempt.agentId, attempt.runId),
          form: captchaFormOf(attempt.descriptor.form),
          ...(deps.decisionTimeoutMs ? { timeoutMs: deps.decisionTimeoutMs } : {}),
        }),
      ),
    apply: (attempt, artifact, submit) =>
      reported(deps, attempt, "apply", () => runner.apply(attempt, scope, artifact, submit)),
    verify: (attempt, applied) => reported(deps, attempt, "verify", () => runner.verify(attempt, scope, applied)),
    ...(deps.now ? { now: deps.now } : {}),
  };
}

/** A finished attempt that ended on a technical failure goes to the error reports; an expected end does not. */
function reportEnd(deps: CaptchaJobDeps, row: CaptchaAttemptRow): void {
  const failure = captchaEndFailure(row);
  if (failure) (deps.reports ?? noCaptchaReports).failure({ ...captchaFactsOf(row), ...failure });
}

export async function runCaptchaJob(deps: CaptchaJobDeps, attemptId: string, orgId: string): Promise<void> {
  let row = await getCaptchaAttempt(deps.db, orgId, attemptId);
  if (
    (await captchaDisabledByManagedPolicy(deps.db, orgId, row.origin, row.pageUrl)) &&
    ![
      "accepted",
      "manual_required",
      "failed",
      "expired",
      "cancelled",
      "rejected",
      "budget_exceeded",
      "stale",
      "score_too_low",
      "unsupported",
      "submit_unknown",
    ].includes(row.state)
  ) {
    // An artifact the cancellation finds solved is never sent on a site the operator blocked (`captchaSwitchedOff`).
    row = await cancelCaptchaAttempt(await recoveryDeps(deps, row), orgId, attemptId).catch(async () => {
      const [manual] = await deps.db
        .update(captchaAttempts)
        .set({
          state: "manual_required",
          errorClass: "operator_blocked",
          completedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(and(eq(captchaAttempts.id, row.id), eq(captchaAttempts.orgId, orgId)))
        .returning();
      if (!manual) throw new NotFoundError("Verification attempt not found");
      return manual;
    });
    // A solved artifact the block kept from the page went unused; any other end isn't this branch's to report.
    if (row.errorClass === "decision_cancelled") await reportCaptcha(deps, row);
    await resumeCaptchaRun(deps, row);
    return;
  }
  if (
    [
      "accepted",
      "manual_required",
      "failed",
      "expired",
      "cancelled",
      "rejected",
      "budget_exceeded",
      "stale",
      "score_too_low",
      "unsupported",
    ].includes(row.state)
  ) {
    await resumeCaptchaRun(deps, row);
    return;
  }
  if (row.state === "submit_unknown" && !(row.provider && row.providerAttemptId)) {
    await resumeCaptchaRun(deps, row);
    return;
  }
  let retryInMs = 2_000;
  if (row.state === "submitted") {
    row = await pollCaptchaAttempt(await recoveryDeps(deps, row), orgId, attemptId, (delayMs) => {
      retryInMs = delayMs;
    });
  } else row = await advanceCaptchaAttempt(await recoveryDeps(deps, row), orgId, attemptId);
  if (row.state === "submitted") throw new BusyJobError("Verification provider is still working", retryInMs);
  reportEnd(deps, row);
  if ((row.state === "failed" || row.state === "expired") && captchaProvidersOf(row, deps)[row.attemptOrdinal + 1]) {
    const next = await createCaptchaFallback(await recoveryDeps(deps, row), orgId, row.id);
    await enqueueCaptchaAttempt(deps.db, next);
    await publishCaptchaAttempt(deps, next).catch(() => {});
    return;
  }
  await reportCaptcha(deps, row);
  await resumeCaptchaRun(deps, row);
}

async function reportCaptcha(deps: Pick<CaptchaJobDeps, "report" | "reports">, row: CaptchaAttemptRow): Promise<void> {
  const feedback = captchaFeedback(row);
  if (row.provider && row.providerAttemptId && feedback) {
    await deps.report?.(row.provider, row.providerAttemptId, feedback).catch((error: unknown) => {
      (deps.reports ?? noCaptchaReports).failure({
        ...captchaFactsOf(row),
        operation: "feedback",
        reason: captchaReason(error),
      });
    });
  }
}

/** The provider's `report`, where its client has one (`CaptchaJobDeps.report`). */
export function captchaReporter(solvers: Record<string, CaptchaSolver>): NonNullable<CaptchaJobDeps["report"]> {
  return async (provider, providerAttemptId, outcome) => {
    const solver = solvers[provider];
    if (solver && "report" in solver && typeof solver.report === "function") {
      await solver.report(providerAttemptId, outcome);
    }
  };
}

/**
 * Tells the provider a cancellation found its artifact solved and never sent it (`unused`). Any other end is the job's
 * to report, once.
 */
export async function reportCancelledCaptcha(
  solvers: Record<string, CaptchaSolver>,
  row: CaptchaAttemptRow,
): Promise<void> {
  if (row.errorClass === "decision_cancelled") await reportCaptcha({ report: captchaReporter(solvers) }, row);
}

/**
 * `runCaptchaJob`, and when its job fails for good: an attempt no provider was sent ends as failed and its run gets
 * the result, instead of staying open (it would hold the agent's at-once limit and leave the run waiting).
 */
export async function runCaptchaJobOrGiveUp(
  deps: CaptchaJobDeps,
  attemptId: string,
  orgId: string,
  ctx: Pick<JobContext, "finalAttempt">,
): Promise<void> {
  try {
    await runCaptchaJob(deps, attemptId, orgId);
  } catch (error) {
    if (isHandback(error) || (!ctx.finalAttempt && isRetryable(error))) throw error;
    const reports = deps.reports ?? noCaptchaReports;
    const at = { orgId, attemptId };
    reports.failure({ ...at, operation: "job", reason: captchaReason(error) });
    const row = await endUnsubmittedCaptchaAttempt(deps, orgId, attemptId, {
      state: "failed",
      errorClass: "advance_failed",
    }).catch((failure: unknown) => {
      reports.failure({ ...at, operation: "resume", reason: captchaReason(failure) });
      return null;
    });
    if (row?.completedAt) {
      await resumeCaptchaRun(deps, row).catch((failure: unknown) =>
        reports.failure({ ...captchaFactsOf(row), operation: "resume", reason: captchaReason(failure) }),
      );
    }
    // Reported above with its operation: the outbox's own log of it stays a warning (`logJobFailure`).
    if (error instanceof Error) Object.assign(error, { reported: true });
    throw error;
  }
}

export function captchaJobHandlers(deps: CaptchaJobDeps): JobHandlers {
  return {
    [CAPTCHA_ADVANCE_JOB]: async (job, ctx) => {
      if (!job.orgId || typeof job.payload.attemptId !== "string")
        throw new PermanentJobError("Invalid CAPTCHA attempt job");
      await runCaptchaJobOrGiveUp(deps, job.payload.attemptId, job.orgId, ctx);
    },
    [CAPTCHA_POLL_JOB]: async (job, ctx) => {
      if (!job.orgId || typeof job.payload.attemptId !== "string")
        throw new PermanentJobError("Invalid CAPTCHA poll job");
      await runCaptchaJobOrGiveUp(deps, job.payload.attemptId, job.orgId, ctx);
    },
  };
}
