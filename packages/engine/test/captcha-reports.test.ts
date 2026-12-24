import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  CaptchaProviderError,
  type CaptchaSolver,
  createFakeErrorReporter,
  type ErrorReporter,
} from "@agenteschat/adapters";
import { type Database, eq, schema } from "@agenteschat/db";
import { createTestDatabase } from "@agenteschat/db/testing";
import type { CaptchaAttemptRow } from "../src/browser/captcha";
import { captchaUsageAnalytics } from "../src/browser/captcha-analytics";
import { type CaptchaJobDeps, runCaptchaJob, runCaptchaJobOrGiveUp } from "../src/browser/captcha-jobs";
import { setManagedCaptchaBlocklist } from "../src/browser/captcha-policy";
import {
  CAPTCHA_REPORT_EVERY_MS,
  captchaEndFailure,
  captchaReason,
  createCaptchaReports,
  recordCaptchaOutcome,
} from "../src/browser/captcha-reports";
import { createFakeJudge } from "../src/judge";
import { MachineRequestError } from "../src/machine-hub";

const RELEASE = "2026.12.20.9";
/** Every secret category a report must never carry, as the fixtures below put them where a careless report would read them. */
const SECRETS = {
  token: "P1_fixture-solution-token-not-real",
  userAgent: "Mozilla/5.0 (FixtureProviderAgent; not-real)",
  apiKey: "fixture-provider-key-not-real",
  formValue: "jane.fixture@example.com",
  query: "session=fixture-query-secret",
  fragment: "fixture-fragment-secret",
  pageText: "Fixture page sentence nobody may read",
  providerBody: '{"errorDescription":"fixture raw provider body"}',
};
const leaked = (reports: unknown) => {
  const text = JSON.stringify(reports, (_k, v) =>
    v instanceof Error ? { ...v, message: v.message, stack: v.stack } : v,
  );
  return Object.entries(SECRETS)
    .filter(([, secret]) => text.includes(secret))
    .map(([name]) => name);
};

let db: Database;
let close: () => Promise<void>;
let orgId: string;
let agentId: string;
let machineId: string;

beforeEach(async () => {
  ({ db, close } = await createTestDatabase());
  setManagedCaptchaBlocklist([]);
  const [org] = await db.insert(schema.organizations).values({ name: "Example" }).returning();
  if (!org) throw new Error("no workspace");
  orgId = org.id;
  const [agent] = await db
    .insert(schema.agents)
    .values({ orgId, name: "Browser", handle: "browser", model: "test-model" })
    .returning();
  if (!agent) throw new Error("no agent");
  agentId = agent.id;
  const [machine] = await db.insert(schema.machines).values({ orgId, name: "Test computer" }).returning();
  if (!machine) throw new Error("no machine");
  machineId = machine.id;
  await db.insert(schema.captchaBudgetMonths).values({
    orgId,
    periodStart: `${new Date().toISOString().slice(0, 7)}-01`,
    reservedNanoUsd: 10_000_000,
  });
});
afterEach(async () => close());

const FORM = {
  fingerprint: "a".repeat(64),
  method: "post",
  action: "https://example.com/subscribe",
  fields: [{ type: "email", label: "Email" }],
  submits: [{ label: "Subscribe", enabled: true }],
  cardFields: false,
};
const DECIDED = {
  outcome: "submit_once" as const,
  control: 0,
  formFingerprint: FORM.fingerprint,
  at: "2026-01-01T00:00:00Z",
};

/** A paid attempt waiting on its provider, with the decision to send already recorded. */
async function submittedAttempt(): Promise<CaptchaAttemptRow> {
  const [row] = await db
    .insert(schema.captchaAttempts)
    .values({
      orgId,
      agentId,
      machineId,
      origin: "https://example.com",
      pageUrl: `https://example.com/sign-up?${SECRETS.query}#${SECRETS.fragment}`,
      kind: "hcaptcha_standard",
      sitekey: "public-sitekey",
      challengeFingerprint: crypto.randomUUID(),
      widgetId: "widget",
      widgetExpiresAt: new Date(Date.now() + 90_000),
      policyVersion: 1,
      provider: "ninetile",
      providerAttemptId: "provider-job",
      state: "submitted",
      reservedNanoUsd: 1_000_000,
      maximumChargeNanoUsd: 1_000_000,
      deadlineAt: new Date(Date.now() + 90_000),
      descriptor: { request: { disclosures: ["page_url", "sitekey", "user_agent"] }, form: FORM, decision: DECIDED },
    })
    .returning();
  if (!row) throw new Error("no attempt");
  return row;
}

const solving: CaptchaSolver = {
  id: "ninetile",
  capabilities: () => ({ kinds: ["hcaptcha_standard"], disclosures: [], maxChargeNanoUsd: 1_000_000 }),
  submit: async () => {
    throw new Error("must not submit");
  },
  poll: async () => ({
    status: "solved",
    providerAttemptId: "provider-job",
    artifact: { token: SECRETS.token, userAgent: SECRETS.userAgent },
    chargedNanoUsd: 700_000,
  }),
  cancel: async () => ({ status: "cancelled" }),
};

function jobDeps(
  errors: ErrorReporter,
  o: { solver?: CaptchaSolver; hub?: (op: string) => unknown; feedback?: () => Promise<void> } = {},
): CaptchaJobDeps {
  return {
    db,
    solvers: { ninetile: o.solver ?? solving },
    providerOrder: () => ["ninetile"],
    judge: createFakeJudge((kind) => (kind === "captcha_submit" ? "submit_0" : undefined)),
    hub: {
      call: async (_id: string, request: { op: string }) => {
        const reply = o.hub?.(request.op);
        if (reply !== undefined) return reply;
        if (request.op === "browser.captcha.apply") return { status: "applied", submission: "navigated" };
        if (request.op === "browser.captcha.detect") return { status: "none" };
        return { success: true, data: {} };
      },
    } as never,
    freshRead: async () => ({ url: "https://example.com/done" }),
    report: o.feedback ?? (async () => undefined),
    reports: createCaptchaReports(errors, RELEASE),
  };
}

const reportsOf = (errors: ReturnType<typeof createFakeErrorReporter>) =>
  errors.reports.map((r) => ({
    fingerprint: (r.error as { fingerprint?: string[] }).fingerprint,
    level: (r.error as { level?: string }).level,
    tags: r.tags,
  }));

describe("reasons and fingerprints", () => {
  test("a reason is an error's code or class, never its message", () => {
    expect(captchaReason(new CaptchaProviderError("timeout", `slow ${SECRETS.providerBody}`))).toBe("provider_timeout");
    expect(captchaReason(new MachineRequestError("timeout", `no answer for ${SECRETS.query}`))).toBe("machine_timeout");
    expect(captchaReason(new TypeError(`Cannot read ${SECRETS.token}`))).toBe("typeerror");
    expect(captchaReason("Decision Unavailable!")).toBe("decision_unavailable");
    expect(captchaReason(undefined)).toBe("unknown");
  });

  test("the fingerprint is the operation, the reason and the release; one report per workspace a window", () => {
    const errors = createFakeErrorReporter();
    let now = 0;
    const reports = createCaptchaReports(errors, RELEASE, () => now);
    const facts = { operation: "poll" as const, reason: "provider_timeout", orgId, attemptId: "a1" };
    reports.failure(facts);
    reports.failure({ ...facts, attemptId: "a2" });
    expect(errors.reports).toHaveLength(1);
    expect(reportsOf(errors)[0]).toMatchObject({
      fingerprint: ["captcha", "poll", "provider_timeout", RELEASE],
      level: "error",
      tags: { org_id: orgId, captcha_operation: "poll", captcha_reason: "provider_timeout", captcha_attempt_id: "a1" },
    });
    // Another workspace, another reason or a warning is its own report; the same one comes back after the window.
    reports.failure({ ...facts, orgId: "another" });
    reports.failure({ ...facts, reason: "provider_rate_limited" });
    reports.warning({ ...facts, operation: "detect", reason: "unsupported_turnstile" });
    expect(errors.reports).toHaveLength(4);
    now += CAPTCHA_REPORT_EVERY_MS;
    reports.failure(facts);
    expect(errors.reports).toHaveLength(5);
    expect(reportsOf(errors)[4]?.fingerprint).toEqual(reportsOf(errors)[0]?.fingerprint as string[]);
  });

  test("an origin is kept without its path, query or fragment; a reporter that throws changes nothing", () => {
    const errors = createFakeErrorReporter();
    createCaptchaReports(errors, RELEASE).failure({
      operation: "detect",
      reason: "machine_timeout",
      origin: `https://example.com/sign-up?${SECRETS.query}#${SECRETS.fragment}`,
    });
    expect(errors.reports[0]?.tags.captcha_origin).toBe("https://example.com");
    expect(leaked(errors.reports)).toEqual([]);
    const throwing: ErrorReporter = {
      capture: () => {
        throw new Error("reports are down");
      },
      flush: async () => true,
    };
    expect(() => createCaptchaReports(throwing, RELEASE).failure({ operation: "job", reason: "x" })).not.toThrow();
    expect(() => createCaptchaReports(undefined, RELEASE).failure({ operation: "job", reason: "x" })).not.toThrow();
  });
});

describe("expected ends stay domain outcomes; technical ones are failures", () => {
  const end = (state: CaptchaAttemptRow["state"], errorClass: string | null, more: Partial<CaptchaAttemptRow> = {}) =>
    captchaEndFailure({
      state,
      errorClass,
      completedAt: new Date(),
      reconciliationRequired: false,
      appliedAt: null,
      providerAttemptId: null,
      ...more,
    } as CaptchaAttemptRow);
  test.each([
    ["accepted", null],
    ["rejected", "challenge_remains"],
    ["score_too_low", "score_too_low"],
    ["manual_required", "score_unread"],
    ["manual_required", "decision_held"],
    ["manual_required", "decision_unsure"],
    ["manual_required", "operator_blocked"],
    ["stale", "document"],
    ["stale", "expired_before_submission"],
    ["manual_required", "form"],
    ["cancelled", "cancelled"],
    ["budget_exceeded", "budget_exceeded"],
  ] as const)("%s (%s) is not reported", (state, errorClass) => {
    expect(end(state, errorClass)).toBeNull();
  });
  test.each([
    ["failed", "provider_error", { providerAttemptId: "p" }, { operation: "poll", reason: "provider_error" }],
    ["failed", "authentication", {}, { operation: "submit", reason: "authentication" }],
    ["submit_unknown", "timeout", { providerAttemptId: "p" }, { operation: "poll", reason: "submit_unknown_timeout" }],
    ["manual_required", "decision_unavailable", {}, { operation: "decide", reason: "decision_unavailable" }],
    ["manual_required", "decision_timeout", {}, { operation: "decide", reason: "decision_timeout" }],
    ["manual_required", "user_agent", {}, { operation: "apply", reason: "user_agent" }],
    ["stale", "artifact_lost_on_recovery", {}, { operation: "apply", reason: "artifact_lost_on_recovery" }],
    ["manual_required", "detect_timeout", { appliedAt: new Date() }, { operation: "verify", reason: "detect_timeout" }],
    ["failed", "advance_failed", {}, { operation: "job", reason: "advance_failed" }],
  ] as const)("%s (%s) is a failure", (state, errorClass, more, failure) => {
    expect(end(state, errorClass, more as Partial<CaptchaAttemptRow>)).toEqual(failure);
  });
  test("an attempt still under way is never judged", () => {
    expect(end("submitted", null, { completedAt: null })).toBeNull();
  });
});

describe("the jobs report technical failures without changing the attempt", () => {
  test("an accepted attempt reports nothing", async () => {
    const errors = createFakeErrorReporter();
    const row = await submittedAttempt();
    await runCaptchaJob(jobDeps(errors), row.id, orgId);
    const [after] = await db.select().from(schema.captchaAttempts).where(eq(schema.captchaAttempts.id, row.id));
    expect(after?.state).toBe("accepted");
    expect(errors.reports).toEqual([]);
  });

  test("a provider poll that throws is one report however often it is polled, and carries no secret", async () => {
    const errors = createFakeErrorReporter();
    const solver: CaptchaSolver = {
      ...solving,
      poll: async () => {
        throw new CaptchaProviderError(
          "provider_error",
          `${SECRETS.providerBody} key=${SECRETS.apiKey} ua=${SECRETS.userAgent} ${SECRETS.pageText} ${SECRETS.formValue}`,
        );
      },
    };
    const deps = jobDeps(errors, { solver });
    for (let i = 0; i < 3; i++) {
      const row = await submittedAttempt();
      await runCaptchaJob(deps, row.id, orgId);
      const [after] = await db.select().from(schema.captchaAttempts).where(eq(schema.captchaAttempts.id, row.id));
      expect(after?.state).toBe("submit_unknown");
    }
    expect(reportsOf(errors)).toEqual([
      {
        fingerprint: ["captcha", "poll", "submit_unknown_provider_error", RELEASE],
        level: "error",
        tags: expect.objectContaining({
          org_id: orgId,
          agent_id: agentId,
          machine_id: machineId,
          captcha_kind: "hcaptcha_standard",
          captcha_provider: "ninetile",
          captcha_origin: "https://example.com",
        }),
      },
    ]);
    expect(leaked(errors.reports)).toEqual([]);
  });

  test("a computer that fails mid-apply is reported as apply, and the job still fails to be tried again", async () => {
    const errors = createFakeErrorReporter();
    const row = await submittedAttempt();
    const deps = jobDeps(errors, {
      hub: (op) => {
        if (op === "browser.captcha.apply") throw new MachineRequestError("timeout", `stuck on ${SECRETS.query}`);
        return undefined;
      },
    });
    await expect(runCaptchaJob(deps, row.id, orgId)).rejects.toBeInstanceOf(MachineRequestError);
    expect(reportsOf(errors).map((r) => r.fingerprint)).toEqual([["captcha", "apply", "machine_timeout", RELEASE]]);
    expect(leaked(errors.reports)).toEqual([]);
  });

  test("a provider's feedback that fails is reported, and the run is still resumed", async () => {
    const errors = createFakeErrorReporter();
    const row = await submittedAttempt();
    await runCaptchaJob(
      jobDeps(errors, {
        feedback: async () => {
          throw new CaptchaProviderError("rate_limited", SECRETS.providerBody);
        },
      }),
      row.id,
      orgId,
    );
    expect(reportsOf(errors).map((r) => r.fingerprint)).toEqual([
      ["captcha", "feedback", "provider_rate_limited", RELEASE],
    ]);
  });

  test("a job that gives up is reported once as job and marked reported; a reporter that throws neither breaks nor retries it", async () => {
    const row = await submittedAttempt();
    await db
      .update(schema.captchaAttempts)
      .set({ state: "policy_checked", provider: null, providerAttemptId: null, reservedNanoUsd: 0 })
      .where(eq(schema.captchaAttempts.id, row.id));
    const errors = createFakeErrorReporter();
    const broken = { ...jobDeps(errors), solvers: {} };
    const thrown = await runCaptchaJobOrGiveUp(broken, row.id, orgId, { finalAttempt: true }).catch((e: unknown) => e);
    expect((thrown as { code?: string }).code).toBe("captcha_provider_unavailable");
    expect((thrown as { reported?: boolean }).reported).toBe(true);
    expect(reportsOf(errors).map((r) => r.fingerprint)).toEqual([
      ["captcha", "job", "captcha_provider_unavailable", RELEASE],
    ]);
    const [ended] = await db.select().from(schema.captchaAttempts).where(eq(schema.captchaAttempts.id, row.id));
    expect(ended?.state).toBe("failed");
    expect(ended?.errorClass).toBe("advance_failed");

    // The same give-up with reports down: the attempt ends the same way and the job's own error is what it throws.
    const second = await submittedAttempt();
    await db
      .update(schema.captchaAttempts)
      .set({
        state: "policy_checked",
        provider: null,
        providerAttemptId: null,
        reservedNanoUsd: 0,
      })
      .where(eq(schema.captchaAttempts.id, second.id));
    const down: ErrorReporter = {
      capture: () => {
        throw new Error("reports are down");
      },
      flush: async () => true,
    };
    const again = await runCaptchaJobOrGiveUp({ ...jobDeps(down), solvers: {} }, second.id, orgId, {
      finalAttempt: true,
    }).catch((e: unknown) => e);
    expect((again as { code?: string }).code).toBe("captcha_provider_unavailable");
    const [secondEnd] = await db.select().from(schema.captchaAttempts).where(eq(schema.captchaAttempts.id, second.id));
    expect(secondEnd?.errorClass).toBe("advance_failed");
  });

  test("with reports down, a fresh read that failed after the send still ends the attempt for a person", async () => {
    const down: ErrorReporter = {
      capture: () => {
        throw new Error("reports are down");
      },
      flush: async () => true,
    };
    const row = await submittedAttempt();
    await runCaptchaJob(
      jobDeps(down, {
        hub: (op) =>
          op === "browser.captcha.detect" ? { status: "unsupported", kind: "unknown", error: "timeout" } : undefined,
      }),
      row.id,
      orgId,
    );
    const [after] = await db.select().from(schema.captchaAttempts).where(eq(schema.captchaAttempts.id, row.id));
    // The fresh read after the send couldn't read the page: a person checks, whatever the reports did.
    expect(after?.state).toBe("manual_required");
    expect(after?.errorClass).toBe("detect_timeout");
  });
});

test("outcomes before an attempt are counted by reason and kind, and the operator's analytics read them", async () => {
  const day = new Date();
  await recordCaptchaOutcome(db, { orgId, agentId, reason: "unsupported", kind: "turnstile" }, day);
  await recordCaptchaOutcome(db, { orgId, agentId, reason: "unsupported", kind: "turnstile" }, day);
  await recordCaptchaOutcome(db, { orgId, agentId, reason: "no_challenge" }, day);
  // A count that can't be written never throws.
  await recordCaptchaOutcome(db, { orgId: crypto.randomUUID(), agentId, reason: "no_challenge" }, day);
  const today = day.toISOString().slice(0, 10);
  const analytics = await captchaUsageAnalytics(db, { from: today, to: today, orgId });
  expect(analytics.outcomes.beforeAttempt).toEqual([
    { reason: "unsupported", kind: "turnstile", count: 2 },
    { reason: "no_challenge", kind: null, count: 1 },
  ]);
  const row = await submittedAttempt();
  await runCaptchaJob(jobDeps(createFakeErrorReporter()), row.id, orgId);
  const after = await captchaUsageAnalytics(db, { from: today, to: today, orgId });
  expect(after.outcomes.attempts).toEqual([{ state: "accepted", reason: null, count: 1 }]);
  expect(
    (await captchaUsageAnalytics(db, { from: today, to: today, site: "https://example.com" })).outcomes.beforeAttempt,
  ).toEqual([]);
});
