import {
  type CaptchaDescriptor,
  type CaptchaFormSummary,
  CaptchaProviderError,
  type CaptchaSolver,
  type CaptchaSubmission,
} from "@agenteschat/adapters";
import {
  and,
  type Database,
  type Executor,
  eq,
  gte,
  inArray,
  isNull,
  notInArray,
  or,
  schema,
  sql,
} from "@agenteschat/db";
import { ConflictError, NotFoundError } from "../errors";
import { budgetPeriodOf } from "../usage";
import { reserveCaptchaBudget, settleCaptchaBudget } from "./captcha-budget";
import type { CaptchaDecision } from "./captcha-decision";
import { CAPTCHA_MIN_SCORE, captchaPolicyRefusal, captchaRefusalMessage, captchaSwitchedOff } from "./captcha-policy";

const { captchaAttempts } = schema;
export const CAPTCHA_APPLICATION_DEADLINE_MS = 105_000;

export type CaptchaAttemptRow = typeof captchaAttempts.$inferSelect;
export const CAPTCHA_POLL_DEFAULT_MS = 2_000;
export const CAPTCHA_POLL_MAX_MS = 60_000;

export function nextCaptchaPollDelay(submission: CaptchaSubmission): number {
  const retryAfter = "retryAfterMs" in submission ? submission.retryAfterMs : undefined;
  return Math.min(CAPTCHA_POLL_MAX_MS, Math.max(CAPTCHA_POLL_DEFAULT_MS, retryAfter ?? CAPTCHA_POLL_DEFAULT_MS));
}
/** `applied`: the form was sent once; `submission` is what the target did with it (absent: nothing observed). */
export type CaptchaRunnerResult =
  | { status: "applied"; submission?: "navigated" | "changed" | "unchanged" }
  | { status: "stale" | "refused" | "expired"; error?: string };
/** A reCAPTCHA v3 assessment as the fresh read gave it: the site's score, the policy's minimum, the action's match. */
export type CaptchaScore = NonNullable<CaptchaAttemptRow["descriptor"]["score"]>;
/**
 * `rejected` only when the target answered the submission with the challenge again; `score_too_low` only for a score
 * read below the minimum or an action read as different; unclear is `manual_required`.
 */
export type CaptchaVerification =
  | { status: "accepted"; score?: CaptchaScore }
  | { status: "score_too_low" | "manual_required"; error?: string; score?: CaptchaScore }
  | { status: "rejected" | "stale"; error?: string };

/**
 * A v3 assessment against its minimum: `unread` when the page gave no score (or no action) that could fail it. The score
 * is never rounded or adjusted, and a provider's `ready` says nothing about it.
 */
export function captchaScoreVerdict(minimum: number | null, score: CaptchaScore | undefined): "met" | "low" | "unread" {
  if (score?.actionMatched === false) return "low";
  if (!score || score.value === null) return "unread";
  if (score.value < (minimum ?? CAPTCHA_MIN_SCORE)) return "low";
  return score.actionMatched === true ? "met" : "unread";
}

/** The one control the form is sent with (null: it has none), for the form summary with this fingerprint. */
export type CaptchaSubmitChoice = { formFingerprint: string; control: number | null };

export interface CaptchaRecoveryDeps {
  db: Database;
  solvers: Record<string, CaptchaSolver>;
  /** Ordered per challenge kind. A fallback gets a new durable ordinal, never a repeated submission to one provider. */
  providerOrder(kind: CaptchaDescriptor["kind"]): string[];
  /** Before any provider is asked: whether the form is sent, and through which control. Nothing else pays for a solve. */
  decide(row: CaptchaAttemptRow): Promise<CaptchaDecision>;
  apply(
    row: CaptchaAttemptRow,
    artifact: Extract<CaptchaSubmission, { status: "solved" }>["artifact"],
    submit: CaptchaSubmitChoice,
  ): Promise<CaptchaRunnerResult>;
  verify(
    row: CaptchaAttemptRow,
    applied: Extract<CaptchaRunnerResult, { status: "applied" }>,
  ): Promise<CaptchaVerification>;
  now?: () => Date;
}

export interface CaptchaRequest {
  orgId: string;
  agentId: string;
  runId?: string | null;
  machineId?: string | null;
  fingerprint: string;
  widgetId: string;
  widgetExpiresAt: Date;
  policyVersion: number;
  providerConfigId: string;
  disclosures: string[];
  kind: CaptchaDescriptor["kind"];
  origin: string;
  pageUrl: string;
  sitekey: string;
  action?: string;
  minScore?: number;
  /** The runner's summary of the widget's form (`captchaFormOf`), read when the artifact is about to be applied. */
  form?: CaptchaFormSummary;
}

const FINISHED = new Set([
  "accepted",
  "unsupported",
  "manual_required",
  "failed",
  "expired",
  "cancelled",
  "rejected",
  "budget_exceeded",
  "stale",
  "score_too_low",
]);

function descriptorOf(row: CaptchaAttemptRow): CaptchaDescriptor {
  return {
    attemptId: row.id,
    kind: row.kind,
    origin: row.origin,
    pageUrl: row.pageUrl,
    sitekey: row.sitekey,
    ...(row.action ? { action: row.action } : {}),
    ...(row.minScore === null ? {} : { minScore: row.minScore }),
  };
}

/** The providers an attempt's ordinals go through, fixed when its first attempt was made. */
export function captchaProvidersOf(row: CaptchaAttemptRow, deps: Pick<CaptchaRecoveryDeps, "providerOrder">): string[] {
  const kept = row.descriptor.providers;
  return Array.isArray(kept) && kept.every((p) => typeof p === "string") ? kept : deps.providerOrder(row.kind);
}

/** How far back a site's reCAPTCHA v3 outcomes order its providers. */
const SCORE_HISTORY_MS = 30 * 86_400_000;

/**
 * The configured order for a reCAPTCHA v3 site and action, with the providers whose tokens this workspace saw it accept
 * first (best rate first), then untried ones, then those that only ever scored too low. Ties keep the configured order.
 */
async function rankedProviders(db: Executor, input: CaptchaRequest, order: string[]): Promise<string[]> {
  if (input.kind !== "recaptcha_v3" || !input.action || order.length < 2) return order;
  const rows = await db
    .select({ provider: captchaAttempts.provider, state: captchaAttempts.state, n: sql<number>`count(*)::int` })
    .from(captchaAttempts)
    .where(
      and(
        eq(captchaAttempts.orgId, input.orgId),
        eq(captchaAttempts.kind, "recaptcha_v3"),
        eq(captchaAttempts.origin, input.origin),
        eq(captchaAttempts.action, input.action),
        inArray(captchaAttempts.provider, order),
        inArray(captchaAttempts.state, ["accepted", "score_too_low"]),
        gte(captchaAttempts.createdAt, new Date(Date.now() - SCORE_HISTORY_MS)),
      ),
    )
    .groupBy(captchaAttempts.provider, captchaAttempts.state);
  const count = (provider: string, state: string) =>
    rows.find((r) => r.provider === provider && r.state === state)?.n ?? 0;
  const rank = (provider: string) => {
    const won = count(provider, "accepted");
    const low = count(provider, "score_too_low");
    return won ? low / (won + low) : low ? 2 : 1;
  };
  return [...order].sort((a, b) => rank(a) - rank(b));
}

/** The decision an attempt carries from before it was paid for, when it is one to send. */
function recordedDecision(row: CaptchaAttemptRow): Extract<CaptchaDecision, { outcome: "submit_once" }> | null {
  const d = row.descriptor.decision;
  if (d?.outcome !== "submit_once" || typeof d.formFingerprint !== "string") return null;
  if (d.control !== null && !Number.isInteger(d.control)) return null;
  return { outcome: "submit_once", control: d.control ?? null, formFingerprint: d.formFingerprint };
}

function errorKind(error: unknown): string {
  return error instanceof CaptchaProviderError ? error.kind : "unknown";
}

export async function getCaptchaAttempt(db: Database, orgId: string, attemptId: string): Promise<CaptchaAttemptRow> {
  const [row] = await db
    .select()
    .from(captchaAttempts)
    .where(and(eq(captchaAttempts.orgId, orgId), eq(captchaAttempts.id, attemptId)));
  if (!row) throw new NotFoundError("Verification attempt not found");
  return row;
}

/** Creates the next durable provider attempt after a terminal failure. Solved/rejected artifacts never fall back. */
export async function createCaptchaFallback(
  deps: CaptchaRecoveryDeps,
  orgId: string,
  previousAttemptId: string,
): Promise<CaptchaAttemptRow> {
  return deps.db.transaction(async (tx) => {
    const [previous] = await tx
      .select()
      .from(captchaAttempts)
      .where(and(eq(captchaAttempts.orgId, orgId), eq(captchaAttempts.id, previousAttemptId)))
      .for("update");
    if (!previous) throw new NotFoundError("Verification attempt not found");
    if (previous.state !== "failed" && previous.state !== "expired") {
      throw new ConflictError(
        "Only a terminal provider failure may use its explicit fallback",
        "captcha_fallback_not_allowed",
      );
    }
    const ordinal = previous.attemptOrdinal + 1;
    const provider = captchaProvidersOf(previous, deps)[ordinal];
    if (!provider) throw new ConflictError("No verification fallback remains", "captcha_no_fallback");
    const solver = deps.solvers[provider];
    if (!solver) throw new ConflictError(captchaRefusalMessage("provider_unavailable"), "captcha_provider_unavailable");
    const [next] = await tx
      .insert(captchaAttempts)
      .values({
        orgId: previous.orgId,
        agentId: previous.agentId,
        runId: previous.runId,
        machineId: previous.machineId,
        origin: previous.origin,
        pageUrl: previous.pageUrl,
        kind: previous.kind,
        sitekey: previous.sitekey,
        action: previous.action,
        minScore: previous.minScore,
        challengeFingerprint: previous.challengeFingerprint,
        widgetId: previous.widgetId,
        widgetExpiresAt: previous.widgetExpiresAt,
        policyVersion: previous.policyVersion,
        providerConfigId: previous.providerConfigId,
        attemptOrdinal: ordinal,
        state: "policy_checked",
        maximumChargeNanoUsd: solver.capabilities().maxChargeNanoUsd,
        descriptor: previous.descriptor,
        deadlineAt: new Date((deps.now?.() ?? new Date()).getTime() + CAPTCHA_APPLICATION_DEADLINE_MS),
      })
      .onConflictDoNothing()
      .returning();
    if (next) return next;
    const [existing] = await tx
      .select()
      .from(captchaAttempts)
      .where(
        and(
          eq(captchaAttempts.orgId, orgId),
          eq(captchaAttempts.agentId, previous.agentId),
          eq(captchaAttempts.challengeFingerprint, previous.challengeFingerprint),
          eq(captchaAttempts.attemptOrdinal, ordinal),
        ),
      );
    if (!existing) throw new ConflictError("Verification fallback changed unexpectedly");
    return existing;
  });
}

/** Creates one logical provider attempt for the next ordinal. Repeating the same detection returns the existing row. */
export async function createCaptchaAttempt(
  deps: CaptchaRecoveryDeps,
  input: CaptchaRequest,
): Promise<CaptchaAttemptRow> {
  const refusal = await deps.db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`captcha:${input.orgId}:${input.agentId}`}))`);
    const [existing] = await tx
      .select()
      .from(captchaAttempts)
      .where(
        and(
          eq(captchaAttempts.orgId, input.orgId),
          eq(captchaAttempts.agentId, input.agentId),
          eq(captchaAttempts.challengeFingerprint, input.fingerprint),
          eq(captchaAttempts.attemptOrdinal, 0),
        ),
      )
      .limit(1);
    if (existing) return null;
    const policy = await captchaPolicyRefusal(tx, {
      orgId: input.orgId,
      agentId: input.agentId,
      runId: input.runId,
      origin: input.origin,
      pageUrl: input.pageUrl,
      fingerprint: input.fingerprint,
      disclosures: input.disclosures,
    });
    if (policy) return policy;
    const providers = await rankedProviders(tx, input, deps.providerOrder(input.kind));
    const [created] = await tx
      .insert(captchaAttempts)
      .values({
        orgId: input.orgId,
        agentId: input.agentId,
        runId: input.runId,
        machineId: input.machineId,
        origin: input.origin,
        pageUrl: input.pageUrl,
        kind: input.kind,
        sitekey: input.sitekey,
        action: input.action,
        minScore: input.minScore,
        challengeFingerprint: input.fingerprint,
        widgetId: input.widgetId,
        widgetExpiresAt: input.widgetExpiresAt,
        policyVersion: input.policyVersion,
        providerConfigId: input.providerConfigId,
        state: "policy_checked",
        deadlineAt: new Date((deps.now?.() ?? new Date()).getTime() + CAPTCHA_APPLICATION_DEADLINE_MS),
        maximumChargeNanoUsd: deps.solvers[providers[0] ?? ""]?.capabilities().maxChargeNanoUsd ?? 0,
        descriptor: {
          request: { disclosures: input.disclosures },
          ...(input.form ? { form: input.form } : {}),
          providers,
        },
      })
      .onConflictDoNothing()
      .returning();
    if (created) return null;
    return "conflict";
  });
  if (refusal === "conflict") throw new ConflictError("Verification attempt changed unexpectedly");
  if (refusal) throw new ConflictError(captchaRefusalMessage(refusal), `captcha_${refusal}`);
  const [row] = await deps.db
    .select()
    .from(captchaAttempts)
    .where(
      and(
        eq(captchaAttempts.orgId, input.orgId),
        eq(captchaAttempts.agentId, input.agentId),
        eq(captchaAttempts.challengeFingerprint, input.fingerprint),
        eq(captchaAttempts.attemptOrdinal, 0),
      ),
    );
  if (!row) throw new ConflictError("Verification attempt could not be created");
  return row;
}

async function reserve(
  deps: CaptchaRecoveryDeps,
  row: CaptchaAttemptRow,
  provider: string,
): Promise<CaptchaAttemptRow> {
  const solver = deps.solvers[provider];
  if (!solver) throw new ConflictError(captchaRefusalMessage("provider_unavailable"), "captcha_provider_unavailable");
  if (!solver.capabilities().kinds.includes(row.kind)) {
    const [failed] = await deps.db
      .update(captchaAttempts)
      .set({ state: "unsupported", errorClass: "unsupported", completedAt: new Date(), updatedAt: new Date() })
      .where(eq(captchaAttempts.id, row.id))
      .returning();
    if (!failed) throw new ConflictError("Verification attempt changed unexpectedly");
    return failed;
  }
  const maximum = solver.capabilities().maxChargeNanoUsd;
  const [policy] = await deps.db
    .select({ providerConfigId: captchaAttempts.providerConfigId })
    .from(captchaAttempts)
    .where(eq(captchaAttempts.id, row.id));
  if (!policy) throw new NotFoundError("Verification attempt not found");
  const [checked] = await deps.db
    .update(captchaAttempts)
    .set({ provider, reservedNanoUsd: maximum, updatedAt: new Date() })
    .where(and(eq(captchaAttempts.id, row.id), eq(captchaAttempts.state, "policy_checked")))
    .returning();
  if (!checked) return row;
  try {
    await reserveCaptchaBudget(deps.db, { orgId: row.orgId, amountNanoUsd: maximum });
  } catch (error) {
    await deps.db
      .update(captchaAttempts)
      .set({ state: "budget_exceeded", errorClass: "budget_exceeded", completedAt: new Date(), updatedAt: new Date() })
      .where(eq(captchaAttempts.id, row.id));
    throw error;
  }
  const [reserved] = await deps.db
    .update(captchaAttempts)
    .set({ state: "reserved", updatedAt: new Date() })
    .where(eq(captchaAttempts.id, row.id))
    .returning();
  if (!reserved) throw new ConflictError("Verification attempt changed unexpectedly");
  return reserved;
}

/** Ends the attempt and settles its budget once: the row is claimed first, so a stale copy never charges twice. */
async function settle(
  deps: Pick<CaptchaRecoveryDeps, "db">,
  row: CaptchaAttemptRow,
  patch: Partial<typeof captchaAttempts.$inferInsert>,
  actualNanoUsd = 0,
): Promise<CaptchaAttemptRow> {
  if (row.budgetSettledAt) return row;
  return deps.db.transaction(async (tx) => {
    const [settled] = await tx
      .update(captchaAttempts)
      .set({
        ...patch,
        actualNanoUsd,
        budgetSettledAt: new Date(),
        completedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(and(eq(captchaAttempts.id, row.id), isNull(captchaAttempts.budgetSettledAt)))
      .returning();
    if (!settled) throw new ConflictError("Verification charge was settled concurrently");
    await settleCaptchaBudget(tx, {
      orgId: settled.orgId,
      reservedNanoUsd: settled.reservedNanoUsd,
      actualNanoUsd,
      periodStart: budgetPeriodOf(settled.createdAt),
    });
    return settled;
  });
}

/**
 * What a cancellation leaves on an attempt it couldn't end at once (its provider can't cancel, or it was mid-submit):
 * its artifact is never sent.
 */
const CANCEL_REQUESTED = [
  "cancel_requested",
  "cancellation_unsupported",
  "workspace_disabled_cancellation",
  "cancel_during_submission",
];
const cancelRequested = (row: CaptchaAttemptRow) => !!row.errorClass && CANCEL_REQUESTED.includes(row.errorClass);

function unknownSubmission(_row: CaptchaAttemptRow, kind: string): Partial<typeof captchaAttempts.$inferInsert> {
  return {
    state: "submit_unknown",
    errorClass: kind,
    reconciliationRequired: true,
    completedAt: new Date(),
    updatedAt: new Date(),
  };
}

async function failSubmission(
  deps: CaptchaRecoveryDeps,
  row: CaptchaAttemptRow,
  error: unknown,
): Promise<CaptchaAttemptRow> {
  const kind = errorKind(error);
  if (error instanceof CaptchaProviderError && !["timeout", "unknown", "invalid_response"].includes(kind)) {
    return settle(deps, row, { state: "failed", errorClass: kind });
  }
  return failUnknown(deps, row, kind);
}

async function failUnknown(
  deps: CaptchaRecoveryDeps,
  row: CaptchaAttemptRow,
  kind: string,
): Promise<CaptchaAttemptRow> {
  const [updated] = await deps.db
    .update(captchaAttempts)
    .set({
      state: "submit_unknown",
      errorClass: kind,
      reconciliationRequired: true,
      completedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(and(eq(captchaAttempts.id, row.id), eq(captchaAttempts.state, "submitting")))
    .returning();
  if (!updated) throw new ConflictError("Verification attempt changed unexpectedly");
  return updated;
}

async function applyAndVerify(
  deps: CaptchaRecoveryDeps,
  solved: CaptchaAttemptRow,
  submission: Extract<CaptchaSubmission, { status: "solved" }>,
): Promise<CaptchaAttemptRow> {
  const row = solved;
  if ((deps.now?.() ?? new Date()) >= row.deadlineAt) {
    return settle(deps, row, { state: "expired", errorClass: "expired" }, row.actualNanoUsd);
  }
  const charged = submission.chargedNanoUsd ?? 0;
  // The decision was made before the provider was paid; a cancel or a switch turned off since still wins.
  const decision: CaptchaDecision =
    cancelRequested(row) || (await captchaSwitchedOff(deps.db, row.orgId, row.origin, row.pageUrl))
      ? { outcome: "manual_required", reason: "cancelled" }
      : (recordedDecision(row) ?? { outcome: "manual_required", reason: "undecided" });
  const at = (deps.now?.() ?? new Date()).toISOString();
  if (decision.outcome !== "submit_once") {
    // Nothing reached the target: a person finishes, and the provider hears the artifact went unused.
    return settle(
      deps,
      row,
      {
        state: "manual_required",
        errorClass: `decision_${decision.reason}`,
        descriptor: { ...row.descriptor, decision: { outcome: decision.outcome, reason: decision.reason, at } },
      },
      charged,
    );
  }
  const [applying] = await deps.db
    .update(captchaAttempts)
    .set({ state: "applying", actualNanoUsd: charged, updatedAt: new Date() })
    .where(
      and(
        eq(captchaAttempts.id, row.id),
        eq(captchaAttempts.state, "submitted"),
        or(isNull(captchaAttempts.errorClass), notInArray(captchaAttempts.errorClass, CANCEL_REQUESTED)),
      ),
    )
    .returning();
  if (!applying) {
    const now = await getCaptchaAttempt(deps.db, row.orgId, row.id);
    if (now.state !== "submitted" || !cancelRequested(now)) {
      throw new ConflictError("Verification attempt changed unexpectedly");
    }
    return settle(
      deps,
      now,
      {
        state: "manual_required",
        errorClass: "decision_cancelled",
        descriptor: { ...now.descriptor, decision: { outcome: "manual_required", reason: "cancelled", at } },
      },
      charged,
    );
  }
  // The runner checks the form is structurally the one decided on (its fingerprint, the chosen control enabled, the
  // same document and widget) before it writes the artifact: a changed form ends `stale`, never a second attempt.
  const applied = await deps.apply(applying, submission.artifact, {
    formFingerprint: decision.formFingerprint,
    control: decision.control,
  });
  if (applied.status !== "applied") {
    // The browser refused before the target saw the artifact: a person takes over, the target rejected nothing.
    return settle(
      deps,
      applying,
      {
        state: applied.status === "refused" ? "manual_required" : applied.status,
        errorClass: applied.error ?? applied.status,
      },
      charged,
    );
  }
  const [verifying] = await deps.db
    .update(captchaAttempts)
    .set({
      state: "verifying",
      appliedAt: new Date(),
      ...(applied.submission ? { descriptor: { ...applying.descriptor, submission: applied.submission } } : {}),
      updatedAt: new Date(),
    })
    .where(and(eq(captchaAttempts.id, applying.id), eq(captchaAttempts.state, "applying")))
    .returning();
  if (!verifying) throw new ConflictError("Verification attempt changed unexpectedly");
  const verification = await deps.verify(verifying, applied);
  const score = "score" in verification ? verification.score : undefined;
  // One submission, one verdict: a low score ends here, with no new provider task and no second send.
  const verdict =
    verifying.kind === "recaptcha_v3" && verification.status === "accepted"
      ? captchaScoreVerdict(verifying.minScore, score)
      : "met";
  const end: Partial<typeof captchaAttempts.$inferInsert> =
    verification.status !== "accepted"
      ? { state: verification.status, errorClass: verification.error ?? verification.status }
      : verdict === "met"
        ? { state: "accepted", errorClass: null }
        : verdict === "low"
          ? { state: "score_too_low", errorClass: "score_too_low" }
          : { state: "manual_required", errorClass: "score_unread" };
  return settle(
    deps,
    verifying,
    { ...end, ...(score ? { descriptor: { ...verifying.descriptor, score } } : {}) },
    charged,
  );
}

/**
 * The decision whether the form is sent, made before any provider is asked: anything but `submit_once` ends the
 * attempt with nothing reserved or paid and no provider contacted. A decision already recorded (a retried job, a
 * fallback ordinal) is reused, never asked again.
 */
async function decideBeforePaying(deps: CaptchaRecoveryDeps, row: CaptchaAttemptRow): Promise<CaptchaAttemptRow> {
  const decision =
    recordedDecision(row) ??
    (await deps.decide(row).catch((): CaptchaDecision => ({ outcome: "manual_required", reason: "unavailable" })));
  // The decision takes seconds: a cancel, a switch turned off or a deadline passed meanwhile still wins.
  const now = await getCaptchaAttempt(deps.db, row.orgId, row.id);
  if (now.state !== "policy_checked") return now;
  const at = (deps.now?.() ?? new Date()).toISOString();
  const stop: CaptchaDecision | null =
    decision.outcome !== "submit_once"
      ? decision
      : (await captchaSwitchedOff(deps.db, now.orgId, now.origin, now.pageUrl))
        ? { outcome: "manual_required", reason: "cancelled" }
        : null;
  if (stop?.outcome === "manual_required") {
    return stopUnpaid(deps, now, {
      state: "manual_required",
      errorClass: `decision_${stop.reason}`,
      descriptor: { ...now.descriptor, decision: { outcome: stop.outcome, reason: stop.reason, at } },
    });
  }
  if ((deps.now?.() ?? new Date()) >= now.deadlineAt) {
    return stopUnpaid(deps, now, { state: "stale", errorClass: "expired_during_decision" });
  }
  if (decision.outcome !== "submit_once" || recordedDecision(now)) return now;
  const [kept] = await deps.db
    .update(captchaAttempts)
    .set({
      descriptor: {
        ...now.descriptor,
        decision: { outcome: "submit_once", control: decision.control, formFingerprint: decision.formFingerprint, at },
      },
      updatedAt: new Date(),
    })
    .where(and(eq(captchaAttempts.id, now.id), eq(captchaAttempts.state, "policy_checked")))
    .returning();
  return kept ?? getCaptchaAttempt(deps.db, now.orgId, now.id);
}

/**
 * A stop before paying must never reach `reserve`: a reservation half made by a job that died stays `policy_checked`,
 * so it is flagged for reconciliation instead of going on to a provider.
 */
async function stopUnpaid(
  deps: Pick<CaptchaRecoveryDeps, "db">,
  row: CaptchaAttemptRow,
  end: Parameters<typeof endUnsubmittedCaptchaAttempt>[3],
): Promise<CaptchaAttemptRow> {
  const ended = await endUnsubmittedCaptchaAttempt(deps, row.orgId, row.id, end);
  if (ended.state !== "policy_checked") return ended;
  await deps.db
    .update(captchaAttempts)
    .set({ reconciliationRequired: true, updatedAt: new Date() })
    .where(eq(captchaAttempts.id, row.id));
  throw new ConflictError(
    "A verification attempt stopped mid-reservation needs budget reconciliation",
    "captcha_reconciliation_required",
  );
}

/**
 * Ends an attempt no provider was sent: a reservation is released, nothing is charged. An attempt a provider may hold
 * (submitting, submitted, submit_unknown) or one already ended is returned as it is.
 */
export async function endUnsubmittedCaptchaAttempt(
  deps: Pick<CaptchaRecoveryDeps, "db">,
  orgId: string,
  attemptId: string,
  end: {
    state: "stale" | "failed" | "manual_required";
    errorClass: string;
    descriptor?: CaptchaAttemptRow["descriptor"];
  },
): Promise<CaptchaAttemptRow> {
  const row = await getCaptchaAttempt(deps.db, orgId, attemptId);
  if (row.state === "reserved") return settle(deps, row, end);
  // A reservation half made (provider set, state not yet reserved) can't say whether its budget was taken.
  if ((row.state !== "detected" && row.state !== "policy_checked") || row.reservedNanoUsd > 0) return row;
  const [ended] = await deps.db
    .update(captchaAttempts)
    .set({ ...end, completedAt: new Date(), updatedAt: new Date() })
    .where(and(eq(captchaAttempts.id, row.id), eq(captchaAttempts.state, row.state)))
    .returning();
  return ended ?? getCaptchaAttempt(deps.db, orgId, attemptId);
}

/** Drives a persisted provider attempt to its next safe state. Recovery calls this with the same id, never resubmits. */
export async function advanceCaptchaAttempt(
  deps: CaptchaRecoveryDeps,
  orgId: string,
  attemptId: string,
): Promise<CaptchaAttemptRow> {
  let row = await getCaptchaAttempt(deps.db, orgId, attemptId);
  if (row.state === "policy_checked") {
    // Past its deadline the widget can't take a token: a late or retried job must not pay for one.
    if ((deps.now?.() ?? new Date()) >= row.deadlineAt) {
      return endUnsubmittedCaptchaAttempt(deps, orgId, attemptId, {
        state: "stale",
        errorClass: "expired_before_submission",
      });
    }
    const provider = captchaProvidersOf(row, deps)[row.attemptOrdinal];
    if (!provider) {
      const [manual] = await deps.db
        .update(captchaAttempts)
        .set({ state: "manual_required", errorClass: "unsupported", completedAt: new Date(), updatedAt: new Date() })
        .where(eq(captchaAttempts.id, row.id))
        .returning();
      if (!manual) throw new ConflictError("Verification attempt changed unexpectedly");
      return manual;
    }
    if (!deps.solvers[provider]) {
      throw new ConflictError(captchaRefusalMessage("provider_unavailable"), "captcha_provider_unavailable");
    }
    row = await decideBeforePaying(deps, row);
    if (row.state !== "policy_checked") return row;
    row = await reserve(deps, row, provider);
  }
  if (FINISHED.has(row.state) || row.state === "manual_required") return row;
  if (row.state === "detected") throw new ConflictError("Verification policy has not been checked");
  if (row.state === "submitting") return failUnknown(deps, row, "recovered_submission");
  if (row.state === "submit_unknown") {
    if (row.provider && row.providerAttemptId) {
      await deps.db
        .update(captchaAttempts)
        .set({ state: "submitted", completedAt: null, updatedAt: new Date() })
        .where(eq(captchaAttempts.id, row.id));
      return pollCaptchaAttempt(deps, orgId, attemptId);
    }
    return row;
  }
  const provider = row.provider;
  const solver = provider ? deps.solvers[provider] : undefined;
  if (!solver) {
    if (row.reservedNanoUsd > 0) {
      await deps.db
        .update(captchaAttempts)
        .set({ reconciliationRequired: true, updatedAt: new Date() })
        .where(eq(captchaAttempts.id, row.id));
      throw new ConflictError(
        "A charged verification attempt needs provider reconciliation",
        "captcha_reconciliation_required",
      );
    }
    throw new ConflictError(captchaRefusalMessage("provider_unavailable"), "captcha_provider_unavailable");
  }

  if (row.state === "reserved") {
    const [submitting] = await deps.db
      .update(captchaAttempts)
      .set({ state: "submitting", updatedAt: new Date() })
      .where(and(eq(captchaAttempts.id, row.id), eq(captchaAttempts.state, "reserved")))
      .returning();
    if (!submitting) return getCaptchaAttempt(deps.db, orgId, attemptId);
    row = submitting;
    let submission: CaptchaSubmission;
    try {
      submission = await solver.submit(descriptorOf(row));
    } catch (error) {
      return failSubmission(deps, row, error);
    }
    if (submission.status === "solved") {
      // `submitted` until the move to applying: a restart before it never finds the artifact half applied.
      const [solved] = await deps.db
        .update(captchaAttempts)
        .set({
          state: "submitted",
          providerAttemptId: submission.providerAttemptId,
          submittedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(captchaAttempts.id, row.id))
        .returning();
      if (!solved) throw new ConflictError("Verification attempt changed unexpectedly");
      return applyAndVerify(deps, solved, submission);
    } else if (submission.status === "pending") {
      const [submitted] = await deps.db
        .update(captchaAttempts)
        .set({
          state: "submitted",
          providerAttemptId: submission.providerAttemptId,
          submittedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(captchaAttempts.id, row.id))
        .returning();
      if (!submitted) throw new ConflictError("Verification attempt changed unexpectedly");
      row = submitted;
    } else if (submission.status === "unknown") {
      return failUnknown(deps, row, submission.error);
    } else {
      return settle(deps, row, {
        state: submission.status === "cancelled" ? "cancelled" : submission.status === "expired" ? "expired" : "failed",
        errorClass: submission.error,
      });
    }
  }

  if (row.state === "submitted") return row;

  if (row.state === "applying" || row.state === "verifying") {
    return settle(deps, row, { state: "stale", errorClass: "artifact_lost_on_recovery" }, row.actualNanoUsd);
  }
  throw new ConflictError(`Unsupported verification state: ${row.state}`);
}

/** One pass only; pending returns its row for a later outbox poll of the same provider id. */
export async function pollCaptchaAttempt(
  deps: CaptchaRecoveryDeps,
  orgId: string,
  attemptId: string,
  onPending?: (delayMs: number) => void,
) {
  const row = await getCaptchaAttempt(deps.db, orgId, attemptId);
  if (row.state !== "submitted") return advanceCaptchaAttempt(deps, orgId, attemptId);
  const solver = row.provider ? deps.solvers[row.provider] : undefined;
  if (!solver || !row.providerAttemptId) throw new ConflictError("Verification provider attempt cannot be recovered");
  if ((deps.now?.() ?? new Date()) >= row.deadlineAt) {
    await solver.cancel(row.providerAttemptId).catch(() => undefined);
    return settle(deps, row, { state: "expired", errorClass: "expired" });
  }
  let submission: CaptchaSubmission;
  try {
    submission = await solver.poll(row.providerAttemptId);
  } catch (error) {
    const [unknown] = await deps.db
      .update(captchaAttempts)
      .set(unknownSubmission(row, errorKind(error)))
      .where(eq(captchaAttempts.id, row.id))
      .returning();
    if (!unknown) throw new ConflictError("Verification attempt changed unexpectedly");
    return unknown;
  }
  if (submission.status === "pending") {
    onPending?.(nextCaptchaPollDelay(submission));
    return row;
  }
  if (submission.status === "unknown") {
    const [unknown] = await deps.db
      .update(captchaAttempts)
      .set(unknownSubmission(row, submission.error))
      .where(eq(captchaAttempts.id, row.id))
      .returning();
    if (!unknown) throw new ConflictError("Verification attempt changed unexpectedly");
    return unknown;
  }
  if (submission.status !== "solved") {
    return settle(deps, row, {
      state:
        submission.status === "cancelled"
          ? "cancelled"
          : submission.status === "expired"
            ? "expired"
            : submission.status === "unsupported"
              ? "unsupported"
              : "failed",
      errorClass: submission.error,
    });
  }
  return applyAndVerify(deps, row, submission);
}

export async function cancelCaptchaAttempt(
  deps: CaptchaRecoveryDeps,
  orgId: string,
  attemptId: string,
): Promise<CaptchaAttemptRow> {
  const row = await getCaptchaAttempt(deps.db, orgId, attemptId);
  if (FINISHED.has(row.state)) return row;
  if (row.state === "applying" || row.state === "verifying") {
    return settle(deps, row, { state: "stale", errorClass: "cancelled_before_fresh_verification" }, row.actualNanoUsd);
  }
  if (row.state === "submit_unknown")
    throw new ConflictError(
      "The provider outcome must be reconciled before cancellation",
      "captcha_reconciliation_required",
    );
  if (row.state === "submitting") {
    await deps.db
      .update(captchaAttempts)
      .set({ reconciliationRequired: true, errorClass: "cancel_during_submission", updatedAt: new Date() })
      .where(eq(captchaAttempts.id, row.id));
    throw new ConflictError(
      "Submission is already in flight. Reconcile it by provider id instead of submitting again",
      "captcha_submission_in_flight",
    );
  }
  if (row.provider && row.providerAttemptId) {
    const solver = deps.solvers[row.provider];
    if (!solver) throw new ConflictError("Verification provider is unavailable", "captcha_provider_unavailable");
    const cancelled = await solver.cancel(row.providerAttemptId);
    if (cancelled.status === "already_terminal") {
      // The provider finished first: whatever it solved is reported unused, never sent.
      await deps.db
        .update(captchaAttempts)
        .set({ state: "submitted", errorClass: "cancel_requested", completedAt: null, updatedAt: new Date() })
        .where(eq(captchaAttempts.id, row.id));
      return pollCaptchaAttempt(deps, orgId, attemptId);
    }
    if (cancelled.status === "unsupported") {
      await deps.db
        .update(captchaAttempts)
        .set({ errorClass: "cancellation_unsupported", updatedAt: new Date() })
        .where(eq(captchaAttempts.id, row.id));
      throw new ConflictError("This provider cannot cancel its in-flight work", "captcha_cancellation_unsupported");
    }
    if (cancelled.status === "not_found") {
      return settle(deps, row, { state: "cancelled", errorClass: "cancelled" });
    }
  }
  if (row.reservedNanoUsd > 0) return settle(deps, row, { state: "cancelled", errorClass: "cancelled" });
  const [cancelled] = await deps.db
    .update(captchaAttempts)
    .set({ state: "cancelled", errorClass: "cancelled", completedAt: new Date(), updatedAt: new Date() })
    .where(eq(captchaAttempts.id, row.id))
    .returning();
  if (!cancelled) throw new ConflictError("Verification attempt changed unexpectedly");
  return cancelled;
}
