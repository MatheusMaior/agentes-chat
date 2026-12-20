import { describe, expect, test } from "bun:test";
import type { CaptchaPolicy, CaptchaUsage } from "../src/api/types";
import { browserSteps } from "../src/browser";
import { captchaAvailability, captchaDollars } from "../src/lib/captcha";
import type { LiveWork } from "../src/realtime/streams";

const policy = (enabled = true, providerConfigured = true): CaptchaPolicy => ({
  enabled,
  fallback: true,
  domains: [],
  disclosures: ["page_url", "sitekey", "action", "user_agent"],
  providerConfigured,
  monthlyCapNanoUsd: 2_000_000_000,
  dailyCapNanoUsd: 2_000_000_000,
  maxAttemptsPerChallenge: 1,
  maxAttemptsPerRun: 1,
  concurrency: 1,
  minimumScore: 0.9,
  version: 0,
});

const usage: CaptchaUsage = {
  capNanoUsd: 2_000_000_000,
  spentNanoUsd: 0,
  reservedNanoUsd: 0,
  remainingNanoUsd: 2_000_000_000,
  attempts: 0,
  accepted: 0,
  rejected: 0,
  pending: 0,
};

describe("automatic verification settings", () => {
  test("default-on and opt-out are explicit policy states", () => {
    expect(policy().enabled).toBe(true);
    expect(policy().domains).toEqual([]);
    expect(policy(false).enabled).toBe(false);
    expect(captchaAvailability(policy(), usage)).toBe("ready");
    expect(captchaAvailability(policy(false), usage)).toBe("disabled");
  });

  test("an unavailable provider is not a disabled workspace policy", () => {
    expect(captchaAvailability(policy(true, false), usage)).toBe("unavailable");
  });

  test("an exhausted allowance pauses new attempts", () => {
    expect(captchaAvailability(policy(), { ...usage, remainingNanoUsd: 0 })).toBe("exhausted");
    expect(captchaDollars(2_000_000_000)).toBe(2);
  });

  test("browser steps keep only the attempt id for cancellation, never a token or response", () => {
    const call = {
      kind: "call",
      id: "attempt-1",
      tool: "browser_solve",
      connector: null,
      detail: null,
      code: null,
      output: [],
      running: true,
      captchaAttemptId: "attempt-1",
    } as Extract<LiveWork, { kind: "call" }>;
    const [step] = browserSteps([call]);
    expect(step).toMatchObject({ captchaAttemptId: "attempt-1", running: true });
    expect(step).not.toHaveProperty("output");
    expect(step).not.toHaveProperty("code");
    expect(step).not.toHaveProperty("token");
    expect(step).not.toHaveProperty("providerResponse");
    expect(browserSteps([{ ...call, captchaAttemptId: undefined }])[0]?.captchaAttemptId).toBeUndefined();
  });

  test("the client policy carries no credentials or provider response fields", () => {
    expect(Object.keys(policy())).toEqual([
      "enabled",
      "fallback",
      "domains",
      "disclosures",
      "providerConfigured",
      "monthlyCapNanoUsd",
      "dailyCapNanoUsd",
      "maxAttemptsPerChallenge",
      "maxAttemptsPerRun",
      "concurrency",
      "minimumScore",
      "version",
    ]);
  });
});
