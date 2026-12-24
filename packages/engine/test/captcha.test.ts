import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { CaptchaProviderError, type CaptchaSolver } from "@agenteschat/adapters";
import { and, type Database, eq, schema } from "@agenteschat/db";
import { createTestDatabase } from "@agenteschat/db/testing";
import {
  advanceCaptchaAttempt,
  type CaptchaRecoveryDeps,
  type CaptchaRequest,
  cancelCaptchaAttempt,
  createCaptchaAttempt,
  createCaptchaFallback,
  getCaptchaAttempt,
  nextCaptchaPollDelay,
  pollCaptchaAttempt,
} from "../src/browser/captcha";
import { CaptchaBudgetExceededError, reserveCaptchaBudget, settleCaptchaBudget } from "../src/browser/captcha-budget";
import { captchaFeedback } from "../src/browser/captcha-jobs";
import {
  captchaBlockedByOperator,
  captchaDomainAllowed,
  captchaPolicyRefusal,
  setManagedCaptchaBlocklist,
} from "../src/browser/captcha-policy";
import { BUILTIN_SCOPES, DEFAULT_AGENT_SCOPES, NOT_IN_ALL } from "../src/tools/scopes";
import { budgetPeriodOf } from "../src/usage";

let db: Database;
let close: () => Promise<void>;
beforeEach(async () => {
  ({ db, close } = await createTestDatabase());
  setManagedCaptchaBlocklist([]);
});
afterEach(async () => {
  setManagedCaptchaBlocklist([]);
  await close();
});

async function tenant() {
  const [org] = await db.insert(schema.organizations).values({ name: "Example" }).returning();
  if (!org) throw new Error("no workspace");
  const [agent] = await db
    .insert(schema.agents)
    .values({ orgId: org.id, name: "Browser", handle: "browser", model: "test-model" })
    .returning();
  if (!agent) throw new Error("no agent");
  // `browser:use` alone: no separate CAPTCHA grant exists (ADR 0040).
  await db.insert(schema.agentScopes).values({ orgId: org.id, agentId: agent.id, scope: "browser:use" });
  await db.insert(schema.captchaPolicies).values({
    orgId: org.id,
    domains: ["example.com"],
    providerConfigId: "managed",
    monthlyCapNanoUsd: 3_000_000,
    dailyCapNanoUsd: 3_000_000,
  });
  return { org, agent };
}

function solver(
  id: string,
  options: {
    pending?: boolean;
    solved?: boolean;
    submitError?: boolean;
    cancel?: "cancelled" | "unsupported" | "not_found" | "already_terminal";
  } = {},
) {
  const calls: string[] = [];
  const implementation: CaptchaSolver = {
    id,
    capabilities: () => ({
      kinds: ["hcaptcha_standard", "recaptcha_v2", "recaptcha_v3", "turnstile"],
      disclosures: ["page_url", "sitekey", "action", "user_agent"],
      maxChargeNanoUsd: 1_000_000,
    }),
    async submit() {
      calls.push("submit");
      if (options.submitError) throw new CaptchaProviderError("timeout", "Provider request timed out");
      if (options.pending) return { status: "pending", providerAttemptId: `${id}-job` };
      return {
        status: "solved",
        providerAttemptId: `${id}-job`,
        artifact: { token: "P1_ephemeral-test-token", userAgent: "Mozilla/test" },
        chargedNanoUsd: 700_000,
      };
    },
    async poll() {
      calls.push("poll");
      return {
        status: "solved",
        providerAttemptId: `${id}-job`,
        artifact: { token: "P1_ephemeral-test-token", userAgent: "Mozilla/test" },
        chargedNanoUsd: 700_000,
      };
    },
    async cancel() {
      calls.push("cancel");
      return { status: options.cancel ?? "cancelled" };
    },
  };
  return { implementation, calls };
}

function request(org: { id: string }, agent: { id: string }, fingerprint = "fingerprint-1"): CaptchaRequest {
  return {
    orgId: org.id,
    agentId: agent.id,
    fingerprint,
    widgetId: `widget-${fingerprint}`,
    widgetExpiresAt: new Date(Date.now() + 90_000),
    policyVersion: 1,
    providerConfigId: "managed",
    disclosures: ["page_url", "sitekey", "user_agent"],
    kind: "hcaptcha_standard",
    origin: "https://example.com",
    pageUrl: "https://example.com/challenge",
    sitekey: "public-test-sitekey",
  };
}

function deps(primary: CaptchaSolver, overrides: Partial<CaptchaRecoveryDeps> = {}): CaptchaRecoveryDeps {
  return {
    db,
    solvers: { primary },
    providerOrder: () => ["primary"],
    decide: async () => ({ outcome: "submit_once", control: 0, formFingerprint: "f".repeat(64) }),
    apply: async () => ({ status: "applied" }),
    verify: async () => ({ status: "accepted" }),
    ...overrides,
  };
}

async function ledger(orgId: string) {
  const [month] = await db.select().from(schema.captchaBudgetMonths).where(eq(schema.captchaBudgetMonths.orgId, orgId));
  return { spent: month?.spentNanoUsd ?? 0, reserved: month?.reservedNanoUsd ?? 0 };
}

describe("CAPTCHA budget", () => {
  test("reserves before submission, settles actual charge and releases an eligible failure hold", async () => {
    const { org } = await tenant();
    const periodStart = budgetPeriodOf(new Date());
    await reserveCaptchaBudget(db, { orgId: org.id, amountNanoUsd: 1_000_000 });
    expect(await ledger(org.id)).toEqual({ spent: 0, reserved: 1_000_000 });
    await settleCaptchaBudget(db, { orgId: org.id, reservedNanoUsd: 1_000_000, actualNanoUsd: 700_000, periodStart });
    expect(await ledger(org.id)).toEqual({ spent: 700_000, reserved: 0 });
    await reserveCaptchaBudget(db, { orgId: org.id, amountNanoUsd: 1_000_000 });
    await settleCaptchaBudget(db, { orgId: org.id, reservedNanoUsd: 1_000_000, actualNanoUsd: 0, periodStart });
    expect(await ledger(org.id)).toEqual({ spent: 700_000, reserved: 0 });
  });

  test("the cap includes concurrent reservations and exact remaining allowance", async () => {
    const { org } = await tenant();
    await reserveCaptchaBudget(db, { orgId: org.id, amountNanoUsd: 3_000_000 });
    await expect(reserveCaptchaBudget(db, { orgId: org.id, amountNanoUsd: 1 })).rejects.toBeInstanceOf(
      CaptchaBudgetExceededError,
    );
    expect(await ledger(org.id)).toEqual({ spent: 0, reserved: 3_000_000 });
  });
});

describe("CAPTCHA site policy", () => {
  test("an empty list means every HTTPS site, with an optional restriction and a workspace kill switch", () => {
    expect(captchaDomainAllowed("https://example.com", [])).toBe(true);
    expect(captchaDomainAllowed("https://other.example.net/path-is-not-an-origin", [])).toBe(false);
    expect(captchaDomainAllowed("http://example.com", [])).toBe(false);
    expect(captchaDomainAllowed("https://example.com", ["other.example"])).toBe(false);
    expect(captchaDomainAllowed("https://example.com", ["example.com"])).toBe(true);
    expect(captchaDomainAllowed("https://login.example.com", ["*.example.com"])).toBe(true);
    expect(captchaDomainAllowed("https://example.com.evil.test", ["example.com"])).toBe(false);
    setManagedCaptchaBlocklist([]);
    expect(captchaBlockedByOperator("https://any.example.net", "https://any.example.net/form")).toBe(false);
    setManagedCaptchaBlocklist(["accounts.example.com", "https://checkout.example.com/sensitive"]);
    expect(captchaBlockedByOperator("https://accounts.example.com", "https://accounts.example.com/login")).toBe(true);
    expect(captchaBlockedByOperator("https://sub.accounts.example.com", "https://sub.accounts.example.com/login")).toBe(
      true,
    );
    expect(
      captchaBlockedByOperator("https://checkout.example.com", "https://checkout.example.com/sensitive/step"),
    ).toBe(true);
    expect(captchaBlockedByOperator("https://checkout.example.com", "https://checkout.example.com/other")).toBe(false);
  });
});

describe("CAPTCHA permission", () => {
  const check = (org: { id: string }, agent: { id: string }, overrides: { pageUrl?: string; runId?: string } = {}) =>
    captchaPolicyRefusal(db, {
      orgId: org.id,
      agentId: agent.id,
      runId: overrides.runId ?? null,
      origin: "https://example.com",
      pageUrl: overrides.pageUrl ?? "https://example.com/challenge",
      fingerprint: "fingerprint-1",
      disclosures: ["page_url", "sitekey", "user_agent"],
    });

  test("browser:use is the only per-agent grant: no separate CAPTCHA scope exists or is given to new agents", () => {
    expect(Object.hasOwn(BUILTIN_SCOPES, "captcha:solve")).toBe(false);
    expect(DEFAULT_AGENT_SCOPES).toContain("browser:use");
    expect(DEFAULT_AGENT_SCOPES).not.toContain("captcha:solve");
    expect(NOT_IN_ALL.has("captcha:solve")).toBe(false);
  });

  test("an agent with browser:use passes; a legacy captcha:solve row neither helps nor hurts", async () => {
    const { org, agent } = await tenant();
    expect(await check(org, agent)).toBeNull();
    await db.insert(schema.agentScopes).values({ orgId: org.id, agentId: agent.id, scope: "captcha:solve" });
    expect(await check(org, agent)).toBeNull();
    await db
      .delete(schema.agentScopes)
      .where(and(eq(schema.agentScopes.agentId, agent.id), eq(schema.agentScopes.scope, "browser:use")));
    expect(await check(org, agent)).toBe("browser_scope");
  });

  test("the workspace switch, operator blocking, disclosures and attempt limits still refuse", async () => {
    const { org, agent } = await tenant();
    await db.update(schema.captchaPolicies).set({ enabled: false }).where(eq(schema.captchaPolicies.orgId, org.id));
    expect(await check(org, agent)).toBe("disabled");
    await db.update(schema.captchaPolicies).set({ enabled: true }).where(eq(schema.captchaPolicies.orgId, org.id));
    // An operator-blocked site reads as switched off for that page.
    setManagedCaptchaBlocklist(["example.com"]);
    expect(await check(org, agent)).toBe("disabled");
    setManagedCaptchaBlocklist([]);
    await db
      .update(schema.captchaPolicies)
      .set({ disclosures: ["page_url"] })
      .where(eq(schema.captchaPolicies.orgId, org.id));
    expect(await check(org, agent)).toBe("disclosure");
    await db
      .update(schema.captchaPolicies)
      .set({ disclosures: ["page_url", "sitekey", "user_agent"] })
      .where(eq(schema.captchaPolicies.orgId, org.id));
    await createCaptchaAttempt(deps(solver("primary").implementation), request(org, agent));
    expect(await check(org, agent)).toBe("challenge_attempts");
  });
});

describe("CAPTCHA provider scheduling", () => {
  test("pending work keeps a bounded default delay and honors a longer provider retry-after", () => {
    expect(nextCaptchaPollDelay({ status: "pending", providerAttemptId: "job" })).toBe(2_000);
    expect(nextCaptchaPollDelay({ status: "failed", error: "rate_limited", retryAfterMs: 8_000 })).toBe(8_000);
    expect(nextCaptchaPollDelay({ status: "failed", error: "rate_limited", retryAfterMs: 120_000 })).toBe(60_000);
  });
});

describe("CAPTCHA lifecycle", () => {
  test("provider solved alone is not accepted; runner application and fresh verification are mandatory", async () => {
    const { org, agent } = await tenant();
    const fake = solver("primary");
    const events: string[] = [];
    const attempt = await createCaptchaAttempt(deps(fake.implementation), request(org, agent));
    const result = await advanceCaptchaAttempt(
      deps(fake.implementation, {
        // The decision comes before the provider is asked: nothing is paid for a form that won't be sent.
        decide: async (row) => {
          events.push(`decide:${(await getCaptchaAttempt(db, org.id, row.id)).state}`);
          return { outcome: "submit_once", control: 0, formFingerprint: "f".repeat(64) };
        },
        apply: async () => {
          events.push("apply");
          return { status: "applied" };
        },
        verify: async () => {
          events.push("verify");
          return { status: "accepted" };
        },
      }),
      org.id,
      attempt.id,
    );
    expect(result.state).toBe("accepted");
    expect(events).toEqual(["decide:policy_checked", "apply", "verify"]);
    expect(fake.calls).toEqual(["submit"]);
    expect(result.actualNanoUsd).toBe(700_000);
    expect(JSON.stringify(result)).not.toContain("P1_ephemeral-test-token");
    expect(JSON.stringify(result)).not.toContain("Mozilla/test");
    expect(await ledger(org.id)).toEqual({ spent: 700_000, reserved: 0 });
  });

  test("duplicate detection reuses one durable attempt and never buys twice", async () => {
    const { org, agent } = await tenant();
    const fake = solver("primary");
    const first = await createCaptchaAttempt(deps(fake.implementation), request(org, agent));
    const second = await createCaptchaAttempt(deps(fake.implementation), request(org, agent));
    expect(second.id).toBe(first.id);
    await advanceCaptchaAttempt(deps(fake.implementation), org.id, first.id);
    expect(fake.calls).toEqual(["submit"]);
  });

  test("pending recovery polls the persisted provider id instead of resubmitting", async () => {
    const { org, agent } = await tenant();
    const fake = solver("primary", { pending: true });
    const dependencies = deps(fake.implementation);
    const attempt = await createCaptchaAttempt(dependencies, request(org, agent));
    const pending = await advanceCaptchaAttempt(dependencies, org.id, attempt.id);
    expect(pending.state).toBe("submitted");
    expect(pending.providerAttemptId).toBe("primary-job");
    const accepted = await pollCaptchaAttempt(dependencies, org.id, attempt.id);
    expect(accepted.state).toBe("accepted");
    expect(fake.calls).toEqual(["submit", "poll"]);
  });

  test("an unknown submit keeps its hold and does not retry or fall back", async () => {
    const { org, agent } = await tenant();
    const fake = solver("primary", { submitError: true });
    const attempt = await createCaptchaAttempt(deps(fake.implementation), request(org, agent));
    const result = await advanceCaptchaAttempt(deps(fake.implementation), org.id, attempt.id);
    expect(result.state).toBe("submit_unknown");
    expect(result.reconciliationRequired).toBe(true);
    expect(fake.calls).toEqual(["submit"]);
    expect(await ledger(org.id)).toEqual({ spent: 0, reserved: 1_000_000 });
    const recovered = await advanceCaptchaAttempt(deps(fake.implementation), org.id, attempt.id);
    expect(recovered.state).toBe("submit_unknown");
    expect(fake.calls).toEqual(["submit"]);
  });

  test("target rejection settles actual spend without claiming success", async () => {
    const { org, agent } = await tenant();
    const fake = solver("primary");
    const attempt = await createCaptchaAttempt(deps(fake.implementation), request(org, agent));
    const result = await advanceCaptchaAttempt(
      deps(fake.implementation, { verify: async () => ({ status: "rejected" }) }),
      org.id,
      attempt.id,
    );
    expect(result.state).toBe("rejected");
    expect(result.actualNanoUsd).toBe(700_000);
    expect(await ledger(org.id)).toEqual({ spent: 700_000, reserved: 0 });
  });

  test("a browser refusal is not a target rejection and skips verification", async () => {
    const { org, agent } = await tenant();
    const fake = solver("primary");
    const attempt = await createCaptchaAttempt(deps(fake.implementation), request(org, agent));
    let verified = false;
    const refused = await advanceCaptchaAttempt(
      deps(fake.implementation, {
        apply: async () => ({ status: "refused", error: "user_agent" }),
        verify: async () => {
          verified = true;
          return { status: "rejected" };
        },
      }),
      org.id,
      attempt.id,
    );
    expect(refused.state).toBe("manual_required");
    expect(refused.errorClass).toBe("user_agent");
    expect(refused.appliedAt).toBeNull();
    expect(verified).toBe(false);
    expect(fake.calls).toEqual(["submit"]);
    expect(await ledger(org.id)).toEqual({ spent: 700_000, reserved: 0 });
  });

  test("verification receives what the one submission led to", async () => {
    const { org, agent } = await tenant();
    const fake = solver("primary");
    const second = await createCaptchaAttempt(deps(fake.implementation), request(org, agent));
    const seen: unknown[] = [];
    const unclear = await advanceCaptchaAttempt(
      deps(fake.implementation, {
        apply: async () => ({ status: "applied", submission: "unchanged" }),
        verify: async (_row, applied) => {
          seen.push(applied);
          return { status: "manual_required", error: "verification_unclear" };
        },
      }),
      org.id,
      second.id,
    );
    expect(seen).toEqual([{ status: "applied", submission: "unchanged" }]);
    expect(unclear.state).toBe("manual_required");
    expect(unclear.appliedAt).not.toBeNull();
    expect(fake.calls).toEqual(["submit"]);
  });

  test("a decision not to send reaches no provider: nothing reserved, submitted or charged", async () => {
    const { org, agent } = await tenant();
    const fake = solver("primary");
    const attempt = await createCaptchaAttempt(deps(fake.implementation), request(org, agent));
    let applied = false;
    const result = await advanceCaptchaAttempt(
      deps(fake.implementation, {
        decide: async () => ({ outcome: "manual_required", reason: "held" }),
        apply: async () => {
          applied = true;
          return { status: "applied" };
        },
      }),
      org.id,
      attempt.id,
    );
    expect(result).toMatchObject({
      state: "manual_required",
      errorClass: "decision_held",
      provider: null,
      providerAttemptId: null,
      reservedNanoUsd: 0,
      actualNanoUsd: 0,
    });
    expect(result.completedAt).not.toBeNull();
    expect(fake.calls).toEqual([]);
    expect(applied).toBe(false);
    expect(await ledger(org.id)).toEqual({ spent: 0, reserved: 0 });
  });

  test("a decision that throws is unavailable: still no provider call", async () => {
    const { org, agent } = await tenant();
    const fake = solver("primary");
    const attempt = await createCaptchaAttempt(deps(fake.implementation), request(org, agent));
    const result = await advanceCaptchaAttempt(
      deps(fake.implementation, { decide: () => Promise.reject(new Error("no Jev")) }),
      org.id,
      attempt.id,
    );
    expect(result.errorClass).toBe("decision_unavailable");
    expect(fake.calls).toEqual([]);
  });

  const v3 = (org: { id: string }, agent: { id: string }, fingerprint?: string) => ({
    ...request(org, agent, fingerprint),
    kind: "recaptcha_v3" as const,
    action: "login",
    minScore: 0.9,
  });
  const scored = (value: number | null, actionMatched: boolean | null = true) => ({
    value,
    minimum: 0.9,
    actionMatched,
  });

  test("v3: a score below the minimum, or an action that didn't match, ends with the facts and no second try", async () => {
    const cases = [
      { score: scored(0.3), state: "score_too_low" },
      { score: scored(0.95, false), state: "score_too_low" },
      { score: scored(0.89), state: "score_too_low" },
      { score: scored(null, null), state: "manual_required" },
      { score: scored(0.9), state: "accepted" },
    ];
    for (const [i, c] of cases.entries()) {
      const { org, agent } = await tenant();
      const fake = solver("primary");
      let applications = 0;
      const attempt = await createCaptchaAttempt(deps(fake.implementation), v3(org, agent, `v3-${i}`));
      const result = await advanceCaptchaAttempt(
        deps(fake.implementation, {
          apply: async () => {
            applications++;
            return { status: "applied", submission: "navigated" };
          },
          verify: async () => ({ status: "accepted", score: c.score }),
        }),
        org.id,
        attempt.id,
      );
      expect(result.state).toBe(c.state as never);
      expect(result.descriptor.score).toEqual(c.score);
      expect(fake.calls).toEqual(["submit"]);
      expect(applications).toBe(1);
      expect(result.actualNanoUsd).toBe(700_000);
      expect(JSON.stringify(result)).not.toContain("P1_ephemeral-test-token");
      // Running it again neither asks the provider nor sends the form a second time.
      await advanceCaptchaAttempt(deps(fake.implementation), org.id, attempt.id);
      expect(fake.calls).toEqual(["submit"]);
    }
  });

  test("v3: the provider with this site and action's accepted tokens goes first", async () => {
    const { org, agent } = await tenant();
    const weak = solver("capmonster");
    const strong = solver("imagetyperz");
    const dependencies = (verify: CaptchaRecoveryDeps["verify"]) =>
      deps(weak.implementation, {
        solvers: { capmonster: weak.implementation, imagetyperz: strong.implementation },
        providerOrder: () => ["capmonster", "imagetyperz"],
        verify,
      });
    const past = async (fingerprint: string, provider: string, state: "accepted" | "score_too_low") => {
      const row = await createCaptchaAttempt(
        dependencies(async () => ({ status: "rejected" })),
        v3(org, agent, fingerprint),
      );
      await db
        .update(schema.captchaAttempts)
        .set({ provider, state, completedAt: new Date() })
        .where(eq(schema.captchaAttempts.id, row.id));
    };
    await past("old-1", "capmonster", "score_too_low");
    await past("old-2", "imagetyperz", "accepted");
    const attempt = await createCaptchaAttempt(
      dependencies(async () => ({ status: "accepted", score: scored(0.95) })),
      v3(org, agent, "now"),
    );
    expect(attempt.descriptor.providers).toEqual(["imagetyperz", "capmonster"]);
    const result = await advanceCaptchaAttempt(
      dependencies(async () => ({ status: "accepted", score: scored(0.95) })),
      org.id,
      attempt.id,
    );
    expect(result).toMatchObject({ state: "accepted", provider: "imagetyperz" });
    expect(weak.calls).toEqual([]);
    expect(strong.calls).toEqual(["submit"]);

    // Another action on the same site has no history: the configured order stands.
    const other = await createCaptchaAttempt(
      dependencies(async () => ({ status: "rejected" })),
      {
        ...v3(org, agent, "other-action"),
        action: "signup",
      },
    );
    expect(other.descriptor.providers).toEqual(["capmonster", "imagetyperz"]);
  });

  test("a restart after application marks the in-memory artifact stale, never applies it again", async () => {
    const { org, agent } = await tenant();
    const fake = solver("primary");
    const attempt = await createCaptchaAttempt(deps(fake.implementation), request(org, agent));
    await advanceCaptchaAttempt(deps(fake.implementation), org.id, attempt.id);
    await db
      .update(schema.captchaAttempts)
      .set({
        state: "applying",
        actualNanoUsd: 700_000,
        reservedNanoUsd: 700_000,
        budgetSettledAt: null,
        completedAt: null,
      })
      .where(eq(schema.captchaAttempts.id, attempt.id));
    await reserveCaptchaBudget(db, { orgId: org.id, amountNanoUsd: 700_000 });
    let applications = 0;
    const result = await advanceCaptchaAttempt(
      deps(fake.implementation, {
        apply: async () => {
          applications++;
          return { status: "applied" };
        },
      }),
      org.id,
      attempt.id,
    );
    expect(result.state).toBe("stale");
    expect(applications).toBe(0);
    expect(fake.calls).toEqual(["submit"]);
    expect(result.actualNanoUsd).toBe(700_000);
    expect(await ledger(org.id)).toEqual({ spent: 1_400_000, reserved: 0 });
  });

  test("a terminal provider failure can explicitly move to its fallback ordinal once", async () => {
    const { org, agent } = await tenant();
    const primary = solver("capmonster");
    const fallback = solver("imagetyperz");
    const dependencies = deps(primary.implementation, {
      solvers: { capmonster: primary.implementation, imagetyperz: fallback.implementation },
      providerOrder: () => ["capmonster", "imagetyperz"],
    });
    const attempt = await createCaptchaAttempt(dependencies, request(org, agent));
    const decision = { outcome: "submit_once" as const, control: 0, formFingerprint: "f".repeat(64), at: "now" };
    await db
      .update(schema.captchaAttempts)
      .set({ state: "failed", completedAt: new Date(), descriptor: { ...attempt.descriptor, decision } })
      .where(eq(schema.captchaAttempts.id, attempt.id));
    const next = await createCaptchaFallback(dependencies, org.id, attempt.id);
    expect(next.id).not.toBe(attempt.id);
    expect(next.attemptOrdinal).toBe(1);
    let decisions = 0;
    const accepted = await advanceCaptchaAttempt(
      {
        ...dependencies,
        decide: async () => {
          decisions++;
          return { outcome: "manual_required", reason: "held" };
        },
      },
      org.id,
      next.id,
    );
    // The fallback reuses the decision its first attempt recorded: it isn't asked again.
    expect(decisions).toBe(0);
    expect(accepted.provider).toBe("imagetyperz");
    expect(accepted.state).toBe("accepted");
    expect(primary.calls).toEqual([]);
    expect(fallback.calls).toEqual(["submit"]);
    await expect(createCaptchaFallback(dependencies, org.id, next.id)).rejects.toMatchObject({
      code: "captcha_fallback_not_allowed",
    });
  });

  test("cancellation releases only work the provider confirms it stopped", async () => {
    const { org, agent } = await tenant();
    const fake = solver("primary");
    const attempt = await createCaptchaAttempt(deps(fake.implementation), request(org, agent));
    await db
      .update(schema.captchaAttempts)
      .set({ state: "reserved", reservedNanoUsd: 1_000_000 })
      .where(eq(schema.captchaAttempts.id, attempt.id));
    await reserveCaptchaBudget(db, { orgId: org.id, amountNanoUsd: 1_000_000 });
    const result = await cancelCaptchaAttempt(deps(fake.implementation), org.id, attempt.id);
    expect(result.state).toBe("cancelled");
    expect(await ledger(org.id)).toEqual({ spent: 0, reserved: 0 });
  });

  test("a submitted provider job is cancelled by id and its hold released without resubmission", async () => {
    const { org, agent } = await tenant();
    const fake = solver("primary", { pending: true });
    const attempt = await createCaptchaAttempt(deps(fake.implementation), request(org, agent));
    await advanceCaptchaAttempt(deps(fake.implementation), org.id, attempt.id);
    const result = await cancelCaptchaAttempt(deps(fake.implementation), org.id, attempt.id);
    expect(result.state).toBe("cancelled");
    expect(fake.calls).toEqual(["submit", "cancel"]);
    expect(await ledger(org.id)).toEqual({ spent: 0, reserved: 0 });
  });

  test("a provider without cancellation leaves its in-flight work visible", async () => {
    const { org, agent } = await tenant();
    const fake = solver("primary", { pending: true, cancel: "unsupported" });
    const attempt = await createCaptchaAttempt(deps(fake.implementation), request(org, agent));
    await advanceCaptchaAttempt(deps(fake.implementation), org.id, attempt.id);
    await expect(cancelCaptchaAttempt(deps(fake.implementation), org.id, attempt.id)).rejects.toMatchObject({
      code: "captcha_cancellation_unsupported",
    });
    const [kept] = await db.select().from(schema.captchaAttempts).where(eq(schema.captchaAttempts.id, attempt.id));
    expect(kept?.state).toBe("submitted");
    expect(kept?.errorClass).toBe("cancellation_unsupported");
  });

  test("a cancel the provider finished first: its solved artifact is never applied and is reported unused", async () => {
    const { org, agent } = await tenant();
    const fake = solver("primary", { pending: true, cancel: "already_terminal" });
    const attempt = await createCaptchaAttempt(deps(fake.implementation), request(org, agent));
    await advanceCaptchaAttempt(deps(fake.implementation), org.id, attempt.id);
    let applied = 0;
    const result = await cancelCaptchaAttempt(
      deps(fake.implementation, {
        apply: async () => {
          applied += 1;
          return { status: "applied" };
        },
      }),
      org.id,
      attempt.id,
    );
    expect(result).toMatchObject({ state: "manual_required", errorClass: "decision_cancelled", appliedAt: null });
    expect(applied).toBe(0);
    expect(captchaFeedback(result)).toBe("unused");
    expect(fake.calls).toEqual(["submit", "cancel", "poll"]);
  });

  test("a stop after a half-made reservation never goes on to pay a provider", async () => {
    const { org, agent } = await tenant();
    const fake = solver("primary");
    const attempt = await createCaptchaAttempt(deps(fake.implementation), request(org, agent));
    await db
      .update(schema.captchaAttempts)
      .set({ state: "policy_checked", provider: "primary", reservedNanoUsd: 1_000_000 })
      .where(eq(schema.captchaAttempts.id, attempt.id));
    await expect(
      advanceCaptchaAttempt(
        deps(fake.implementation, { decide: async () => ({ outcome: "manual_required", reason: "held" }) }),
        org.id,
        attempt.id,
      ),
    ).rejects.toMatchObject({ code: "captcha_reconciliation_required" });
    const kept = await getCaptchaAttempt(db, org.id, attempt.id);
    expect(kept).toMatchObject({ state: "policy_checked", reconciliationRequired: true });
    expect(fake.calls).toEqual([]);
  });

  test("tenant isolation prevents reading or advancing another workspace's attempt", async () => {
    const { org, agent } = await tenant();
    const [other] = await db.insert(schema.organizations).values({ name: "Other" }).returning();
    if (!other) throw new Error("no other workspace");
    const fake = solver("primary");
    const attempt = await createCaptchaAttempt(deps(fake.implementation), request(org, agent));
    await expect(advanceCaptchaAttempt(deps(fake.implementation), other.id, attempt.id)).rejects.toMatchObject({
      code: "not_found",
    });
    expect(fake.calls).toEqual([]);
  });
});
