import { describe, expect, test } from "bun:test";
import type { CaptchaFetch } from "../src/captcha-clients";
import { createCaptchaSolverRegistry } from "../src/captcha-config";
import { createHttpCaptchaSolver } from "../src/captcha-http";

const descriptor = {
  attemptId: "attempt-1",
  kind: "hcaptcha_standard" as const,
  origin: "https://example.com",
  pageUrl: "https://example.com/challenge",
  sitekey: "public-sitekey",
};

describe("managed CAPTCHA solver contract", () => {
  test("uses the same submit/poll/cancel lifecycle without logging secrets", async () => {
    const calls: string[] = [];
    const http: CaptchaFetch = async (url, init) => {
      calls.push(`${init?.method ?? "GET"} ${url}`);
      if (url.endsWith("/submit")) return Response.json({ status: "pending", providerAttemptId: "job-1" });
      if (url.endsWith("/poll")) {
        return Response.json({
          status: "solved",
          providerAttemptId: "job-1",
          artifact: { token: "P1_test-artifact", userAgent: "Mozilla/test" },
          chargedNanoUsd: 1000,
        });
      }
      return Response.json({ status: "cancelled" });
    };
    const solver = createHttpCaptchaSolver({
      id: "managed",
      url: "https://solver.example.com/",
      apiKey: "test-secret",
      maxChargeNanoUsd: 1000,
      http,
    });
    expect(await solver.submit(descriptor)).toEqual({ status: "pending", providerAttemptId: "job-1" });
    expect(await solver.poll("job-1")).toEqual({
      status: "solved",
      providerAttemptId: "job-1",
      artifact: { token: "P1_test-artifact", userAgent: "Mozilla/test" },
      chargedNanoUsd: 1000,
    });
    expect(await solver.cancel("job-1")).toEqual({ status: "cancelled" });
    expect(calls).toEqual([
      "POST https://solver.example.com/v1/captcha/submit",
      "POST https://solver.example.com/v1/captcha/poll",
      "POST https://solver.example.com/v1/captcha/cancel",
    ]);
  });

  test("rejects malformed artifacts and sanitizes transport errors", async () => {
    const malformed = createHttpCaptchaSolver({
      id: "managed",
      url: "https://solver.example.com",
      apiKey: "test-secret",
      maxChargeNanoUsd: 1000,
      http: async () => Response.json({ status: "solved", providerAttemptId: "job-1", artifact: { token: "short" } }),
    });
    await expect(malformed.poll("job-1")).rejects.toMatchObject({ kind: "invalid_response" });
    const failed = createHttpCaptchaSolver({
      id: "managed",
      url: "https://solver.example.com",
      apiKey: "test-secret",
      maxChargeNanoUsd: 1000,
      http: async () => {
        throw new Error("network failed with test-secret");
      },
    });
    await expect(failed.poll("job-1")).rejects.toMatchObject({
      kind: "timeout",
      message: expect.not.stringContaining("test-secret"),
    });
  });

  test("registry keeps family order and custom solver selection explicit", () => {
    const direct = createCaptchaSolverRegistry({ ninetileApiKey: "a", capmonsterApiKey: "b", imagetyperzApiKey: "c" });
    expect(direct.providerOrder("hcaptcha_standard")).toEqual(["ninetile", "imagetyperz"]);
    expect(direct.providerOrder("turnstile")).toEqual(["capmonster", "imagetyperz"]);
    const custom = createCaptchaSolverRegistry({
      custom: { id: "managed", url: "https://solver.example.com", apiKey: "test", maxChargeNanoUsd: 1000 },
    });
    expect(custom.providerOrder("recaptcha_v3")).toEqual(["managed"]);
    expect(createCaptchaSolverRegistry({}).providerOrder("turnstile")).toEqual([]);
  });
});
