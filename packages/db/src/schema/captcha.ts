import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  real,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { agents } from "./agents";
import { users } from "./auth";
import { machines } from "./machines";
import { agentRuns } from "./runtime";
import { organizations } from "./tenancy";

export const managedCaptchaPolicy = pgTable("managed_captcha_policy", {
  id: integer().primaryKey().default(1),
  defaultEnabled: boolean().notNull().default(true),
  blockedDomains: text().array().notNull().default(sql`'{}'::text[]`),
  optOutOrgIds: uuid().array().notNull().default(sql`'{}'::uuid[]`),
  changedAt: timestamp({ withTimezone: true }),
});

export type CaptchaChallengeKind = "hcaptcha_standard" | "recaptcha_v2" | "recaptcha_v3" | "turnstile";
export type CaptchaAttemptState =
  | "detected"
  | "policy_checked"
  | "reserved"
  | "submitting"
  | "submitted"
  | "applying"
  | "verifying"
  | "accepted"
  | "unsupported"
  | "manual_required"
  | "submit_unknown"
  | "failed"
  | "expired"
  | "cancelled"
  | "rejected"
  | "budget_exceeded"
  | "stale"
  | "score_too_low";

/** One workspace's provider authorization. A missing row reads as enabled for every HTTPS site with the standard allowance. */
export const captchaPolicies = pgTable("captcha_policies", {
  orgId: uuid()
    .primaryKey()
    .references(() => organizations.id, { onDelete: "cascade" }),
  enabled: boolean().notNull().default(true),
  fallback: boolean().notNull().default(true),
  /** Empty = every HTTPS site. Otherwise workspace-specific domain exceptions; Cloud's blocklist is separate. */
  domains: text().array().notNull().default(sql`'{}'::text[]`),
  disclosures: text().array().notNull().default(sql`'{page_url,sitekey,user_agent}'::text[]`),
  /** A provider configuration's public identifier, never its credential. */
  providerConfigId: text(),
  monthlyCapNanoUsd: bigint({ mode: "number" }).notNull().default(2_000_000_000),
  dailyCapNanoUsd: bigint({ mode: "number" }).notNull().default(2_000_000_000),
  maxAttemptsPerChallenge: integer().notNull().default(1),
  maxAttemptsPerRun: integer().notNull().default(1),
  concurrency: integer().notNull().default(1),
  minimumScore: real().notNull().default(0.9),
  version: integer().notNull().default(1),
  updatedByUserId: text().references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
});

/**
 * One external provider submission. Ordinal zero is the first provider; an explicit fallback creates the next ordinal
 * with the same fingerprint. Tokens, user agents and raw provider responses are never persisted here.
 */
export const captchaAttempts = pgTable(
  "captcha_attempts",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    agentId: uuid().notNull(),
    runId: uuid().references(() => agentRuns.id, { onDelete: "set null" }),
    machineId: uuid(),
    origin: text().notNull(),
    pageUrl: text().notNull(),
    kind: text().$type<CaptchaChallengeKind>().notNull(),
    sitekey: text().notNull(),
    action: text(),
    minScore: real(),
    challengeFingerprint: text().notNull(),
    widgetId: text(),
    widgetExpiresAt: timestamp({ withTimezone: true }),
    policyVersion: integer().notNull(),
    providerConfigId: text(),
    provider: text(),
    providerAttemptId: text(),
    attemptOrdinal: integer().notNull().default(0),
    state: text().$type<CaptchaAttemptState>().notNull().default("detected"),
    errorClass: text(),
    reservedNanoUsd: bigint({ mode: "number" }).notNull().default(0),
    actualNanoUsd: bigint({ mode: "number" }).notNull().default(0),
    budgetSettledAt: timestamp({ withTimezone: true }),
    reconciliationRequired: boolean().notNull().default(false),
    reconciliationReviewedAt: timestamp({ withTimezone: true }),
    maximumChargeNanoUsd: bigint({ mode: "number" }).notNull().default(0),
    /**
     * `form`: the runner's summary of the widget's form (no field values); `decision`: whether it is sent and through
     * which control (and the form's fingerprint it was made on), made before any provider is paid, with a bounded
     * reason, never the instruction, Jev's raw answer, a token or a user agent; `providers`: the order its ordinals go
     * through, fixed at its first attempt; `submission`: what the target did after the one send (the runner's
     * observation); `score`: a reCAPTCHA v3 assessment the fresh read gave (null: not read).
     */
    descriptor: jsonb()
      .$type<{
        request?: { disclosures?: unknown };
        form?: unknown;
        decision?: {
          outcome: "submit_once" | "manual_required";
          reason?: string;
          control?: number | null;
          formFingerprint?: string;
          at: string;
        };
        providers?: string[];
        submission?: "navigated" | "changed" | "unchanged";
        score?: { value: number | null; minimum: number; actionMatched: boolean | null };
      }>()
      .notNull()
      .default({}),
    deadlineAt: timestamp({ withTimezone: true }).notNull(),
    submittedAt: timestamp({ withTimezone: true }),
    appliedAt: timestamp({ withTimezone: true }),
    completedAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ columns: [t.orgId, t.agentId], foreignColumns: [agents.orgId, agents.id] }).onDelete("cascade"),
    foreignKey({ columns: [t.orgId, t.machineId], foreignColumns: [machines.orgId, machines.id] }),
    uniqueIndex("captcha_attempts_challenge_ordinal").on(t.orgId, t.agentId, t.challengeFingerprint, t.attemptOrdinal),
    index("captcha_attempts_org_created").on(t.orgId, t.createdAt),
    index("captcha_attempts_run").on(t.runId),
    index("captcha_attempts_provider_reconcile")
      .on(t.provider, t.providerAttemptId)
      .where(sql`${t.providerAttemptId} is not null`),
    index("captcha_attempts_active").on(t.orgId, t.state, t.deadlineAt).where(sql`${t.completedAt} is null`),
    index("captcha_attempts_reconciliation")
      .on(t.orgId, t.createdAt)
      .where(sql`${t.reconciliationRequired} and ${t.reconciliationReviewedAt} is null`),
  ],
);

/** Atomic per-workspace solver spend and open holds for one UTC month. */
export const captchaBudgetMonths = pgTable(
  "captcha_budget_months",
  {
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    periodStart: date({ mode: "string" }).notNull(),
    spentNanoUsd: bigint({ mode: "number" }).notNull().default(0),
    reservedNanoUsd: bigint({ mode: "number" }).notNull().default(0),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.periodStart] }), index("captcha_budget_months_period").on(t.periodStart)],
);

/**
 * How often `browser_solve` ended before any attempt existed, per agent, UTC day, normalized reason and challenge kind
 * (`''`: none named): no active challenge, an unsupported or ambiguous one, no form to send, a policy refusal. Counts
 * only: never a URL, a page's words or a token.
 */
export const captchaOutcomeDays = pgTable(
  "captcha_outcome_days",
  {
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    agentId: uuid().notNull(),
    day: date({ mode: "string" }).notNull(),
    reason: text().notNull(),
    kind: text().notNull().default(""),
    count: integer().notNull().default(0),
  },
  (t) => [
    primaryKey({ columns: [t.orgId, t.agentId, t.day, t.reason, t.kind] }),
    foreignKey({ columns: [t.orgId, t.agentId], foreignColumns: [agents.orgId, agents.id] }).onDelete("cascade"),
    index("captcha_outcome_days_day").on(t.day),
  ],
);
