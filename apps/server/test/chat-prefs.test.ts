import { afterEach, beforeEach, expect, test } from "bun:test";
import { browser, createTestServer, joinByInvitation, seedOrg, signUp, type TestServer } from "./harness";

let t: TestServer;
beforeEach(async () => {
  t = await createTestServer({ reply: () => ({ chunks: ["ok"] }), env: { ALLOW_SIGNUP: "true" } });
});
afterEach(() => t.close());

type Me = { organizations: { id: string; chatPrefs?: Record<string, string | boolean> }[] };

test("how conversations look: only what the person chose, each person's own, merged key by key", async () => {
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId } = await seedOrg(owner);
  const prefsOf = async (b: typeof owner) =>
    ((await (await b("/api/app/me")).json()) as Me).organizations.find((o) => o.id === orgId)?.chatPrefs;
  const put = (b: typeof owner, json: Record<string, string | boolean>) =>
    b(`/api/app/organizations/${orgId}/me/chat`, { method: "PUT", json });

  expect(await prefsOf(owner)).toEqual({});

  const first = await put(owner, { dmStyle: "compact" });
  expect(first.status).toBe(200);
  expect(await first.json()).toEqual({ dmStyle: "compact" });
  expect(await (await put(owner, { channelTone: "strong", openAt: "read" })).json()).toEqual({
    dmStyle: "compact",
    channelTone: "strong",
    openAt: "read",
  });
  expect(await prefsOf(owner)).toEqual({ dmStyle: "compact", channelTone: "strong", openAt: "read" });

  const member = await joinByInvitation(t, owner, orgId, "member@example.com");
  expect(await prefsOf(member)).toEqual({});

  expect((await put(owner, { dmStyle: "wide" })).status).toBe(400);
  expect(await prefsOf(owner)).toEqual({ dmStyle: "compact", channelTone: "strong", openAt: "read" });

  // Tamanho do texto: one of the steps, kept beside the looks, each person's own.
  expect((await put(owner, { textSize: "huge" })).status).toBe(400);
  expect(await (await put(owner, { textSize: "xl" })).json()).toEqual({
    dmStyle: "compact",
    channelTone: "strong",
    openAt: "read",
    textSize: "xl",
  });
  expect((await prefsOf(owner))?.textSize).toBe("xl");
  expect(await prefsOf(member)).toEqual({});

  // I can return to neutral bubbles in channels without losing my DM color or text size.
  expect((await put(owner, { channelTone: "ink", dmTone: "light" })).status).toBe(200);
  expect(await prefsOf(owner)).toMatchObject({ channelTone: "ink", dmTone: "light", textSize: "xl" });
  expect((await put(owner, { channelTone: "other" })).status).toBe(400);
  expect((await prefsOf(owner))?.channelTone).toBe("ink");

  // Full messages is a boolean, saved per person and merged with the other choices.
  expect((await put(owner, { fullMessages: "true" })).status).toBe(400);
  expect((await put(owner, { fullMessages: true })).status).toBe(200);
  expect((await prefsOf(owner))?.fullMessages).toBe(true);
  // Requests kept in their messages: only a boolean, kept as chosen.
  expect((await put(owner, { dockRequests: "no" })).status).toBe(400);
  expect((await put(owner, { dockRequests: false })).status).toBe(200);
  expect((await prefsOf(owner))?.dockRequests).toBe(false);
  expect((await prefsOf(owner))?.textSize).toBe("xl");
  expect(await prefsOf(member)).toEqual({});
  expect((await put(owner, { fullMessages: false })).status).toBe(200);
  expect((await prefsOf(owner))?.fullMessages).toBe(false);

  // The conversation's width: one of the steps, and saving it again changes nothing.
  expect((await put(owner, { width: "huge" })).status).toBe(400);
  const narrowed = await (await put(owner, { width: "narrow" })).json();
  expect(narrowed).toMatchObject({ width: "narrow", textSize: "xl" });
  expect(await (await put(owner, { width: "narrow" })).json()).toEqual(narrowed);

  const stranger = browser(t);
  await signUp(stranger, "stranger@example.com");
  expect((await put(stranger, { dmStyle: "left" })).status).toBe(403);
});

test("the wiki map's view: each person's own, in each workspace, only a known view", async () => {
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId } = await seedOrg(owner);
  const member = await joinByInvitation(t, owner, orgId, "member@example.com");
  // The owner is also a member of a second person's workspace.
  const bea = browser(t);
  await signUp(bea, "bea@example.com");
  const { orgId: otherOrg } = await seedOrg(bea);
  await joinByInvitation(t, bea, otherOrg, "owner@example.com", { as: owner });
  const prefsOf = async (b: typeof owner, id: string) =>
    ((await (await b("/api/app/me")).json()) as Me).organizations.find((o) => o.id === id)?.chatPrefs;
  const put = (b: typeof owner, id: string, json: Record<string, string>) =>
    b(`/api/app/organizations/${id}/me/chat`, { method: "PUT", json });

  expect((await put(owner, orgId, { wikiView: "town" })).status).toBe(200);
  expect((await put(owner, orgId, { wikiView: "spiral" })).status).toBe(400);
  expect((await prefsOf(owner, orgId))?.wikiView).toBe("town");
  expect(await prefsOf(owner, otherOrg)).toEqual({});
  expect(await prefsOf(member, orgId)).toEqual({});
});

test("where the unread starts is in the channel list, and reading moves it", async () => {
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId } = await seedOrg(owner);
  type Channels = { channels: { id: string; lastReadAt: string | null }[] };
  const list = async () =>
    ((await (await owner(`/api/app/organizations/${orgId}/channels`)).json()) as Channels).channels;
  const before = (await list())[0];
  if (!before?.lastReadAt) throw new Error("no read position");
  await Bun.sleep(5);
  const read = await owner(`/api/app/organizations/${orgId}/channels/${before.id}/read`, { method: "POST", json: {} });
  expect(read.status).toBe(204);
  const after = (await list()).find((c) => c.id === before.id);
  expect(Date.parse(after?.lastReadAt ?? "")).toBeGreaterThan(Date.parse(before.lastReadAt));
});
