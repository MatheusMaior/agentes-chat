import { afterEach, expect, test } from "bun:test";
import { createFakeVoiceService, type FakeVoiceService, VoiceServiceError } from "@agenteschat/adapters";
import { schema } from "@agenteschat/db";
import { forgetVoiceConfig, listPushDevices, PHONE_CALLS_SINCE } from "@agenteschat/engine";
import { CAMERA_SCENES } from "@agenteschat/ui/camera/catalog";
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

/** Calls over HTTP (ADR 0298): the gates, CSRF, rate limits, and nothing at all without a voice service. */

let t: TestServer | undefined;
afterEach(async () => {
  await t?.close();
  t = undefined;
  forgetVoiceConfig();
});

async function start(voice: FakeVoiceService | null = createFakeVoiceService()) {
  forgetVoiceConfig();
  const server = await createTestServer({ env: { ALLOW_SIGNUP: "true" }, ...(voice ? { voice } : {}) });
  t = server;
  const owner = browser(server);
  await signUp(owner, "owner@example.com");
  const org = await seedOrg(owner);
  return { server, owner, ...org };
}

const errorCode = async (res: Response) => ((await res.json()) as { error: { code: string } }).error.code;
const callIn = (b: Browser, orgId: string, channelId: string) =>
  b(`/api/app/organizations/${orgId}/channels/${channelId}/call`, { json: { clientId: crypto.randomUUID() } });

test("with no voice service nothing shows and every call route answers call.unavailable", async () => {
  const { owner, orgId, channelId } = await start(null);
  const available = await owner(`/api/app/organizations/${orgId}/calls/available`);
  expect(await available.json()).toEqual({
    available: false,
    recording: false,
    guests: false,
    ownAi: false,
    agentCalls: false,
  });
  expect(await (await owner(`/api/app/organizations/${orgId}/calls/live`)).json()).toEqual([]);
  expect(await (await owner(`/api/app/organizations/${orgId}/calls/presence`)).json()).toEqual([]);
  const res = await callIn(owner, orgId, channelId);
  expect(res.status).toBe(409);
  expect(await errorCode(res)).toBe("call.unavailable");
  const voiceChannel = await owner(`/api/app/organizations/${orgId}/channels`, {
    json: { name: "standup", voice: true },
  });
  expect(voiceChannel.status).toBe(409);
  const id = crypto.randomUUID();
  for (const path of [`calls/${id}/token`, `calls/${id}/leave`, `calls/${id}/activity`]) {
    const r = await owner(`/api/app/organizations/${orgId}/${path}`, { json: {} });
    expect(await errorCode(r)).toBe("call.unavailable");
  }
});

test("calls/available says whether this workspace's agents speak on their own AI: only where the voice service lists it", async () => {
  const voice = createFakeVoiceService();
  const { owner, orgId } = await start(voice);
  const ownAi = async (ownAiOrgs?: "all" | string[]) => {
    voice.setConfig({ calls: "on", orgs: "all", ownAiOrgs });
    forgetVoiceConfig();
    const res = await owner(`/api/app/organizations/${orgId}/calls/available`);
    return ((await res.json()) as { ownAi: boolean }).ownAi;
  };
  expect(await ownAi()).toBe(false);
  expect(await ownAi([crypto.randomUUID()])).toBe(false);
  expect(await ownAi([orgId])).toBe(true);
  expect(await ownAi("all")).toBe(true);
});

test("agents may call people only where the voice service lists the workspace: the answer says so, and the person's switch shows there alone", async () => {
  const voice = createFakeVoiceService();
  const { owner, orgId } = await start(voice);
  const org = `/api/app/organizations/${orgId}`;
  const shown = async (query: string, init?: Parameters<typeof owner>[1]) =>
    (
      (await (await owner(`${org}/notification-prefs${query}`, init)).json()) as {
        categories: { id: string; on: boolean }[];
      }
    ).categories.find((c) => c.id === "agentCalls")?.on;
  const seen = async (agentCallOrgs?: "all" | string[], ownAiOrgs: "all" | string[] = "all") => {
    voice.setConfig({ calls: "on", orgs: "all", ownAiOrgs, agentCallOrgs });
    forgetVoiceConfig();
    const res = await owner(`${org}/calls/available`);
    return [((await res.json()) as { agentCalls: boolean }).agentCalls, await shown("?all=2")];
  };
  expect(await seen()).toEqual([false, undefined]);
  expect(await seen([crypto.randomUUID()])).toEqual([false, undefined]);
  expect(await seen("all", [])).toEqual([false, undefined]);
  expect(await seen([orgId])).toEqual([true, true]);
  expect(await seen("all")).toEqual([true, true]);
  // An app from before it has no words for it.
  expect([await shown(""), await shown("?all=1")]).toEqual([undefined, undefined]);
  const off = { method: "PUT", json: { category: "agentCalls", on: false } };
  expect(await shown("?all=2", off)).toBe(false);
  expect(await shown("?all=2")).toBe(false);
});

test("closing what an agent called about: only the person it called, whatever the call is now", async () => {
  const { server, owner, orgId, agentId, channelId } = await start();
  const me = ((await (await owner("/api/app/me")).json()) as { user: { id: string } }).user.id;
  const rung = async (personId: string) => {
    const [call] = await server.db
      .insert(schema.calls)
      .values({
        orgId,
        channelId,
        state: "ended",
        startedByAgentId: agentId,
        agentRing: {
          personId,
          reason: "Backup done",
          message: "The backup is done.",
          askedBy: null,
          matters: [],
          runId: crypto.randomUUID(),
          meta: {},
          rungAt: new Date().toISOString(),
        },
      })
      .returning();
    return `/api/app/organizations/${orgId}/calls/${call?.id}/agent-call`;
  };
  const mine = await rung(me);
  for (const closed of [true, false]) expect((await owner(mine, { method: "PUT", json: { closed } })).status).toBe(204);
  expect((await owner(mine, { method: "PUT", json: {} })).status).toBe(400);
  expect((await owner(await rung("someone-else"), { method: "PUT", json: { closed: true } })).status).toBe(404);
});

test("a call in a voice channel: start, the live list, an agent in, the transcript, leave", async () => {
  const voice = createFakeVoiceService();
  const { owner, orgId, agentId } = await start(voice);
  expect(await (await owner(`/api/app/organizations/${orgId}/calls/available`)).json()).toEqual({
    available: true,
    recording: true,
    guests: false,
    ownAi: false,
    agentCalls: false,
  });
  const made = await owner(`/api/app/organizations/${orgId}/channels`, { json: { name: "standup", voice: true } });
  expect(made.status).toBe(201);
  const room = (await made.json()) as { id: string; voice: boolean };
  expect(room.voice).toBe(true);
  const list = (await (await owner(`/api/app/organizations/${orgId}/channels`)).json()) as {
    channels: { id: string; voice: boolean }[];
  };
  expect(list.channels.find((c) => c.id === room.id)?.voice).toBe(true);
  const res = await callIn(owner, orgId, room.id);
  expect(res.status).toBe(200);
  const { call, join } = (await res.json()) as { call: { id: string; kind: string }; join: { kind: string } };
  expect(call.kind).toBe("channel");
  expect(join.kind).toBe("sfu");
  const live = (await (await owner(`/api/app/organizations/${orgId}/calls/live`)).json()) as { id: string }[];
  expect(live.map((c) => c.id)).toEqual([call.id]);
  const present = await (await owner(`/api/app/organizations/${orgId}/calls/presence`)).json();
  expect(present).toEqual([{ kind: "person", id: expect.any(String), channelId: room.id }]);
  await owner(`/api/app/organizations/${orgId}/channels/${room.id}/members`, { json: { agentId } });
  const invited = await owner(`/api/app/organizations/${orgId}/calls/${call.id}/agents`, { json: { agentId } });
  expect(invited.status).toBe(200);
  expect(voice.agentsIn.get(call.id)?.has(agentId)).toBe(true);
  const transcript = await owner(`/api/app/organizations/${orgId}/calls/${call.id}/transcript`);
  expect(await transcript.json()).toEqual({ items: [] });
  const agentPage = (await (await owner(`/api/app/organizations/${orgId}/agents/${agentId}`)).json()) as {
    voiceId: string | null;
    callLook: string;
  };
  expect(agentPage).toMatchObject({ voiceId: "v1", callLook: "calm" });
  const changed = await owner(`/api/app/organizations/${orgId}/agents/${agentId}`, {
    method: "PATCH",
    json: { voiceId: "v2", callLook: "expressive" },
  });
  expect(((await changed.json()) as { callLook: string }).callLook).toBe("expressive");
  const quieted = await owner(`/api/app/organizations/${orgId}/calls/${call.id}/agents/${agentId}/quiet`, {
    json: { quiet: true },
  });
  expect(quieted.status).toBe(200);
  expect(voice.quiet.has(`${call.id}:${agentId}`)).toBe(true);
  const unseen = await owner(`/api/app/organizations/${orgId}/calls/${call.id}/agents/${agentId}/screen`, {
    method: "DELETE",
  });
  expect(unseen.status).toBe(200);
  expect(voice.shared).toEqual([{ callId: call.id, agentId, on: false }]);
  const out = await owner(`/api/app/organizations/${orgId}/calls/${call.id}/people/someone-else`, { method: "DELETE" });
  expect(out.status).toBe(200);
  expect(voice.removed).toEqual([{ callId: call.id, identity: "u:someone-else" }]);
  const muted = await owner(`/api/app/organizations/${orgId}/calls/${call.id}/people/someone-else/mute`, { json: {} });
  expect(muted.status).toBe(200);
  expect(voice.muted).toEqual([{ callId: call.id, identity: "u:someone-else" }]);
  // Only what the voice service takes as a person's identity: anything else is the app's mistake, not the service's.
  const odd = await owner(`/api/app/organizations/${orgId}/calls/${call.id}/people/a%3Asneaky`, { method: "DELETE" });
  expect(odd.status).toBe(400);
  // Its camera's room: a default one until someone picks, then the pick; a room that doesn't exist is refused.
  const listed = (await (await owner(`/api/app/organizations/${orgId}/agents`)).json()) as {
    agents: { id: string; cameraScene: string | null }[];
  };
  const fallback = listed.agents.find((a) => a.id === agentId)?.cameraScene;
  expect(CAMERA_SCENES.some((s) => s.id === fallback)).toBe(true);
  const picked = await owner(`/api/app/organizations/${orgId}/agents/${agentId}`, {
    method: "PATCH",
    json: { cameraScene: "lighthouse" },
  });
  expect(((await picked.json()) as { cameraScene: string }).cameraScene).toBe("lighthouse");
  const detail = (await (await owner(`/api/app/organizations/${orgId}/agents/${agentId}`)).json()) as {
    cameraScene: string;
  };
  expect(detail.cameraScene).toBe("lighthouse");
  const wrong = await owner(`/api/app/organizations/${orgId}/agents/${agentId}`, {
    method: "PATCH",
    json: { cameraScene: "nowhere" },
  });
  expect(wrong.status).toBe(400);
  const reset = await owner(`/api/app/organizations/${orgId}/agents/${agentId}`, {
    method: "PATCH",
    json: { cameraScene: null },
  });
  const back = (await reset.json()) as { cameraScene: string; shareOffice: boolean };
  expect(back.cameraScene).toBe(fallback as string);
  // Sharing an office with teammates: on until someone turns it off.
  expect(back.shareOffice).toBe(true);
  const alone = await owner(`/api/app/organizations/${orgId}/agents/${agentId}`, {
    method: "PATCH",
    json: { shareOffice: false },
  });
  expect(((await alone.json()) as { shareOffice: boolean }).shareOffice).toBe(false);
  // Told again for a leave of a minute ago, before this seat: it stays.
  const late = await owner(`/api/app/organizations/${orgId}/calls/${call.id}/leave?ago=60000`, { json: {} });
  expect(late.status).toBe(204);
  const on = (await (await owner(`/api/app/organizations/${orgId}/calls/${call.id}`)).json()) as { state: string };
  expect(on.state).toBe("live");
  const left = await owner(`/api/app/organizations/${orgId}/calls/${call.id}/leave`, { json: {} });
  expect(left.status).toBe(204);
  const after = (await (await owner(`/api/app/organizations/${orgId}/calls/${call.id}`)).json()) as { state: string };
  expect(after.state).toBe("ended");
});

test("an sfu call's media steps: open with the device's offer, bounded SDP, and nothing for an outsider", async () => {
  const voice = createFakeVoiceService();
  const { server, owner, orgId, channelId } = await start(voice);
  const started = (await (await callIn(owner, orgId, channelId)).json()) as {
    call: { id: string };
    join: { kind: string; iceServers: unknown[] };
  };
  expect(started.join.kind).toBe("sfu");
  const media = (b: Browser, json: unknown) =>
    b(`/api/app/organizations/${orgId}/calls/${started.call.id}/media/steps`, { json });
  const offer = { type: "offer", sdp: "v=0 device offer" };
  const opened = await media(owner, { op: "open", offer, tracks: [{ mid: "0", name: "mic" }] });
  expect(opened.status).toBe(200);
  const body = (await opened.json()) as { op: string; sessionId: string; answer: { type: string }; tracks: unknown[] };
  expect(body).toMatchObject({ op: "open", answer: { type: "answer" }, tracks: [{ name: "mic", muted: false }] });
  const huge = await media(owner, {
    op: "answer",
    sessionId: body.sessionId,
    answer: { type: "answer", sdp: "x".repeat(48 * 1024 + 1) },
  });
  expect(huge.status).toBe(400);
  const wrongType = await media(owner, { op: "answer", sessionId: body.sessionId, answer: offer });
  expect(wrongType.status).toBe(400);
  // My raised hand rides my state, and the list everyone follows carries it.
  const state = { op: "state", sessionId: body.sessionId, mic: true, camera: false, screen: false };
  const up = await media(owner, { ...state, hand: 1_765_000_000_000 });
  const upList = (await up.json()) as { marks: Record<string, { hand: number | null; weak?: boolean }> };
  expect(Object.values(upList.marks)).toEqual([{ hand: 1_765_000_000_000 }]);
  // A weak connection beside it: neither takes the other away.
  const slow = (await (await media(owner, { ...state, hand: 1_765_000_000_000, weak: true })).json()) as typeof upList;
  expect(Object.values(slow.marks)).toEqual([{ hand: 1_765_000_000_000, weak: true }]);
  expect((await media(owner, { ...state, weak: "yes" })).status).toBe(400);
  const down = (await (await media(owner, { ...state, hand: null })).json()) as typeof upList;
  expect(Object.values(down.marks)).toEqual([{ hand: null }]);
  expect((await media(owner, { ...state, hand: -1 })).status).toBe(400);
  // Anyone in the call may turn an agent's camera off or on.
  const camera = { op: "agent_camera", sessionId: body.sessionId, agentId: crypto.randomUUID(), on: false };
  expect(await (await media(owner, camera)).json()).toEqual({ op: "agent_camera" });
  expect(voice.mediaSteps.at(-1)).toMatchObject({ op: "agent_camera" });
  expect((await media(owner, { ...camera, agentId: "not-an-id" })).status).toBe(400);
  const elsewhere = await media(owner, { ...state, sessionId: "of-another-device" });
  expect(elsewhere.status).toBe(409);
  expect(await errorCode(elsewhere)).toBe("call.media_replaced");
  // The voice service restarted, and knows nothing of the session.
  await voice.media(orgId, started.call.id, {
    identity: Object.keys(down.marks)[0] ?? "",
    name: "Ana",
    publish: { audio: true, video: true, screen: true },
    request: { op: "close" },
  });
  const gone = await media(owner, state);
  expect(gone.status).toBe(409);
  expect(await errorCode(gone)).toBe("call.media_gone");
  const stranger = browser(server);
  await signUp(stranger, "media-stranger@example.com");
  expect([403, 404]).toContain((await media(stranger, { op: "open" })).status);
});

test("a phone app from before the forwarding unit's call client hears of no calls and is told to update", async () => {
  const { server, owner, orgId, channelId } = await start();
  const { user } = (await (await owner("/api/auth/get-session")).json()) as { user: { id: string } };
  const phone = (version?: string) => ({
    origin: null,
    headers: { "x-agentes-client": "mobile", ...(version ? { "x-agentes-app-version": version } : {}) },
  });
  const available = `/api/app/organizations/${orgId}/calls/available`;
  for (const old of [phone("0.1.29"), phone("0.1.9"), phone()]) {
    expect(await (await owner(available, old)).json()).toEqual({
      available: false,
      recording: false,
      guests: false,
      ownAi: false,
      agentCalls: false,
    });
    const start = await owner(`/api/app/organizations/${orgId}/channels/${channelId}/call`, {
      ...old,
      json: { clientId: crypto.randomUUID() },
    });
    expect(start.status).toBe(409);
    expect(await errorCode(start)).toBe("app.update_required");
  }
  // The web and newer phones are as before, and an old phone's answer to a live call is the same refusal.
  for (const now of [{}, phone("0.1.30"), phone("0.1.100"), phone("1.0.0")]) {
    expect(await (await owner(available, now)).json()).toEqual({
      available: true,
      recording: true,
      guests: false,
      ownAi: false,
      agentCalls: false,
    });
  }
  const joined = await owner(`/api/app/organizations/${orgId}/channels/${channelId}/call`, {
    ...phone("0.1.30"),
    json: { clientId: crypto.randomUUID() },
  });
  expect(joined.status).toBe(200);
  const { call } = (await joined.json()) as { call: { id: string } };
  const token = `/api/app/organizations/${orgId}/calls/${call.id}/token`;
  const refused = await owner(token, { ...phone("0.1.29"), json: {} });
  expect(await errorCode(refused)).toBe("app.update_required");
  expect((await owner(token, { json: {} })).status).toBe(200);

  // A phone whose push was registered by the build it was updated from rings once the new app opens.
  const device = { platform: "ios", token: "c0de".repeat(16), locale: "en" };
  expect((await owner("/api/app/push/devices", { ...phone("0.1.29"), json: device })).status).toBeLessThan(300);
  const registered = async () => (await listPushDevices(server.db, user.id)).map((d) => d.appVersion);
  await owner(available, {});
  expect(await registered()).toEqual(["0.1.29"]);
  await owner(available, phone("0.1.31"));
  expect(await registered()).toEqual([PHONE_CALLS_SINCE]);
});

test("CSRF: a write from another site is refused", async () => {
  const { owner, orgId, channelId } = await start();
  const res = await owner(`/api/app/organizations/${orgId}/channels/${channelId}/call`, {
    json: { clientId: "x" },
    origin: "https://evil.example.com",
  });
  expect(res.status).toBe(403);
});

test("someone outside the workspace reads nothing of its calls", async () => {
  const { server, owner, orgId, channelId } = await start();
  const { call } = (await (await callIn(owner, orgId, channelId)).json()) as { call: { id: string } };
  const stranger = browser(server);
  await signUp(stranger, "stranger@example.com");
  for (const path of [`calls/${call.id}`, `calls/${call.id}/transcript`]) {
    expect([403, 404]).toContain((await stranger(`/api/app/organizations/${orgId}/${path}`)).status);
  }
  expect((await stranger(`/api/app/organizations/${orgId}/voices`)).status).toBe(403);
  expect(await (await stranger(`/api/app/organizations/${orgId}/calls/available`)).json()).toEqual({
    available: false,
    recording: false,
    guests: false,
    ownAi: false,
    agentCalls: false,
  });
  expect((await stranger(`/api/app/organizations/${orgId}/calls/live`)).status).toBe(403);
  expect((await stranger(`/api/app/organizations/${orgId}/calls/presence`)).status).toBe(403);
});

test("Invite rings only who may be in the conversation: someone outside the workspace is refused", async () => {
  const { server, owner, orgId, channelId } = await start();
  const { call } = (await (await callIn(owner, orgId, channelId)).json()) as { call: { id: string } };
  const stranger = browser(server);
  const signed = (await (await signUp(stranger, "stranger@example.com")).json()) as { user: { id: string } };
  const people = `/api/app/organizations/${orgId}/calls/${call.id}/people`;
  const refused = await owner(people, { json: { userId: signed.user.id } });
  expect(refused.status).toBe(403);
  expect(await errorCode(refused)).toBe("call.person_not_member");
  expect((await owner(people, { json: { userId: "x".repeat(65) } })).status).toBe(400);
  // Nobody outside the workspace rings anyone in it.
  expect([403, 404]).toContain((await stranger(people, { json: { userId: "anyone" } })).status);
});

test("a call rings on the person's other workspace too, and what rings them is asked with no workspace", async () => {
  const { server, owner, orgId } = await start();
  const ana = await joinByInvitation(server, owner, orgId, "ana@example.com");
  const { user } = (await (await ana("/api/auth/get-session")).json()) as { user: { id: string } };
  const other = await seedOrg(ana);
  const http = listen(server);
  const frames: { type: string; event?: { type: string; ringId?: string; reason?: string } }[] = [];
  const ws = new WebSocket(`ws://127.0.0.1:${http.port}/api/ws?orgId=${other.orgId}`, {
    headers: { origin: ORIGIN, cookie: ana.cookie() },
  } as unknown as string[]);
  ws.onmessage = (e) => void frames.push(JSON.parse(String(e.data)));
  const until = async (done: () => boolean) => {
    for (let i = 0; !done() && i < 200; i++) await Bun.sleep(20);
  };
  const said = (type: string) => frames.flatMap((f) => (f.event?.type === type ? [f.event] : []));
  await until(() => frames.some((f) => f.type === "ready"));

  const ringing = async (ring?: string) => {
    const res = await ana(`/api/app/calls/ringing${ring ? `?ring=${ring}` : ""}`);
    expect(res.status).toBe(200);
    return (await res.json()) as { rings: { ringId: string; orgId: string }[]; over: string | null };
  };
  expect(await ringing()).toEqual({ rings: [], over: null });
  const dm = await owner(`/api/app/organizations/${orgId}/dms`, { json: { userId: user.id } });
  const { channelId: dmId } = (await dm.json()) as { channelId: string };
  const { call } = (await (await callIn(owner, orgId, dmId)).json()) as { call: { id: string } };
  await until(() => said("call.ring").length > 0);
  const [ring] = said("call.ring");
  expect(ring).toMatchObject({ callId: call.id, orgId, orgName: "Acme", channelId: dmId, kind: "dm" });
  expect(said("call.ringing")).toEqual([]);
  const ringId = ring?.ringId as string;
  const { type: _, alert: __, ...drawn } = ring as Record<string, unknown>;
  expect(await ringing(ringId)).toEqual({ rings: [drawn as never], over: null });

  await owner(`/api/app/organizations/${orgId}/calls/${call.id}/leave`, { json: {} });
  await until(() => said("call.ring_over").length > 0);
  expect(said("call.ring_over")).toMatchObject([{ ringId, reason: "ended" }]);
  expect(await ringing(ringId)).toEqual({ rings: [], over: "ended" });
  ws.close();
  void http.stop(true);

  expect((await ana("/api/app/calls/ringing?ring=not-an-id")).status).toBe(400);
  expect((await browser(server)("/api/app/calls/ringing")).status).toBe(401);
  // Asked every second by a device as it rings: past what the calls' other reads allow, and using up none of it.
  for (let i = 0; i < 125; i++) expect((await ana("/api/app/calls/ringing")).status).toBe(200);
  expect((await ana(`/api/app/organizations/${orgId}/calls/live`)).status).toBe(200);
});

test("a voice service that doesn't answer is a 503 with its own code, never our paths", async () => {
  const voice = createFakeVoiceService();
  voice.createCall = async () => {
    throw new VoiceServiceError("voice service POST /v1/calls: 500", 500);
  };
  const { owner, orgId, channelId } = await start(voice);
  const res = await callIn(owner, orgId, channelId);
  expect(res.status).toBe(503);
  const { error } = (await res.json()) as { error: { code: string; message: string } };
  expect(error.code).toBe("call.service_down");
  expect(error.message).not.toContain("/v1/");
});

test("my microphone, camera and screen reach the live list the sidebar reads; a bad body is refused", async () => {
  const { owner, orgId, channelId } = await start();
  const { call } = (await (await callIn(owner, orgId, channelId)).json()) as { call: { id: string } };
  const media = (body: unknown) => owner(`/api/app/organizations/${orgId}/calls/${call.id}/media`, { json: body });
  expect((await media({ micOn: false, cameraOn: true, screenOn: false })).status).toBe(204);
  expect((await media({ micOn: "off", cameraOn: true, screenOn: false })).status).toBe(400);
  // Released phone builds send this body to `/media`; the media steps live at `/media/steps` and refuse it.
  const steps = await owner(`/api/app/organizations/${orgId}/calls/${call.id}/media/steps`, {
    json: { micOn: true, cameraOn: true, screenOn: false },
  });
  expect(steps.status).toBe(400);
  const live = (await (await owner(`/api/app/organizations/${orgId}/calls/live`)).json()) as {
    participants: { micOn: boolean | null; cameraOn: boolean | null; screenOn: boolean | null }[];
  }[];
  expect(live[0]?.participants[0]).toMatchObject({ micOn: false, cameraOn: true, screenOn: false });
});

test("the activity ping is rate limited, and voices list and preview", async () => {
  const voice = createFakeVoiceService();
  const { owner, orgId, channelId } = await start(voice);
  const { call } = (await (await callIn(owner, orgId, channelId)).json()) as { call: { id: string } };
  const statuses: number[] = [];
  for (let i = 0; i < 5; i++) {
    statuses.push((await owner(`/api/app/organizations/${orgId}/calls/${call.id}/activity`, { json: {} })).status);
  }
  expect(statuses).toEqual([204, 204, 204, 204, 429]);
  const voices = (await (await owner(`/api/app/organizations/${orgId}/voices`)).json()) as { word: string }[];
  expect(voices.map((v) => v.word)).toContain("warm");
  const sample = await owner(`/api/app/organizations/${orgId}/voices/v1/preview?lang=pt`);
  expect(sample.status).toBe(200);
  expect(sample.headers.get("content-type")).toBe("audio/mpeg");
  // How it sounds at each pace.
  const paces: unknown[] = [];
  const preview = voice.preview;
  voice.preview = (org, id, lang, pace) => {
    paces.push(pace);
    return preview(org, id, lang, pace);
  };
  const at = (pace: string) => owner(`/api/app/organizations/${orgId}/voices/v1/preview?pace=${pace}`);
  expect([(await at("slower")).status, (await at("hurried")).status]).toEqual([200, 400]);
  await owner(`/api/app/organizations/${orgId}/voices/v1/preview`);
  expect(paces).toEqual(["slower", "normal"]);
  expect((await owner(`/api/app/organizations/${orgId}/voices/nope/preview`)).status).toBe(404);
  expect((await owner(`/api/app/organizations/${orgId}/voices/..%2Fconfig/preview`)).status).toBe(400);
});

test("the calls' own model is built from VOICE_REPLY_*: Chat Completions by default, the Messages API when asked", async () => {
  const reply = {
    VOICE_REPLY_URL: "https://api.example.com/",
    VOICE_REPLY_API_KEY: "test-reply-key-not-real",
    VOICE_REPLY_MODEL: "small-model",
    VOICE_REPLY_PRICES: "0.1,0.4",
  };
  const callsOf = async (env: Record<string, string>) => {
    t = await createTestServer({ env, voice: createFakeVoiceService() });
    const calls = t.engine.calls;
    await t.close();
    t = undefined;
    return calls;
  };
  const built = async (env: Record<string, string>) => (await callsOf(env))?.serverModel;
  const openai = await built(reply);
  expect(openai?.endpoint).toEqual({ style: "openai", baseURL: "https://api.example.com" });
  expect(openai?.prices).toEqual({ input: 100, output: 400, cacheRead: 100, cacheWrite: 100 });
  // Nano-USD per token: the Messages API's cache read is a tenth of input, its 5-minute write 1.25 times it.
  expect(await built({ ...reply, VOICE_REPLY_STYLE: "anthropic" })).toMatchObject({
    endpoint: { style: "anthropic", baseURL: "https://api.example.com" },
    model: "small-model",
    prices: { input: 100, output: 400, cacheRead: 10, cacheWrite: 125 },
  });
  expect(
    (await built({ ...reply, VOICE_REPLY_STYLE: "anthropic", VOICE_REPLY_PRICES: "0.1,0.4,0.02,0.2" }))?.prices,
  ).toEqual({ input: 100, output: 400, cacheRead: 20, cacheWrite: 200 });
  // The talker's own model: the same endpoint and key at its own prices, the reply model as it was.
  const claude = { ...reply, VOICE_REPLY_STYLE: "anthropic" };
  expect((await callsOf(claude))?.talkModel).toBeUndefined();
  const both = await callsOf({ ...claude, VOICE_TALK_MODEL: "strong-model", VOICE_TALK_PRICES: "2,8" });
  expect(both?.serverModel).toMatchObject({ model: "small-model", prices: { input: 100, output: 400 } });
  expect(both?.talkModel).toEqual({
    endpoint: { style: "anthropic", baseURL: "https://api.example.com" },
    apiKey: reply.VOICE_REPLY_API_KEY,
    model: "strong-model",
    prices: { input: 2000, output: 8000, cacheRead: 200, cacheWrite: 2500 },
  });
});

test("an event held as a call: made and changed over HTTP, and it says who is in it", async () => {
  const { owner, orgId } = await start();
  const api = (path: string, init?: Parameters<Browser>[1]) => owner(`/api/app/organizations/${orgId}${path}`, init);
  const { id: channelId } = (await (await api("/channels", { json: { name: "weekly" } })).json()) as { id: string };
  const now = Date.now();
  const begun = new Date(now - 60_000).toISOString();
  const json = {
    title: "Weekly",
    start: begun,
    end: new Date(now + 3_600_000).toISOString(),
    participants: [],
    channelId,
    call: true,
  };
  const made = await api("/calendar/events", { json });
  expect(made.status).toBe(201);
  const event = (await made.json()) as { id: string };
  expect(event).toMatchObject({ call: true, channelId, inCall: [], joinError: null });
  await callIn(owner, orgId, channelId);
  await (t as TestServer).db.update(schema.callParticipants).set({ state: "in" });
  const range = `/calendar?from=${begun}&to=${new Date(now + 60_000).toISOString()}`;
  const listed = (await (await api(range)).json()) as { events: unknown[] };
  expect(listed.events).toEqual([
    expect.objectContaining({ id: event.id, inCall: [{ type: "person", id: expect.any(String) }] }),
  ]);
  const plain = await api(`/calendar/events/${event.id}`, { method: "PATCH", json: { call: false } });
  expect(await plain.json()).toMatchObject({ call: false, channelId, inCall: [] });
});

test("with no voice service an event can't be held as a call", async () => {
  const { owner, orgId } = await start(null);
  const { id: channelId } = (await (
    await owner(`/api/app/organizations/${orgId}/channels`, { json: { name: "weekly" } })
  ).json()) as { id: string };
  const res = await owner(`/api/app/organizations/${orgId}/calendar/events`, {
    json: {
      title: "Weekly",
      start: "2030-01-07T13:00:00Z",
      end: "2030-01-07T14:00:00Z",
      participants: [],
      channelId,
      call: true,
    },
  });
  expect(res.status).toBe(409);
  expect(await errorCode(res)).toBe("call.unavailable");
});

test("an agent's pace: whoever edits it sets it, and the live call it is in hears it at once", async () => {
  const voice = createFakeVoiceService();
  const { server, owner, orgId, channelId, agentId } = await start(voice);
  const { call } = (await (await callIn(owner, orgId, channelId)).json()) as { call: { id: string } };
  await owner(`/api/app/organizations/${orgId}/calls/${call.id}/agents`, { json: { agentId } });
  const agent = `/api/app/organizations/${orgId}/agents/${agentId}`;
  const paceNow = async () => ((await (await owner(agent)).json()) as { callPace: string }).callPace;
  expect(await paceNow()).toBe("normal");
  const set = (b: Browser, callPace: string) => b(agent, { method: "PATCH", json: { callPace } });
  const saved = await set(owner, "faster");
  expect(((await saved.json()) as { callPace: string }).callPace).toBe("faster");
  expect(await paceNow()).toBe("faster");
  expect(voice.nows).toContainEqual({ pace: "faster" });
  expect((await set(owner, "hurried")).status).toBe(400);
  const ana = await joinByInvitation(server, owner, orgId, "ana@example.com");
  expect((await set(ana, "slower")).status).toBe(403);
  expect(await paceNow()).toBe("faster");
  // Lodi's too, as its voice.
  const { agents } = (await (await owner(`/api/app/organizations/${orgId}/agents`)).json()) as {
    agents: { id: string; builtin: string | null }[];
  };
  const lodi = agents.find((a) => a.builtin)?.id;
  const lodis = await owner(`/api/app/organizations/${orgId}/agents/${lodi}`, {
    method: "PATCH",
    json: { callPace: "slower" },
  });
  expect(((await lodis.json()) as { callPace: string }).callPace).toBe("slower");
});
