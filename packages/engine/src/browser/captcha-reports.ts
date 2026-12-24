import { CaptchaProviderError, type ErrorReporter, type ReportedError, urlOrigin } from "@agenteschat/adapters";
import { type Database, schema, sql } from "@agenteschat/db";
import type { CaptchaAttemptRow } from "./captcha";

/** The step of automatic verification a report is about. */
export type CaptchaOperation =
  | "detect"
  | "apply"
  | "verify"
  | "submit"
  | "poll"
  | "decide"
  | "attempt"
  | "job"
  | "resume"
  | "feedback";

/**
 * What a CAPTCHA report may carry: ids, codes and an origin. Never a URL's path or query, a token, a user agent, a
 * form's values, a page's words or a provider's or Jev's answer.
 */
export interface CaptchaFacts {
  operation: CaptchaOperation;
  /** A code (`captchaReason`), never an error's message. */
  reason: string;
  orgId?: string;
  agentId?: string;
  runId?: string | null;
  machineId?: string | null;
  attemptId?: string;
  kind?: string | null;
  provider?: string | null;
  protocol?: number;
  origin?: string | null;
}

export interface CaptchaReports {
  /** An unexpected technical failure: an error report, once per operation, reason and workspace a window. */
  failure(facts: CaptchaFacts): void;
  /** An expected outcome worth watching (a challenge kind detection can't serve): a warning, at most once an hour. */
  warning(facts: CaptchaFacts): void;
}

/** One report per operation, reason and workspace this often: polling or an agent retrying can't flood. */
export const CAPTCHA_REPORT_EVERY_MS = 10 * 60_000;
export const CAPTCHA_WARNING_EVERY_MS = 60 * 60_000;

/**
 * A reason as a short code: an error's own code (a provider's kind, a computer's request code, a domain error's code)
 * or its class, never its message, which may carry a URL, a token or a page's words.
 */
export function captchaReason(value: unknown): string {
  let code: unknown = value;
  if (value instanceof CaptchaProviderError) code = `provider_${value.kind}`;
  else if (value instanceof Error) {
    const own = (value as { code?: unknown }).code;
    code = typeof own === "string" ? (value.name === "MachineRequestError" ? `machine_${own}` : own) : value.name;
  }
  const text =
    typeof code === "string"
      ? code
          .toLowerCase()
          .replace(/[^a-z0-9_.]+/g, "_")
          .slice(0, 64)
      : "";
  return text.replace(/^_+|_+$/g, "") || "unknown";
}

export const captchaFactsOf = (row: CaptchaAttemptRow) => ({
  orgId: row.orgId,
  agentId: row.agentId,
  runId: row.runId,
  machineId: row.machineId,
  attemptId: row.id,
  kind: row.kind,
  provider: row.provider,
  origin: row.origin,
});

export function createCaptchaReports(
  errors: ErrorReporter | undefined,
  release: string,
  now: () => number = Date.now,
): CaptchaReports {
  const last = new Map<string, number>();
  const send = (facts: CaptchaFacts, level: "error" | "warning", everyMs: number) => {
    if (!errors) return;
    try {
      const reason = captchaReason(facts.reason);
      const key = `${level}:${facts.operation}:${reason}:${facts.orgId ?? ""}`;
      const at = now();
      if (at - (last.get(key) ?? Number.NEGATIVE_INFINITY) < everyMs) return;
      // ponytail: per-process memory, so each replica reports once a window; a shared table if replicas multiply.
      if (last.size > 10_000) last.clear();
      last.set(key, at);
      const error: ReportedError = Object.assign(new Error(`CAPTCHA ${facts.operation} failed: ${reason}`), {
        name: level === "warning" ? "CaptchaOutcome" : "CaptchaFailure",
        level,
        fingerprint: ["captcha", facts.operation, reason, release],
      });
      errors.capture(error, {
        org_id: facts.orgId,
        agent_id: facts.agentId,
        run_id: facts.runId,
        machine_id: facts.machineId,
        captcha_attempt_id: facts.attemptId,
        captcha_operation: facts.operation,
        captcha_reason: reason,
        captcha_kind: facts.kind,
        captcha_provider: facts.provider,
        runner_protocol: facts.protocol,
        captcha_origin: facts.origin ? urlOrigin(facts.origin) : undefined,
      });
    } catch {
      // A report that can't be made never changes the attempt or its result.
    }
  };
  return {
    failure: (facts) => send(facts, "error", CAPTCHA_REPORT_EVERY_MS),
    warning: (facts) => send(facts, "warning", CAPTCHA_WARNING_EVERY_MS),
  };
}

export const noCaptchaReports: CaptchaReports = { failure: () => undefined, warning: () => undefined };

/**
 * Ends an attempt can reach in ordinary use: the site's answer, a person's or the policy's decision, a page that moved
 * on, a deadline. Any other end of a finished attempt is a technical failure (`captchaEndFailure`).
 */
const EXPECTED_ENDS = new Set([
  "challenge_remains",
  "score_too_low",
  "score_unread",
  "verification_unclear",
  "cancelled",
  "cancelled_before_fresh_verification",
  "budget_exceeded",
  "expired",
  "expired_before_submission",
  "expired_during_decision",
  "operator_blocked",
  "unsupported",
  "fresh_read_origin",
  // The runner's stale reasons: the page, its widget or its form changed before the artifact was written.
  "document",
  "origin",
  "sitekey",
  "widget",
  "form",
  "decision_held",
  "decision_ambiguous",
  "decision_no_instruction",
  "decision_no_enabled_control",
  "decision_no_form",
  "decision_too_long",
  "decision_unsure",
  "decision_cancelled",
]);

/** The operation and reason of a finished attempt's technical failure, or null for an expected end. */
export function captchaEndFailure(row: CaptchaAttemptRow): { operation: CaptchaOperation; reason: string } | null {
  if (!row.completedAt || (row.state === "accepted" && !row.reconciliationRequired)) return null;
  const reason = row.errorClass ?? row.state;
  if (row.state === "submit_unknown" || row.reconciliationRequired) {
    return { operation: row.providerAttemptId ? "poll" : "submit", reason: `${row.state}_${reason}` };
  }
  if (EXPECTED_ENDS.has(reason)) return null;
  if (reason.startsWith("decision_")) return { operation: "decide", reason };
  if (reason === "advance_failed") return { operation: "job", reason };
  if (row.state === "failed") return { operation: row.providerAttemptId ? "poll" : "submit", reason };
  return { operation: row.appliedAt ? "verify" : "apply", reason };
}

/**
 * Counts one `browser_solve` that ended before an attempt existed (`captcha_outcome_days`). A count that can't be
 * written never fails the tool.
 */
export async function recordCaptchaOutcome(
  db: Database,
  outcome: { orgId: string; agentId: string; reason: string; kind?: string | null },
  now = new Date(),
): Promise<void> {
  await db
    .insert(schema.captchaOutcomeDays)
    .values({
      orgId: outcome.orgId,
      agentId: outcome.agentId,
      day: now.toISOString().slice(0, 10),
      reason: captchaReason(outcome.reason),
      kind: outcome.kind ?? "",
      count: 1,
    })
    .onConflictDoUpdate({
      target: [
        schema.captchaOutcomeDays.orgId,
        schema.captchaOutcomeDays.agentId,
        schema.captchaOutcomeDays.day,
        schema.captchaOutcomeDays.reason,
        schema.captchaOutcomeDays.kind,
      ],
      set: { count: sql`${schema.captchaOutcomeDays.count} + 1` },
    })
    .catch(() => undefined);
}
