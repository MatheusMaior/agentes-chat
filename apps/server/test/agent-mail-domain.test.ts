import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { createFakeMillionSend } from "@agenteschat/adapters";
import { schema } from "@agenteschat/db";
import { setAgentMailServer } from "@agenteschat/engine";
import { type Browser, browser, createTestServer, joinByInvitation, seedOrg, signUp, type TestServer } from "./harness";

/** A workspace's own domain for its agents' email over HTTP (ADR 0333); what it does is in the engine's tests. */

let t: TestServer;
let owner: Browser;
let member: Browser;
let path: string;
let ms: ReturnType<typeof createFakeMillionSend>;

beforeAll(async () => {
  t = await createTestServer({ env: { ALLOW_SIGNUP: "true" } });
  owner = browser(t);
  await signUp(owner, "owner@acme.test");
  const { orgId } = await seedOrg(owner);
  member = await joinByInvitation(t, owner, orgId, "member@acme.test");
  path = `/api/app/organizations/${orgId}/email/domain`;
});
beforeEach(() => {
  ms = createFakeMillionSend();
  setAgentMailServer(ms.mail, null, { orgs: null, appHost: "chat.example.net", dns: ms.resolver });
});
afterAll(async () => {
  setAgentMailServer(null);
  await t.close();
});

const answer = async (res: Response) => ({
  status: res.status,
  body: (await res.json()) as {
    domain: { state: string; inUse: boolean; records: Parameters<typeof ms.publish>[0] } | null;
    error?: { code: string; params?: Record<string, unknown> };
  },
});

test("asked for, its records added, used, stopped and removed", async () => {
  expect(await answer(await owner(path))).toEqual({ status: 200, body: { domain: null } });
  const added = await answer(await owner(path, { json: { domain: "Example.org" } }));
  expect(added.status).toBe(200);
  expect(added.body.domain).toMatchObject({
    domain: "example.org",
    state: "pending",
    inUse: false,
    moving: 0,
    zone: "example.org",
    checkedAt: expect.any(String),
    expiresAt: expect.any(String),
  });
  const early = await answer(await owner(path, { method: "PATCH", json: { inUse: true } }));
  expect([early.status, early.body.error?.code]).toEqual([409, "agent_mail.domain_not_ready"]);
  ms.publish(added.body.domain?.records ?? []);
  // A look counts for ten seconds, the one that made the records too.
  await t.db.update(schema.agentMailDomains).set({ checkedAt: null });
  expect((await answer(await owner(`${path}/check`, { json: {} }))).body.domain?.state).toBe("ready");
  const used = await answer(await owner(path, { method: "PATCH", json: { inUse: true } }));
  expect(used.body.domain).toMatchObject({ inUse: true });
  expect((await answer(await owner(path, { method: "PATCH", json: { inUse: false } }))).body.domain?.inUse).toBe(false);
  expect(await answer(await owner(path, { method: "DELETE" }))).toEqual({ status: 200, body: { domain: null } });
  const log = await t.db.select().from(schema.auditLog);
  expect(log.filter((row) => row.action === "workspace.email_domain_changed").map((row) => row.details.op)).toEqual([
    "added",
    "used",
    "stopped",
    "removed",
  ]);
});

test("refused with a code and what to do instead, only for who configures, and not there without agents' email", async () => {
  ms.dns.mx.set("example.edu", [{ host: "mx.mail.example.info", priority: 1 }]);
  const elsewhere = await answer(await owner(path, { json: { domain: "example.edu" } }));
  expect([elsewhere.status, elsewhere.body.error]).toMatchObject([
    409,
    { code: "agent_mail.domain_has_email", params: { suggestion: "agents.example.edu" } },
  ]);
  const wrong = await answer(await owner(path, { json: { domain: "agents.example.com" } }));
  expect([wrong.status, wrong.body.error?.code]).toEqual([400, "agent_mail.domain_invalid"]);
  const calls = [
    () => member(path),
    () => member(path, { json: { domain: "example.org" } }),
    () => member(`${path}/check`, { json: {} }),
    () => member(path, { method: "PATCH", json: { inUse: true } }),
    () => member(path, { method: "DELETE" }),
  ];
  for (const call of calls) expect((await call()).status).toBe(403);
  setAgentMailServer(null);
  const off = await answer(await owner(path));
  expect([off.status, off.body.error?.code]).toEqual([404, "agent_mail.off"]);
});
