import { afterAll, beforeAll, expect, test } from "bun:test";
import { createFakeVoiceService } from "@agenteschat/adapters";
import { and, eq, schema } from "@agenteschat/db";
import { forgetVoiceConfig, SURFACE_PREFIX } from "@agenteschat/engine";
import { createLogger } from "../src/logger";
import { OPERATOR_API_PREFIX, operatorFetch } from "../src/operator/app";
import { VOICE_PREFIX } from "../src/voice-bridge/app";
import { type Browser, browser, createTestServer, seedOrg, signUp, type TestServer } from "./harness";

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
};

let t: TestServer;
let owner: Browser;
let org: Awaited<ReturnType<typeof seedOrg>>;
let callId = "";

beforeAll(async () => {
  forgetVoiceConfig();
  t = await createTestServer({ env: ENV, voice: createFakeVoiceService() });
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

const listener = () => {
  const fetch = operatorFetch({
    db: t.db,
    config: t.config,
    version: "test",
    log: createLogger("error"),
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
    agent: { name: string };
    org: { context: string };
    roster: { identity: string; kind: string }[];
  };
  expect(body.call).toMatchObject({ orgId: org.orgId, kind: "channel" });
  expect(body.agent.name).toBe("Dev");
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
    .map((l) => JSON.parse(l) as { delta?: string; done?: boolean; costNanoUsd?: number });
  expect(lines.at(-1)?.done).toBe(true);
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

test("work asked out loud is posted as the person, naming the agent, and starts its run", async () => {
  const me = (await (await owner("/api/app/me")).json()) as { id?: string; user?: { id: string } };
  const userId = me.user?.id ?? me.id ?? "";
  const res = await call(`${VOICE_PREFIX}/handoff`, VOICE, {
    json: { callId, agentId: org.agentId, speaker: `u:${userId}`, text: "check why the deploy failed" },
  });
  expect(res.status).toBe(200);
  const { messageId } = (await res.json()) as { messageId: string };
  const [m] = await t.db.select().from(schema.messages).where(eq(schema.messages.id, messageId));
  expect(m?.authorUserId).toBe(userId);
  expect(m?.body).toBe("@dev check why the deploy failed");
  expect((m?.meta as { spoken?: unknown } | undefined)?.spoken).toEqual({ callId, agentId: org.agentId });
  const runs = await t.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.triggerMessageId, messageId));
  expect(runs).toHaveLength(1);
  const chat = await call(`${VOICE_PREFIX}/chat`, VOICE, { json: { callId, agentId: org.agentId, text: "On it." } });
  expect(chat.status).toBe(200);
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
