import { afterEach, expect, test } from "bun:test";
import {
  createFakeVoiceService,
  createS3BlobStore,
  type FakeVoiceService,
  type RealtimeEvent,
  STREAM_CLOSE,
  userTopic,
} from "@agenteschat/adapters";
import { and, eq, schema, sql } from "@agenteschat/db";
import {
  EVERYONE_DEFAULTS,
  forgetVoiceConfig,
  publishRecorderEvent,
  RIGHT_HAND,
  recordingLimitReached,
  recordingStartTimedOut,
} from "@agenteschat/engine";
import { createLogger } from "../src/logger";
import { operatorFetch } from "../src/operator/app";
import { RECORDER_PROTOCOL, recorderSocketToken } from "../src/realtime/streams";
import { VOICE_PREFIX } from "../src/voice-bridge/app";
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
  upgradeStatus,
} from "./harness";

/** Recording a call: who may, what everyone hears, the hidden viewer's secret, the upload and the card. */

const VOICE = "voice-bridge-test-token-".padEnd(48, "z");
const ENV = {
  ALLOW_SIGNUP: "true",
  VOICE_SERVICE_URL: "http://voice.example.com:7890",
  VOICE_SERVICE_TOKEN: "voice-service-test-token-".padEnd(48, "v"),
  VOICE_BRIDGE_TOKEN: VOICE,
};

let t: TestServer | undefined;
afterEach(async () => {
  await t?.close();
  t = undefined;
  forgetVoiceConfig();
});

type View = { id: string; state: string; startedAt: string | null };

async function start(options: { voice?: FakeVoiceService; signedBlobs?: boolean } = {}) {
  forgetVoiceConfig();
  const voice = options.voice ?? createFakeVoiceService();
  const server = await createTestServer({ env: ENV, voice, signedBlobs: options.signedBlobs });
  t = server;
  const owner = browser(server);
  await signUp(owner, "owner@example.com");
  const org = await seedOrg(owner);
  const ana = await joinByInvitation(server, owner, org.orgId, "ana@example.com");
  const idOf = async (b: Browser) => ((await (await b("/api/app/me")).json()) as { user: { id: string } }).user.id;
  const ids = { owner: await idOf(owner), ana: await idOf(ana) };
  const heard: Record<string, RealtimeEvent[]> = { owner: [], ana: [] };
  for (const who of ["owner", "ana"] as const) {
    server.adapters.pubsub.subscribe(userTopic(org.orgId, ids[who]), (e) => {
      if (e.type === "call.recording") heard[who]?.push(e);
    });
  }
  const join = (b: Browser) =>
    b(`/api/app/organizations/${org.orgId}/channels/${org.channelId}/call`, {
      json: { clientId: crypto.randomUUID() },
    });
  const callId = ((await (await join(owner)).json()) as { call: { id: string } }).call.id;
  await join(ana);
  const api = (b: Browser, path: string, init?: Parameters<Browser>[1]) =>
    b(`/api/app/organizations/${org.orgId}/calls/${callId}${path}`, init);
  const bridge = operatorFetch({
    db: server.db,
    config: server.config,
    version: "test",
    log: createLogger("error"),
    calls: server.engine.calls,
    surface: server.services,
  });
  const voiceApi = (path: string, json: unknown) =>
    bridge?.(
      new Request(`http://127.0.0.1:3001${VOICE_PREFIX}${path}`, {
        method: "POST",
        headers: { authorization: `Bearer ${VOICE}`, "content-type": "application/json" },
        body: JSON.stringify(json),
      }),
    ) ?? Promise.reject(new Error("no bridge"));
  // Both reach the room: a join is on its way until the voice service sees it arrive.
  await voiceApi("/events", {
    events: (["owner", "ana"] as const).map((who) => ({
      id: crypto.randomUUID(),
      type: "participant",
      callId,
      identity: `u:${ids[who]}`,
      joined: true,
      at: new Date().toISOString(),
    })),
  });
  const bridgeGet = (path: string) =>
    bridge?.(
      new Request(`http://127.0.0.1:3001${VOICE_PREFIX}${path}`, { headers: { authorization: `Bearer ${VOICE}` } }),
    ) ?? Promise.reject(new Error("no bridge"));
  const event = (recordingId: string, body: Record<string, unknown>) =>
    voiceApi("/events", { events: [{ id: crypto.randomUUID(), type: "recording", callId, recordingId, ...body }] });
  const recorder = (path: string, token: string | null) =>
    server.app.request(`/api/recorder/v1${path}`, {
      headers: token ? { authorization: `Bearer ${token}` } : {},
    });
  const row = async (id: string) =>
    (await server.db.select().from(schema.callRecordings).where(eq(schema.callRecordings.id, id)))[0];
  return { server, voice, owner, ana, ids, heard, callId, api, event, voiceApi, bridgeGet, recorder, row, ...org };
}

const code = async (res: Response) => ((await res.json()) as { error: { code: string } }).error.code;

test("the viewer's session carries each face: a full-size photo, and a drawn portrait with its recipe", async () => {
  const s = await start();
  // A photo past 64 KB (a 512 px JPEG often is) and a drawn portrait, whose address ends in its recipe.
  const photo = new Uint8Array(100 * 1024).fill(7);
  photo.set([0xff, 0xd8, 0xff, 0xda]);
  const portrait = "1.f.s3";
  const put = (b: Browser, json: Record<string, string>) =>
    b(`/api/app/organizations/${s.orgId}/me/avatar`, { method: "PUT", json: { contentType: "image/jpeg", ...json } });
  expect((await put(s.owner, { imageBase64: Buffer.from(photo).toString("base64") })).status).toBe(200);
  photo[10] = 8;
  expect((await put(s.ana, { imageBase64: Buffer.from(photo).toString("base64"), portrait })).status).toBe(200);
  const started = await s.api(s.owner, "/recordings", { json: {} });
  expect(started.status).toBe(202);
  const token = s.voice.recordings[0]?.token ?? "";
  const session = (await (await s.recorder("/session", token)).json()) as {
    people: { id: string; image: string | null }[];
  };
  const image = (id: string) => session.people.find((p) => p.id === id)?.image ?? "";
  expect(image(s.ids.owner)).toStartWith("data:image/jpeg;base64,");
  expect(image(s.ids.owner)).not.toContain("#");
  expect(image(s.ids.ana)).toStartWith("data:image/jpeg;base64,");
  expect(image(s.ids.ana)).toEndWith(`#px=${portrait}`);
});

test("a recording from start to the saved video: everyone told, the viewer's secret, the upload, the card", async () => {
  const s = await start();
  const started = await s.api(s.owner, "/recordings", { json: { captions: true, theme: "light" } });
  expect(started.status).toBe(202);
  const rec = (await started.json()) as View;
  expect(rec.state).toBe("starting");
  const asked = s.voice.recordings[0];
  expect(asked).toMatchObject({ callId: s.callId, recordingId: rec.id, viewUrl: `${ORIGIN}/record/${s.callId}` });
  const token = asked?.token ?? "";
  expect((await s.row(rec.id))?.tokenHash).not.toContain(token.split(".")[1] ?? "x");
  // Nobody hears anything until filming begins; the call shows it starting so no second Record is offered.
  expect(s.heard.ana).toEqual([]);
  const call = (await (await s.api(s.ana, "")).json()) as { recording: View | null };
  expect(call.recording).toMatchObject({ id: rec.id, state: "starting", startedAt: null });
  const again = await s.api(s.ana, "/recordings", { json: {} });
  expect(again.status).toBe(409);
  expect(await code(again)).toBe("recording.already");

  // The hidden viewer: its secret alone opens its routes; a person's cookie opens nothing there.
  expect((await s.recorder("/session", null)).status).toBe(401);
  expect((await s.recorder("/session", `${rec.id}.wrong`)).status).toBe(401);
  expect((await s.owner("/api/recorder/v1/session")).status).toBe(401);
  const session = (await (await s.recorder("/session", token)).json()) as {
    recordingId: string;
    theme: string;
    captions: boolean;
    call: { id: string };
    join: { token: string };
    people: { id: string; name: string; image: string | null }[];
    agents: { id: string }[];
  };
  expect(session).toMatchObject({ recordingId: rec.id, theme: "light", captions: true, call: { id: s.callId } });
  expect(session.people.map((m) => m.id).sort()).toEqual([s.ids.owner, s.ids.ana].sort());
  expect(s.voice.tokens.at(-1)).toEqual({ callId: s.callId, identity: `r:${rec.id}`, kind: "recorder" });

  // Filming began: everyone in the call hears it, with the mark's clock.
  const at = new Date().toISOString();
  expect((await s.event(rec.id, { state: "recording", at })).status).toBe(200);
  await s.event(rec.id, { state: "recording", at });
  for (const who of ["owner", "ana"] as const) {
    expect(s.heard[who]).toHaveLength(1);
    expect(s.heard[who]?.[0]).toMatchObject({
      change: "started",
      by: { kind: "person", id: s.ids.owner },
      reason: null,
    });
  }
  const live = (await (await s.api(s.owner, "")).json()) as { recording: View };
  expect(live.recording).toMatchObject({ state: "recording", startedAt: at });

  // Anyone in the call whose role may record stops it; the card posts "processing".
  const stopped = await s.api(s.ana, `/recordings/${rec.id}`, { method: "DELETE" });
  expect(stopped.status).toBe(200);
  expect(((await stopped.json()) as View).state).toBe("processing");
  expect(s.heard.owner?.[1]).toMatchObject({ change: "stopped", by: { id: s.ids.ana }, reason: "person" });
  expect(s.voice.recordings[0]?.stopped).toBe(true);
  expect((await s.recorder("/session", token)).status).toBe(401);
  const twice = await s.api(s.ana, `/recordings/${rec.id}`, { method: "DELETE" });
  expect(((await twice.json()) as View).state).toBe("processing");
  const messageId = (await s.row(rec.id))?.messageId ?? "";
  const card = async () => {
    const [m] = await s.server.db.select().from(schema.messages).where(eq(schema.messages.id, messageId));
    return m?.meta as { bodyCode: string; callRecording: { state: string; artifactId: string | null } };
  };
  expect(await card()).toMatchObject({ bodyCode: "call_recording", callRecording: { state: "processing" } });

  // The upload goes straight to the bucket; the same key is signed again on a second ask.
  const upload = await s.voiceApi(`/recordings/${rec.id}/upload`, { size: 12, contentType: "video/mp4" });
  expect(upload.status).toBe(200);
  const put = (await upload.json()) as { url: string; method: string; headers: Record<string, string> };
  expect(put).toMatchObject({ method: "PUT", headers: { "content-type": "video/mp4" } });
  const key = (await s.row(rec.id))?.blobKey ?? "";
  expect(key).toContain(`artifacts/${rec.id}/v1-`);
  const second = (await (
    await s.voiceApi(`/recordings/${rec.id}/upload`, { size: 12, contentType: "video/mp4" })
  ).json()) as { url: string };
  expect(second.url).toContain(encodeURIComponent(key));
  await s.server.platformBlobs.put(key, new Uint8Array(12), { contentType: "video/mp4" });
  const uploaded = {
    state: "uploaded",
    size: 12,
    sha256: "a".repeat(64),
    durationMs: 61_000,
    width: 1920,
    height: 1080,
    contentType: "video/mp4",
  };
  expect((await s.event(rec.id, uploaded)).status).toBe(200);
  await s.event(rec.id, uploaded);
  const done = await s.row(rec.id);
  expect(done).toMatchObject({ state: "ready", artifactId: rec.id, durationMs: 61_000, sizeBytes: 12 });
  expect(await card()).toMatchObject({ callRecording: { state: "ready", artifactId: rec.id } });
  const file = await s.owner(`/api/app/organizations/${s.orgId}/artifacts/${rec.id}`);
  expect(file.status).toBe(200);
  expect(((await file.json()) as { title: string; channelId: string }).channelId).toBe(s.channelId);
  const versions = await s.server.db
    .select()
    .from(schema.artifactVersions)
    .where(eq(schema.artifactVersions.artifactId, rec.id));
  expect(versions).toHaveLength(1);
  expect(versions[0]).toMatchObject({ blobKey: key, size: 12, width: 1920, height: 1080 });
  const late = await s.voiceApi(`/recordings/${rec.id}/upload`, { size: 12, contentType: "video/mp4" });
  expect(await code(late)).toBe("recording.not_uploading");
});

test("who may record: in the call, and a role that holds record_calls", async () => {
  const s = await start();
  expect(EVERYONE_DEFAULTS).toContain("record_calls");
  const [everyone] = await s.server.db
    .select()
    .from(schema.orgRoles)
    .where(and(eq(schema.orgRoles.orgId, s.orgId), eq(schema.orgRoles.kind, "everyone")));
  expect(everyone?.permissions).toContain("record_calls");
  await s.server.db
    .update(schema.orgRoles)
    .set({ permissions: sql`array_remove(${schema.orgRoles.permissions}, 'record_calls')` })
    .where(eq(schema.orgRoles.id, everyone?.id ?? ""));
  const refused = await s.api(s.ana, "/recordings", { json: {} });
  expect(refused.status).toBe(403);
  expect(await code(refused)).toBe("recording.forbidden");
  await s.api(s.ana, "/leave", { json: {} });
  const out = await s.api(s.owner, "/recordings", { json: {} });
  expect(out.status).toBe(202);
  const owner = browser(s.server);
  expect((await owner(`/api/app/organizations/${s.orgId}/calls/${s.callId}/recordings`, { json: {} })).status).toBe(
    401,
  );
});

test("in the call on any device records: a second device joining keeps the seat; out of it, refused", async () => {
  const s = await start();
  const seat = async (userId: string) =>
    (
      await s.server.db
        .select({ state: schema.callParticipants.state })
        .from(schema.callParticipants)
        .where(and(eq(schema.callParticipants.callId, s.callId), eq(schema.callParticipants.userId, userId)))
    )[0]?.state;
  // The owner's phone joins the call their laptop is in: still in, and nothing let go behind their back.
  const phone = browser(s.server);
  await phone("/api/auth/sign-in/email", { json: { email: "owner@example.com", password: "correct horse battery" } });
  expect(
    (await phone(`/api/app/organizations/${s.orgId}/channels/${s.channelId}/call`, { json: { clientId: "phone" } }))
      .status,
  ).toBe(200);
  expect(await seat(s.ids.owner)).toBe("in");
  expect(s.voice.removed).toEqual([]);
  const started = await s.api(s.owner, "/recordings", { json: {} });
  expect(started.status).toBe(202);
  const { id } = (await started.json()) as { id: string };
  await s.event(id, { state: "recording", at: new Date().toISOString() });
  await s.api(s.ana, "/leave", { json: {} });
  const refused = await s.api(s.ana, `/recordings/${id}`, { method: "DELETE" });
  expect(refused.status).toBe(403);
  expect(await code(refused)).toBe("call.not_in");
  // An agent stops it for the person it just heard in the call, though their seat reads as gone meanwhile.
  await s.api(s.owner, "/agents", { json: { agentId: s.agentId } });
  await s.server.db
    .update(schema.callParticipants)
    .set({ state: "left" })
    .where(and(eq(schema.callParticipants.callId, s.callId), eq(schema.callParticipants.userId, s.ids.owner)));
  const control = await s.voiceApi("/control", {
    callId: s.callId,
    agentId: s.agentId,
    speaker: `u:${s.ids.owner}`,
    action: "stop_recording",
  });
  expect(control.status).toBe(200);
  expect((await s.row(id))?.state).toBe("processing");
});

test("the call's end stops it and the recap links it; a start that never films fails for its starter only", async () => {
  const s = await start();
  const rec = (await (await s.api(s.owner, "/recordings", { json: {} })).json()) as View;
  await s.event(rec.id, { state: "recording", at: new Date().toISOString() });
  await s.owner(`/api/app/organizations/${s.orgId}/calls/${s.callId}/agents`, { json: { agentId: s.agentId } });
  const context = await s.bridgeGet(`/calls/${s.callId}/context?agentId=${s.agentId}`);
  expect(((await context.json()) as { call: { recording: boolean } }).call.recording).toBe(true);
  const words = Array.from({ length: 50 }, (_, i) => `word${i}`).join(" ");
  await s.voiceApi("/events", {
    events: [
      {
        id: "u1",
        type: "utterances",
        callId: s.callId,
        items: [{ speaker: `u:${s.ids.owner}`, startMs: 0, endMs: 9000, text: words, lang: "en" }],
      },
    ],
  });
  await s.voiceApi("/events", { events: [{ id: "end", type: "room_finished", callId: s.callId }] });
  const row = await s.row(rec.id);
  expect(row).toMatchObject({ state: "processing", stopReason: "call_ended", tokenHash: null });
  for (const who of ["owner", "ana"] as const) {
    expect(s.heard[who]?.at(-1)).toMatchObject({ change: "stopped", by: null, reason: "call_ended" });
  }
  const [call] = await s.server.db.select().from(schema.calls).where(eq(schema.calls.id, s.callId));
  const [recap] = await s.server.db
    .select()
    .from(schema.messages)
    .where(eq(schema.messages.id, call?.recapMessageId ?? ""));
  expect((recap?.meta as { callRecap?: { recordings?: unknown[] } } | undefined)?.callRecap?.recordings).toEqual([
    { recordingId: rec.id, messageId: row?.messageId, artifactId: null, durationMs: null },
  ]);

  // A new call whose recorder never starts: only who asked hears, and no card posts.
  const again = (await (
    await s.owner(`/api/app/organizations/${s.orgId}/channels/${s.channelId}/call`, { json: { clientId: "c2" } })
  ).json()) as { call: { id: string } };
  await s.ana(`/api/app/organizations/${s.orgId}/channels/${s.channelId}/call`, { json: { clientId: "c3" } });
  await s.voiceApi("/events", {
    events: [
      {
        id: crypto.randomUUID(),
        type: "participant",
        callId: again.call.id,
        identity: `u:${s.ids.owner}`,
        joined: true,
        at: new Date().toISOString(),
      },
    ],
  });
  const second = (await (
    await s.owner(`/api/app/organizations/${s.orgId}/calls/${again.call.id}/recordings`, { json: {} })
  ).json()) as View;
  const before = { owner: s.heard.owner?.length ?? 0, ana: s.heard.ana?.length ?? 0 };
  await recordingStartTimedOut(s.server.engine.calls as never, second.id);
  expect(await s.row(second.id)).toMatchObject({ state: "failed", failReason: "no_start", messageId: null });
  expect(s.heard.owner?.at(-1)).toMatchObject({ change: "failed", reason: "no_start" });
  expect(s.heard.ana?.length).toBe(before.ana);
  expect(s.heard.owner?.length).toBe(before.owner + 1);
});

test("filming that ends by itself goes on to its card, and everyone hears why", async () => {
  const s = await start();
  const rec = (await (await s.api(s.owner, "/recordings", { json: {} })).json()) as View;
  await s.event(rec.id, { state: "recording", at: new Date().toISOString() });
  expect((await s.event(rec.id, { state: "stopped", reason: "recorder", at: null })).status).toBe(200);
  expect(await s.row(rec.id)).toMatchObject({ state: "processing", stopReason: null, tokenHash: null });
  expect(s.heard.ana?.at(-1)).toMatchObject({ change: "stopped", by: null, reason: "recorder" });
  // Said twice, or after core stopped it: nothing more.
  await s.event(rec.id, { state: "stopped", reason: "ended" });
  expect(s.heard.ana?.filter((e) => e.change === "stopped")).toHaveLength(1);
  expect((await s.event(rec.id, { state: "stopped", reason: "no_start" })).status).toBe(400);
});

test("the viewer's media steps in an sfu call: its secret alone, receive-only, and none once it stops", async () => {
  const voice = createFakeVoiceService();
  const s = await start({ voice });
  const rec = (await (await s.api(s.owner, "/recordings", { json: {} })).json()) as View;
  const token = voice.recordings[0]?.token ?? "";
  const media = (json: unknown, secret: string) =>
    s.server.app.request("/api/recorder/v1/media", {
      method: "POST",
      headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" },
      body: JSON.stringify(json),
    });
  const opened = await media({ op: "open", offer: { type: "offer", sdp: "v=0 viewer offer" } }, token);
  expect(opened.status).toBe(200);
  expect(await opened.json()).toMatchObject({ op: "open", answer: { type: "answer" } });
  expect(voice.mediaSteps.at(-1)).toEqual({ callId: s.callId, identity: `r:${rec.id}`, op: "open" });
  expect((await media({ op: "open", offer: { type: "answer", sdp: "x" } }, token)).status).toBe(400);
  expect((await media({ op: "open" }, `${rec.id}.wrong`)).status).toBe(401);
  expect((await s.owner("/api/recorder/v1/media", { json: { op: "open" } })).status).toBe(401);

  await s.api(s.owner, `/recordings/${rec.id}`, { method: "DELETE" });
  const steps = voice.mediaSteps.length;
  const stopped = await media({ op: "open" }, token);
  expect(stopped.status).toBe(401);
  expect(await code(stopped)).toBe("recording.token");
  expect(voice.mediaSteps).toHaveLength(steps);
});

test("the length limit stops it; a busy voice service and storage without direct uploads refuse the start", async () => {
  const voice = createFakeVoiceService();
  const s = await start({ voice });
  const rec = (await (await s.api(s.owner, "/recordings", { json: {} })).json()) as View;
  await s.event(rec.id, { state: "recording", at: new Date().toISOString() });
  await recordingLimitReached(s.server.engine.calls as never, rec.id);
  expect(await s.row(rec.id)).toMatchObject({ state: "processing", stopReason: "max_length" });
  voice.setRecordingAnswer("busy");
  const busy = await s.api(s.owner, "/recordings", { json: {} });
  expect(busy.status).toBe(409);
  expect(await code(busy)).toBe("recording.busy");
  voice.setRecordingAnswer("off");
  expect(await code(await s.api(s.owner, "/recordings", { json: {} }))).toBe("recording.off");
  voice.setRecordingAnswer("starting");
  const available = await s.owner(`/api/app/organizations/${s.orgId}/calls/available`);
  expect(await available.json()).toMatchObject({ available: true, recording: true });
  voice.setConfig({ calls: "on", orgs: "all" });
  forgetVoiceConfig();
  const off = await s.api(s.owner, "/recordings", { json: {} });
  expect(await code(off)).toBe("recording.off");

  await t?.close();
  t = undefined;
  const unsigned = await start({ signedBlobs: false });
  const refused = await unsigned.api(unsigned.owner, "/recordings", { json: {} });
  expect(refused.status).toBe(409);
  expect(await code(refused)).toBe("recording.storage_unsupported");
});

test("whoever knows a recording's id but not its secret can't use up its viewer's limit", async () => {
  const s = await start();
  expect((await s.api(s.owner, "/recordings", { json: {} })).ok).toBe(true);
  const token = s.voice.recordings[0]?.token ?? "";
  const guess = `${token.split(".")[0]}.guess`;
  for (let i = 0; i < 30; i++) expect((await s.recorder("/session", guess)).status).toBe(401);
  expect((await s.recorder("/session", guess)).status).toBe(429);
  expect((await s.recorder("/session", token)).status).toBe(200);
});

test("the viewer's event stream carries this call's changes and closes at the stop", async () => {
  const s = await start();
  const rec = (await (await s.api(s.owner, "/recordings", { json: {} })).json()) as View;
  const token = s.voice.recordings[0]?.token ?? "";
  const res = await s.recorder("/events", token);
  expect(res.headers.get("content-type")).toContain("text/event-stream");
  const reader = res.body?.getReader();
  const decoder = new TextDecoder();
  let text = "";
  const until = async (needle: string) => {
    while (!text.includes(needle)) {
      const { value, done } = (await reader?.read()) ?? { done: true, value: undefined };
      if (done) break;
      text += decoder.decode(value);
    }
  };
  await until("event: ready");
  await s.event(rec.id, { state: "recording", at: new Date().toISOString() });
  await until("event: call");
  // What the agents show live and the media list reach the film too: its captions, their "thinking", who shares.
  await s.api(s.owner, "/agents", { json: { agentId: s.agentId } });
  const from = `a:${s.agentId}`;
  const caption = { id: "s1", speaker: from, text: "The build is green.", final: true, lang: "en" };
  const live = [
    { from, kind: "activity", activity: "thinking" },
    { from, kind: "caption", caption },
  ];
  await s.voiceApi("/room", { callId: s.callId, events: live });
  await until(`"kind":"caption"`);
  expect(text).toContain(`"type":"call.room"`);
  expect(text).toContain(`"activity":"thinking"`);
  expect(text).toContain("The build is green.");
  const list = { version: 2, members: [from], tracks: [] };
  await s.voiceApi("/events", { events: [{ id: "list-2", type: "media", callId: s.callId, list }] });
  await until(`"type":"call.media"`);
  expect(text).toContain(`"version":2`);
  // The pointer of a person in control of an agent's computer, which the film draws too.
  publishRecorderEvent(s.server.adapters.pubsub, s.callId, { type: "call.desktop.pointer", x: 0.5 });
  await until(`"type":"call.desktop.pointer"`);
  await s.api(s.owner, `/recordings/${rec.id}`, { method: "DELETE" });
  await until("event: recorder.stop");
  // Each event's data is what a person in the call gets, its type included, so the view applies it the same way.
  expect(text).toContain(`"type":"call.updated"`);
  expect(text).toContain(`"id":"${s.callId}"`);
  expect(text).toContain(`data: {"type":"recorder.stop"}`);
  const { done } = (await reader?.read()) ?? { done: true };
  expect(done).toBe(true);
});

test("a bucket signs a PUT with its content type; an http endpoint signs none", async () => {
  const settings = {
    endpoint: "https://s3.example.com",
    region: "auto",
    bucket: "files",
    accessKeyId: "AKIAEXAMPLE",
    secretAccessKey: "not-a-real-secret",
    pathStyle: true,
  };
  const store = createS3BlobStore(settings, { now: () => new Date("2026-12-15T12:00:00Z") });
  const url =
    (await store.signedPutUrl?.("orgs/o/rec.mp4", { expiresInSeconds: 3600, contentType: "video/mp4" })) ?? "";
  expect(url).toStartWith("https://s3.example.com/files/orgs/o/rec.mp4?");
  expect(url).toContain("X-Amz-SignedHeaders=content-type%3Bhost");
  expect(url).toContain("X-Amz-Expires=3600");
  const plain = createS3BlobStore({ ...settings, endpoint: "http://minio.local:9000" });
  expect(await plain.signedPutUrl?.("k", { expiresInSeconds: 60, contentType: "video/mp4" })).toBeNull();
});

test("an agent moves the call's controls when someone asks it aloud, as that person: record, stop, invite", async () => {
  const s = await start();
  await s.api(s.owner, "/agents", { json: { agentId: s.agentId } });
  const control = (speaker: string, action: string, name?: string) =>
    s.voiceApi("/control", { callId: s.callId, agentId: s.agentId, speaker: `u:${speaker}`, action, name });
  const recording = async () => ((await (await s.api(s.owner, "")).json()) as { recording: View | null }).recording;

  // As the person who asked: a role without record_calls can't have an agent record for it either.
  const [everyone] = await s.server.db
    .select()
    .from(schema.orgRoles)
    .where(and(eq(schema.orgRoles.orgId, s.orgId), eq(schema.orgRoles.kind, "everyone")));
  await s.server.db
    .update(schema.orgRoles)
    .set({ permissions: sql`array_remove(${schema.orgRoles.permissions}, 'record_calls')` })
    .where(eq(schema.orgRoles.id, everyone?.id ?? ""));
  const refused = await control(s.ids.ana, "record");
  expect(refused.status).toBe(403);
  expect(await code(refused)).toBe("recording.forbidden");
  expect(await recording()).toBeNull();

  expect((await control(s.ids.owner, "record")).status).toBe(200);
  const rec = await recording();
  expect(rec?.state).toBe("starting");
  // Asked twice, or by someone after the recording began: done already.
  expect((await control(s.ids.owner, "record")).status).toBe(200);
  expect(s.voice.recordings).toHaveLength(1);
  await s.event(rec?.id ?? "", { state: "recording", at: new Date().toISOString() });
  // Everyone hears that the agent started and stopped it, and its card names the agent, never the person who asked.
  const agent = { kind: "agent", id: s.agentId };
  expect(s.heard.owner?.[0]).toMatchObject({ change: "started", by: agent });
  expect((await control(s.ids.owner, "stop_recording")).status).toBe(200);
  expect(s.heard.ana?.[1]).toMatchObject({ change: "stopped", by: agent, reason: "person" });
  const stopped = await s.row(rec?.id ?? "");
  expect(stopped).toMatchObject({ state: "processing", startedByUserId: s.ids.owner, startedByAgentId: s.agentId });
  const [cardMessage] = await s.server.db
    .select({ meta: schema.messages.meta })
    .from(schema.messages)
    .where(eq(schema.messages.id, stopped?.messageId ?? ""));
  const [named] = await s.server.db
    .select({ name: schema.agents.name })
    .from(schema.agents)
    .where(eq(schema.agents.id, s.agentId));
  expect((cardMessage?.meta as { callRecording?: { by: unknown } } | undefined)?.callRecording?.by).toEqual({
    ...agent,
    name: named?.name,
  });
  expect((await control(s.ids.owner, "stop_recording")).status).toBe(200);

  // Ringing someone in by the name said aloud, case and accents aside; a name nobody has is said back.
  await s.api(s.ana, "/leave", { json: {} });
  expect((await control(s.ids.owner, "invite", "Ána")).status).toBe(200);
  const [rung] = await s.server.db
    .select({ state: schema.callParticipants.state })
    .from(schema.callParticipants)
    .where(and(eq(schema.callParticipants.callId, s.callId), eq(schema.callParticipants.userId, s.ids.ana)));
  expect(rung?.state).toBe("ringing");
  // A name heard with another spelling still finds them ("Anna" for "ana").
  expect((await control(s.ids.owner, "invite", "Anna")).status).toBe(200);
  const nobody = await control(s.ids.owner, "invite", "Zelda");
  expect(nobody.status).toBe(404);
  expect(await code(nobody)).toBe("call.invitee_not_found");
  // Only a person's ask moves them.
  const byAgent = await s.voiceApi("/control", {
    callId: s.callId,
    agentId: s.agentId,
    speaker: `a:${s.agentId}`,
    action: "record",
  });
  expect(byAgent.status).toBe(400);
});

test("the viewer watches the computer of an agent in the call, as the person who started the recording", async () => {
  const s = await start();
  await s.api(s.owner, "/recordings", { json: {} });
  const token = s.voice.recordings[0]?.token ?? "";
  const listening = listen(s.server);
  try {
    const url = (path: string, mode: string) =>
      `ws://127.0.0.1:${listening.port}/api/${path}?orgId=${s.orgId}&agentId=${s.agentId}&mode=${mode}&preview=1`;
    const as = (secret: string, origin = ORIGIN) => ({
      origin,
      "sec-websocket-protocol": `${RECORDER_PROTOCOL}, ${secret}`,
    });
    expect(recorderSocketToken(new Headers(as(token)))).toBe(token);
    // Not in the call yet: neither its state nor its screen.
    expect((await s.recorder(`/desktop/${s.agentId}`, token)).status).toBe(403);
    expect(await upgradeStatus(url("desktop", "watch"), as(token))).toBe(403);
    await s.server.db.insert(schema.callParticipants).values({
      orgId: s.orgId,
      callId: s.callId,
      kind: "agent",
      agentId: s.agentId,
      state: "in",
      joinedAt: new Date(),
    });
    const status = await s.recorder(`/desktop/${s.agentId}`, token);
    expect(status.status).toBe(200);
    expect(await status.json()).toHaveProperty("available");
    expect((await s.recorder("/desktop/not-an-id", token)).status).toBe(403);
    // Watch only, its desktop alone, from the app's own origin, while the recording lives.
    expect(await upgradeStatus(url("desktop", "control"), as(token))).toBe(403);
    expect(await upgradeStatus(url("terminal", "watch"), as(token))).toBe(403);
    expect(await upgradeStatus(url("desktop", "watch"), as(token, "https://elsewhere.example.com"))).toBe(403);
    const { streams } = s.server.engine;
    const { open } = streams;
    const opened: unknown[] = [];
    streams.open = (viewer, input) => {
      opened.push(input);
      return open(viewer, input);
    };
    const socket = new WebSocket(url("desktop", "watch"), {
      headers: { origin: ORIGIN },
      protocols: [RECORDER_PROTOCOL, token],
    } as unknown as string[]);
    const openedAs = await new Promise<string>((resolve, reject) => {
      socket.onopen = () => resolve(socket.protocol);
      socket.onerror = () => reject(new Error("the socket didn't open"));
    });
    expect(openedAs).toBe(RECORDER_PROTOCOL);
    expect(opened).toMatchObject([{ userId: s.ids.owner, recording: s.callId }]);
    socket.close();
    const rec = s.voice.recordings[0]?.recordingId ?? "";
    await s.api(s.owner, `/recordings/${rec}`, { method: "DELETE" });
    expect((await s.recorder(`/desktop/${s.agentId}`, token)).status).toBe(401);
    expect(await upgradeStatus(url("desktop", "watch"), as(token))).toBe(403);
  } finally {
    listening.stop(true);
  }
});

test("a recording never shows an agent's screen while it is on work of another conversation or a confidential one", async () => {
  const s = await start();
  const { db } = s.server;
  await s.api(s.owner, "/recordings", { json: {} });
  const token = s.voice.recordings[0]?.token ?? "";
  const [lodi] = await db
    .select({ id: schema.agents.id })
    .from(schema.agents)
    .where(and(eq(schema.agents.orgId, s.orgId), eq(schema.agents.builtin, RIGHT_HAND)));
  if (!lodi) throw new Error("no right hand");
  const seat = { orgId: s.orgId, callId: s.callId, kind: "agent" as const, state: "in" as const, joinedAt: new Date() };
  await db.insert(schema.callParticipants).values([
    { ...seat, agentId: s.agentId },
    { ...seat, agentId: lodi.id },
  ]);
  const listening = listen(s.server);
  const shows = async (agentId: string) => {
    const { reason } = (await (await s.recorder(`/desktop/${agentId}`, token)).json()) as { reason: string | null };
    const opened = await upgradeStatus(
      `ws://127.0.0.1:${listening.port}/api/desktop?orgId=${s.orgId}&agentId=${agentId}&mode=watch&preview=1`,
      { origin: ORIGIN, "sec-websocket-protocol": `${RECORDER_PROTOCOL}, ${token}` },
    );
    expect([reason === "busy_elsewhere", opened]).toEqual(opened === 101 ? [false, 101] : [true, 403]);
    return opened === 101;
  };
  /** Whether the film shows the agent while this work of its is under way. */
  const during = async (
    channelId: string,
    work: Partial<typeof schema.agentRuns.$inferInsert> = {},
    agentId = s.agentId,
  ) => {
    const run = { threadRootId: crypto.randomUUID(), triggerMessageId: crypto.randomUUID(), ...work };
    const [row] = await db
      .insert(schema.agentRuns)
      .values({ orgId: s.orgId, agentId, channelId, trigger: "mention", hop: 1, status: "running", ...run })
      .returning();
    const shown = await shows(agentId);
    await db.delete(schema.agentRuns).where(eq(schema.agentRuns.id, row?.id ?? ""));
    return shown;
  };
  const dmWith = async (b: Browser, agentId: string) => {
    const dm = await b(`/api/app/organizations/${s.orgId}/dms`, { json: { agentId } });
    return ((await dm.json()) as { channelId: string }).channelId;
  };
  try {
    expect(await shows(s.agentId)).toBe(true);
    expect(await during(s.channelId)).toBe(true);
    // The owner, who records, reads this one: everyone who reads the call's conversation gets the video.
    const theirs = await dmWith(s.owner, s.agentId);
    expect(await during(theirs)).toBe(false);
    // Waiting on someone, its half-done work is still on the screen; not begun, there is nothing of it.
    expect(await during(theirs, { status: "waiting_approval" })).toBe(false);
    expect(await during(theirs, { status: "queued" })).toBe(true);
    // Asked aloud in a call by a guest, it goes on in the guest's own conversation with the agent.
    const asked = async (callId: string) => {
      const [m] = await db
        .insert(schema.messages)
        .values({
          orgId: s.orgId,
          channelId: theirs,
          authorType: "agent",
          authorAgentId: s.agentId,
          body: "Open the page.",
          meta: { notice: { kind: "call_ask", refs: { callId, personId: s.ids.owner } } },
        })
        .returning();
      return { triggerMessageId: m?.id ?? "" };
    };
    expect(await during(theirs, await asked(s.callId))).toBe(true);
    expect(await during(theirs, await asked(crypto.randomUUID()))).toBe(false);

    const threadRootId = crypto.randomUUID();
    await db
      .insert(schema.confidentialThreads)
      .values({ orgId: s.orgId, channelId: s.channelId, rootMessageId: threadRootId });
    expect(await during(s.channelId, { threadRootId })).toBe(false);

    // The right hand's work for one person is on that person's own place: the shared one filmed has none of it.
    expect(await during(await dmWith(s.ana, lodi.id), {}, lodi.id)).toBe(true);
    expect(await during(crypto.randomUUID(), {}, lodi.id)).toBe(false);
  } finally {
    listening.stop(true);
  }
});

test("the right hand's computer in a channel's recording is its shared one, never the starter's own place", async () => {
  const s = await start();
  await s.api(s.ana, "/recordings", { json: {} });
  const token = s.voice.recordings[0]?.token ?? "";
  const { db } = s.server;
  const [lodi] = await db
    .select({ id: schema.agents.id })
    .from(schema.agents)
    .where(and(eq(schema.agents.orgId, s.orgId), eq(schema.agents.builtin, RIGHT_HAND)));
  if (!lodi) throw new Error("no right hand");
  await db.insert(schema.callParticipants).values({
    orgId: s.orgId,
    callId: s.callId,
    kind: "agent",
    agentId: lodi.id,
    state: "in",
    joinedAt: new Date(),
  });
  const listening = listen(s.server);
  const closedAs = () =>
    new Promise<number>((resolve) => {
      const socket = new WebSocket(
        `ws://127.0.0.1:${listening.port}/api/desktop?orgId=${s.orgId}&agentId=${lodi.id}&mode=watch&preview=1`,
        { headers: { origin: ORIGIN }, protocols: [RECORDER_PROTOCOL, token] } as unknown as string[],
      );
      socket.onclose = (e) => resolve(e.code);
    });
  try {
    // A member may open her own place and not the shared one: the film shows her neither.
    expect((await s.recorder(`/desktop/${lodi.id}`, token)).status).toBe(403);
    expect(await closedAs()).toBe(STREAM_CLOSE.forbidden);
    // Shared in the call, everyone there sees it, and so does her film.
    await s.voiceApi("/events", {
      events: [
        {
          id: crypto.randomUUID(),
          type: "media",
          callId: s.callId,
          identity: `a:${lodi.id}`,
          micOn: true,
          cameraOn: null,
          screenOn: true,
          at: new Date().toISOString(),
        },
      ],
    });
    const shared = await s.recorder(`/desktop/${lodi.id}`, token);
    expect(shared.status).toBe(200);
    expect(await shared.json()).toMatchObject({ viaCall: true, canControl: false, handoff: null });
    expect(await closedAs()).toBe(STREAM_CLOSE.notFound);
    // In her own DM with it, which she alone reads, the screen is her own place.
    const dm = await s.ana(`/api/app/organizations/${s.orgId}/dms`, { json: { agentId: lodi.id } });
    const { channelId } = (await dm.json()) as { channelId: string };
    await db.update(schema.calls).set({ channelId }).where(eq(schema.calls.id, s.callId));
    expect((await s.recorder(`/desktop/${lodi.id}`, token)).status).toBe(200);
    expect(await closedAs()).toBe(STREAM_CLOSE.notFound);
  } finally {
    listening.stop(true);
  }
});
