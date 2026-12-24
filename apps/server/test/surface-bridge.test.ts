import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { testConfig } from "@agenteschat/config";
import { and, asc, desc, eq, schema } from "@agenteschat/db";
import {
  addAgentReaction,
  chartFileId,
  createFileArtifact,
  createOrganization,
  enableSvgRasterizer,
  insertMessage,
  lodiFor,
  mailDetail,
  queueSurfaceDelivery,
  SURFACE_PREFIX,
  setApprovalWording,
  setSurface,
  setSvgRasterizer,
  sha256,
  surfaceFromConfig,
} from "@agenteschat/engine";
import { approvalWording } from "../src/approval-words";
import { createLogger } from "../src/logger";
import { type OperatorDeps, operatorFetch, serveOperatorApi } from "../src/operator/app";
import { type Browser, browser, createTestServer, signUp, type TestServer } from "./harness";

const OPERATOR = "operator-test-token-".padEnd(48, "x");
const BRIDGE = "bridge-test-token-".padEnd(48, "y");
const SURFACE_ENV = {
  SURFACE_BRIDGE_TOKEN: BRIDGE,
  SURFACE_NAME: "Example Chat",
  SURFACE_OPEN_URL: "https://chat.example.com/open?text={text}",
};

let t: TestServer;

beforeAll(async () => {
  t = await createTestServer({
    env: { ...SURFACE_ENV, OPERATOR_API_TOKEN: OPERATOR, ALLOW_SIGNUP: "true", GROQ_API_KEY: "groq-key-1234" },
    // A fake speech provider: the words of any recording.
    speechFetch: (async () => Response.json({ text: "Ada, oi" })) as unknown as typeof fetch,
    // Which workspace a message is about (ADR 0326): the one whose name it says, sure.
    judge: (kind, _q, state) => {
      if (kind !== "surface_place") return undefined;
      const sketches = state.workspaces as Record<string, { name: string }>;
      const [id] = Object.entries(sketches).find(([, w]) => String(state.message).includes(w.name)) ?? [];
      return id ? { choice: id, probabilities: { [id]: 0.9, none: 0.1 } } : undefined;
    },
  });
});
afterAll(() => {
  setSvgRasterizer(null);
  return t.close();
});
beforeEach(() => setSurface(surfaceFromConfig(t.config)));
afterEach(() => setSurface(null));

/** The listener's routing for this config (default: both tokens, as the test server has them). */
function listener(config = t.config) {
  const deps: OperatorDeps = { db: t.db, config, version: "test", log: createLogger("error"), surface: t.services };
  return operatorFetch(deps);
}

async function call(
  fetch: ReturnType<typeof listener>,
  path: string,
  token: string | null,
): Promise<{ status: number; code: string | null; body: Record<string, unknown> }> {
  if (!fetch) throw new Error("no listener");
  const res = await fetch(
    new Request(`http://127.0.0.1${path}`, { headers: token === null ? {} : { authorization: `Bearer ${token}` } }),
  );
  const body = (await res.json()) as Record<string, unknown>;
  const error = body.error as { code?: string } | undefined;
  return { status: res.status, code: error?.code ?? null, body };
}

const ORGS = "/api/operator/v1/orgs";
const HEALTH = `${SURFACE_PREFIX}/health`;

test("no listener when neither token is set", () => {
  expect(listener(testConfig())).toBeNull();
  expect(serveOperatorApi({ db: t.db, config: testConfig(), version: "test", log: createLogger("error") })).toBeNull();
});

test("the bridge token alone: the bridge answers with it, and nothing under the operator prefix answers", async () => {
  const fetch = listener(testConfig(SURFACE_ENV));
  const ok = await call(fetch, HEALTH, BRIDGE);
  expect(ok.status).toBe(200);
  expect(ok.body).toEqual({ ok: true, surface: "Example Chat", version: "test" });
  expect((await call(fetch, HEALTH, null)).status).toBe(401);
  const wrong = await call(fetch, HEALTH, "w".repeat(48));
  expect([wrong.status, wrong.code]).toEqual([401, "unauthorized"]);
  for (const token of [BRIDGE, OPERATOR, null]) {
    const res = await call(fetch, ORGS, token);
    expect([res.status, res.code]).toEqual([404, "not_found"]);
  }
});

test("the operator token alone: the bridge prefix is a 404", async () => {
  const fetch = listener(testConfig({ OPERATOR_API_TOKEN: OPERATOR }));
  expect((await call(fetch, ORGS, OPERATOR)).status).toBe(200);
  for (const token of [BRIDGE, OPERATOR]) {
    const res = await call(fetch, HEALTH, token);
    expect([res.status, res.code]).toEqual([404, "not_found"]);
  }
});

test("both tokens: each opens only its own prefix", async () => {
  const fetch = listener();
  expect((await call(fetch, ORGS, OPERATOR)).status).toBe(200);
  expect((await call(fetch, HEALTH, BRIDGE)).status).toBe(200);
  const bridgeOnOperator = await call(fetch, ORGS, BRIDGE);
  expect([bridgeOnOperator.status, bridgeOnOperator.code]).toEqual([401, "unauthorized"]);
  const operatorOnBridge = await call(fetch, HEALTH, OPERATOR);
  expect([operatorOnBridge.status, operatorOnBridge.code]).toEqual([401, "unauthorized"]);
  expect((await call(fetch, `${SURFACE_PREFIX}/nothing-here`, BRIDGE)).status).toBe(404);
  expect((await call(fetch, `${SURFACE_PREFIX}/nothing-here`, null)).status).toBe(401);
});

test("one surface_calls row per bridge call, with its answer and never a raw sender id", async () => {
  await t.db.delete(schema.surfaceCalls);
  const fetch = listener();
  await call(fetch, HEALTH, BRIDGE);
  await call(fetch, HEALTH, "w".repeat(48));
  await call(fetch, `${SURFACE_PREFIX}/nothing-here`, BRIDGE);
  await call(fetch, ORGS, OPERATOR);
  const rows = await t.db.select().from(schema.surfaceCalls).orderBy(asc(schema.surfaceCalls.id));
  expect(rows.map((r) => [r.method, r.route, r.status, r.code])).toEqual([
    ["GET", `${SURFACE_PREFIX}/health`, 200, null],
    ["GET", `${SURFACE_PREFIX}/health`, 401, "unauthorized"],
    ["GET", `${SURFACE_PREFIX}/*`, 404, "not_found"],
  ]);
  expect(rows.every((r) => r.externalHash === null && r.linkId === null && r.userId === null)).toBe(true);
});

test("the OpenAPI document is the committed contract (ADR 0187)", async () => {
  const doc = await call(listener(), `${SURFACE_PREFIX}/openapi.json`, BRIDGE);
  expect(doc.status).toBe(200);
  const file = Bun.file(`${import.meta.dir}/surface-openapi.json`);
  // After a deliberate change: UPDATE_SURFACE_OPENAPI=1 bun test apps/server/test/surface-bridge.test.ts, then bun run format.
  if (process.env.UPDATE_SURFACE_OPENAPI === "1") await Bun.write(file, `${JSON.stringify(doc.body, null, 2)}\n`);
  expect(doc.body).toEqual(await file.json());
});

// Inbound: a linked sender's messages through `POST /messages`.

let ana: Browser | null = null;
let anaOrg = "";
const SENDER = "sender-2002";

/** Ana, her workspace, and this sender linked to her account there (once per file). */
async function linked() {
  if (ana) return ana;
  const b = browser(t);
  await signUp(b, "ana@example.com");
  const res = await b("/api/app/organizations", { json: { name: "Acme", context: "Acme builds rockets." } });
  anaOrg = ((await res.json()) as { organization: { id: string } }).organization.id;
  const { code } = (await (await b(`/api/app/organizations/${anaOrg}/surface-link/code`, { json: {} })).json()) as {
    code: string;
  };
  const fetch = listener();
  if (!fetch) throw new Error("no listener");
  const claimed = await fetch(
    new Request(`http://127.0.0.1${SURFACE_PREFIX}/links/claim`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${BRIDGE}` },
      body: JSON.stringify({ externalId: SENDER, display: "+1 555 0100", profileName: "Ana", code }),
    }),
  );
  const { linkId } = (await claimed.json()) as { linkId: string };
  const confirmed = await b(`/api/app/me/surface-links/${linkId}/confirm`, { json: {} });
  if (confirmed.status !== 200) throw new Error(`confirm failed: ${confirmed.status}`);
  ana = b;
  return b;
}

async function send(
  fields: Record<string, string | File | File[]>,
  token = BRIDGE,
  headers: Record<string, string> = {},
) {
  const form = new FormData();
  for (const [key, value] of Object.entries(fields)) {
    for (const v of [value].flat()) form.append(key, v);
  }
  const fetch = listener();
  if (!fetch) throw new Error("no listener");
  const res = await fetch(
    new Request(`http://127.0.0.1${SURFACE_PREFIX}/messages`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, ...headers },
      body: form,
    }),
  );
  const body = (await res.json()) as Record<string, unknown> & { error?: { code: string } };
  return { status: res.status, code: body.error?.code ?? null, body };
}

async function stored(id: unknown) {
  const [m] = await t.db
    .select()
    .from(schema.messages)
    .where(and(eq(schema.messages.orgId, anaOrg), eq(schema.messages.id, String(id))));
  if (!m) throw new Error("no message");
  return m;
}

test("a text message posts as the linked person in their DM, recorded with whom it touched", async () => {
  await linked();
  await t.db.delete(schema.surfaceCalls);
  const res = await send({ externalId: SENDER, inboundId: "in-text-1", text: "Bom dia" });
  expect(res.status).toBe(201);
  expect(res.body).toMatchObject({ status: "posted", voiceAsFile: false, orgId: anaOrg, orgName: "Acme" });
  // Where it went (ADR 0326), and nothing of how it was picked.
  expect(res.body.workspace).toEqual({ id: anaOrg, name: "Acme", linkId: expect.any(String), switched: false });
  expect(res.body).not.toHaveProperty("routedBy");
  const m = await stored(res.body.messageId);
  expect(m.body).toBe("Bom dia");
  expect(m.meta.via).toMatchObject({ kind: "surface", surface: "example chat" });
  const again = await send({ externalId: SENDER, inboundId: "in-text-1", text: "Bom dia" });
  expect(again.body).toMatchObject({ status: "duplicate", messageId: res.body.messageId });
  const [row] = await t.db.select().from(schema.surfaceCalls).orderBy(asc(schema.surfaceCalls.id)).limit(1);
  // One workspace: nothing to route, so no routing mark.
  expect(row).toMatchObject({ route: `${SURFACE_PREFIX}/messages`, status: 201, orgId: anaOrg, routedBy: null });
  expect(row?.externalHash).toBe(sha256(SENDER).slice(0, 16));
  expect(row?.linkId).not.toBeNull();
});

test("a message about another of the sender's workspaces goes there, says so, and is audited as routed", async () => {
  const b = browser(t);
  await signUp(b, "bia@example.com");
  const initech = (
    (await (await b("/api/app/organizations", { json: { name: "Initech", context: "" } })).json()) as {
      organization: { id: string };
    }
  ).organization.id;
  const [member] = await t.db
    .select({ userId: schema.organizationMembers.userId })
    .from(schema.organizationMembers)
    .where(eq(schema.organizationMembers.orgId, initech));
  const globex = (await createOrganization(t.db, member?.userId ?? "", { name: "Globex", context: "" })).organization
    .id;
  const { code } = (await (await b(`/api/app/organizations/${initech}/surface-link/code`, { json: {} })).json()) as {
    code: string;
  };
  const fetch = listener();
  if (!fetch) throw new Error("no listener");
  const claimed = await fetch(
    new Request(`http://127.0.0.1${SURFACE_PREFIX}/links/claim`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${BRIDGE}` },
      body: JSON.stringify({ externalId: "sender-2003", display: "+1 555 0101", profileName: "Bia", code }),
    }),
  );
  const { linkId } = (await claimed.json()) as { linkId: string };
  expect((await b(`/api/app/me/surface-links/${linkId}/confirm`, { json: {} })).status).toBe(200);

  await t.db.delete(schema.surfaceCalls);
  const res = await send({ externalId: "sender-2003", inboundId: "in-route-1", text: "what is new at Globex today?" });
  expect(res.status).toBe(201);
  expect(res.body.workspace).toEqual({ id: globex, name: "Globex", linkId: expect.any(String), switched: true });
  expect(res.body).not.toHaveProperty("routedBy");
  const [row] = await t.db.select().from(schema.surfaceCalls).orderBy(asc(schema.surfaceCalls.id)).limit(1);
  expect(row).toMatchObject({ status: 201, orgId: globex, routedBy: "judge", switched: true, linkId });
  expect(row?.userId).not.toBeNull();
});

test("files and a forwarded mark go through; a voice note is queued for its words", async () => {
  await linked();
  const files = [new File(["hello"], "notes.txt", { type: "text/plain" }), new File([new Uint8Array(8)], "a.png")];
  const withFiles = await send({ externalId: SENDER, inboundId: "in-files-1", files, forwarded: "true" });
  expect(withFiles.status).toBe(201);
  const m = await stored(withFiles.body.messageId);
  expect((m.meta.artifacts as { title: string }[]).map((a) => a.title)).toEqual(["notes.txt", "a.png"]);
  expect(m.meta.readOutside).toBe(true);

  const voice = new File([new Uint8Array(4000)], "voice.ogg", { type: "audio/ogg" });
  const queued = await send({ externalId: SENDER, inboundId: "in-voice-1", voice, voiceDurationMs: "2500" });
  expect([queued.status, queued.body.status, queued.body.messageId]).toEqual([201, "queued", null]);
  await t.drain();
  const [clip] = await t.db.select().from(schema.voiceClips);
  const spoken = await stored(clip?.messageId);
  expect(spoken.body).toBe("Ada, oi");
  expect(spoken.meta.via).toMatchObject({ kind: "surface" });

  const big = new File([new Uint8Array(20 * 1024)], "voice.ogg", { type: "audio/ogg" });
  const asFile = await send({ externalId: SENDER, inboundId: "in-voice-2", voice: big, voiceDurationMs: "1000" });
  expect([asFile.status, asFile.body.status, asFile.body.voiceAsFile]).toEqual([201, "posted", true]);
});

test("refused: bad shapes 400, unknown sender 404, wrong or operator token 401, a file over 50 MB 413", async () => {
  await linked();
  const note = new File([new Uint8Array(10)], "voice.ogg", { type: "audio/ogg" });
  const file = new File(["x"], "x.txt");
  const shapes: Record<string, string | File | File[]>[] = [
    { externalId: SENDER, inboundId: "bad-1" },
    { externalId: SENDER, inboundId: "bad-2", text: "hi", surprise: "yes" },
    { externalId: SENDER, inboundId: "bad-3", voice: note, voiceDurationMs: "1000", files: file },
    { externalId: SENDER, inboundId: "bad-4", voice: note },
    { externalId: SENDER, inboundId: "bad-5", files: Array.from({ length: 11 }, () => file) },
    { externalId: SENDER, inboundId: "bad-6", text: "hi", replyTo: "not-a-uuid" },
    { externalId: SENDER, inboundId: "bad-7", text: "hi", nudge: "not-a-uuid" },
  ];
  for (const fields of shapes) {
    expect(await send(fields)).toMatchObject({ status: 400, code: "invalid_request" });
  }
  expect(await send({ externalId: "sender-nobody", inboundId: "x-1", text: "hi" })).toMatchObject({
    status: 404,
    code: "surface.unlinked",
  });
  // A nudge's summary goes to that nudge's place: one that is no nudge of this sender's takes nothing.
  expect(await send({ externalId: SENDER, inboundId: "x-5", text: "hi", nudge: crypto.randomUUID() })).toMatchObject({
    status: 409,
    code: "surface.no_workspace",
  });
  expect((await send({ externalId: SENDER, inboundId: "x-2", text: "hi" }, OPERATOR)).status).toBe(401);
  expect((await send({ externalId: SENDER, inboundId: "x-3", text: "hi" }, "w".repeat(48))).status).toBe(401);
  const huge = new File([new Uint8Array(50 * 1024 * 1024 + 1)], "huge.bin");
  expect(await send({ externalId: SENDER, inboundId: "x-4", files: huge })).toMatchObject({
    status: 413,
    code: "surface.too_large",
  });
});

test("a person posting in the app can't set the surface mark", async () => {
  const b = await linked();
  const posted = await send({ externalId: SENDER, inboundId: "in-app-1", text: "from the surface" });
  const dm = (await stored(posted.body.messageId)).channelId;
  const res = await b(`/api/app/organizations/${anaOrg}/channels/${dm}/messages`, {
    json: { body: "from the app", meta: { via: { kind: "surface", surface: "example chat" } } },
  });
  if (res.status === 201) {
    const m = await stored(((await res.json()) as { id: string }).id);
    expect(m.meta.via).toBeUndefined();
  } else {
    expect(res.status).toBe(400);
  }
});

// Deliveries: the right hand's replies, pulled by the service.

async function bridge(path: string, init: { method?: string; json?: unknown; token?: string } = {}) {
  const fetch = listener();
  if (!fetch) throw new Error("no listener");
  return fetch(
    new Request(`http://127.0.0.1${SURFACE_PREFIX}${path}`, {
      method: init.method ?? (init.json ? "POST" : "GET"),
      headers: {
        authorization: `Bearer ${init.token ?? BRIDGE}`,
        ...(init.json ? { "content-type": "application/json" } : {}),
      },
      body: init.json ? JSON.stringify(init.json) : undefined,
    }),
  );
}

type Listed = {
  id: string;
  kind: string;
  messageId: string | null;
  inReplyTo: string | null;
  files: { id: string; contentType: string; size: number }[];
};
const listed = async () => ((await (await bridge("/deliveries")).json()) as { deliveries: Listed[] }).deliveries;

test("the whole loop: a message in, the right hand's reply listed with its file and its chart, the bytes read, then taken", async () => {
  expect(await enableSvgRasterizer()).toBe(true);
  const b = await linked();
  // An AI for the workspace, so the right hand answers (the fake model).
  const credential = await b(`/api/app/organizations/${anaOrg}/credentials`, {
    json: { provider: "anthropic", label: "main", apiKey: "sk-ant-api-example-0000" },
  });
  expect(credential.status).toBe(201);
  // Earlier tests' messages answered and their deliveries closed: the DM is quiet before this one.
  await t.drain();
  const earlier = (await listed()).map((d) => d.id);
  if (earlier.length > 0) await bridge("/deliveries/taken", { json: { sent: earlier, unsent: [] } });
  const posted = await send({ externalId: SENDER, inboundId: "in-loop-1", text: "Manda o resumo" });
  await t.drain();
  const reply = (await listed()).find((d) => d.inReplyTo === posted.body.messageId);
  if (!reply?.messageId) throw new Error("the reply was not listed");
  const answer = await stored(reply.messageId);
  expect(answer.authorType).toBe("agent");

  // The reply carries a file, as one the right hand attached.
  const artifacts = t.services.extras?.artifacts;
  if (!artifacts) throw new Error("no file storage");
  const file = await createFileArtifact(
    artifacts,
    { type: "person", userId: (await stored(posted.body.messageId)).authorUserId ?? "" },
    anaOrg,
    {
      title: "resumo.txt",
      name: "resumo.txt",
      bytes: new TextEncoder().encode("o resumo"),
      contentType: "text/plain",
      channelId: answer.channelId,
    },
  );
  // And a chart, as one it wrote: one more file of the delivery, a picture drawn from the block.
  const chart = { type: "bar", title: "Vendas", labels: ["Norte", "Sul"], series: [{ values: [12, 8] }] };
  await t.db
    .update(schema.messages)
    .set({
      body: `${answer.body}\n\n\`\`\`chart\n${JSON.stringify(chart)}\n\`\`\``,
      meta: { ...answer.meta, artifacts: [{ id: file.id, version: 1, title: "resumo.txt" }] },
    })
    .where(and(eq(schema.messages.orgId, anaOrg), eq(schema.messages.id, answer.id)));
  const withFile = (await listed()).find((d) => d.id === reply.id);
  const pictureId = chartFileId(answer.id, 0);
  expect(withFile?.files.map((x) => x.id)).toEqual([file.id, pictureId]);
  const picture = await bridge(`/files/${pictureId}?delivery=${reply.id}`);
  expect([picture.status, picture.headers.get("content-type")]).toEqual([200, "image/png"]);
  expect(picture.headers.get("content-length")).toBe(String(withFile?.files[1]?.size));
  expect(picture.headers.get("content-disposition")).toContain('filename="Vendas.png"');
  const drawn = new Uint8Array(await picture.arrayBuffer());
  expect([drawn.byteLength, ...drawn.subarray(0, 4)]).toEqual([withFile?.files[1]?.size ?? 0, 0x89, 0x50, 0x4e, 0x47]);

  const bytes = await bridge(`/files/${file.id}?delivery=${reply.id}`);
  expect(bytes.status).toBe(200);
  expect(await bytes.text()).toBe("o resumo");
  expect(bytes.headers.get("content-disposition")).toContain("filename*=UTF-8''resumo.txt");
  expect(bytes.headers.get("content-length")).toBe("8");
  const gone = await bridge(`/files/${crypto.randomUUID()}?delivery=${reply.id}`);
  expect([gone.status, ((await gone.json()) as { error: { code: string } }).error.code]).toEqual([
    404,
    "surface.file_gone",
  ]);

  const ids = (await listed()).map((d) => d.id);
  const taken = await bridge("/deliveries/taken", { json: { sent: ids, unsent: [] } });
  expect(await taken.json()).toEqual({ sent: ids.length, unsent: 0, late: [] });
  expect(await listed()).toEqual([]);
  const again = await bridge("/deliveries/taken", { json: { sent: [reply.id], unsent: [] } });
  expect(await again.json()).toEqual({ sent: 0, unsent: 0, late: [reply.id] });
});

test("a nudge is listed only with nudges=true, and taken like any delivery (ADR 0234)", async () => {
  await linked();
  const [link] = await t.db.select().from(schema.surfaceLinks).where(eq(schema.surfaceLinks.externalId, SENDER));
  if (!link?.orgId) throw new Error("no link");
  await t.db
    .insert(schema.notifications)
    .values({ orgId: link.orgId, userId: link.userId, kind: "agent_reply", groupKey: `test:${crypto.randomUUID()}` });
  const [nudge] = await t.db
    .insert(schema.surfaceDeliveries)
    .values({ orgId: link.orgId, linkId: link.id, kind: "nudge" })
    .returning();
  expect((await listed()).some((d) => d.id === nudge?.id)).toBe(false);
  const asked = (await (await bridge("/deliveries?nudges=true")).json()) as {
    deliveries: (Listed & { nudge: unknown })[];
  };
  expect(asked.deliveries.find((d) => d.id === nudge?.id)).toMatchObject({ kind: "nudge", nudge: { unread: 1 } });
  const taken = await bridge("/deliveries/taken", { json: { sent: [], unsent: [nudge?.id] } });
  expect(await taken.json()).toEqual({ sent: 0, unsent: 1, late: [] });
});

test("what the right hand posted by itself is listed only with unprompted=true", async () => {
  await linked();
  const lodi = await lodiFor(t.db, anaOrg);
  const [link] = await t.db.select().from(schema.surfaceLinks).where(eq(schema.surfaceLinks.externalId, SENDER));
  if (!lodi || !link) throw new Error("no right hand or link");
  const posted = await send({ externalId: SENDER, inboundId: `in-later-${crypto.randomUUID()}`, text: "me avisa" });
  const trigger = await stored(posted.body.messageId);
  // A run no message of the person started (an agent's answer woke it), and what it says in their DM.
  const [run] = await t.db
    .insert(schema.agentRuns)
    .values({
      orgId: anaOrg,
      agentId: lodi.id,
      channelId: trigger.channelId,
      threadRootId: trigger.id,
      triggerMessageId: crypto.randomUUID(),
      trigger: "dm",
      hop: 1,
      status: "done",
    })
    .returning();
  const later = await insertMessage(t.db, {
    orgId: anaOrg,
    channelId: trigger.channelId,
    author: { type: "agent", agentId: lodi.id, runId: run?.id ?? "", hop: 1 },
    body: "Ficou pronto.",
  });
  expect(await queueSurfaceDelivery(t.db, anaOrg, later.id)).toBe(true);

  expect((await listed()).some((d) => d.messageId === later.id)).toBe(false);
  expect(
    ((await (await bridge("/deliveries?nudges=true")).json()) as { deliveries: Listed[] }).deliveries.some(
      (d) => d.messageId === later.id,
    ),
  ).toBe(false);
  const asking = (await (await bridge("/deliveries?unprompted=true")).json()) as {
    deliveries: (Listed & { unprompted?: boolean })[];
  };
  const mine = asking.deliveries.find((d) => d.messageId === later.id);
  expect(mine).toMatchObject({ kind: "reply", inReplyTo: null, unprompted: true });
  expect((await bridge("/deliveries?unprompted=yes")).status).toBe(400);
  await bridge("/deliveries/taken", { json: { sent: [mine?.id], unsent: [] } });
});

test("deliveries refuse a wrong or operator token and bad bodies", async () => {
  for (const token of [OPERATOR, "w".repeat(48)]) {
    expect((await bridge("/deliveries", { token })).status).toBe(401);
    expect(
      (await bridge("/deliveries/taken", { token, json: { sent: [crypto.randomUUID()], unsent: [] } })).status,
    ).toBe(401);
  }
  const id = crypto.randomUUID();
  for (const body of [
    { sent: [], unsent: [] },
    { sent: [id], unsent: [id] },
    { sent: ["not-a-uuid"], unsent: [] },
    { sent: [id], unsent: [], extra: true },
    { sent: Array.from({ length: 101 }, () => crypto.randomUUID()), unsent: [] },
  ]) {
    expect((await bridge("/deliveries/taken", { json: body })).status).toBe(400);
  }
  expect((await bridge("/deliveries?limit=0")).status).toBe(400);
  expect((await bridge("/deliveries?limit=101")).status).toBe(400);
  expect((await bridge(`/files/${id}?delivery=${id}`)).status).toBe(404);
});

// Approvals: what the workspace's rules ask reaches the person on the surface, and they decide it there (ADR 0226).

/** An item of the Vault the right hand asks to delete on a surface turn of Ana's, with its card delivered as the run's job does. */
async function asked(values: Partial<typeof schema.approvals.$inferInsert> = {}) {
  await linked();
  const lodi = await lodiFor(t.db, anaOrg);
  if (!lodi) throw new Error("no right hand");
  const posted = await send({
    externalId: SENDER,
    inboundId: `in-ask-${crypto.randomUUID()}`,
    text: "apaga esse item",
  });
  const trigger = await stored(posted.body.messageId);
  // The turn the request is asked on: the run the message started, or one of its own when it joined a run at work.
  const turn = and(eq(schema.agentRuns.triggerMessageId, trigger.id), eq(schema.agentRuns.agentId, lodi.id));
  const [run] =
    (await t.db.select().from(schema.agentRuns).where(turn)).length > 0
      ? await t.db.select().from(schema.agentRuns).where(turn)
      : await t.db
          .insert(schema.agentRuns)
          .values({
            orgId: anaOrg,
            agentId: lodi.id,
            channelId: trigger.channelId,
            threadRootId: trigger.id,
            triggerMessageId: trigger.id,
            trigger: "dm",
            hop: 1,
            status: "waiting_approval",
          })
          .returning();
  // Two items that read the same get no buttons.
  await t.db.delete(schema.vaultItems);
  const [item] = await t.db
    .insert(schema.vaultItems)
    .values({ orgId: anaOrg, kind: "login", title: "Old test", ownerUserId: trigger.authorUserId })
    .returning();
  const [approval] = await t.db
    .insert(schema.approvals)
    .values({
      orgId: anaOrg,
      agentId: lodi.id,
      channelId: trigger.channelId,
      threadRootId: trigger.id,
      toolUseId: `tu_${crypto.randomUUID()}`,
      tool: "vault_delete",
      scope: "vault:write",
      params: { id: item?.id },
      actionHash: crypto.randomUUID(),
      title: "Delete an item",
      expiresAt: new Date(Date.now() + 3_600_000),
      ...values,
    })
    .returning();
  if (!run || !approval) throw new Error("nothing asked");
  const card = await insertMessage(t.db, {
    orgId: anaOrg,
    channelId: trigger.channelId,
    author: { type: "agent", agentId: lodi.id, runId: run.id, hop: 1 },
    body: `Approval request: ${approval.title}`,
    meta: { bodyCode: "approval_request", bodyParams: { title: approval.title }, approvalId: approval.id },
  });
  await t.db.update(schema.approvals).set({ messageId: card.id }).where(eq(schema.approvals.id, approval.id));
  expect(await queueSurfaceDelivery(t.db, anaOrg, card.id)).toBe(true);
  // Only a request the service has listed with its buttons is decided here.
  await bridge("/deliveries");
  return { approval, card };
}

type Offered = { messageId: string | null; text: string; card: { kind: string; url: string } | null } & {
  approval?: { id: string; title: string };
};
const offered = async (messageId: string) =>
  ((await (await bridge("/deliveries")).json()) as { deliveries: Offered[] }).deliveries.find(
    (d) => d.messageId === messageId,
  );
const decide = async (approvalId: string, json: unknown, token?: string) => {
  const res = await bridge(`/approvals/${approvalId}/decision`, { json, token });
  const body = (await res.json()) as { outcome?: string; error?: { code: string } };
  return [res.status, body.outcome ?? body.error?.code];
};
const localeOf = (locale: string) =>
  t.db.update(schema.users).set({ locale }).where(eq(schema.users.email, "ana@example.com"));

/** The apps' own words for a request, as the server process hands them in at boot. */
const worded = () => setApprovalWording(approvalWording);
const unworded = () => setApprovalWording(null);

test("an approval reaches the surface in the person's language with what to decide, and their tap decides it", async () => {
  worded();
  try {
    await localeOf("pt-BR");
    const { approval, card } = await asked();
    const delivery = await offered(card.id);
    // The card's line in the app's own words, by the code its cards use, never the stored English one. Above the
    // buttons, the surface's own text.
    expect(delivery).toMatchObject({
      text: "Pedido de aprovação: Apagar dados",
      approval: {
        id: approval.id,
        title: "Apagar um item do Cofre\nNome: Old test",
      },
      card: { kind: "approval" },
    });
    expect(delivery?.card?.url).toContain(`/org/${anaOrg}/`);
    expect(JSON.stringify(delivery)).not.toMatch(/surface-page|\bPIN\b/);
    await localeOf("en");
    expect(await offered(card.id)).toMatchObject({
      text: "Approval request: Delete data",
      approval: { id: approval.id, title: "Delete an item from the Vault\nName: Old test" },
    });
    await localeOf("ja");
    expect((await offered(card.id))?.approval?.title).toBe("Vaultの項目を削除\n名前：Old test");

    await t.db.delete(schema.surfaceCalls);
    expect(await decide(approval.id, { externalId: SENDER, decision: "approve" })).toEqual([200, "approved"]);
    const [row] = await t.db.select().from(schema.approvals).where(eq(schema.approvals.id, approval.id));
    const [link] = await t.db.select().from(schema.surfaceLinks).where(eq(schema.surfaceLinks.externalId, SENDER));
    expect([row?.status, row?.decidedByUserId]).toEqual(["approved", link?.userId ?? ""]);
    const [audit] = await t.db
      .select()
      .from(schema.auditLog)
      .where(and(eq(schema.auditLog.orgId, anaOrg), eq(schema.auditLog.targetId, approval.id)));
    expect(audit?.action).toBe("approval.approved");
    expect(audit?.details).toMatchObject({ surface: "example chat" });
    const [called] = await t.db.select().from(schema.surfaceCalls).orderBy(asc(schema.surfaceCalls.id)).limit(1);
    expect(called).toMatchObject({
      route: `${SURFACE_PREFIX}/approvals/:approvalId/decision`,
      status: 200,
      orgId: anaOrg,
      linkId: link?.id ?? "",
    });
    // A second tap, either button: nothing more happens, and the card no longer offers anything.
    expect(await decide(approval.id, { externalId: SENDER, decision: "approve" })).toEqual([200, "already_decided"]);
    expect(await decide(approval.id, { externalId: SENDER, decision: "refuse" })).toEqual([200, "already_decided"]);
    expect("approval" in ((await offered(card.id)) ?? {})).toBe(false);
  } finally {
    unworded();
    await localeOf("en");
  }
});

test("the person reads all an approval will do before the buttons: every recipient of an email, its subject and its text", async () => {
  worded();
  try {
    await localeOf("pt-BR");
    const [mailbox] = await t.db
      .insert(schema.mailAccounts)
      .values({ orgId: anaOrg, provider: "imap", via: "imap", address: "time@example.com" })
      .returning();
    const letter = {
      from: "time@example.com",
      to: ["bia@example.com", "caio@example.com"],
      cc: ["dora@example.com"],
      bcc: ["fora@example.net"],
      subject: "Contrato",
      body: "Segue o contrato.\nAbraço.",
      original: null,
    };
    const { from: _, original: __, ...sent } = letter;
    const mail = await asked({
      connectionId: mailbox?.id ?? "",
      tool: "mail_time_send",
      params: sent,
      title: 'Send email to bia@example.com: "Contrato"',
      detail: mailDetail(letter),
    });
    // Nobody is "and 3 more": the hidden copy is named like the rest.
    expect((await offered(mail.card.id))?.approval).toEqual({
      id: mail.approval.id,
      title: [
        "Enviar um novo e-mail",
        "De: time@example.com",
        "Para: bia@example.com, caio@example.com",
        "Cc: dora@example.com",
        "Cco: fora@example.net",
        "Assunto: Contrato",
        "Texto:",
        "Segue o contrato.\nAbraço.",
      ].join("\n"),
    });

    // Too long to read whole above two buttons: the card, with its link, and the app shows it all.
    const long = await asked({
      connectionId: mailbox?.id ?? "",
      tool: "mail_time_send",
      params: { ...sent, body: "Segue o contrato. ".repeat(60) },
      title: 'Send email to bia@example.com: "Contrato"',
      detail: mailDetail({ ...letter, body: "Segue o contrato. ".repeat(60) }),
    });
    const card = await offered(long.card.id);
    expect("approval" in (card ?? {})).toBe(false);
    expect(card?.card?.kind).toBe("approval");
    expect(card?.card?.url).toContain(`/org/${anaOrg}/`);

    // An act the surface has no text for: never decided from a title and its values, nor by a call.
    const other = await asked({ tool: "gitlab_merge_request_merge", scope: "", params: { iid: 42 } });
    expect("approval" in ((await offered(other.card.id)) ?? {})).toBe(false);
    expect(await decide(other.approval.id, { externalId: SENDER, decision: "refuse" })).toEqual([
      404,
      "surface.approval_gone",
    ]);
  } finally {
    unworded();
    await localeOf("en");
  }
});

test("refusing, a request that ran out, and what isn't this sender's to decide", async () => {
  const no = await asked();
  expect(await decide(no.approval.id, { externalId: SENDER, decision: "refuse" })).toEqual([200, "refused"]);
  const late = await asked({ expiresAt: new Date(Date.now() - 1000) });
  expect(await decide(late.approval.id, { externalId: SENDER, decision: "approve" })).toEqual([200, "expired"]);

  // Someone else decides it: delivered with nothing to tap, and a call for it answers as a made-up id does.
  const theirs = await asked({
    approvers: {
      userIds: ["user-someone-else"],
      label: "Bia",
      requestedBy: null,
      requesterDecides: false,
      required: true,
    },
  });
  const delivery = await offered(theirs.card.id);
  expect(delivery?.card?.kind).toBe("approval");
  expect("approval" in (delivery ?? {})).toBe(false);
  for (const id of [theirs.approval.id, crypto.randomUUID()]) {
    expect(await decide(id, { externalId: SENDER, decision: "approve" })).toEqual([404, "surface.approval_gone"]);
    expect(await decide(id, { externalId: SENDER, decision: "refuse" })).toEqual([404, "surface.approval_gone"]);
  }
  const [untouched] = await t.db.select().from(schema.approvals).where(eq(schema.approvals.id, theirs.approval.id));
  expect(untouched?.status).toBe("pending");

  // Behind what a message is behind: the token, the sender's link, and a body with nothing extra.
  const mine = await asked();
  const body = { externalId: SENDER, decision: "approve" };
  expect(await decide(mine.approval.id, { ...body, externalId: "sender-nobody" })).toEqual([404, "surface.unlinked"]);
  for (const token of [OPERATOR, "w".repeat(48)]) {
    expect((await bridge(`/approvals/${mine.approval.id}/decision`, { json: body, token })).status).toBe(401);
  }
  for (const bad of [{ ...body, pin: "482913" }, { ...body, decision: "always" }, { decision: "approve" }, {}]) {
    expect(await decide(mine.approval.id, bad)).toEqual([400, "invalid_request"]);
  }
  expect((await decide("not-a-uuid", body))[0]).toBe(400);
  setSurface({
    ...(surfaceFromConfig(t.config) as NonNullable<ReturnType<typeof surfaceFromConfig>>),
    only: ["x@example.com"],
  });
  expect(await decide(mine.approval.id, body)).toEqual([404, "surface.unlinked"]);
  setSurface(surfaceFromConfig(t.config));
  const [waiting] = await t.db.select().from(schema.approvals).where(eq(schema.approvals.id, mine.approval.id));
  expect(waiting?.status).toBe("pending");
});

// Questions: a question with choices reaches the surface with its options, and the sender's tap answers it.

test("a question's options are listed to tap, and the tap answers it as the person, checked against the sender", async () => {
  await linked();
  const lodi = await lodiFor(t.db, anaOrg);
  if (!lodi) throw new Error("no right hand");
  const posted = await send({ externalId: SENDER, inboundId: `in-q-${crypto.randomUUID()}`, text: "qual formato?" });
  const trigger = await stored(posted.body.messageId);
  const [run] = await t.db
    .insert(schema.agentRuns)
    .values({
      orgId: anaOrg,
      agentId: lodi.id,
      channelId: trigger.channelId,
      threadRootId: trigger.id,
      triggerMessageId: trigger.id,
      trigger: "dm",
      hop: 1,
      status: "waiting_input",
    })
    .returning();
  if (!run) throw new Error("no run");
  const [question] = await t.db
    .insert(schema.agentQuestions)
    .values({
      orgId: anaOrg,
      runId: run.id,
      agentId: lodi.id,
      channelId: trigger.channelId,
      toolUseId: `tu_${crypto.randomUUID()}`,
      text: "Which format?",
      choices: ["PDF", "Sheet"],
      expiresAt: new Date(Date.now() + 3_600_000),
    })
    .returning();
  const card = await insertMessage(t.db, {
    orgId: anaOrg,
    channelId: trigger.channelId,
    author: { type: "agent", agentId: lodi.id, runId: run.id, hop: 1 },
    body: "Which format?",
    meta: { questionId: question?.id },
  });
  expect(await queueSurfaceDelivery(t.db, anaOrg, card.id)).toBe(true);
  const listedQuestion = (
    (await (await bridge("/deliveries")).json()) as {
      deliveries: { messageId: string | null; question?: unknown }[];
    }
  ).deliveries.find((d) => d.messageId === card.id)?.question;
  expect(listedQuestion).toEqual({
    id: card.id,
    title: "Which format?",
    options: [
      { id: "0", title: "PDF" },
      { id: "1", title: "Sheet" },
    ],
  });

  const answer = async (json: unknown, questionId = card.id) => {
    const res = await bridge(`/questions/${questionId}/answer`, { json });
    const body = (await res.json()) as { outcome?: string; error?: { code: string } };
    return [res.status, body.outcome ?? body.error?.code];
  };
  expect(await answer({ externalId: SENDER, option: "7" })).toEqual([400, "surface.no_option"]);
  expect(await answer({ externalId: SENDER, option: "0" }, crypto.randomUUID())).toEqual([
    404,
    "surface.question_gone",
  ]);
  expect(await answer({ externalId: "sender-nobody", option: "0" })).toEqual([404, "surface.unlinked"]);
  expect(await answer({ externalId: SENDER, option: "0", extra: true })).toEqual([400, "invalid_request"]);
  await t.db.delete(schema.surfaceCalls);
  expect(await answer({ externalId: SENDER, option: "1" })).toEqual([200, "answered"]);
  const [row] = await t.db
    .select()
    .from(schema.agentQuestions)
    .where(eq(schema.agentQuestions.id, question?.id ?? ""));
  expect([row?.status, row?.answer, row?.answeredByUserId]).toEqual(["answered", "Sheet", trigger.authorUserId]);
  const [called] = await t.db.select().from(schema.surfaceCalls).orderBy(asc(schema.surfaceCalls.id)).limit(1);
  expect(called).toMatchObject({ route: `${SURFACE_PREFIX}/questions/:questionId/answer`, status: 200, orgId: anaOrg });
  expect(await answer({ externalId: SENDER, option: "0" })).toEqual([200, "already_answered"]);
});

test("reactions both ways: the sender's in the chat is theirs in the app, an agent's on their message is listed when asked", async () => {
  await linked();
  const lodi = await lodiFor(t.db, anaOrg);
  if (!lodi) throw new Error("no right hand");
  const inboundId = `in-react-${crypto.randomUUID()}`;
  const posted = await send({ externalId: SENDER, inboundId, text: "valeu" });
  const messageId = String(posted.body.messageId);
  const reacted = await bridge("/reactions", { json: { externalId: SENDER, messageId, emoji: "🙏" } });
  expect([reacted.status, await reacted.json()]).toEqual([200, { status: "applied" }]);
  const rows = await t.db
    .select()
    .from(schema.messageReactions)
    .where(eq(schema.messageReactions.messageId, messageId));
  expect(rows.map((r) => [r.reaction, r.userId !== null])).toEqual([["🙏", true]]);
  const changed = await bridge("/reactions", { json: { externalId: SENDER, messageId, emoji: null, replaces: "🙏" } });
  expect(await changed.json()).toEqual({ status: "applied" });
  expect(
    await t.db.select().from(schema.messageReactions).where(eq(schema.messageReactions.messageId, messageId)),
  ).toEqual([]);

  const extra = await bridge("/reactions", { json: { externalId: SENDER, messageId, emoji: "👍", orgId: anaOrg } });
  expect(extra.status).toBe(400);
  // The id it was posted with names the same message, and only one of the two is taken.
  const both = await bridge("/reactions", { json: { externalId: SENDER, messageId, inboundId, emoji: "👍" } });
  const neither = await bridge("/reactions", { json: { externalId: SENDER, emoji: "👍" } });
  expect([both.status, neither.status]).toEqual([400, 400]);
  const byInbound = await bridge("/reactions", { json: { externalId: SENDER, inboundId, emoji: "👀" } });
  expect(await byInbound.json()).toEqual({ status: "applied" });
  await bridge("/reactions", { json: { externalId: SENDER, inboundId, emoji: null, replaces: "👀" } });
  const stranger = await bridge("/reactions", { json: { externalId: "sender-none", messageId, emoji: "👍" } });
  expect(((await stranger.json()) as { error: { code: string } }).error.code).toBe("surface.unlinked");

  await addAgentReaction(t.db, { orgId: anaOrg, agentId: lodi.id, messageId, reaction: "+1" });
  const plain = (await listed()).filter((d) => d.messageId === messageId);
  expect(plain.some((d) => d.kind === "reaction")).toBe(false);
  const asking = (await (await bridge("/deliveries?reactions=true")).json()) as {
    deliveries: (Listed & { reaction?: { emoji: string | null; inboundId: string | null } })[];
  };
  const mine = asking.deliveries.find((d) => d.kind === "reaction" && d.messageId === messageId);
  expect(mine).toMatchObject({ kind: "reaction", reaction: { emoji: "👍", inboundId } });
  await bridge("/deliveries/taken", { json: { sent: [mine?.id], unsent: [] } });
});

test("a sender linked to a second account: Ana's request is still hers to decide there, and recorded as hers", async () => {
  const mine = await asked();
  const [anaUser] = await t.db.select().from(schema.users).where(eq(schema.users.email, "ana@example.com"));
  // The same sender links Bruno's account, in his own app, and then chooses it.
  const bruno = browser(t);
  await signUp(bruno, "bruno@example.com");
  const org = await bruno("/api/app/organizations", { json: { name: "Bruno Co", context: "Bruno Co bakes." } });
  const brunoOrg = ((await org.json()) as { organization: { id: string } }).organization.id;
  const minted = await bruno(`/api/app/organizations/${brunoOrg}/surface-link/code`, { json: {} });
  const { code } = (await minted.json()) as { code: string };
  const claimed = await bridge("/links/claim", {
    json: { externalId: SENDER, display: null, profileName: null, code },
  });
  const { linkId } = (await claimed.json()) as { linkId: string };
  expect((await bruno(`/api/app/me/surface-links/${linkId}/confirm`, { json: {} })).status).toBe(200);
  const chosen = await bridge(`/links/${linkId}/workspace`, {
    method: "PUT",
    json: { externalId: SENDER, orgId: brunoOrg },
  });
  expect(chosen.status).toBe(200);
  const places = (await (await bridge(`/senders/${SENDER}/workspaces`)).json()) as {
    accounts: { email: string; current: boolean }[];
  };
  expect(places.accounts.map((a) => [a.email, a.current])).toEqual([
    ["b•••@example.com", true],
    ["a•••@example.com", false],
  ]);

  // Her request's delivery names her account now that there are two.
  worded();
  const listed = await offered(mine.card.id).finally(unworded);
  const delivery = listed as (Offered & { accounts?: number; account?: unknown }) | undefined;
  expect([delivery?.accounts, delivery?.account]).toEqual([
    2,
    { email: "a•••@example.com", name: "ana", current: false },
  ]);
  expect(delivery?.approval?.id).toBe(mine.approval.id);

  expect(await decide(mine.approval.id, { externalId: SENDER, decision: "approve" })).toEqual([200, "approved"]);
  const [decided] = await t.db.select().from(schema.approvals).where(eq(schema.approvals.id, mine.approval.id));
  expect(decided?.decidedByUserId).toBe(anaUser?.id ?? "");
  const [call] = await t.db.select().from(schema.surfaceCalls).orderBy(desc(schema.surfaceCalls.id)).limit(1);
  expect(call).toMatchObject({ status: 200, userId: anaUser?.id, orgId: anaOrg });
  expect(call?.linkId).not.toBe(linkId);

  // Bruno's link ends alone: the sender is back to Ana's account for the tests after this one.
  const left = await bridge("/links/unlink", { json: { externalId: SENDER, reason: "asked", linkId } });
  expect(await left.json()).toEqual({ status: "unlinked" });
  const after = (await (await bridge(`/senders/${SENDER}/workspaces`)).json()) as { accounts: { email: string }[] };
  expect(after.accounts.map((a) => a.email)).toEqual(["a•••@example.com"]);
});
