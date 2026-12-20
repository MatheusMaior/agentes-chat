import { afterEach, beforeEach, expect, test } from "bun:test";
import { testConfig } from "@agenteschat/config";
import { type Database, schema } from "@agenteschat/db";
import { createTestDatabase } from "@agenteschat/db/testing";
import { createLogger } from "../src/logger";
import { createOperatorApp } from "../src/operator/app";

const TOKEN = "operator-captcha-test-token";
let db: Database;
let close: () => Promise<void>;
let orgId: string;
let agentId: string;

beforeEach(async () => {
  ({ db, close } = await createTestDatabase());
  const [org] = await db.insert(schema.organizations).values({ name: "Example" }).returning();
  if (!org) throw new Error("no workspace");
  const [agent] = await db
    .insert(schema.agents)
    .values({ orgId: org.id, name: "Browser", handle: "browser", model: "test-model" })
    .returning();
  if (!agent) throw new Error("no agent");
  orgId = org.id;
  agentId = agent.id;
});
afterEach(() => close());

function app() {
  return createOperatorApp(
    {
      db,
      config: testConfig({ PUBLIC_URL: "https://app.example.com" }),
      version: "test",
      log: createLogger("error"),
    },
    TOKEN,
  );
}
async function call(path: string, method = "GET", body?: unknown) {
  return app().request(`/api/operator/v1${path}`, {
    method,
    headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

async function attempt(state: "accepted" | "rejected" | "submitted") {
  await db.insert(schema.captchaAttempts).values({
    orgId,
    agentId,
    origin: "https://example.com",
    pageUrl: "https://example.com/challenge",
    kind: "hcaptcha_standard",
    sitekey: "public-sitekey",
    challengeFingerprint: crypto.randomUUID(),
    policyVersion: 1,
    provider: "ninetile",
    providerAttemptId: `provider-${crypto.randomUUID()}`,
    state,
    actualNanoUsd: state === "accepted" ? 1000 : 0,
    reservedNanoUsd: state === "submitted" ? 1_000_000 : 0,
    deadlineAt: new Date(Date.now() + 60_000),
    completedAt: state === "submitted" ? null : new Date(),
    reconciliationRequired: state === "submitted",
  });
}

test("policy defaults to all sites with the fixed allowance and a hidden empty blocklist", async () => {
  const response = await call("/captcha-policy");
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    defaultEnabled: true,
    allowanceNanoUsd: 2_000_000_000,
    optOutOrgIds: [],
    blockedDomains: [],
    changedAt: null,
  });
});

test("the operator blocklist and workspace opt-out persist without credentials in responses", async () => {
  const response = await call("/captcha-policy", "PUT", {
    defaultEnabled: true,
    blockedDomains: ["accounts.example.com", "https://checkout.example.com/sensitive"],
    allowanceNanoUsd: 2_000_000_000,
  });
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    defaultEnabled: true,
    newAttemptsStopped: true,
    cancellationRequested: false,
  });
  const orgResponse = await call(`/orgs/${orgId}/captcha-policy`, "PUT", {
    optOut: true,
    allowanceNanoUsd: 2_000_000_000,
  });
  expect(orgResponse.status).toBe(200);
  expect(await call("/captcha-policy").then((r) => r.json())).toMatchObject({
    optOutOrgIds: [orgId],
    blockedDomains: ["accounts.example.com", "https://checkout.example.com/sensitive"],
  });
  expect(JSON.stringify(await call("/captcha-policy").then((r) => r.json()))).not.toMatch(/token|user-agent|artifact/i);
});

test("analytics counts terminal outcomes separately and exposes no token or raw provider body", async () => {
  await attempt("accepted");
  await attempt("rejected");
  await attempt("submitted");
  const today = new Date().toISOString().slice(0, 10);
  const response = await call(`/analytics/captcha?from=${today}&to=${today}`);
  expect(response.status).toBe(200);
  const result = (await response.json()) as {
    totals: { attempts: number; accepted: number; rejected: number; pending: number; spendNanoUsd: number };
    groups: unknown[];
  };
  expect(result.totals).toMatchObject({ attempts: 3, accepted: 1, rejected: 1, pending: 1, spendNanoUsd: 1000 });
  expect(result.groups).toHaveLength(1);
  expect(JSON.stringify(result)).not.toContain("solution-artifact");
  expect(JSON.stringify(result)).not.toContain("Mozilla/test");
});

test("an invalid analytics range is a client error, not a secret-bearing server error", async () => {
  const response = await call("/analytics/captcha?from=2026-01-01&to=2099-01-01");
  expect(response.status).toBe(400);
});

test("reconciliation lists only the provider attempt and reservation metadata", async () => {
  await attempt("submitted");
  const response = await call("/captcha-reconciliation");
  expect(response.status).toBe(200);
  const rows = (await response.json()) as { orgId: string; provider: string; reservedNanoUsd: number }[];
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ orgId, provider: "ninetile", reservedNanoUsd: 1_000_000 });
  expect(JSON.stringify(rows)).not.toContain("solution-artifact");
});

test("the operator token is required for policy and analytics", async () => {
  const response = await app().request("/api/operator/v1/captcha-policy");
  expect(response.status).toBe(401);
});
