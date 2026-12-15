import { afterEach, expect, test } from "bun:test";
import { createFakeVoiceService, type FakeVoiceService, VoiceServiceError } from "@agenteschat/adapters";
import { forgetVoiceConfig } from "@agenteschat/engine";
import { type Browser, browser, createTestServer, seedOrg, signUp, type TestServer } from "./harness";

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
  expect(await available.json()).toEqual({ available: false });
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

test("a call in a voice channel: start, the live list, an agent in, the transcript, leave", async () => {
  const voice = createFakeVoiceService();
  const { owner, orgId, agentId } = await start(voice);
  expect(await (await owner(`/api/app/organizations/${orgId}/calls/available`)).json()).toEqual({ available: true });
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
  const { call, join } = (await res.json()) as { call: { id: string; kind: string }; join: { url: string } };
  expect(call.kind).toBe("channel");
  expect(join.url).toStartWith("wss://");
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
  const left = await owner(`/api/app/organizations/${orgId}/calls/${call.id}/leave`, { json: {} });
  expect(left.status).toBe(204);
  const after = (await (await owner(`/api/app/organizations/${orgId}/calls/${call.id}`)).json()) as { state: string };
  expect(after.state).toBe("ended");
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
  });
  expect((await stranger(`/api/app/organizations/${orgId}/calls/live`)).status).toBe(403);
  expect((await stranger(`/api/app/organizations/${orgId}/calls/presence`)).status).toBe(403);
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

test("the activity ping is rate limited, and voices list and preview", async () => {
  const { owner, orgId, channelId } = await start();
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
  const built = async (env: Record<string, string>) => {
    t = await createTestServer({ env, voice: createFakeVoiceService() });
    const model = t.engine.calls?.serverModel;
    await t.close();
    t = undefined;
    return model;
  };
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
});
