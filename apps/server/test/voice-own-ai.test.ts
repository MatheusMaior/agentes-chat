import { afterEach, expect, test } from "bun:test";
import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import {
  createFakeVoiceService,
  MACHINE_PROTOCOL_VERSION,
  type RunnerFrame,
  type ServerFrame,
  VOICE_BRAIN_PROTOCOL,
  type VoiceServiceConfig,
} from "@agenteschat/adapters";
import { eq, schema } from "@agenteschat/db";
import {
  type CallsEngine,
  createMachineHub,
  forgetVoiceConfig,
  type MachineHub,
  voiceReply,
  voiceWarm,
} from "@agenteschat/engine";
import { VoiceBrains } from "../runner/brain-voice";
import { type HandlerContext, RequestRunner } from "../runner/handlers";
import { browser, createTestServer, pairComputer, seedOrg, signUp, type TestServer } from "./harness";
import { removeDirs, tempDir, waitFor } from "./runner/helpers";

/** ADR 0298: an agent's own AI in a call, from the voice service's request to the CLI's process: both sides are real. */

const dirs: string[] = [];
const closing: (() => unknown)[] = [];
let t: TestServer | undefined;
afterEach(async () => {
  for (const close of closing.splice(0)) await close();
  await t?.close();
  t = undefined;
  forgetVoiceConfig();
  removeDirs(dirs);
  delete process.env.FAKE_CLAUDE_LOG;
});

const posix = process.platform !== "win32";
const FAKE = path.join(import.meta.dir, "runner", "fake-claude.mjs");
const ACCOUNT = "0193ffff-0000-4000-8000-000000000001";

/** A live call with an agent on its plan, on a computer that runs this repository's runner. */
async function world(options: { protocol?: number; elsewhere?: boolean } & Partial<VoiceServiceConfig> = {}) {
  const { protocol = MACHINE_PROTOCOL_VERSION, elsewhere, ownAiOrgs = "all" } = options;
  const home = tempDir("voice-own-");
  dirs.push(home);
  const log = path.join(home, "cli.log");
  process.env.FAKE_CLAUDE_LOG = log;
  forgetVoiceConfig();
  const voice = createFakeVoiceService({ ownAiOrgs });
  const server = await createTestServer({
    env: { ALLOW_SIGNUP: "true" },
    voice,
    reply: () => ({ chunks: ["Served."] }),
  });
  t = server;
  const { db, engine } = server;
  const owner = browser(server);
  await signUp(owner, "owner@example.com");
  const { orgId, channelId, agentId } = await seedOrg(owner);
  const api = (at: string, init?: Parameters<typeof owner>[1]) => owner(`/api/app/organizations/${orgId}${at}`, init);
  const info = { hostname: "box", os: "linux", arch: "x64", version: "0.9.0", protocol, workspace: home };
  const { machineId, token } = await pairComputer(server, api, { ...info, exec: true }, { name: "box" });

  const accountHome = path.join(home, "account");
  mkdirSync(accountHome);
  const root = path.join(home, "voice");
  const brains = new VoiceBrains({
    root,
    claudeCommand: [process.execPath, FAKE],
    accounts: { accountDir: () => accountHome },
    deltaMs: 5,
  });
  closing.push(() => brains.close());
  const asked: ServerFrame[] = [];
  const lines: string[] = [];
  const runner = new RequestRunner(
    { workspaceReal: home, exec: true, token, voice: brains } as unknown as HandlerContext,
    (frame: RunnerFrame) => void engine.machineHub.message(conn, JSON.stringify(frame)),
    (line) => lines.push(line),
    undefined,
    { memAvailable: () => 64e9 },
  );
  const conn = engine.machineHub.open({
    send(text: string) {
      const frame = JSON.parse(text) as ServerFrame;
      if (frame.type === "request") {
        asked.push(frame);
        void runner.start(frame.id, frame);
      } else if (frame.type === "cancel") runner.cancel(frame.id);
    },
    close() {},
  });
  closing.push(() => runner.close());
  await engine.machineHub.message(
    conn,
    JSON.stringify({
      type: "hello",
      token,
      ...info,
      exec: true,
      executors: { claude: { version: "2.1.357", loggedIn: true }, detectedAt: new Date().toISOString() },
    }),
  );
  const [person] = await db.select().from(schema.users).where(eq(schema.users.email, "owner@example.com"));
  await db.insert(schema.machineAccounts).values({
    id: ACCOUNT,
    orgId,
    machineId,
    kind: "claude_code",
    label: "Plan",
    status: "active",
    createdBy: person?.id as string,
    shared: true,
  });
  await db
    .update(schema.agents)
    .set({ machineId, brain: "claude_code", brainAccountId: ACCOUNT })
    .where(eq(schema.agents.id, agentId));

  // The computer's socket is on another process of the server: every request crosses `machine_rpc`.
  let hub: MachineHub = engine.machineHub;
  if (elsewhere) {
    hub = createMachineHub({ db, pubsub: server.adapters.pubsub, replicaId: "replica-b", rpcPollMs: 20 });
    closing.push(() => hub.stop());
  }
  const calls = { ...engine.calls, hub } as CallsEngine;
  const started = await api(`/channels/${channelId}/call`, { json: { clientId: "c1" } });
  const callId = ((await started.json()) as { call: { id: string } }).call.id;
  await api(`/calls/${callId}/agents`, { json: { agentId } });

  const at = { callId, agentId, system: "You are Pico." };
  const them = (content: string) => ({ role: "user" as const, content });
  const me = (content: string) => ({ role: "assistant" as const, content });
  const ask = async (
    messages: (ReturnType<typeof them> | ReturnType<typeof me>)[],
    more: { notes?: string; signal?: AbortSignal; onWord?: () => void } = {},
  ) => {
    let said = "";
    const { notes = "Answer Ana.", onWord, ...rest } = more;
    const input = { ...at, messages: [them("Who you are: Dev."), ...messages], notes, maxTokens: 300, lang: "en" };
    const code = await voiceReply(calls, { ...input, speaker: `u:${person?.id}`, ...rest }, (text) => {
      said += text;
      onWord?.();
    }).then(
      () => null,
      (error: { code?: string; params?: { ai?: string } }) => error.params?.ai ?? error.code ?? String(error),
    );
    return { said, code };
  };
  const warm = (end?: true) => voiceWarm(calls, { ...at, own: "Who you are: Dev.", ...(end ? { end } : {}) });
  const read = <T>(has: string) => {
    try {
      const rows = readFileSync(log, "utf8").trim().split("\n");
      return rows.map((l) => JSON.parse(l)).filter((l) => has in l) as T[];
    } catch {
      return [];
    }
  };
  const starts = () => read<{ pid: number; args: string[]; system: string }>("args");
  const reads = () => read<{ content: string }>("content");
  return { db, brains, root, asked, lines, them, me, ask, warm, starts, reads };
}

const alive = (pid: number | undefined) => {
  try {
    process.kill(pid ?? 0, 0);
    return true;
  } catch {
    return false;
  }
};

for (const elsewhere of [false, true])
  test.if(posix)(
    `a whole call on one process: opened at the join, talked over, closed when it leaves${elsewhere ? ", its computer on another replica" : ""}`,
    async () => {
      const w = await world({ elsewhere });
      await w.warm();
      await waitFor(() => w.starts().length === 1);
      const hi = [w.them("Ana: hi")];
      expect(await w.ask(hi)).toEqual({ said: "answer 1", code: null });
      expect(w.starts()[0]?.system).toStartWith("You are Pico.\n\nWho you are: Dev.");
      expect(w.reads()[0]?.content).toStartWith("<said>\nAna: hi\n</said>\n<now>\n");

      const stop = new AbortController();
      const go = [...hi, w.me("answer 1"), w.them("Ana: tell me about the zebra")];
      const cut = await w.ask(go, { notes: "SLOW", signal: stop.signal, onWord: () => stop.abort() });
      expect(cut).toEqual({ said: "one", code: "call.hung_up" });
      const next = await w.ask([...go, w.me("one"), w.them("Ana: stop")]);
      expect(next).toEqual({ said: "answer 3", code: null });
      expect(w.reads()).toHaveLength(3);
      expect(w.reads()[2]?.content).toContain('heard only up to: "one"\nAna: stop');

      const usage = () => w.db.select().from(schema.usageRecords).where(eq(schema.usageRecords.kind, "voice"));
      for (let i = 0; i < 100 && (await usage()).length < 3; i++) await Bun.sleep(20);
      expect((await usage()).map((u) => u.costNanoUsd)).toEqual([0, 0, 0]);

      const [process, ...others] = w.starts();
      expect(others).toEqual([]);
      await w.warm(true);
      await waitFor(() => !alive(process?.pid));
      await waitFor(() => readdirSync(w.root).length === 0);
      expect(w.brains.holds(ACCOUNT)).toBe(false);
      const rpc = await w.db.select().from(schema.machineRpc);
      expect(rpc.filter((r) => r.request.op === "brain.turn")).toHaveLength(elsewhere ? 3 : 0);
      expect(JSON.stringify(rpc) + w.lines.join()).not.toMatch(/zebra|Pico|answer \d/);
    },
  );

test.if(posix)(
  "nobody on the list: the server's key answers, and the computer is asked nothing of the call",
  async () => {
    const w = await world({ ownAiOrgs: [] });
    await w.warm();
    expect(await w.ask([w.them("Ana: hi")])).toEqual({ said: "Served.", code: null });
    await w.warm(true);
    await Bun.sleep(100);
    expect(w.asked.filter((r) => r.type === "request" && r.op.startsWith("brain."))).toEqual([]);
    expect(w.starts()).toEqual([]);
  },
);

test.if(posix)("a runner from before calls is never asked, nor is the server's key", async () => {
  const w = await world({ protocol: VOICE_BRAIN_PROTOCOL - 1 });
  await w.warm();
  const { said, code } = await w.ask([w.them("Ana: hi")]);
  expect(said).toBe("");
  expect(code).toBe("no_ai");
  expect(w.asked.filter((r) => r.type === "request" && r.op.startsWith("brain."))).toEqual([]);
});
