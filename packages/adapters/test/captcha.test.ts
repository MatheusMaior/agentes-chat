import { describe, expect, test } from "bun:test";
import { type CaptchaDescriptor, CaptchaProviderError, requireCaptchaArtifact } from "../src/captcha";
import {
  type CaptchaFetch,
  createCapmonsterSolver,
  createImagetyperzSolver,
  createNinetileSolver,
} from "../src/captcha-clients";

const descriptor: CaptchaDescriptor = {
  attemptId: "attempt-1",
  kind: "hcaptcha_standard",
  origin: "https://example.com",
  pageUrl: "https://example.com/challenge",
  sitekey: "site-key",
};

type Route = { status?: number; body: unknown; headers?: Record<string, string> };

function fake(routes: Record<string, Route>) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const http: CaptchaFetch = async (url, init) => {
    calls.push({ url, init });
    const route = routes[url];
    if (!route) throw new Error("unexpected request");
    return new Response(typeof route.body === "string" ? route.body : JSON.stringify(route.body), {
      status: route.status ?? 200,
      headers: route.headers,
    });
  };
  return { http, calls };
}

const secret = "test-key-that-must-not-appear-in-errors";
const artifact = "P1_test-solution-that-must-not-appear-in-errors";

function expectSafeError(error: unknown, kind: string) {
  expect(error).toMatchObject({ kind });
  const text = String(error);
  expect(text).not.toContain(secret);
  expect(text).not.toContain(artifact);
  expect(text).not.toContain("raw provider response");
}

describe("CAPTCHA provider clients", () => {
  test("Ninetile preserves its id, token, returned user agent and actual charge", async () => {
    const { http, calls } = fake({
      "https://api.ninetile.io/v1/solves": { body: { id: "solve-1", status: "pending" } },
      "https://api.ninetile.io/v1/solves/solve-1?wait=5": {
        body: { id: "solve-1", status: "solved", token: artifact, user_agent: "Mozilla/test", charged_usd: 0.001 },
      },
      "https://api.ninetile.io/v1/solves/solve-1/feedback": { body: "" },
    });
    const solver = createNinetileSolver({ apiKey: secret, http });
    expect(await solver.submit(descriptor)).toEqual({ status: "pending", providerAttemptId: "solve-1" });
    const solved = await solver.poll("solve-1");
    expect(solved).toEqual({
      status: "solved",
      providerAttemptId: "solve-1",
      artifact: { token: artifact, userAgent: "Mozilla/test" },
      chargedNanoUsd: 1_000_000,
    });
    if (solved.status !== "solved") throw new Error("expected solved artifact");
    expect(requireCaptchaArtifact(solved)).toBe(solved);
    expect(calls[0]?.init?.body).toBe(
      JSON.stringify({ type: "hcaptcha", sitekey: "site-key", url: descriptor.pageUrl }),
    );
    await solver.report("solve-1", "accepted");
    expect(calls[2]?.init?.body).toBe(JSON.stringify({ outcome: "accepted" }));
  });

  test.each(["pending", "solving"])("Ninetile keeps %s work on the same id", async (status) => {
    const { http } = fake({
      "https://api.ninetile.io/v1/solves/solve-1?wait=5": { body: { id: "solve-1", status } },
    });
    expect(await createNinetileSolver({ apiKey: secret, http }).poll("solve-1")).toEqual({
      status: "pending",
      providerAttemptId: "solve-1",
    });
  });

  test.each([
    ["failed", "failed"],
    ["cancelled", "cancelled"],
    ["expired", "expired"],
  ] as const)("Ninetile normalizes %s", async (status, expected) => {
    const { http } = fake({
      "https://api.ninetile.io/v1/solves/solve-1?wait=5": {
        body: { status, error: { code: "provider_error", token: artifact } },
      },
    });
    expect(await createNinetileSolver({ apiKey: secret, http }).poll("solve-1")).toEqual({
      status,
      providerAttemptId: "solve-1",
      error: expected === "failed" ? "provider_error" : expected,
    });
  });

  test("Ninetile cancellation distinguishes active, terminal and missing work", async () => {
    const active = fake({ "https://api.ninetile.io/v1/solves/solve-1": { body: "" } });
    expect(await createNinetileSolver({ apiKey: secret, http: active.http }).cancel("solve-1")).toEqual({
      status: "cancelled",
    });
    const terminal = fake({
      "https://api.ninetile.io/v1/solves/solve-1": { status: 409, body: { error: "finished" } },
    });
    expect(await createNinetileSolver({ apiKey: secret, http: terminal.http }).cancel("solve-1")).toEqual({
      status: "already_terminal",
    });
    const missing = fake({
      "https://api.ninetile.io/v1/solves/solve-1": { status: 404, body: { error: "missing" } },
    });
    expect(await createNinetileSolver({ apiKey: secret, http: missing.http }).cancel("solve-1")).toEqual({
      status: "not_found",
    });
  });

  test("CapMonster submits the exact family/action/score and never a caller user agent", async () => {
    const { http, calls } = fake({
      "https://api.capmonster.cloud/createTask": { body: { errorId: 0, taskId: 42 } },
      "https://api.capmonster.cloud/getTaskResult": {
        body: {
          errorId: 0,
          status: "ready",
          cost: 0.0009,
          solution: { gRecaptchaResponse: "valid-token", userAgent: "Mozilla/test" },
        },
      },
    });
    const solver = createCapmonsterSolver({ apiKey: secret, http });
    await solver.submit({ ...descriptor, kind: "recaptcha_v3", action: "login", minScore: 0.9 });
    const body = String(calls[0]?.init?.body);
    expect(body).toContain('"type":"RecaptchaV3TaskProxyless"');
    expect(body).toContain('"pageAction":"login"');
    expect(body).toContain('"minScore":0.9');
    expect(body).not.toContain("userAgent");
    expect(await solver.poll("42")).toEqual({
      status: "solved",
      providerAttemptId: "42",
      artifact: { token: "valid-token", userAgent: "Mozilla/test" },
      chargedNanoUsd: 900_000,
    });
    expect(await solver.cancel("42")).toEqual({ status: "unsupported" });
  });

  test.each([
    ["recaptcha_v2", "RecaptchaV2Task"],
    ["turnstile", "TurnstileTask"],
  ] as const)("CapMonster maps %s to %s", async (kind, type) => {
    const { http, calls } = fake({
      "https://api.capmonster.cloud/createTask": { body: { errorId: 0, taskId: 42 } },
    });
    await createCapmonsterSolver({ apiKey: secret, http }).submit({ ...descriptor, kind });
    expect(String(calls[0]?.init?.body)).toContain(`"type":"${type}"`);
  });

  test("CapMonster keeps processing and normalizes rejected tasks without raw responses", async () => {
    const pending = fake({
      "https://api.capmonster.cloud/getTaskResult": { body: { errorId: 0, status: "processing" } },
    });
    expect(await createCapmonsterSolver({ apiKey: secret, http: pending.http }).poll("42")).toEqual({
      status: "pending",
      providerAttemptId: "42",
    });
    const rejected = fake({
      "https://api.capmonster.cloud/createTask": {
        body: { errorId: 1, errorCode: "ERROR_ZERO_BALANCE", errorDescription: `raw provider response ${artifact}` },
      },
    });
    await createCapmonsterSolver({ apiKey: secret, http: rejected.http })
      .submit({ ...descriptor, kind: "turnstile" })
      .catch((error) => expectSafeError(error, "insufficient_credits"));
  });

  test("ImageTyperz uses each family's documented submission fields and returns v3 score", async () => {
    const { http, calls } = fake({
      "https://www.captchatypers.com/captchaapi/UploadRecaptchaToken.ashx": { body: "182944727" },
      "https://www.captchatypers.com/captchaapi/GetCaptchaResponseJson.ashx?token=test-key-that-must-not-appear-in-errors&action=GETTEXT&captchaid=182944727":
        {
          body: [
            {
              CaptchaId: 182944727,
              Response: "valid-token",
              Status: "Solved",
              UserAgent: "Mozilla/test",
              "Recaptcha score": 0.9,
            },
          ],
        },
    });
    const solver = createImagetyperzSolver({ apiKey: secret, http });
    expect(await solver.submit({ ...descriptor, kind: "recaptcha_v3", action: "login", minScore: 0.9 })).toEqual({
      status: "pending",
      providerAttemptId: "182944727",
    });
    const body = new URLSearchParams(String(calls[0]?.init?.body));
    expect(Object.fromEntries(body)).toMatchObject({
      recaptchatype: "3",
      captchaaction: "login",
      score: "0.9",
      googlekey: "site-key",
    });
    expect(await solver.poll("182944727")).toEqual({
      status: "solved",
      providerAttemptId: "182944727",
      artifact: { token: "valid-token", userAgent: "Mozilla/test", score: 0.9 },
    });
  });

  test.each([
    ["hcaptcha_standard", "UploadHCaptchaUser.ashx", "captchatype", "11"],
    ["recaptcha_v2", "UploadRecaptchaToken.ashx", "recaptchatype", "1"],
    ["turnstile", "Uploadturnstile.ashx", "sitekey", "site-key"],
  ] as const)("ImageTyperz maps %s to its own endpoint", async (kind, endpoint, field, value) => {
    const { http, calls } = fake({
      [`https://www.captchatypers.com/captchaapi/${endpoint}`]: { body: [{ CaptchaId: "182944727" }] },
    });
    expect(await createImagetyperzSolver({ apiKey: secret, http }).submit({ ...descriptor, kind })).toEqual({
      status: "pending",
      providerAttemptId: "182944727",
    });
    expect(new URLSearchParams(String(calls[0]?.init?.body)).get(field)).toBe(value);
  });

  test("ImageTyperz keeps pending responses pending", async () => {
    for (const body of ["ERROR: NOT_DECODED", [{ Status: "Pending" }]]) {
      const { http } = fake({
        [`https://www.captchatypers.com/captchaapi/GetCaptchaResponseJson.ashx?token=${secret}&action=GETTEXT&captchaid=182944727`]:
          {
            body,
          },
      });
      expect(await createImagetyperzSolver({ apiKey: secret, http }).poll("182944727")).toEqual({
        status: "pending",
        providerAttemptId: "182944727",
      });
    }
  });

  test.each([
    [401, "authentication"],
    [402, "insufficient_credits"],
    [429, "rate_limited"],
    [503, "provider_error"],
  ] as const)("HTTP %s is normalized without exposing its body", async (status, kind) => {
    const { http } = fake({
      "https://api.ninetile.io/v1/solves": {
        status,
        body: { secret, token: artifact, raw: "raw provider response" },
        headers: { "retry-after": "7" },
      },
    });
    const error = await createNinetileSolver({ apiKey: secret, http })
      .submit(descriptor)
      .catch((error) => error);
    expectSafeError(error, kind);
    if (status === 429) expect(error).toMatchObject({ options: { retryAfterMs: 7000 } });
  });

  test("malformed, oversized and incomplete responses never leak secrets or tokens", async () => {
    const cases = [
      { body: `raw provider response ${artifact} ${secret}` },
      { body: "x".repeat(256_001) },
      { body: { id: "solve-1", status: "solved", token: artifact, charged_usd: 0.001 } },
    ];
    for (const route of cases) {
      const { http } = fake({ "https://api.ninetile.io/v1/solves/solve-1?wait=5": route });
      const error = await createNinetileSolver({ apiKey: secret, http })
        .poll("solve-1")
        .catch((error) => error);
      expectSafeError(error, "invalid_response");
    }
  });

  test("transport failures are bounded and sanitized", async () => {
    const http: CaptchaFetch = async () => {
      throw new Error(`network down ${secret} ${artifact}`);
    };
    const error = await createCapmonsterSolver({ apiKey: secret, http })
      .submit({ ...descriptor, kind: "turnstile" })
      .catch((error) => error);
    expectSafeError(error, "timeout");
  });

  test("requiring an artifact never treats pending or failed provider states as success", () => {
    expect(() => requireCaptchaArtifact({ status: "pending", providerAttemptId: "solve-1" })).toThrow(
      CaptchaProviderError,
    );
    expect(() => requireCaptchaArtifact({ status: "failed", error: "provider_error" })).toThrow(CaptchaProviderError);
  });
});
