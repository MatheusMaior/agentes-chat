import { afterAll, beforeAll, expect, test } from "bun:test";
import { createFakeVoiceService, type FakeVoiceService, userTopic } from "@agenteschat/adapters";
import { and, eq, schema } from "@agenteschat/db";
import {
  applyVoiceEvents,
  type CallsEngine,
  createArtifact,
  endCall,
  forgetVoiceConfig,
  insertMessage,
} from "@agenteschat/engine";
import {
  type Browser,
  browser,
  createTestServer,
  joinByInvitation,
  listen,
  ORIGIN,
  seedOrg,
  signUp,
  type TestServer,
} from "./harness";

/**
 * Someone brought into a direct conversation's call who isn't in it: they get the call while it is live, and nothing of
 * the conversation on any route, socket, topic or push, then or after. Everything kept there says SECRET.
 */

let t: TestServer;
let voice: FakeVoiceService;
let owner: Browser;
let guest: Browser;
let org: Awaited<ReturnType<typeof seedOrg>>;
const id = { owner: "", guest: "", dm: "", call: "", message: "", file: "", recording: "" };
/** Everything the server sent the guest's own topic, from before they were rung to the end. */
const heard: string[] = [];

const api = (path: string) => `/api/app/organizations/${org.orgId}${path}`;
const calls = () => t.engine.calls as CallsEngine;
const errorCode = async (res: Response) => ((await res.json()) as { error: { code: string } }).error.code;
const meOf = async (b: Browser) =>
  ((await (await b("/api/auth/get-session")).json()) as { user: { id: string } }).user.id;
const arrive = (userId: string) =>
  applyVoiceEvents(calls(), [
    {
      id: crypto.randomUUID(),
      type: "participant",
      callId: id.call,
      identity: `u:${userId}`,
      joined: true,
      at: `${new Date().toISOString().slice(0, 19)}Z`,
    },
  ]);

beforeAll(async () => {
  forgetVoiceConfig();
  voice = createFakeVoiceService({ guests: true });
  t = await createTestServer({ env: { ALLOW_SIGNUP: "true" }, voice });
  owner = browser(t);
  await signUp(owner, "owner@example.com");
  org = await seedOrg(owner);
  guest = await joinByInvitation(t, owner, org.orgId, "guest@example.com");
  id.owner = await meOf(owner);
  id.guest = await meOf(guest);
  const phone = { platform: "ios" as const, token: "tok", locale: "en", appVersion: "1.0.0" };
  await t.db.insert(schema.pushDevices).values({ userId: id.guest, ...phone });
  t.adapters.pubsub.subscribe(userTopic(org.orgId, id.guest), (e) => void heard.push(JSON.stringify(e)));

  const { channelId } = (await (await owner(api("/dms"), { json: { agentId: org.agentId } })).json()) as {
    channelId: string;
  };
  id.dm = channelId;
  const posted = await owner(api(`/channels/${id.dm}/messages`), { json: { body: "SECRET message on the offer" } });
  id.message = ((await posted.json()) as { id: string }).id;
  if (!t.engine.artifacts) throw new Error("no files here");
  const file = await createArtifact(t.engine.artifacts, { type: "person", userId: id.owner }, org.orgId, {
    title: "SECRET file",
    channelId: id.dm,
    content: { kind: "document", markdown: "SECRET lines of a file" },
  });
  id.file = file.id;
  await t.drain();

  const started = await owner(api(`/channels/${id.dm}/call`), { json: { clientId: "c1" } });
  id.call = ((await started.json()) as { call: { id: string } }).call.id;
  await arrive(id.owner);
  await applyVoiceEvents(calls(), [
    {
      id: "said",
      type: "utterances",
      callId: id.call,
      items: [{ speaker: `u:${id.owner}`, startMs: 1000, endMs: 2000, text: "SECRET said aloud", lang: "en" }],
    },
  ]);
  await t.db
    .update(schema.calls)
    .set({ stageAgentId: org.agentId, stageFileId: id.file })
    .where(eq(schema.calls.id, id.call));
});
afterAll(() => t.close());

/** Every route of the app's API that takes the ids given, filled with them; `q` for those that search. */
async function routes(ids: Record<string, string>, method: (m: string) => boolean) {
  const doc = (await (await t.app.request("/api/openapi.json")).json()) as { paths: Record<string, object> };
  return Object.entries(doc.paths).flatMap(([path, operations]) => {
    const params = [...path.matchAll(/\{(\w+)\}/g)].map(([, name]) => name ?? "");
    if (!path.startsWith("/app/organizations/{orgId}") || params.some((p) => !ids[p])) return [];
    const filled = `/api${path.replace(/\{(\w+)\}/g, (_, name: string) => ids[name] ?? "")}`;
    return Object.keys(operations)
      .filter(method)
      .map((m) => ({
        method: m.toUpperCase(),
        path,
        url: `${filled}?q=SECRET&query=SECRET`,
        named: params.length > 1,
      }));
  });
}

const known = () => ({
  orgId: org.orgId,
  agentId: org.agentId,
  userId: id.owner,
  channelId: id.dm,
  callId: id.call,
  messageId: id.message,
  threadId: id.message,
  artifactId: id.file,
  id: id.dm,
  recordingId: id.recording || crypto.randomUUID(),
});

/** The reading routes that tell this person something of what the conversation keeps. */
async function leaks(b: Browser) {
  const out: string[] = [];
  for (const { path, url } of await routes(known(), (m) => m === "get")) {
    const res = await b(url);
    expect([path, res.status]).not.toEqual([path, 429]);
    if ((await res.text()).includes("SECRET")) out.push(path.replace("/app/organizations/{orgId}", ""));
  }
  return out;
}

const invite = (b: Browser, userId: string) => b(api(`/calls/${id.call}/people`), { json: { userId } });

test("the app hears that guests can be brought in only where the voice service can keep them apart", async () => {
  expect(await (await owner(api("/calls/available"))).json()).toEqual({
    available: true,
    recording: true,
    guests: true,
    ownAi: false,
    agentCalls: false,
  });
});

test("before they are brought in the call is nothing to them; rung, their phone names who calls and opens the call", async () => {
  expect((await guest(api(`/calls/${id.call}`))).status).toBe(404);
  expect((await guest(api(`/calls/${id.call}/token`), { json: {} })).status).toBe(404);
  const view = (await (await invite(owner, id.guest)).json()) as { participants: { id: string; guest?: true }[] };
  expect(view.participants.find((p) => p.id === id.guest)?.guest).toBe(true);
  await t.drain();
  const push = t.push.sent.find((m) => m.data.kind === "call_incoming");
  expect(push?.title).toStartWith("owner ");
  expect(push?.data).toMatchObject({ callId: id.call });
  expect(JSON.stringify(push)).not.toContain(id.dm);
});

test("in the call: what the call needs answers them, and every other route tells them nothing", async () => {
  expect((await guest(api(`/calls/${id.call}/token`), { json: {} })).status).toBe(200);
  await arrive(id.guest);
  const view = (await (await guest(api(`/calls/${id.call}`))).json()) as Record<string, unknown>;
  expect(view).toMatchObject({ id: id.call, guest: true, work: null });
  expect(((await (await guest(api("/calls/live"))).json()) as { id: string }[]).map((c) => c.id)).toEqual([id.call]);
  expect(await leaks(guest)).toEqual([]);
  // The same sweep as someone of the conversation finds what is kept there, in each of its places.
  expect(await leaks(owner)).toEqual(
    expect.arrayContaining([
      "/channels/{channelId}/messages",
      "/artifacts/{artifactId}",
      "/calls/{callId}/transcript",
      "/search",
    ]),
  );
});

test("a guest changes nothing in the conversation and brings, records and removes nobody", async () => {
  const refused = async (path: string, init: Parameters<Browser>[1]) => {
    const res = await guest(api(path), init);
    return [res.status, await errorCode(res)];
  };
  const inCall = `/calls/${id.call}`;
  const as = { recordingId: crypto.randomUUID() };
  expect(await refused(`${inCall}/people`, { json: { userId: id.owner } })).toEqual([403, "call.guest_invite"]);
  expect(await refused(`${inCall}/agents`, { json: { agentId: org.agentId } })).toEqual([403, "call.guest_invite"]);
  expect(await refused(`${inCall}/agents/${org.agentId}`, { method: "DELETE" })).toEqual([403, "call.guest_invite"]);
  expect(await refused(`${inCall}/recordings`, { json: {} })).toEqual([403, "recording.guest"]);
  expect(await refused(`${inCall}/recordings/${as.recordingId}`, { method: "DELETE" })).toEqual([
    403,
    "recording.guest",
  ]);
  expect((await refused(`${inCall}/people/${id.owner}`, { method: "DELETE" }))[0]).toBe(403);
  expect((await refused(`${inCall}/people/${id.owner}/mute`, { json: {} }))[0]).toBe(403);
  expect((await refused(`/channels/${id.dm}/messages`, { json: { body: "hello" } }))[0]).toBe(403);
  expect((await refused(`/messages/${id.message}/reactions`, { json: { reaction: "👍" } }))[0]).toBeGreaterThan(402);
  // Whatever else writes to that conversation, its messages, files or this call: refused, telling nothing.
  const theirs = new Set(["token", "leave", "decline", "activity", "media", "steps", "quiet", "screen", "call"]);
  for (const { method, path, url } of await routes(known(), (m) => m !== "get")) {
    if (!/\{(channelId|callId|messageId|artifactId|threadId)\}/.test(path)) continue;
    if (theirs.has(path.split("/").at(-1) ?? "")) continue;
    const res = await guest(url, { method, json: {} });
    expect([method, path, res.status >= 400, (await res.text()).includes("SECRET")]).toEqual([
      method,
      path,
      true,
      false,
    ]);
  }
});

test("a guest's socket can't follow the conversation, and what is written there never reaches them", async () => {
  const server = listen(t);
  const frames: string[] = [];
  const ws = new WebSocket(`ws://127.0.0.1:${server.port}/api/ws?orgId=${org.orgId}`, {
    headers: { origin: ORIGIN, cookie: guest.cookie() },
  } as unknown as string[]);
  ws.onmessage = (e) => void frames.push(String(e.data));
  const until = async (text: string) => {
    for (let i = 0; i < 200 && !frames.some((f) => f.includes(text)); i++) await Bun.sleep(20);
    expect(frames.join("\n")).toContain(text);
  };
  await until("ready");
  ws.send(JSON.stringify({ type: "subscribe", channelId: id.dm }));
  await until("forbidden");
  await owner(api(`/channels/${id.dm}/messages`), { json: { body: "SECRET written during the call" } });
  await owner(api(`/calls/${id.call}/media`), { json: { micOn: true, cameraOn: false, screenOn: false } });
  await until("call.updated");
  expect(frames.join("\n")).not.toContain("SECRET");
  ws.close();
  await Promise.race([server.stop(true), Bun.sleep(500)]);
});

test("the call's recording names its guests, from their ring to after they left, and nobody else of the workspace", async () => {
  const other = await joinByInvitation(t, owner, org.orgId, "other@example.com");
  const otherId = await meOf(other);
  expect((await owner(api(`/calls/${id.call}/recordings`), { json: {} })).status).toBe(202);
  const named = async () => {
    const res = await t.app.request("/api/recorder/v1/session", {
      headers: { authorization: `Bearer ${voice.recordings[0]?.token}` },
    });
    const { people } = (await res.json()) as { people: { id: string; name: string }[] };
    return Object.fromEntries(people.map((p) => [p.id, p.name.split(" ")[0]]));
  };
  expect(await named()).toEqual({ [id.owner]: "owner", [id.guest]: "guest" });
  expect((await guest(api(`/calls/${id.call}/leave`), { json: {} })).status).toBeLessThan(300);
  expect((await invite(owner, otherId)).status).toBe(200);
  expect(await named()).toEqual({ [id.owner]: "owner", [id.guest]: "guest", [otherId]: "other" });
});

test("once it ends the call is gone for them, with its recap, its recording and its transcript", async () => {
  await endCall(calls(), id.call, "empty");
  const [recording] = await t.db
    .insert(schema.callRecordings)
    .values({ orgId: org.orgId, callId: id.call, state: "ready", startedByUserId: id.owner, artifactId: id.file })
    .returning();
  id.recording = recording?.id ?? "";
  const recap = await insertMessage(t.db, {
    orgId: org.orgId,
    channelId: id.dm,
    author: { type: "agent", agentId: org.agentId, runId: crypto.randomUUID(), hop: 0 },
    body: "SECRET recap of the call",
  });
  await t.db.update(schema.calls).set({ recapMessageId: recap.id }).where(eq(schema.calls.id, id.call));
  id.message = recap.id;
  await t.drain();
  expect((await guest(api(`/calls/${id.call}`))).status).toBe(404);
  expect((await guest(api(`/calls/${id.call}/token`), { json: {} })).status).toBe(404);
  expect((await guest(api(`/calls/${id.call}/transcript`))).status).toBe(404);
  expect((await guest(api(`/calls/${id.call}/recap/tasks`), { json: {} })).status).toBeGreaterThan(402);
  expect(await (await guest(api("/calls/live"))).json()).toEqual([]);
  expect(await leaks(guest)).toEqual([]);
  // They hear the call end on their own topic, and nothing they ever heard there was the conversation's.
  expect(heard.some((e) => e.includes("call.ended"))).toBe(true);
  expect(heard.some((e) => e.includes("SECRET"))).toBe(false);
  expect(JSON.stringify(t.push.sent)).not.toContain("SECRET");
  const notices = await t.db
    .select()
    .from(schema.notifications)
    .where(and(eq(schema.notifications.orgId, org.orgId), eq(schema.notifications.userId, id.guest)));
  expect(JSON.stringify(notices)).not.toContain("SECRET");
  expect(JSON.stringify(notices)).not.toContain(id.dm);
});
