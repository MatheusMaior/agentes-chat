import { afterAll, beforeAll, expect, test } from "bun:test";
import { createFakeVoiceService, type FakeVoiceService, userTopic } from "@agenteschat/adapters";
import { and, eq, gte, schema } from "@agenteschat/db";
import { forgetVoiceConfig, type JudgeRequest, SURFACE_PREFIX, WHO_KIND } from "@agenteschat/engine";
import type { ModelRequest } from "@agenteschat/providers";
import { cameraSceneMeta } from "@agenteschat/ui/camera/catalog";
import { createLogger } from "../src/logger";
import { OPERATOR_API_PREFIX, operatorFetch } from "../src/operator/app";
import { VOICE_PREFIX } from "../src/voice-bridge/app";
import { type Browser, browser, createTestServer, joinByInvitation, seedOrg, signUp, type TestServer } from "./harness";

/** The voice service's way back in (ADR 0298): its own token, its events, spoken answers and work handed over. */

const OPERATOR = "operator-test-token-".padEnd(48, "x");
const SURFACE = "surface-test-token-".padEnd(48, "y");
const VOICE = "voice-bridge-test-token-".padEnd(48, "z");
const ENV = {
  ALLOW_SIGNUP: "true",
  OPERATOR_API_TOKEN: OPERATOR,
  SURFACE_BRIDGE_TOKEN: SURFACE,
  SURFACE_NAME: "Example Chat",
  SURFACE_OPEN_URL: "https://chat.example.com/open?text={text}",
  VOICE_SERVICE_URL: "http://voice.example.com:7890",
  VOICE_SERVICE_TOKEN: "voice-service-test-token-".padEnd(48, "v"),
  VOICE_BRIDGE_TOKEN: VOICE,
  // The router's calibrated judge decides here; the default, the calls' reply model, is covered in the engine's tests.
  VOICE_WHO_MODEL: "router",
};

let t: TestServer;
let owner: Browser;
let org: Awaited<ReturnType<typeof seedOrg>>;
let callId = "";
let voice: FakeVoiceService;
const whoAsked: JudgeRequest[] = [];
/** The fake router judge for calls: its pick by the turn's text. */
const WHO_PICKS: Record<string, string> = {
  "Tá, Dev, você consegue compartilhar a tela aí?": "Dev",
  "o Dev me mandou mensagem no privado": "nobody",
  "Bom dia, pessoal!": "everyone",
  "essa parte a gente resolve sozinho": "aside",
};

beforeAll(async () => {
  forgetVoiceConfig();
  voice = createFakeVoiceService({ ownAiOrgs: [] });
  t = await createTestServer({
    env: ENV,
    voice,
    judge: (kind, _id, state, _q, request) => {
      if (kind !== WHO_KIND) return undefined;
      whoAsked.push(request);
      const turn = String(state.turn);
      if (turn === "slow") throw new Error("no answer in time");
      return WHO_PICKS[turn];
    },
  });
  owner = browser(t);
  await signUp(owner, "owner@example.com");
  org = await seedOrg(owner);
  const started = await owner(`/api/app/organizations/${org.orgId}/channels/${org.channelId}/call`, {
    json: { clientId: "c1" },
  });
  callId = ((await started.json()) as { call: { id: string } }).call.id;
  await owner(`/api/app/organizations/${org.orgId}/calls/${callId}/agents`, { json: { agentId: org.agentId } });
});
afterAll(() => t.close());

/** What the bridge logged at info, by message. */
const logged: { msg: string; fields: Record<string, unknown> }[] = [];

const listener = () => {
  const fetch = operatorFetch({
    db: t.db,
    config: t.config,
    version: "test",
    log: { ...createLogger("error"), info: (msg, fields) => void logged.push({ msg, fields: fields ?? {} }) },
    calls: t.engine.calls,
    surface: t.services,
  });
  if (!fetch) throw new Error("no listener");
  return fetch;
};

const call = (path: string, token: string | null, init: { method?: string; json?: unknown } = {}) =>
  listener()(
    new Request(`http://127.0.0.1:3001${path}`, {
      method: init.method ?? (init.json === undefined ? "GET" : "POST"),
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(init.json === undefined ? {} : { "content-type": "application/json" }),
      },
      body: init.json === undefined ? undefined : JSON.stringify(init.json),
    }),
  );

test("its token opens only the voice bridge, and no other token opens it", async () => {
  const context = `${VOICE_PREFIX}/calls/${callId}/context?agentId=${org.agentId}`;
  expect((await call(context, VOICE)).status).toBe(200);
  for (const other of [OPERATOR, SURFACE, null]) expect((await call(context, other)).status).toBe(401);
  expect((await call(`${OPERATOR_API_PREFIX}/health`, VOICE)).status).toBe(401);
  expect((await call(`${SURFACE_PREFIX}/health`, VOICE)).status).toBe(401);
});

test("the call's context names the agent, the workspace and who is in it", async () => {
  const res = await call(`${VOICE_PREFIX}/calls/${callId}/context?agentId=${org.agentId}`, VOICE);
  const body = (await res.json()) as {
    call: { orgId: string; kind: string };
    agent: {
      name: string;
      computer: boolean;
      screen: boolean;
      camera: { scene: string; name: string; line: string };
    };
    cameraRooms: { id: string; name: string; line: string }[];
    org: { context: string };
    roster: { identity: string; kind: string }[];
  };
  expect(body.call).toMatchObject({ orgId: org.orgId, kind: "channel" });
  expect(body.agent.name).toBe("Dev");
  expect(body.agent.computer).toBe(false);
  // No browser on a desktop: nothing it does on a computer can show on its tile.
  expect(body.agent.screen).toBe(false);
  // Where its camera shows it, so it can talk about its room.
  expect(cameraSceneMeta(body.agent.camera.scene)?.line).toBe(body.agent.camera.line);
  expect(body.agent.camera.name.length).toBeGreaterThan(0);
  expect(body.cameraRooms.map((r) => r.id)).toContain(body.agent.camera.scene);
  expect(body.org.context).toBe("Acme builds rockets.");
  expect(body.roster.map((r) => r.kind).sort()).toEqual(["agent", "person"]);
});

test("events are safe twice", async () => {
  const events = [
    {
      id: "e1",
      type: "utterances",
      callId,
      items: [{ speaker: `a:${org.agentId}`, startMs: 100, endMs: 900, text: "Hello there", lang: "en" }],
    },
    { id: "e2", type: "activity", callId, at: new Date().toISOString() },
  ];
  for (let i = 0; i < 2; i++) {
    const res = await call(`${VOICE_PREFIX}/events`, VOICE, { json: { events } });
    expect(await res.json()).toEqual({ ok: true });
  }
  const rows = await t.db.select().from(schema.callUtterances).where(eq(schema.callUtterances.callId, callId));
  expect(rows).toHaveLength(1);
  const bad = await call(`${VOICE_PREFIX}/events`, VOICE, { json: { events: [{ id: "x", type: "nope", callId }] } });
  expect(bad.status).toBe(400);
});

test("the agents' live events and media lists go to the people in the call; a stranger's events are dropped", async () => {
  const me = (await (await owner("/api/app/me")).json()) as { id?: string; user?: { id: string } };
  const userId = me.user?.id ?? me.id ?? "";
  const got: Record<string, unknown>[] = [];
  t.adapters.pubsub.subscribe(userTopic(org.orgId, userId), (e) => got.push(e as (typeof got)[number]));
  const face = { from: `a:${org.agentId}`, kind: "face", face: { k: "speak", p: "start" } };
  const stranger = { from: `a:${crypto.randomUUID()}`, kind: "activity", activity: "speaking" };
  const res = await call(`${VOICE_PREFIX}/room`, VOICE, { json: { callId, events: [face, stranger] } });
  expect(await res.json()).toEqual({ ok: true });
  expect(got.find((e) => e.type === "call.room")?.events).toEqual([face]);
  const person = await call(`${VOICE_PREFIX}/room`, VOICE, {
    json: { callId, events: [{ from: `u:${userId}`, kind: "activity", activity: "speaking" }] },
  });
  expect(person.status).toBe(400);
  const list = {
    version: 1,
    members: [`u:${userId}`],
    tracks: [{ identity: `u:${userId}`, name: "mic", gen: 1, muted: false, layers: [] }],
  };
  await call(`${VOICE_PREFIX}/events`, VOICE, { json: { events: [{ id: "m1", type: "media", callId, list }] } });
  expect(got.find((e) => e.type === "call.media")).toEqual({ type: "call.media", callId, list });
});

test("an sfu call carries the same marks and moments as a room: hands, quieted agents, reactions, walks, longer work", async () => {
  const me = (await (await owner("/api/app/me")).json()) as { id?: string; user?: { id: string } };
  const userId = me.user?.id ?? me.id ?? "";
  const got: Record<string, unknown>[] = [];
  t.adapters.pubsub.subscribe(userTopic(org.orgId, userId), (e) => got.push(e as (typeof got)[number]));
  const agent = `a:${org.agentId}`;
  const moments = [
    { from: agent, kind: "face", face: { k: "react", r: "other-screen" } },
    { from: agent, kind: "face", face: { k: "walk", to: "a:another-agent", at: 1_765_000_000_000 } },
    { from: agent, kind: "face", face: { k: "walk", to: null, at: 1_765_000_008_000 } },
    { from: agent, kind: "activity", activity: "working" },
  ];
  const res = await call(`${VOICE_PREFIX}/room`, VOICE, { json: { callId, events: moments } });
  expect(await res.json()).toEqual({ ok: true });
  expect(got.find((e) => e.type === "call.room")?.events).toEqual(moments);
  const list = {
    version: 2,
    members: [`u:${userId}`, agent],
    tracks: [],
    marks: {
      [`u:${userId}`]: { hand: 1_765_000_000_000 },
      [agent]: { hand: null, quiet: true, screen: true, camera: false, scene: "cabin" },
    },
  };
  await call(`${VOICE_PREFIX}/events`, VOICE, { json: { events: [{ id: "m2", type: "media", callId, list }] } });
  expect(got.find((e) => e.type === "call.media")).toEqual({ type: "call.media", callId, list });
});

test("a spoken answer streams as NDJSON and is recorded as voice usage with the workspace and the agent", async () => {
  const res = await call(`${VOICE_PREFIX}/reply`, VOICE, {
    json: {
      callId,
      agentId: org.agentId,
      system: "You are in a call.",
      messages: [{ role: "user", content: "Dev, how did the deploy go?" }],
      maxTokens: 120,
    },
  });
  expect(res.status).toBe(200);
  expect(res.headers.get("content-type")).toBe("application/x-ndjson");
  const lines = (await res.text())
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l) as { delta?: string; done?: boolean; costNanoUsd?: number; screen?: boolean });
  expect(lines.at(-1)?.done).toBe(true);
  // Whether its screen can show now, said once.
  expect(lines.map((l) => l.screen).filter((s) => s !== undefined)).toEqual([false]);
  expect(lines[0]).toEqual({ delta: expect.any(String), screen: false });
  expect(lines.some((l) => typeof l.delta === "string")).toBe(true);
  const usage = await t.db
    .select()
    .from(schema.usageRecords)
    .where(and(eq(schema.usageRecords.orgId, org.orgId), eq(schema.usageRecords.kind, "voice")));
  expect(usage).toHaveLength(1);
  expect(usage[0]?.agentId).toBe(org.agentId);
  const refused = await call(`${VOICE_PREFIX}/reply`, VOICE, {
    json: {
      callId,
      agentId: crypto.randomUUID(),
      system: "x",
      messages: [{ role: "user", content: "hi" }],
      maxTokens: 10,
    },
  });
  expect(refused.status).toBe(403);
});

test("an agent on its own AI: refused before a word with why and the line to say, and warmed without an error", async () => {
  const config = voice.config;
  const on = await config();
  forgetVoiceConfig();
  voice.config = async () => ({ ...on, ownAiOrgs: "all" });
  const before = await t.db.select().from(schema.providerCredentials);
  await t.db.update(schema.providerCredentials).set({ revokedAt: new Date() });
  try {
    const input = { callId, agentId: org.agentId, system: "You talk." };
    const res = await call(`${VOICE_PREFIX}/reply`, VOICE, {
      json: { ...input, messages: [{ role: "user", content: "Is it out?" }], maxTokens: 200, lang: "pt" },
    });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      error: {
        code: "call.ai",
        message: expect.any(String),
        params: { ai: "no_ai", say: "Ainda não consigo responder: não tenho uma IA conectada.", forYou: false },
      },
    });
    for (const more of [{ own: "You are Dev." }, { end: true }]) {
      const warmed = await call(`${VOICE_PREFIX}/warm`, VOICE, { json: { ...input, ...more } });
      expect([warmed.status, await warmed.json()]).toEqual([200, { ok: true }]);
    }
    expect((await call(`${VOICE_PREFIX}/warm`, OPERATOR, { json: input })).status).toBe(401);
  } finally {
    voice.config = config;
    forgetVoiceConfig();
    for (const { id, revokedAt } of before)
      await t.db.update(schema.providerCredentials).set({ revokedAt }).where(eq(schema.providerCredentials.id, id));
  }
});

test("a hosted voice's speech is one voice usage row per event, written once, the agent kept only while it is in the call", async () => {
  const id = crypto.randomUUID();
  const speech = (agentId: string, rowId: string) => ({
    id: rowId,
    type: "speech",
    callId,
    agentId,
    provider: "hosted-voice",
    model: "voice-model-1",
    characters: 120,
    costNanoUsd: 1_800_000,
  });
  for (let i = 0; i < 2; i++) {
    const res = await call(`${VOICE_PREFIX}/events`, VOICE, { json: { events: [speech(org.agentId, id)] } });
    expect(await res.json()).toEqual({ ok: true });
  }
  const stranger = crypto.randomUUID();
  await call(`${VOICE_PREFIX}/events`, VOICE, { json: { events: [speech(crypto.randomUUID(), stranger)] } });
  const rows = await t.db
    .select()
    .from(schema.usageRecords)
    .where(and(eq(schema.usageRecords.orgId, org.orgId), eq(schema.usageRecords.provider, "hosted-voice")));
  expect(
    rows.map((r) => [r.id, r.agentId, r.kind, r.model, r.inputTokens, r.outputTokens, r.costNanoUsd, r.billedTo]),
  ).toEqual(
    expect.arrayContaining([
      [id, org.agentId, "voice", "voice-model-1", 120, 0, 1_800_000, "org"],
      [stranger, null, "voice", "voice-model-1", 120, 0, 1_800_000, "org"],
    ]),
  );
  expect(rows).toHaveLength(2);
  const bad = await call(`${VOICE_PREFIX}/events`, VOICE, { json: { events: [speech(org.agentId, "not-a-uuid")] } });
  expect(bad.status).toBe(400);
});

test("work asked out loud starts the agent's own run, posted as nobody else", async () => {
  const me = (await (await owner("/api/app/me")).json()) as { id?: string; user?: { id: string } };
  const userId = me.user?.id ?? me.id ?? "";
  const res = await call(`${VOICE_PREFIX}/handoff`, VOICE, {
    json: {
      callId,
      agentId: org.agentId,
      speaker: `u:${userId}`,
      text: "why did the deploy fail?",
      task: "Find why the last deploy failed",
    },
  });
  expect(res.status).toBe(200);
  const { messageId } = (await res.json()) as { messageId: string };
  const [m] = await t.db.select().from(schema.messages).where(eq(schema.messages.id, messageId));
  expect(m?.authorUserId).toBeNull();
  expect(m?.authorAgentId).toBe(org.agentId);
  expect((m?.meta as { notice?: { kind?: string; refs?: Record<string, string> } } | undefined)?.notice).toMatchObject({
    kind: "call_ask",
    refs: { personId: userId, callId },
  });
  const runs = await t.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.triggerMessageId, messageId));
  expect(runs).toHaveLength(1);
  const chat = await call(`${VOICE_PREFIX}/chat`, VOICE, { json: { callId, agentId: org.agentId, text: "On it." } });
  expect(chat.status).toBe(200);
});

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=";
const myId = async () => {
  const me = (await (await owner("/api/app/me")).json()) as { id?: string; user?: { id: string } };
  return me.user?.id ?? me.id ?? "";
};

test("a spoken answer sees the screen a person shares, as a look's result after their last words", async () => {
  const userId = await myId();
  const before = t.provider.calls.length;
  const res = await call(`${VOICE_PREFIX}/reply`, VOICE, {
    json: {
      callId,
      agentId: org.agentId,
      system: "You are in a call.",
      messages: [
        { role: "user", content: "Owner: hi Dev" },
        { role: "assistant", content: "Hi!" },
        { role: "user", content: "Owner: can you see my screen?" },
      ],
      maxTokens: 120,
      screen: { speaker: `u:${userId}`, mediaType: "image/png", data: PNG },
    },
  });
  expect(res.status).toBe(200);
  await res.text();
  const request = t.provider.calls.at(-1)?.request;
  expect(t.provider.calls.length).toBe(before + 1);
  expect(request?.tools?.map((x) => x.name)).toEqual(["look_at_shared_screen"]);
  const [first, answer, words, look, seen] = request?.messages ?? [];
  expect(first?.content).toEqual([{ type: "text", text: "Owner: hi Dev" }]);
  expect(answer?.content).toEqual([{ type: "text", text: "Hi!" }]);
  expect(words?.content).toEqual([
    { type: "text", text: "Owner: can you see my screen?", cache: true },
    // What the tests before wrote in the call's chat comes first.
    { type: "text", text: expect.stringMatching(/(?:^|\n\n)# Now\n/) },
  ]);
  expect(look).toEqual({
    role: "assistant",
    content: [{ type: "tool_use", id: "call_screen", name: "look_at_shared_screen", input: {} }],
  });
  expect(seen?.content).toMatchObject([
    { type: "tool_result", toolUseId: "call_screen", images: [{ mediaType: "image/png", data: PNG }] },
  ]);
  // A screen from someone not in the call is never shown.
  const stranger = await call(`${VOICE_PREFIX}/reply`, VOICE, {
    json: {
      callId,
      agentId: org.agentId,
      system: "x",
      messages: [{ role: "user", content: "hi" }],
      maxTokens: 10,
      screen: { speaker: `u:${crypto.randomUUID()}`, mediaType: "image/png", data: PNG },
    },
  });
  await stranger.text();
  expect(t.provider.calls.at(-1)?.request.messages).toHaveLength(1);
  const bad = await call(`${VOICE_PREFIX}/reply`, VOICE, {
    json: {
      callId,
      agentId: org.agentId,
      system: "x",
      messages: [{ role: "user", content: "hi" }],
      maxTokens: 10,
      screen: { speaker: `u:${userId}`, mediaType: "image/gif", data: PNG },
    },
  });
  expect(bad.status).toBe(400);
});

test("an answer to a person sees their camera as they started speaking, never someone else's", async () => {
  const userId = await myId();
  const ask = (camera: object, speaker = `u:${userId}`) =>
    call(`${VOICE_PREFIX}/reply`, VOICE, {
      json: {
        callId,
        agentId: org.agentId,
        system: "You are in a call.",
        messages: [{ role: "user", content: "Owner: what am I holding?" }],
        maxTokens: 60,
        speaker,
        camera,
      },
    });
  const face = { speaker: `u:${userId}`, mediaType: "image/jpeg", data: PNG };
  await (await ask(face)).text();
  const seen = t.provider.calls.at(-1)?.request.messages.at(-1);
  expect(seen?.content).toMatchObject([
    { type: "tool_result", toolUseId: "call_screen", images: [{ mediaType: "image/jpeg", data: PNG }] },
  ]);
  expect(JSON.stringify(seen)).toContain("camera as they started speaking");
  // Another person's face never goes with an answer to someone else.
  await (await ask(face, `u:${crypto.randomUUID()}`)).text();
  expect(t.provider.calls.at(-1)?.request.messages).toHaveLength(1);
});

/** The request up to its cache point, one line a part: tools, system, then each message's blocks in order. */
function cachedPrefix(request: ModelRequest): string[] {
  const lines = [JSON.stringify(request.tools ?? []), JSON.stringify(request.system)];
  for (const m of request.messages) {
    const blocks = typeof m.content === "string" ? [{ type: "text" as const, text: m.content }] : m.content;
    for (const b of blocks) {
      const { cache, ...rest } = b as typeof b & { cache?: boolean };
      lines.push(JSON.stringify([m.role, rest]));
      if (cache) return lines;
    }
  }
  return lines;
}

test("a screen shared, kept and stopped keeps each answer's cached request a prefix of the next one's", async () => {
  const userId = await myId();
  const screen = { speaker: `u:${userId}`, mediaType: "image/png", data: PNG };
  const talk: { role: "user" | "assistant"; content: string }[] = [];
  const prefixes: string[][] = [];
  for (const [i, shared] of [false, true, true, false].entries()) {
    talk.push({ role: "user", content: `Owner: line ${i}` });
    const res = await call(`${VOICE_PREFIX}/reply`, VOICE, {
      json: {
        callId,
        agentId: org.agentId,
        system: "You are in a call.",
        messages: talk,
        notes: shared ? "Owner shares a screen: you see it." : "Nobody shares a screen.",
        maxTokens: 50,
        ...(shared ? { screen } : {}),
      },
    });
    expect(res.status).toBe(200);
    await res.text();
    const request = t.provider.calls.at(-1)?.request;
    if (!request) throw new Error("no request");
    prefixes.push(cachedPrefix(request));
    talk.push({ role: "assistant", content: `Answer ${i}` });
  }
  for (let i = 1; i < prefixes.length; i++) {
    expect(prefixes[i]?.slice(0, prefixes[i - 1]?.length)).toEqual(prefixes[i - 1] ?? []);
  }
});

test("work handed over keeps the speaker's own shared screen as their file on the ask, never another's", async () => {
  const userId = await myId();
  const own = await call(`${VOICE_PREFIX}/handoff`, VOICE, {
    json: {
      callId,
      agentId: org.agentId,
      speaker: `u:${userId}`,
      text: "fix what you see on my screen",
      screen: { speaker: `u:${userId}`, mediaType: "image/png", data: PNG },
    },
  });
  expect(own.status).toBe(200);
  const [m] = await t.db
    .select()
    .from(schema.messages)
    .where(eq(schema.messages.id, ((await own.json()) as { messageId: string }).messageId));
  const files = (m?.meta as { handOffFiles?: { id: string }[] } | undefined)?.handOffFiles ?? [];
  expect(files).toHaveLength(1);
  const [file] = await t.db
    .select()
    .from(schema.artifacts)
    .where(eq(schema.artifacts.id, files[0]?.id ?? ""));
  expect(file?.channelId).toBe(org.channelId);
  const other = await call(`${VOICE_PREFIX}/handoff`, VOICE, {
    json: {
      callId,
      agentId: org.agentId,
      speaker: `u:${userId}`,
      text: "and this",
      screen: { speaker: `u:${crypto.randomUUID()}`, mediaType: "image/png", data: PNG },
    },
  });
  const [n] = await t.db
    .select()
    .from(schema.messages)
    .where(eq(schema.messages.id, ((await other.json()) as { messageId: string }).messageId));
  expect((n?.meta as { handOffFiles?: unknown } | undefined)?.handOffFiles).toBeUndefined();
});

test("who answers a turn: the router's judge, when chosen, picks among the agents in the call, everyone or nobody", async () => {
  const other = crypto.randomUUID();
  const who = (turn: string, agentId = org.agentId, possiblySaid?: string) =>
    call(`${VOICE_PREFIX}/who`, VOICE, {
      json: {
        callId,
        agentId,
        ...(possiblySaid ? { possiblySaid } : {}),
        speaker: "Walter Demo",
        turn,
        recent: [{ from: "Dev", text: "Pronto." }],
        // An older service still sends when each agent last spoke: ignored.
        agents: [
          { agentId: org.agentId, name: "Dev", role: "Engineer", lastSpokeS: 3, lastSpokeTo: "Walter Demo" },
          { agentId: other, name: "Ops", role: "", lastSpokeS: null, lastSpokeTo: null },
        ],
        people: ["Walter Demo"],
      },
    });
  const answer = async (turn: string) => ((await (await who(turn)).json()) as { answer: string[] }).answer;
  expect(await answer("Tá, Dev, você consegue compartilhar a tela aí?")).toEqual([org.agentId]);
  expect(await answer("o Dev me mandou mensagem no privado")).toEqual([]);
  // Each pick is logged with its reason and time, never the turn's words: a turn nobody answered can be traced here.
  const picks = logged.filter((l) => l.msg === "voice who").map((l) => l.fields);
  expect(picks.at(-2)).toMatchObject({ callId, answer: [org.agentId], reason: expect.stringMatching(/^agent /) });
  expect(picks.at(-1)).toMatchObject({ callId, answer: [], reason: expect.stringMatching(/^nobody /) });
  expect(typeof picks.at(-1)?.ms).toBe("number");
  expect(JSON.stringify(picks)).not.toContain("privado");
  expect(await answer("Bom dia, pessoal!")).toEqual([org.agentId, other]);
  expect(t.engine.calls?.whoModel).toBe("router");
  // The router's calibrated judge decides, for the workspace and the agent expected to answer, and waits up to 2.8 s.
  expect(whoAsked[0]).toMatchObject({
    kind: WHO_KIND,
    orgId: org.orgId,
    agentId: org.agentId,
    calibrated: true,
    timeoutMs: 2800,
  });
  expect(whoAsked[0]?.state).toMatchObject({ turn: "Tá, Dev, você consegue compartilhar a tela aí?" });
  expect(whoAsked[0]?.state).not.toHaveProperty("possiblySaid");
  // The name the service heard in the turn, misheard or not, reaches the judge.
  await who("Deve, qual é o prazo?", org.agentId, "Dev");
  expect(whoAsked.at(-1)?.state).toMatchObject({ turn: "Deve, qual é o prazo?", possiblySaid: "Dev" });
  // No answer in time: a conflict, and nobody answers the turn.
  const slow = await who("slow");
  expect(slow.status).toBe(409);
  expect(((await slow.json()) as { error: { code: string } }).error.code).toBe("call.who_failed");
  expect((await who("Bom dia, pessoal!", other)).status).toBe(403);
  // A turn keeping the agents out: nobody answers, and the service is told to hold them out until one is named.
  const out = (await (await who("essa parte a gente resolve sozinho")).json()) as { answer: string[]; aside?: boolean };
  expect(out).toMatchObject({ answer: [], aside: true });
  expect(logged.filter((l) => l.msg === "voice who").at(-1)?.fields).toMatchObject({ aside: true });
});

test("a line cut short and a raised hand are kept with their mark, and each line's numbers are logged, never its words", async () => {
  const agent = `a:${org.agentId}`;
  const stats = { voice: "f3", model: "tts-x", firstMs: 310, gaps: 2, gapMaxMs: 140, lost: 1, rttMs: 80 };
  const events = [
    {
      id: "m1",
      type: "utterances",
      callId,
      items: [
        { speaker: agent, startMs: 5000, endMs: 6200, text: "Fechei o relatório de", lang: "pt", mark: "cut", stats },
        { speaker: agent, startMs: 4000, endMs: 4000, text: "", lang: null, mark: "hand" },
        { speaker: agent, startMs: 7000, endMs: 7000, text: "", lang: null },
      ],
    },
  ];
  expect(await (await call(`${VOICE_PREFIX}/events`, VOICE, { json: { events } })).json()).toEqual({ ok: true });
  const rows = await t.db
    .select({
      startMs: schema.callUtterances.startMs,
      text: schema.callUtterances.text,
      mark: schema.callUtterances.mark,
    })
    .from(schema.callUtterances)
    .where(and(eq(schema.callUtterances.callId, callId), gte(schema.callUtterances.startMs, 4000)));
  // A row with no words and no hand is nothing.
  expect(rows.sort((a, b) => a.startMs - b.startMs)).toEqual([
    { startMs: 4000, text: "", mark: "hand" },
    { startMs: 5000, text: "Fechei o relatório de", mark: "cut" },
  ]);
  const line = logged.filter((l) => l.msg === "voice line").at(-1)?.fields;
  expect(line).toMatchObject({ callId, speaker: agent, ms: 1200, mark: "cut", ...stats });
  expect(JSON.stringify(logged.filter((l) => l.msg === "voice line"))).not.toContain("relatório");
});

test("the OpenAPI document is the committed contract", async () => {
  const doc = await call(`${VOICE_PREFIX}/openapi.json`, VOICE);
  expect(doc.status).toBe(200);
  const file = Bun.file(`${import.meta.dir}/voice-bridge-openapi.json`);
  // After a deliberate change: UPDATE_VOICE_OPENAPI=1 bun test apps/server/test/voice-bridge.test.ts, then bun run format.
  const body = await doc.json();
  if (process.env.UPDATE_VOICE_OPENAPI === "1") await Bun.write(file, `${JSON.stringify(body, null, 2)}\n`);
  expect(body).toEqual(await file.json());
});

test("a pace asked for aloud is kept for every call only when who asked may change the agent", async () => {
  const bia = await joinByInvitation(t, owner, org.orgId, "bia@example.com");
  const idOf = async (b: Browser) =>
    ((await (await b("/api/auth/get-session")).json()) as { user: { id: string } }).user.id;
  const ask = (speaker: string, json: object) =>
    call(`${VOICE_PREFIX}/control`, VOICE, { json: { callId, agentId: org.agentId, speaker, ...json } });
  const saved = async () =>
    (await t.db.select().from(schema.agents).where(eq(schema.agents.id, org.agentId)))[0]?.callPace;
  const me = `u:${await idOf(owner)}`;
  const said = voice.nows.length;
  const kept = await ask(me, { action: "pace", pace: "slower" });
  expect([kept.status, await kept.json()]).toEqual([200, { kept: true }]);
  expect(await saved()).toBe("slower");
  // The call it was asked in has it already: an echo there could undo a newer one.
  expect(voice.nows.slice(said)).toEqual([]);
  const not = await ask(`u:${await idOf(bia)}`, { action: "pace", pace: "faster" });
  expect([not.status, await not.json()]).toEqual([200, { kept: false }]);
  expect(await saved()).toBe("slower");
  expect((await ask(me, { action: "pace" })).status).toBe(400);
  expect((await ask(me, { action: "pace", pace: "hurried" })).status).toBe(400);
});
