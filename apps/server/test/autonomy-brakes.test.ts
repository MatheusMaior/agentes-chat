import { afterEach, expect, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import { costlyGate } from "@agenteschat/engine";
import { browser, createTestServer, joinByInvitation, seedOrg, signUp, type TestServer } from "./harness";

/** Autonomy brakes over the API (ADR 0131): an agent's `brakes`, and a proposal card decided by its person. */

let t: TestServer;
afterEach(() => t.close());

type Brakes = {
  costly: string;
  maxUnrequested: number;
  callAgents: string;
  callAgentIds: string[];
  never: string[];
  callPeople: boolean;
};

test("an agent's brakes: defaults on the agent, given on create, merged on PATCH, and a proposal decided only by who may", async () => {
  t = await createTestServer();
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId } = await seedOrg(owner);
  const bia = await joinByInvitation(t, owner, orgId, "bia@example.com");
  const org = `/api/app/organizations/${orgId}`;
  const created = (await (await owner(`${org}/agents`, { json: { name: "Ada", handle: "ada" } })).json()) as {
    id: string;
    brakes: Brakes;
  };
  expect(created.brakes).toMatchObject({ costly: "go", maxUnrequested: 2, callAgents: "all", callPeople: true });
  const braked = (await (
    await owner(`${org}/agents`, {
      json: { name: "Rui", handle: "rui", brakes: { callAgents: "some", callAgentIds: [created.id] } },
    })
  ).json()) as { brakes: Brakes };
  expect(braked.brakes).toMatchObject({ callAgents: "some", callAgentIds: [created.id] });
  // A member who may create agents still can't set brakes: that's for who manages agents.
  const makers = await owner(`${org}/roles`, { json: { name: "Makers", permissions: ["create_agents"] } });
  const biaId = ((await (await bia("/api/app/me")).json()) as { user: { id: string } }).user.id;
  await owner(`${org}/members/${biaId}/roles`, {
    method: "PUT",
    json: { roleIds: [((await makers.json()) as { id: string }).id] },
  });
  const refused = await bia(`${org}/agents`, { json: { name: "Edu", handle: "edu", brakes: { callAgents: "none" } } });
  expect(refused.status).toBe(403);
  expect(await refused.text()).toContain("brakes");
  expect((await bia(`${org}/agents`, { json: { name: "Edu", handle: "edu" } })).status).toBe(201);

  const patched = await owner(`${org}/agents/${created.id}`, {
    method: "PATCH",
    json: { brakes: { callAgents: "none", maxUnrequested: 5, callPeople: false } },
  });
  expect(patched.status).toBe(200);
  const again = await owner(`${org}/agents/${created.id}`, { method: "PATCH", json: { brakes: { costly: "ask" } } });
  expect(((await again.json()) as { brakes: Brakes }).brakes).toMatchObject({
    costly: "ask",
    maxUnrequested: 5,
    callAgents: "none",
    callPeople: false,
  });

  // A run nobody asked for wants to install packages: the card is for the agent's owner.
  await t.db
    .update(schema.agents)
    .set({ autonomyBrakes: { costly: "ask" } })
    .where(eq(schema.agents.id, created.id));
  const [general] = await t.db.select().from(schema.channels).where(eq(schema.channels.orgId, orgId));
  if (!general) throw new Error("no channel");
  const triggerId = Bun.randomUUIDv7();
  const [run] = await t.db
    .insert(schema.agentRuns)
    .values({
      orgId,
      agentId: created.id,
      channelId: general.id,
      threadRootId: triggerId,
      triggerMessageId: triggerId,
      trigger: "mention",
      hop: 2,
      status: "running",
    })
    .returning();
  if (!run) throw new Error("no run");
  const at = { orgId, agentId: created.id, runId: run.id, channelId: general.id, threadRootId: triggerId };
  expect(
    (await costlyGate({ db: t.db }, at, { kind: "unattended", personId: null, reason: "agent" }, "install", "npm i"))
      ?.code,
  ).toBe("autonomy.needs_go");
  const [signal] = await t.db.select().from(schema.autonomySignals);
  if (!signal) throw new Error("no proposal");

  expect((await bia(`${org}/autonomy-proposals/${signal.id}`, { json: { decision: "go" } })).status).toBe(404);
  const decided = await owner(`${org}/autonomy-proposals/${signal.id}`, { json: { decision: "never" } });
  expect(decided.status).toBe(200);
  expect(await decided.json()).toEqual({ state: "never" });
  expect((await owner(`${org}/autonomy-proposals/${signal.id}`, { json: { decision: "go" } })).status).toBe(409);
  const list = (await (await owner(`${org}/agents`)).json()) as { agents: { id: string; brakes: Brakes }[] };
  expect(list.agents.find((a) => a.id === created.id)?.brakes.never).toEqual(["install"]);
});
