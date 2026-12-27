import { afterEach, expect, test } from "bun:test";
import { browser, createTestServer, joinByInvitation, seedOrg, signUp, type TestServer } from "./harness";

let t: TestServer;
afterEach(() => t.close());

type Created = { id: string; audience: { mode: string; userIds: string[]; roleIds: string[]; consultable: boolean } };

test("Criar agente restricted to nobody yet: only its creator, never the whole workspace", async () => {
  t = await createTestServer();
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId } = await seedOrg(owner);
  await joinByInvitation(t, owner, orgId, "bia@example.com");
  const org = `/api/app/organizations/${orgId}`;

  const res = await owner(`${org}/agents`, {
    json: { name: "Rex", handle: "rex", audience: { mode: "people", userIds: [] } },
  });
  expect(res.status).toBe(201);
  const rex = (await res.json()) as Created;
  expect(rex.audience).toEqual({ mode: "people", userIds: [], roleIds: [], consultable: false });

  // Someone not in the workspace drops out of the list: restricted to nobody yet, as Rex.
  const dropped = await owner(`${org}/agents`, {
    json: { name: "Leo", handle: "leo", audience: { mode: "people", userIds: ["not-a-member"] } },
  });
  expect(dropped.status).toBe(201);
  expect(((await dropped.json()) as Created).audience).toEqual(rex.audience);

  // Its roles refused (not the workspace's): no agent is made (ADR 0085 addendum of 2026-11-17), so its handle stays
  // free for the next try.
  const refused = await owner(`${org}/agents`, {
    json: { name: "Max", handle: "max", audience: { mode: "people", userIds: [], roleIds: [crypto.randomUUID()] } },
  });
  expect(refused.status).toBe(400);
  const { agents } = (await (await owner(`${org}/agents`)).json()) as { agents: { handle: string }[] };
  expect(agents.map((a) => a.handle)).not.toContain("max");
  const again = await owner(`${org}/agents`, {
    json: { name: "Max", handle: "max", audience: { mode: "people", userIds: [] } },
  });
  expect(again.status).toBe(201);
  expect(((await again.json()) as Created).audience).toEqual(rex.audience);
});

test("a new agent is its creator's alone until they share it, and theirs alone again once they take it back", async () => {
  t = await createTestServer();
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId, channelId } = await seedOrg(owner);
  const bia = await joinByInvitation(t, owner, orgId, "bia@example.com");
  const org = `/api/app/organizations/${orgId}`;
  await bia(`${org}/channels/${channelId}/join`, { json: {} });

  const res = await owner(`${org}/agents`, { json: { name: "Rex", handle: "rex" } });
  expect(res.status).toBe(201);
  const rex = (await res.json()) as Created;
  expect(rex.audience).toEqual({ mode: "owner", userIds: [], roleIds: [], consultable: false });
  await owner(`${org}/channels/${channelId}/members`, { json: { agentId: rex.id } });

  type Listed = { id: string; listed: boolean; canTalk: boolean; canEdit: boolean; instructions: string };
  const seenBy = async (b: typeof owner) => {
    const { agents } = (await (await b(`${org}/agents`)).json()) as { agents: Listed[] };
    const row = agents.find((a) => a.id === rex.id);
    const team = (await (await b(`${org}/team`)).json()) as { agents: { id: string }[] };
    const sent = await b(`${org}/channels/${channelId}/messages`, { json: { body: "@rex oi" } });
    const { notices } = (await sent.json()) as { notices?: { code: string }[] };
    return {
      listed: row?.listed,
      canTalk: row?.canTalk,
      team: team.agents.some((a) => a.id === rex.id),
      page: (await b(`${org}/agents/${rex.id}`)).status,
      dm: (await b(`${org}/dms`, { json: { agentId: rex.id } })).status < 300,
      refused: notices?.map((n) => n.code) ?? [],
    };
  };
  const alone = { listed: false, canTalk: false, team: false, page: 404, dm: false, refused: ["audience.only"] };
  const answered = { listed: true, canTalk: true, team: true, page: 200, dm: true, refused: [] };
  expect(await seenBy(owner)).toEqual(answered);
  expect(await seenBy(bia)).toEqual(alone);
  // Bia can't share it with herself.
  const share = (b: typeof owner, mode: string) =>
    b(`${org}/agents/${rex.id}`, { method: "PATCH", json: { audience: { mode, userIds: [] } } });
  expect((await share(bia, "everyone")).status).toBe(403);

  expect((await share(owner, "everyone")).status).toBe(200);
  expect(await seenBy(bia)).toEqual(answered);
  expect((await share(owner, "owner")).status).toBe(200);
  // The conversation she had with it stays hers to read.
  expect(await seenBy(bia)).toEqual({ ...alone, dm: true });
});

test("with nobody answering for it a new agent answers everyone, and a template's team only whoever made it, or whom they said", async () => {
  t = await createTestServer();
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId } = await seedOrg(owner);
  const org = `/api/app/organizations/${orgId}`;
  const nobodys = await owner(`${org}/agents`, { json: { name: "Rex", handle: "rex", ownerUserId: null } });
  expect(((await nobodys.json()) as Created).audience.mode).toBe("everyone");

  const modes = async (id: string, json: Record<string, unknown>) => {
    const list = async () => ((await (await owner(`${org}/agents`)).json()) as { agents: Created[] }).agents;
    const before = new Set((await list()).map((a) => a.id));
    const made = await owner(`${org}/team-templates/${id}/use`, { json });
    expect(((await made.json()) as { state: string }).state).toBe("created");
    return new Set((await list()).filter((a) => !before.has(a.id)).map((a) => a.audience.mode));
  };
  expect(await modes("clinic", {})).toEqual(new Set(["owner"]));
  expect(await modes("store", { audience: { mode: "everyone", userIds: [] } })).toEqual(new Set(["everyone"]));
});

test("the phone app sends everyone without asking: it counts as left out until it says the person chose it", async () => {
  t = await createTestServer();
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId } = await seedOrg(owner);
  const make = async (handle: string, json: Record<string, unknown>) => {
    const res = await owner(`/api/app/organizations/${orgId}/agents`, {
      json: { name: handle, handle, ...json },
      headers: { "x-agentes-client": "mobile" },
    });
    expect(res.status).toBe(201);
    return ((await res.json()) as Created).audience;
  };
  const everyone = { mode: "everyone", userIds: [] };
  expect(await make("um", { audience: everyone })).toMatchObject({ mode: "owner", consultable: false });
  expect((await make("dois", { audience: everyone, audienceChosen: true })).mode).toBe("everyone");
  expect((await make("tres", { audience: { mode: "people", userIds: [] } })).mode).toBe("people");
});
