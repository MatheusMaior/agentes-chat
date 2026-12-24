import { afterAll, beforeAll, expect, test } from "bun:test";
import { channelTopic } from "@agenteschat/adapters";
import { eq, schema } from "@agenteschat/db";
import { type Browser, browser, createTestServer, joinByInvitation, seedOrg, signUp, type TestServer } from "./harness";

let t: TestServer;
let owner: Browser;
let member: Browser;
let orgId: string;
let channelId: string;

beforeAll(async () => {
  t = await createTestServer({ env: { ALLOW_SIGNUP: "true" } });
  owner = browser(t);
  await signUp(owner, "owner@acme.test");
  ({ orgId, channelId } = await seedOrg(owner));
  member = await joinByInvitation(t, owner, orgId, "member@acme.test");
});
afterAll(() => t.close());

test("workspace policy reads enabled/all-sites defaults with no operator blocklist or credentials", async () => {
  const response = await owner(`/api/app/organizations/${orgId}/captcha`);
  expect(response.status).toBe(200);
  const result = (await response.json()) as {
    policy: { enabled: boolean; domains: string[]; monthlyCapNanoUsd: number };
    usage: { capNanoUsd: number; attempts: number; spentNanoUsd: number };
  };
  expect(result.policy).toMatchObject({ enabled: true, domains: [], monthlyCapNanoUsd: 2_000_000_000 });
  expect(result.usage).toMatchObject({ capNanoUsd: 2_000_000_000, attempts: 0, spentNanoUsd: 0 });
  expect(JSON.stringify(result)).not.toContain("blockedDomains");
  expect(JSON.stringify(result)).not.toContain("sk-ant");
  expect(JSON.stringify(result)).not.toContain("P1_");
});

test("a workspace admin can opt out; a member can read but not configure", async () => {
  const memberWrite = await member(`/api/app/organizations/${orgId}/captcha`, {
    method: "PUT",
    json: { enabled: false },
  });
  expect(memberWrite.status).toBe(403);
  const response = await owner(`/api/app/organizations/${orgId}/captcha`, {
    method: "PUT",
    json: { enabled: false },
  });
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ enabled: false });
  const [policy] = await t.db.select().from(schema.captchaPolicies).where(eq(schema.captchaPolicies.orgId, orgId));
  expect(policy?.enabled).toBe(false);
});

test("a minimum score saved below the floor doesn't block turning automatic verification off", async () => {
  await t.db
    .update(schema.captchaPolicies)
    .set({ enabled: true, minimumScore: 0.5 })
    .where(eq(schema.captchaPolicies.orgId, orgId));
  const response = await owner(`/api/app/organizations/${orgId}/captcha`, {
    method: "PUT",
    json: { enabled: false },
  });
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ enabled: false, minimumScore: 0.9 });
});

test("an unknown cancellation is a tenant-scoped not-found, never a success", async () => {
  const response = await owner(`/api/app/organizations/${orgId}/captcha/${crypto.randomUUID()}/cancel`, {
    method: "POST",
    json: {},
  });
  expect(response.status).toBe(404);
});

test("a person's Cancel tells the run's conversation the verification was cancelled", async () => {
  await owner(`/api/app/organizations/${orgId}/channels/${channelId}/messages`, { json: { body: "@dev sign me up" } });
  const [run] = await t.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.channelId, channelId));
  if (!run) throw new Error("no run");
  const [attempt] = await t.db
    .insert(schema.captchaAttempts)
    .values({
      orgId,
      agentId: run.agentId,
      runId: run.id,
      origin: "https://example.com",
      pageUrl: "https://example.com/challenge",
      kind: "hcaptcha_standard",
      sitekey: "public-sitekey",
      challengeFingerprint: crypto.randomUUID(),
      policyVersion: 1,
      state: "policy_checked",
      deadlineAt: new Date(Date.now() + 60_000),
    })
    .returning();
  if (!attempt) throw new Error("no attempt");
  const heard: unknown[] = [];
  t.adapters.pubsub.subscribe(channelTopic(channelId), (e) => heard.push(e));
  const response = await owner(`/api/app/organizations/${orgId}/captcha/${attempt.id}/cancel`, {
    method: "POST",
    json: {},
  });
  expect(response.status).toBe(200);
  expect(heard.filter((e) => (e as { type: string }).type === "browser.captcha.updated")).toMatchObject([
    {
      type: "browser.captcha.updated",
      channelId,
      captcha: { attemptId: attempt.id, runId: run.id, agentId: run.agentId, phase: "cancelled" },
    },
  ]);
});

test("an unauthenticated request cannot read workspace policy or usage", async () => {
  const response = await browser(t)(`/api/app/organizations/${orgId}/captcha`);
  expect(response.status).toBe(401);
});
