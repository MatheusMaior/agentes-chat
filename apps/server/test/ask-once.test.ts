import { afterEach, beforeEach, expect, test } from "bun:test";
import { browser, createTestServer, joinByInvitation, seedOrg, signUp, type TestServer } from "./harness";

/** "Ask once" on the post: an agent outside the channel answers that message without joining it. */

let t: TestServer;
beforeEach(async () => {
  t = await createTestServer({ reply: () => ({ chunks: ["Too many pictures."] }) });
});
afterEach(() => t.close());

type MessageJson = { author: { type: string; id: string } };

test("askOnce gets an answer from an agent outside the channel, for who could add it there", async () => {
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId, agentId } = await seedOrg(owner);
  const at = (as: typeof owner) => (path: string, init?: Parameters<typeof owner>[1]) =>
    as(`/api/app/organizations/${orgId}${path}`, init);
  const api = at(owner);
  // A channel @dev isn't in.
  const launch = (await (await api("/channels", { json: { name: "launch" } })).json()) as { id: string };
  const answers = async () => {
    await t.drain();
    const read = await api(`/channels/${launch.id}/messages`);
    return ((await read.json()) as { messages: MessageJson[] }).messages.filter((m) => m.author.id === agentId).length;
  };
  const json = { body: "@dev why is this page slow?", askOnce: [agentId] };

  const member = await joinByInvitation(t, owner, orgId, "bia@example.com");
  await at(member)(`/channels/${launch.id}/join`, { json: {} });
  expect((await at(member)(`/channels/${launch.id}/messages`, { json })).status).toBe(403);
  expect(await answers()).toBe(0);

  expect((await api(`/channels/${launch.id}/messages`, { json })).status).toBe(201);
  expect(await answers()).toBe(1);
  await api(`/channels/${launch.id}/messages`, { json: { body: "@dev and now?" } });
  expect(await answers()).toBe(1);
  const { members } = (await (await api(`/channels/${launch.id}/members`)).json()) as { members: { id: string }[] };
  expect(members.map((m) => m.id)).not.toContain(agentId);
});
