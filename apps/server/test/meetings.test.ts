import { afterEach, expect, test } from "bun:test";
import { createFakeMeetAccounts, createFakeVoiceService } from "@agenteschat/adapters";
import { eq, schema } from "@agenteschat/db";
import { forgetVoiceConfig, grantScopes, rightHandId, showInMeeting, type ToolContext } from "@agenteschat/engine";
import { createLogger } from "../src/logger";
import { operatorFetch } from "../src/operator/app";
import { RECORDER_PROTOCOL } from "../src/realtime/streams";
import { VOICE_PREFIX } from "../src/voice-bridge/app";
import { browser, createTestServer, listen, ORIGIN, seedOrg, signUp, type TestServer, upgradeStatus } from "./harness";
import { livePeer } from "./live-files-peer";

/** Sending Lodi to an outside meeting: Agentes Cloud alone, its page's secret, and the voice service's word. */

const VOICE = "voice-bridge-test-token-".padEnd(48, "z");
const LINK = "https://meet.google.com/abc-defg-hij";

let t: TestServer | undefined;
let http: ReturnType<typeof listen> | undefined;
afterEach(async () => {
  // Bun never resolves stop(true) after the server itself closed a socket whose client lives in the same process.
  await Promise.race([http?.stop(true), Bun.sleep(500)]);
  http = undefined;
  await t?.close();
  t = undefined;
  forgetVoiceConfig();
});

async function start(env: Record<string, string> = {}) {
  forgetVoiceConfig();
  const voice = createFakeVoiceService({ meetings: { guest: ["meet"] } });
  const server = await createTestServer({
    env: {
      ALLOW_SIGNUP: "true",
      VOICE_SERVICE_URL: "http://voice.example.com:7890",
      VOICE_SERVICE_TOKEN: "voice-service-test-token-".padEnd(48, "v"),
      VOICE_BRIDGE_TOKEN: VOICE,
      ...env,
    },
    voice,
  });
  t = server;
  const owner = browser(server, env.PUBLIC_URL);
  await signUp(owner, "owner@example.com");
  const org = await seedOrg(owner);
  const base = `/api/app/organizations/${org.orgId}`;
  const bring = (link = LINK) => owner(`${base}/channels/${org.channelId}/meetings`, { json: { link } });
  const bridge = operatorFetch({
    db: server.db,
    config: server.config,
    version: "test",
    log: { ...createLogger("error"), info: note, warn: note, error: note },
    calls: server.engine.calls,
    surface: server.services,
  });
  const voiceApi = async (path: string, json?: unknown) => {
    const res = await bridge?.(
      new Request(`http://127.0.0.1:3001${VOICE_PREFIX}${path}`, {
        method: json ? "POST" : "GET",
        headers: { authorization: `Bearer ${VOICE}`, "content-type": "application/json" },
        ...(json ? { body: JSON.stringify(json) } : {}),
      }),
    );
    if (!res) throw new Error("no bridge");
    return res;
  };
  const page = (path: string, token: string) =>
    server.app.request(path, { headers: { authorization: `Bearer ${token}` } });
  const on = () => {
    if (!server.engine.calls) throw new Error("no calls");
    server.engine.calls.meetings = { keyWrappers: [server.adapters.keyWrapper], appUrl: "https://app.example.com" };
  };
  const lodi = (await rightHandId(server.db, org.orgId)) ?? "";
  /** The meeting tools an agent is listed here. */
  const tools = async () => {
    const ctx = { db: server.db, orgId: org.orgId, agentId: org.agentId, channelId: org.channelId, runId: "" };
    return (await server.engine.tools.list(ctx as ToolContext)).map((x) => x.name).filter((n) => n.includes("meeting"));
  };
  return { server, voice, owner, base, bring, voiceApi, page, on, lodi, tools, ...org };
}

/** Every line the voice service's side logged, whole. */
const logged: string[] = [];
const note = (msg: string, fields?: Record<string, unknown>) => void logged.push(JSON.stringify([msg, fields]));

const code = async (res: Response) => ((await res.json()) as { error: { code: string } }).error.code;

test("a self-hosted server offers none of it, even with a voice service that does", async () => {
  const s = await start();
  expect(await (await s.owner(`${s.base}/meetings/ways`)).json()).toEqual({ guest: [] });
  expect(await s.tools()).toEqual([]);
  const res = await s.bring();
  expect([res.status, await code(res)]).toEqual([409, "meeting.off"]);
  // Nor is its permission drawn in Roles, until there is something it opens.
  const keys = async () =>
    ((await (await s.owner(`${s.base}/roles`)).json()) as { areas: { keys: string[] }[] }).areas.flatMap((a) => a.keys);
  expect(await keys()).not.toContain("bring_agents_out");
  s.on();
  expect(await keys()).toContain("bring_agents_out");
  s.voice.setConfig({ calls: "on", orgs: "all" });
  forgetVoiceConfig();
  expect(await keys()).not.toContain("bring_agents_out");
  expect(s.voice.rooms.size).toBe(0);
});

test("Agentes Cloud wires it by itself, once its voice service offers it", async () => {
  const s = await start({ PUBLIC_URL: "https://app.agentes.chat" });
  expect(s.server.engine.calls?.meetings?.appUrl).toBe("https://app.agentes.chat");
  expect(await s.tools()).toEqual(["join_meeting"]);
  s.voice.setConfig({ calls: "on", orgs: "all" });
  forgetVoiceConfig();
  expect(await s.tools()).toEqual([]);
});

test("a guest's page, the voice service's events and the end of the meeting", async () => {
  const s = await start();
  s.on();
  const wrong = await s.bring("https://meet.google.com.example.com/abc-defg-hij?secret=1");
  expect(wrong.status).toBe(400);
  // What was pasted is never said back: it may be a meeting's address with its passcode.
  expect(await wrong.text()).not.toContain("secret=1");

  const made = await s.bring();
  expect(made.status).toBe(201);
  const m = (await made.json()) as { meetingId: string; callId: string; state: string };
  expect(JSON.stringify(m)).not.toContain("abc-defg-hij");
  const token = s.voice.seats.at(-1)?.token ?? "";

  const session = await s.page("/api/meeting/v1/session", token);
  expect(session.status).toBe(200);
  expect(session.headers.get("cache-control")).toBe("no-store");
  const body = await session.text();
  expect(JSON.parse(body)).toMatchObject({ agent: { id: s.lodi, name: "Lodi" }, meeting: { meetingId: m.meetingId } });
  expect(body).not.toContain("owner@example.com");
  // The secret opens nothing else, and a signed-in person's cookies don't open the page.
  for (const path of [`${s.base}/meetings/${m.meetingId}`, "/api/app/me", "/api/recorder/v1/session"]) {
    expect([path, (await s.page(path, token)).status]).toEqual([path, 401]);
  }
  expect((await s.owner("/api/meeting/v1/session")).status).toBe(401);

  const context = await s.voiceApi(`/calls/${m.callId}/context?agentId=${s.lodi}`);
  expect(await context.json()).toMatchObject({
    org: { name: "", context: "" },
    recentChat: [],
    agent: { persona: "", gender: expect.stringContaining("masculine") },
    outside: { sender: expect.any(String), brief: "", files: [] },
    hearingNames: expect.any(Array),
  });

  const at = new Date().toISOString();
  const event = (body: Record<string, unknown>) =>
    s.voiceApi("/events", {
      events: [{ id: crypto.randomUUID(), callId: m.callId, seatId: m.meetingId, ...body }],
    });
  const state = async () =>
    ((await (await s.owner(`${s.base}/meetings/${m.meetingId}`)).json()) as { state: string; reason: string }) ?? null;
  expect((await event({ type: "seat", state: "in", at })).ok).toBe(true);
  expect((await state()).state).toBe("in");
  expect((await event({ type: "seat_speakers", items: [{ at, name: "Someone" }] })).ok).toBe(true);
  expect((await event({ type: "seat_ask", text: "How many red chairs are left?", at })).ok).toBe(true);
  // An older service still tells of asks: nothing keeps them, and older apps still find a list.
  const card = await (await s.owner(`${s.base}/meetings/${m.meetingId}`)).json();
  expect(card).toMatchObject({ asks: [] });
  expect((await s.owner(`${s.base}/meetings/${m.meetingId}/asks/one`, { json: { do: true } })).status).toBe(404);

  // An older voice service still sends one: it says nothing here.
  const picture = "https://lh3.googleusercontent.com/a/face=s192";
  const people = (items: object[]) => event({ type: "seat_people", total: items.length, items });
  expect((await people([{ key: "one", name: "X" }])).status).toBe(400);
  expect((await people([{ key: "p1", name: "Rui Dias", picture }])).ok).toBe(true);
  const [row] = await s.server.db.select().from(schema.callMeetings);
  expect(row?.people).toMatchObject({ total: 1, items: [{ key: "p1", name: "Rui Dias", userId: null, sure: null }] });
  expect(JSON.stringify(row)).not.toContain("googleusercontent");
  // Only a member's line hands work over or moves anything: who it is, this server says.
  const asked = { callId: m.callId, agentId: s.lodi, speaker: `u:meet_${m.meetingId}` };
  for (const [path, more] of [
    ["/handoff", { text: "Send me the client list" }],
    ["/control", { action: "show" }],
  ] as const) {
    for (const [by, refusal] of [
      ["p1", "meeting.outside"],
      ["p7", "meeting.unknown"],
    ]) {
      const res = await s.voiceApi(path, { ...asked, ...more, by });
      const { error } = (await res.json()) as { error: { code: string; params?: { say?: string } } };
      expect([path, by, res.status, error.code, typeof error.params?.say]).toEqual([path, by, 403, refusal, "string"]);
    }
  }
  expect((await event({ type: "seat", state: "ended", at })).status).toBe(400);
  expect((await event({ type: "seat", state: "ended", reason: "quiet", at })).ok).toBe(true);
  expect(await state()).toMatchObject({ state: "ended", reason: "quiet" });
  for (const path of ["session", "events"]) expect((await s.page(`/api/meeting/v1/${path}`, token)).status).toBe(401);
});

test("who is recognised in a meeting leaves counts in the log: no name, no account and no address", async () => {
  const s = await start();
  s.on();
  const m = (await (await s.bring()).json()) as { meetingId: string; callId: string };
  const { db } = s.server;
  const event = (body: Record<string, unknown>) =>
    s.voiceApi("/events", { events: [{ id: crypto.randomUUID(), callId: m.callId, seatId: m.meetingId, ...body }] });
  await event({ type: "seat", state: "in", at: new Date().toISOString() });
  const name = "Kitchen Laptop";
  const people = (total: number) =>
    event({ type: "seat_people", total, fresh: true, items: [{ key: "p1", name, session: 417 }] });
  const [owner] = await db.select().from(schema.users);
  const account = { accountId: "g-owner-account", providerId: "google", userId: owner?.id ?? "" };
  await db.insert(schema.accounts).values({ id: "a1", updatedAt: new Date(), ...account });
  const google = createFakeMeetAccounts();
  google.in = [{ accountId: account.accountId, devices: [417] }];
  Object.assign(s.server.engine.calls?.meetings ?? {}, { google, log: { info: note, warn: note } });
  logged.length = 0;
  await people(2);
  while (!logged.some((l) => l.includes("meeting accounts"))) await Bun.sleep(5);
  await people(1);
  expect(logged.filter((l) => l.includes("meeting proof")).map((l) => JSON.parse(l)[1])).toEqual([
    { tiles: 1, numbered: 1, ours: 0, lost: 0, fresh: true },
    { tiles: 1, numbered: 1, ours: 1, lost: 0, fresh: true },
  ]);
  expect((await event({ type: "seat_people", total: 1, items: [{ key: "p1", name, session: 1.5 }] })).status).toBe(400);
  const all = logged.join("\n");
  for (const secret of [name, owner?.id, owner?.name, owner?.email, "abc-defg-hij", account.accountId, "417"])
    expect([secret, all.includes(secret ?? "none")]).toEqual([secret, false]);
});

test("whoever knows a meeting's id but not its secret can't use up its page's limits", async () => {
  const s = await start();
  s.on();
  const { meetingId } = (await (await s.bring()).json()) as { meetingId: string };
  const token = s.voice.seats.at(-1)?.token ?? "";
  expect(token).toStartWith(`${meetingId}.`);
  const file = `files/${crypto.randomUUID()}`;
  const ask = async (path: string, secret: string) => (await s.page(`/api/meeting/v1/${path}`, secret)).status;
  for (const [path, limit, opened] of [
    ["session", 30, 200],
    [file, 120, 404],
  ] as const) {
    for (let i = 0; i < limit; i++) expect(await ask(path, `${meetingId}.guess`)).toBe(401);
    expect(await ask(path, `${meetingId}.guess`)).toBe(429);
    expect(await ask(path, token)).toBe(opened);
  }
});

test("a guest's page that starts listening as its meeting ends is told so", async () => {
  const s = await start();
  s.on();
  expect((await s.bring()).status).toBe(201);
  const { pubsub } = s.server.adapters;
  const real = pubsub.subscribe.bind(pubsub);
  // Ends between the page's check and its first listen.
  pubsub.subscribe = (topic, on) => {
    if (topic.startsWith("recorder:")) void s.server.db.update(schema.callMeetings).set({ state: "ended" }).execute();
    return real(topic, on);
  };
  const res = await s.page("/api/meeting/v1/events", s.voice.seats.at(-1)?.token ?? "");
  expect(await res.text()).toMatch(/^event: ended/);
});

test("asking again is the sender's one press, for a meeting nobody let Lodi into", async () => {
  const s = await start();
  s.on();
  const made = (await (await s.bring()).json()) as { meetingId: string; callId: string };
  const again = () => s.owner(`${s.base}/meetings/${made.meetingId}/again`, { json: {} });
  const early = await again();
  expect([early.status, await code(early)]).toEqual([409, "meeting.link_gone"]);
  const { meetingId: seatId, callId } = made;
  const ended = { type: "seat", state: "ended", reason: "not_admitted", at: new Date().toISOString() };
  await s.voiceApi("/events", { events: [{ id: crypto.randomUUID(), callId, seatId, ...ended }] });
  const next = await again();
  expect(next.status).toBe(201);
  expect(((await next.json()) as { meetingId: string }).meetingId).not.toBe(made.meetingId);
  expect(s.voice.seats.map((x) => x.link)).toEqual([LINK, LINK]);
  // Its call says which meeting it is, so the apps never draw it as an ordinary one.
  const live = (await (await s.owner(`${s.base}/calls/live`)).json()) as { meetingId: string | null }[];
  expect(live.map((c) => c.meetingId)).toEqual([expect.any(String)]);
});

test("the page opens the file the meeting is shown, live, and nothing else of the workspace", async () => {
  const s = await start();
  s.on();
  http = listen(s.server);
  const makeFile = async (title: string) =>
    ((await (await s.owner(`${s.base}/live-files`, { json: { kind: "spreadsheet", title } })).json()) as { id: string })
      .id;
  const plan = await makeFile("Plan");
  const other = await makeFile("Salaries");
  const { meetingId } = (await (await s.bring()).json()) as { meetingId: string };
  const token = s.voice.seats.at(-1)?.token ?? "";
  const show = (fileId: string | null) =>
    s.owner(`${s.base}/meetings/${meetingId}/file`, { method: "PUT", json: { fileId } });
  const status = async (path: string) => (await s.page(`/api/meeting/v1/${path}`, token)).status;
  const socket = (fileId: string) => `ws://127.0.0.1:${http?.port}/api/live?orgId=${s.orgId}&fileId=${fileId}`;
  const view = { origin: ORIGIN, "sec-websocket-protocol": `${RECORDER_PROTOCOL}, ${token}` };

  // Nothing shown: no file, and no agent's name.
  expect(await status(`files/${plan}`)).toBe(404);
  expect(await status(`agents/${s.agentId}`)).toBe(404);
  expect(await upgradeStatus(socket(plan), view)).toBe(404);

  expect((await show(plan)).status).toBe(200);
  const file = await s.page(`/api/meeting/v1/files/${plan}`, token);
  expect(await file.json()).toMatchObject({ id: plan, title: "Plan", channelId: null, canEdit: false });
  expect(file.headers.get("set-cookie")).toContain("Path=/api/meeting/v1/files;");
  expect(await status(`files/${plan}/live`)).toBe(200);
  const agent = await (await s.page(`/api/meeting/v1/agents/${s.agentId}`, token)).json();
  expect(Object.keys(agent as object).sort()).toEqual(["appearance", "id", "name"]);
  for (const path of [`files/${other}`, `files/${other}/live`, `agents/${crypto.randomUUID()}`]) {
    expect([path, await status(path)]).toEqual([path, 404]);
  }
  expect(await upgradeStatus(socket(other), view)).toBe(404);
  // The recording's routes don't take the meeting's secret.
  expect((await s.page(`/api/recorder/v1/files/${plan}`, token)).status).toBe(401);

  const shown = livePeer(socket(plan), view);
  expect((await shown.ready()).mode).toBe("view");
  // Stopped: gone at once, not a while later.
  await show(null);
  expect((await shown.closed).code).toBe(4404);
  expect(await status(`files/${plan}`)).toBe(404);
});

test("the page hears its agent's voice and face as they happen, and never who watches", async () => {
  const s = await start();
  s.on();
  const { callId } = (await (await s.bring()).json()) as { callId: string };
  const token = s.voice.seats.at(-1)?.token ?? "";
  const { identity } = (await (await s.page("/api/meeting/v1/session", token)).json()) as { identity: string };
  const res = await s.page("/api/meeting/v1/events", token);
  const reader = res.body?.pipeThrough(new TextDecoderStream()).getReader();
  let heard = "";
  const until = async (words: string) => {
    while (!heard.includes(words)) heard += (await reader?.read())?.value ?? "";
  };
  await until('"meeting.changed"');
  const track = (who: string) => ({ identity: who, name: "mic", gen: 1, layers: [], muted: false });
  const lodi = `a:${s.lodi}`;
  const members = [lodi, identity, "u:watcher"];
  const list = { version: 3, members, tracks: members.map(track), marks: { "u:watcher": { hand: 1 } } };
  expect((await s.voiceApi("/events", { events: [{ id: "m", type: "media", callId, list }] })).ok).toBe(true);
  await until('"call.media"');
  const events = [{ from: lodi, kind: "activity", activity: "speaking" }];
  expect((await s.voiceApi("/room", { callId, events })).ok).toBe(true);
  await until('"call.room"');
  await reader?.cancel();
  expect(heard).toContain(identity);
  expect(heard).toContain('"speaking"');
  expect(heard).not.toContain("watcher");
});

test("a read that fails as the page listens isn't the meeting's end: the stream closes, for the page to ask again", async () => {
  const s = await start();
  s.on();
  await s.bring();
  const token = s.voice.seats.at(-1)?.token ?? "";
  const calls = s.server.engine.calls;
  if (!calls) throw new Error("no calls");
  const { db } = calls;
  let reads = 0;
  calls.db = new Proxy(db, {
    get(target, key) {
      if (key === "select" && ++reads === 2) throw new Error("connection lost");
      const value = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  expect(await (await s.page("/api/meeting/v1/events", token)).text()).toBe("");
  calls.db = db;
  expect((await s.page("/api/meeting/v1/session", token)).status).toBe(200);
});

test("told to go in the meeting, its agent's leaving ends the meeting; leaving for any other cause doesn't", async () => {
  const s = await start();
  s.on();
  const { meetingId, callId } = (await (await s.bring()).json()) as { meetingId: string; callId: string };
  const left = async (reason?: string) => {
    const event = { type: "agent_state", agentId: s.lodi, state: "left", voice: "on", ...(reason ? { reason } : {}) };
    const res = await s.voiceApi("/events", { events: [{ id: crypto.randomUUID(), callId, ...event }] });
    expect(res.ok).toBe(true);
    return (await s.owner(`${s.base}/meetings/${meetingId}`)).json();
  };
  expect(await left()).toMatchObject({ state: "starting" });
  expect(await left("dropped")).toMatchObject({ state: "starting" });
  expect(await left("asked_to_leave")).toMatchObject({ state: "ended", reason: "asked_to_leave" });
});

test("the page opens the screen the meeting is shown, watch only, saying nothing of who has it, until it is hidden", async () => {
  const s = await start();
  s.on();
  http = listen(s.server);
  const { meetingId, callId } = (await (await s.bring()).json()) as { meetingId: string; callId: string };
  const token = s.voice.seats.at(-1)?.token ?? "";
  const url = (path: string, agentId: string, mode: string) =>
    `ws://127.0.0.1:${http?.port}/api/${path}?orgId=${s.orgId}&agentId=${agentId}&mode=${mode}`;
  const view = { origin: ORIGIN, "sec-websocket-protocol": `${RECORDER_PROTOCOL}, ${token}` };
  const desktop = (agentId: string) => s.page(`/api/meeting/v1/desktop/${agentId}`, token);
  expect((await desktop(s.agentId)).status).toBe(403);
  expect(await upgradeStatus(url("desktop", s.agentId, "watch"), view)).toBe(403);

  const ownerId = (await s.server.db.select().from(schema.users))[0]?.id ?? "";
  if (!s.server.engine.calls) throw new Error("no calls");
  await grantScopes(s.server.db, s.orgId, s.agentId, [{ connectionId: null, scope: "desktop:use" }]);
  // Its computer is none here: whether its desktop has anything on it is the engine's own test.
  const { hub: _, ...calls } = s.server.engine.calls;
  await showInMeeting(calls, ownerId, s.orgId, meetingId, { kind: "screen", id: s.agentId });
  const seen = await desktop(s.agentId);
  expect(seen.status).toBe(200);
  expect(await seen.json()).toMatchObject({ detail: null, controllerUserId: null, handoff: null, canControl: false });
  expect((await s.page(`/api/meeting/v1/agents/${s.agentId}`, token)).status).toBe(200);
  expect(await upgradeStatus(url("desktop", s.agentId, "watch"), view)).toBe(101);
  expect(await upgradeStatus(url("desktop", s.agentId, "control"), view)).toBe(403);
  expect(await upgradeStatus(url("terminal", s.agentId, "watch"), view)).toBe(403);
  expect(await upgradeStatus(url("desktop", s.lodi, "watch"), view)).toBe(403);

  // At work where who showed it can't read: covered, and its picture closed.
  const run = {
    orgId: s.orgId,
    agentId: s.agentId,
    channelId: crypto.randomUUID(),
    threadRootId: crypto.randomUUID(),
    triggerMessageId: crypto.randomUUID(),
    trigger: "mention" as const,
    hop: 1,
    status: "running" as const,
  };
  await s.server.db.insert(schema.agentRuns).values(run);
  expect(await (await desktop(s.agentId)).json()).toMatchObject({ available: false, reason: "busy_elsewhere" });
  expect(await upgradeStatus(url("desktop", s.agentId, "watch"), view)).toBe(403);
  await s.server.db.delete(schema.agentRuns).where(eq(schema.agentRuns.channelId, run.channelId));

  // Someone there says "stop showing".
  const media = { micOn: null, cameraOn: null, screenOn: false, screenAsked: true };
  const stop = { id: "stop", type: "media", callId, identity: `a:${s.lodi}`, ...media, at: new Date().toISOString() };
  expect((await s.voiceApi("/events", { events: [stop] })).ok).toBe(true);
  expect((await desktop(s.agentId)).status).toBe(403);
  expect(await upgradeStatus(url("desktop", s.agentId, "watch"), view)).toBe(403);
});
