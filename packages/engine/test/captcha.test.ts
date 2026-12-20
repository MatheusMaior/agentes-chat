import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { CaptchaProviderError, type CaptchaSolver } from "@agenteschat/adapters";
import { type Database, eq, schema } from "@agenteschat/db";
import { createTestDatabase } from "@agenteschat/db/testing";
import {
  advanceCaptchaAttempt,
  type CaptchaRecoveryDeps,
  type CaptchaRequest,
  cancelCaptchaAttempt,
  createCaptchaAttempt,
  createCaptchaFallback,
  nextCaptchaPollDelay,
  pollCaptchaAttempt,
} from "../src/browser/captcha";
import { CaptchaBudgetExceededError, reserveCaptchaBudget, settleCaptchaBudget } from "../src/browser/captcha-budget";
import {
  captchaBlockedByOperator,
  captchaDomainAllowed,
  setManagedCaptchaBlocklist,
} from "../src/browser/captcha-policy";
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
  await db.insert(schema.agentScopes).values([
    { orgId: org.id, agentId: agent.id, scope: "browser:use" },
    { orgId: org.id, agentId: agent.id, scope: "captcha:solve" },
  ]);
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
    cancel?: "cancelled" | "unsupported" | "not_found";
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
    expect(events).toEqual(["apply", "verify"]);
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

  test("v3 requires actual target score at or above its action policy", async () => {
    const { org, agent } = await tenant();
    const fake = solver("primary");
    const input = { ...request(org, agent), kind: "recaptcha_v3" as const, action: "login", minScore: 0.9 };
    const attempt = await createCaptchaAttempt(deps(fake.implementation), input);
    const result = await advanceCaptchaAttempt(
      deps(fake.implementation, { verify: async () => ({ status: "accepted", score: 0.3 }) }),
      org.id,
      attempt.id,
    );
    expect(result.state).toBe("score_too_low");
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
    await db
      .update(schema.captchaAttempts)
      .set({ state: "failed", completedAt: new Date() })
      .where(eq(schema.captchaAttempts.id, attempt.id));
    const next = await createCaptchaFallback(dependencies, org.id, attempt.id);
    expect(next.id).not.toBe(attempt.id);
    expect(next.attemptOrdinal).toBe(1);
    const accepted = await advanceCaptchaAttempt(dependencies, org.id, next.id);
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
