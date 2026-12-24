import { afterEach, expect, test } from "bun:test";
import { createFakeVoiceService } from "@agenteschat/adapters";
import { eq, schema } from "@agenteschat/db";
import { forgetVoiceConfig, voiceHandoff } from "@agenteschat/engine";
import { SYSTEM } from "@agenteschat/live";
import { createLogger } from "../src/logger";
import { operatorFetch } from "../src/operator/app";
import { RECORDER_PROTOCOL } from "../src/realtime/streams";
import { VOICE_PREFIX } from "../src/voice-bridge/app";
import { browser, createTestServer, listen, ORIGIN, seedOrg, signUp, type TestServer, upgradeStatus } from "./harness";
import { cellValue, livePeer, setCell } from "./live-files-peer";

/** The live file an agent works in during a call, as the call's recording sees it: that one, live, and nothing else. */

const VOICE = "voice-bridge-test-token-".padEnd(48, "z");
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

let t: TestServer | undefined;
let server: ReturnType<typeof listen> | undefined;
afterEach(async () => {
  // Bun never resolves stop(true) after the server itself closed a socket whose client lives in the same process.
  await Promise.race([server?.stop(true), Bun.sleep(500)]);
  await t?.close();
  t = undefined;
  server = undefined;
  forgetVoiceConfig();
});

/** The owner in a recorded call with the agent, which can come into files. */
async function recorded() {
  forgetVoiceConfig();
  const voice = createFakeVoiceService();
  const srv = await createTestServer({
    env: {
      ALLOW_SIGNUP: "true",
      VOICE_SERVICE_URL: "http://voice.example.com:7890",
      VOICE_SERVICE_TOKEN: "voice-service-test-token-".padEnd(48, "v"),
      VOICE_BRIDGE_TOKEN: VOICE,
    },
    voice,
  });
  t = srv;
  const http = listen(srv);
  server = http;
  const owner = browser(srv);
  await signUp(owner, "owner@example.com");
  const org = await seedOrg(owner);
  const api = (path: string, init?: Parameters<typeof owner>[1]) =>
    owner(`/api/app/organizations/${org.orgId}${path}`, init);
  const joined = await api(`/channels/${org.channelId}/call`, { json: { clientId: "laptop" } });
  const callId = ((await joined.json()) as { call: { id: string } }).call.id;
  await api(`/calls/${callId}/agents`, { json: { agentId: org.agentId } });
  const speaker = `u:${((await (await owner("/api/app/me")).json()) as { user: { id: string } }).user.id}`;
  const bridge = operatorFetch({
    db: srv.db,
    config: srv.config,
    version: "test",
    log: createLogger("error"),
    calls: srv.engine.calls,
    surface: srv.services,
  });
  await bridge?.(
    new Request(`http://127.0.0.1:3001${VOICE_PREFIX}/events`, {
      method: "POST",
      headers: { authorization: `Bearer ${VOICE}`, "content-type": "application/json" },
      body: JSON.stringify({
        events: [
          { id: "in", type: "agent_state", callId, agentId: org.agentId, state: "joined", voice: "on" },
          {
            id: "u",
            type: "participant",
            callId,
            identity: speaker,
            joined: true,
            at: new Date().toISOString(),
          },
        ],
      }),
    }),
  );
  const recording = (await (await api(`/calls/${callId}/recordings`, { json: {} })).json()) as { id: string };
  const token = voice.recordings[0]?.token ?? "";
  const makeFile = async (kind: string, title: string) =>
    ((await (await api("/live-files", { json: { kind, title } })).json()) as { id: string }).id;
  if (!srv.engine.calls) throw new Error("no calls");
  const asked = await voiceHandoff(srv.engine.calls, { callId, agentId: org.agentId, speaker, text: "Open the file." });
  const [run] = await srv.db
    .select({ id: schema.agentRuns.id })
    .from(schema.agentRuns)
    .where(eq(schema.agentRuns.triggerMessageId, asked.messageId));
  const who = { agentId: org.agentId, runId: run?.id ?? "" };
  const stage = async () =>
    ((await (await api(`/calls/${callId}`)).json()) as { work: { fileId: string } | null }).work?.fileId ?? null;
  /** The agent comes into the file, or leaves it, and the call's stage follows. */
  const works = async (fileId: string, here = true) => {
    await srv.engine.live.setAgentPresence(org.orgId, fileId, who, here ? { mode: "editing" } : null);
    for (let i = 0; i < 100 && ((await stage()) === fileId) !== here; i++) await Bun.sleep(10);
    expect((await stage()) === fileId).toBe(here);
  };
  const recorder = (path: string, headers: Record<string, string> = { authorization: `Bearer ${token}` }) =>
    srv.app.request(`/api/recorder/v1/files/${path}`, { headers });
  const socketUrl = (fileId: string) => `ws://127.0.0.1:${http.port}/api/live?orgId=${org.orgId}&fileId=${fileId}`;
  const view = { origin: ORIGIN, "sec-websocket-protocol": `${RECORDER_PROTOCOL}, ${token}` };
  return { srv, owner, org, api, callId, recording, token, makeFile, works, recorder, socketUrl, view };
}

test("the recording opens the file the agent works in, with its pictures, and no other file", async () => {
  const s = await recorded();
  const shown = await s.makeFile("canvas", "Roadmap");
  const other = await s.makeFile("spreadsheet", "Salaries");
  const form = new FormData();
  form.append("file", new File([PNG], "dot.png", { type: "image/png" }));
  const upload = await s.api(`/artifacts/${shown}/assets`, { method: "POST", body: form });
  const { id: picture } = (await upload.json()) as { id: string };

  // Nothing before the agent shows it.
  expect((await s.recorder(shown)).status).toBe(404);
  expect(await upgradeStatus(s.socketUrl(shown), s.view)).toBe(404);

  await s.works(shown);
  const file = await s.recorder(shown);
  expect(await file.json()).toMatchObject({
    id: shown,
    kind: "canvas",
    title: "Roadmap",
    version: 1,
    channelId: null,
    createdBy: { type: "person" },
    canEdit: false,
  });
  expect(await (await s.recorder(`${shown}/live`)).json()).toMatchObject({ kind: "canvas", mode: "view" });
  expect(await (await s.recorder(`${shown}/fonts`)).json()).toEqual({ fonts: [] });

  // A picture's tag sends no header: the cookie the file came with opens it, and goes nowhere else.
  const cookie = file.headers.get("set-cookie") ?? "";
  expect(cookie).toContain("Path=/api/recorder/v1/files;");
  expect(cookie).toContain("HttpOnly");
  expect(cookie).toContain("SameSite=Strict");
  const jar = { cookie: cookie.split(";")[0] ?? "" };
  const got = await s.recorder(`${shown}/assets/${picture}`, jar);
  expect(got.headers.get("content-type")).toBe("image/png");
  expect(Buffer.from(await got.arrayBuffer()).equals(PNG)).toBe(true);
  expect((await s.recorder(`${shown}/assets/${picture}`, {})).status).toBe(401);
  expect((await s.recorder(shown, jar)).status).toBe(401);

  for (const path of [other, `${other}/live`, `${other}/fonts`]) expect((await s.recorder(path)).status).toBe(404);
  expect((await s.recorder(`${other}/assets/${picture}`, jar)).status).toBe(404);
  expect(await upgradeStatus(s.socketUrl(other), s.view)).toBe(404);
  // Its secret opens nothing of the app's own routes, and a person's cookie nothing here.
  expect(
    (
      await s.srv.app.request(`/api/app/organizations/${s.org.orgId}/artifacts/${shown}`, {
        headers: { authorization: `Bearer ${s.token}`, ...jar },
      })
    ).status,
  ).toBe(401);
  expect((await s.owner(`/api/recorder/v1/files/${shown}`)).status).toBe(401);

  // The recording stops: nothing more.
  await s.api(`/calls/${s.callId}/recordings/${s.recording.id}`, { method: "DELETE" });
  expect((await s.recorder(shown)).status).toBe(401);
  expect((await s.recorder(`${shown}/assets/${picture}`, jar)).status).toBe(401);
  expect(await upgradeStatus(s.socketUrl(shown), s.view)).toBe(403);
});

test("a file some in the conversation can't read is never filmed, and leaves the film once that is so", async () => {
  const s = await recorded();
  const file = await s.makeFile("spreadsheet", "Budget");
  await s.works(file);
  expect((await s.recorder(file)).status).toBe(200);
  const film = livePeer(s.socketUrl(file), s.view);
  await film.ready();
  const share = await s.api(`/artifacts/${file}/sharing`, { method: "PUT", json: { mode: "conversation" } });
  expect(share.status).toBe(200);
  expect((await film.closed).code).toBe(4404);
  expect((await s.recorder(file)).status).toBe(404);
});

test("a file the agent opened for another conversation's work never reaches the film", async () => {
  const s = await recorded();
  const file = await s.makeFile("spreadsheet", "Budget");
  const [run] = await s.srv.db
    .insert(schema.agentRuns)
    .values({
      orgId: s.org.orgId,
      agentId: s.org.agentId,
      channelId: crypto.randomUUID(),
      threadRootId: crypto.randomUUID(),
      triggerMessageId: crypto.randomUUID(),
      trigger: "mention",
      hop: 1,
      status: "running",
    })
    .returning();
  const other = { agentId: s.org.agentId, runId: run?.id ?? "" };
  await s.srv.engine.live.setAgentPresence(s.org.orgId, file, other, { mode: "editing" });
  await Bun.sleep(500);
  expect((await s.recorder(file)).status).toBe(404);
  expect(await upgradeStatus(s.socketUrl(file), s.view)).toBe(404);
  // The same file, once the call's own work is in it.
  await s.works(file);
  expect((await s.recorder(file)).status).toBe(200);
});

test("an open view closes when the file goes to the trash and when the recording stops, and never opens for another workspace", async () => {
  const s = await recorded();
  const file = await s.makeFile("spreadsheet", "Budget");
  const next = await s.makeFile("spreadsheet", "Forecast");
  await s.works(file);
  const film = livePeer(s.socketUrl(file), s.view);
  await film.ready();
  expect(await upgradeStatus(s.socketUrl(file).replace(s.org.orgId, crypto.randomUUID()), s.view)).toBe(403);
  expect((await s.api(`/artifacts/${file}`, { method: "DELETE" })).status).toBe(204);
  expect((await film.closed).code).toBe(4404);
  expect((await s.recorder(file)).status).toBe(404);

  await s.works(next);
  const filmed = livePeer(s.socketUrl(next), s.view);
  await filmed.ready();
  await s.api(`/calls/${s.callId}/recordings/${s.recording.id}`, { method: "DELETE" });
  expect((await filmed.closed).code).toBeGreaterThanOrEqual(4403);
});

test("the recording's socket: the agent's changes as they happen, nobody there, no writes, until another file shows", async () => {
  const s = await recorded();
  const file = await s.makeFile("spreadsheet", "Budget");
  const next = await s.makeFile("spreadsheet", "Forecast");
  await s.works(file);
  const person = livePeer(s.socketUrl(file), { origin: ORIGIN, cookie: s.owner.cookie() });
  await person.ready();
  const film = livePeer(s.socketUrl(file), s.view);
  expect((await film.ready()).mode).toBe("view");
  expect(film.ws.protocol).toBe(RECORDER_PROTOCOL);
  await s.srv.engine.live.edit(s.org.orgId, file, SYSTEM, (doc) => setCell(doc, 0, 0, "Total"));
  await film.until(() => cellValue(film.doc, 0, 0) === "Total", "the agent's change");

  // The film sees the agent and no person; the person sees no viewer; the file takes nothing from it.
  const inFile = (peer: typeof film) =>
    [...peer.awareness.getStates().values()].flatMap((state) => {
      const user = (state as { user?: { kind: string; id: string } }).user;
      return user ? [`${user.kind}:${user.id}`] : [];
    });
  await film.until(() => inFile(film).includes(`agent:${s.org.agentId}`), "the agent in the file");
  setCell(film.doc, 1, 0, "from the film");
  await film.until(() => film.errors.includes("read_only"), "the refusal");
  expect(inFile(film).filter((p) => p.startsWith("person:"))).toEqual([]);
  expect(cellValue(person.doc, 1, 0)).toBeUndefined();
  expect(inFile(person).filter((p) => p.startsWith("person:recorder"))).toEqual([]);

  // The agent leaves the file: the stage keeps it a while, and so does the film. Another file ends it.
  await s.works(file, false);
  await Bun.sleep(500);
  expect(film.ws.readyState).toBe(WebSocket.OPEN);
  await s.works(next);
  expect((await film.closed).code).toBe(4404);
  person.close();
});
