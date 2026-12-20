import { afterAll, beforeAll, expect, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import { type Browser, browser, createTestServer, joinByInvitation, seedOrg, signUp, type TestServer } from "./harness";

let t: TestServer;
let owner: Browser;
let member: Browser;
let orgId: string;

beforeAll(async () => {
  t = await createTestServer({ env: { ALLOW_SIGNUP: "true" } });
  owner = browser(t);
  await signUp(owner, "owner@acme.test");
  ({ orgId } = await seedOrg(owner));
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

test("an unknown cancellation is a tenant-scoped not-found, never a success", async () => {
  const response = await owner(`/api/app/organizations/${orgId}/captcha/${crypto.randomUUID()}/cancel`, {
    method: "POST",
    json: {},
  });
  expect(response.status).toBe(404);
});

test("an unauthenticated request cannot read workspace policy or usage", async () => {
  const response = await browser(t)(`/api/app/organizations/${orgId}/captcha`);
  expect(response.status).toBe(401);
});
