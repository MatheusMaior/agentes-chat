import { afterEach, describe, expect, test } from "bun:test";
import {
  EGRESS_ONLY_PROTOCOL,
  MAX_NOTIFY_BYTES,
  type MachineRequest,
  type McpToolInfo,
  type PubSub,
  type RealtimeEvent,
} from "@agenteschat/adapters";
import { and, type Database, eq, schema, sql } from "@agenteschat/db";
import {
  cancelRun,
  createEgressFetch,
  createEgressRelay,
  createMachineHub,
  createMissionHooks,
  createSandboxToolSource,
  createToolGateway,
  drainLocalRuns,
  grantScopes,
  issueRunToolToken,
  LIVE_OUTPUT_CHARS,
  type MachineHub,
  type MachineMissionHooks,
  postPersonMessage,
  setAgentComputerTarget,
} from "../src";
import { addRunStep } from "../src/runs";
import { type Fixture, setup } from "./fixtures";
import { until as untilWithin } from "./live-fixtures";
import { type FakeRunnerOptions, fakeRunner, pairMachine, RUNNER } from "./machine-fixtures";
import { fakeSocket, until } from "./stream-fixtures";
import { fakeGithub } from "./tool-fixtures";

let f: Fixture;
const hubs: MachineHub[] = [];
const turns: Promise<unknown>[] = [];
afterEach(async () => {
  for (const hub of hubs.splice(0)) await hub.stop();
  await f?.machineHub?.stop();
  await Promise.all(turns.splice(0));
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const TOKEN = `agr_${"x".repeat(43)}`;

/** Events as Postgres carries them (its size limit), with a filter on what this process publishes or hears. */
function wire(
  options: { out?: (e: RealtimeEvent) => boolean; heard?: (e: RealtimeEvent) => boolean | Promise<void> } = {},
) {
  const pubsub: PubSub = {
    async publish(topic, event) {
      const bytes = Buffer.byteLength(JSON.stringify({ t: topic, e: event }));
      if (bytes > MAX_NOTIFY_BYTES) throw new Error(`${event.type} is ${bytes} bytes`);
      if (options.out?.(event) ?? true) await f.pubsub.publish(topic, JSON.parse(JSON.stringify(event)));
    },
    subscribe: (topic, handler) =>
      f.pubsub.subscribe(topic, (event) => {
        const how = options.heard?.(event) ?? true;
        if (typeof how !== "boolean") void how.then(() => handler(event));
        else if (how) handler(event);
      }),
  };
  return pubsub;
}

/** `db`, counting the statements begun on it. */
function counted(db: Database) {
  const count = { statements: 0 };
  const proxy = new Proxy(db, {
    get(target, prop) {
      const value = Reflect.get(target, prop, target);
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => {
        if (["select", "insert", "update", "delete", "execute"].includes(String(prop))) count.statements++;
        return value.apply(target, args);
      };
    },
  });
  return { db: proxy, count };
}

/** `db`, whose `insert` or `update` of the bridge calls' table goes through `how` first. */
function callsDb(prop: "insert" | "update", how: () => Promise<void>) {
  const real = Reflect.get(f.db, prop, f.db) as (table: unknown) => object;
  /** The builder as it is, awaited only after `how`. */
  const held = (builder: object): object =>
    new Proxy(builder, {
      get(target, key) {
        if (key === "then")
          return (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) =>
            how()
              .then(() => target as PromiseLike<unknown>)
              .then(ok, bad);
        const value = Reflect.get(target, key, target);
        return typeof value === "function" ? (...args: unknown[]) => held(value.apply(target, args)) : value;
      },
    });
  return new Proxy(f.db, {
    get(target, key) {
      if (key !== prop) return Reflect.get(target, key, target);
      return (table: unknown) => {
        const builder = real.call(target, table);
        return table === schema.machineMcpCalls ? held(builder) : builder;
      };
    },
  });
}

type Hook = NonNullable<MachineMissionHooks["mcp"]>;

/** Hooks that say which process served what. */
function served(name: string, seen: string[], mcp?: Hook): MachineMissionHooks {
  return {
    mcp: async (machineId, frame) => {
      seen.push(`${name}:${frame.callId}`);
      return mcp ? mcp(machineId, frame) : { ok: true, text: `from ${name}` };
    },
    mcpList: async (_machineId, frame) => {
      seen.push(`${name}:${frame.callId}`);
      return { ok: true, tools: [{ name: `tool_${name}`, description: "", inputSchema: { type: "object" } }] };
    },
  };
}

function hubOn(
  replicaId: string,
  hooks: MachineMissionHooks,
  pubsub: PubSub = wire(),
  db: Database = f.db,
  mcpRepeatWaitMs = 100,
) {
  const hub = createMachineHub({ db, pubsub, replicaId, rpcPollMs: 10, mcpTakeMs: 200, mcpRepeatWaitMs });
  hub.setMissionHooks(hooks);
  hubs.push(hub);
  return hub;
}

function bridge(hub: MachineHub, options: FakeRunnerOptions = {}) {
  const runner = fakeRunner(hub, options);
  const answers = (callId: string) =>
    runner.sent.filter((s) => (s.type === "mcp.result" || s.type === "mcp.tools") && s.callId === callId);
  const answer = async (callId: string, nth = 1) => {
    await until(() => answers(callId).length >= nth, `the answer to ${callId}`);
    return answers(callId)[nth - 1];
  };
  const callFrame = (
    callId: string,
    args: Record<string, unknown> = {},
    token = TOKEN,
    tool = "post_message",
    taskId = "run",
  ) => runner.frame({ type: "mcp.call", callId, taskId, tool, args, token });
  const listFrame = (callId: string, token = TOKEN) => runner.frame({ type: "mcp.list", callId, taskId: "run", token });
  return {
    ...runner,
    answers,
    answer,
    callFrame,
    listFrame,
    async call(callId: string, args?: Record<string, unknown>, token?: string, tool?: string) {
      await callFrame(callId, args, token, tool);
      return answer(callId);
    },
    async list(callId: string, token?: string) {
      await listFrame(callId, token);
      return answer(callId);
    },
  };
}

type Bridge = ReturnType<typeof bridge>;

const pair = () =>
  pairMachine({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, { name: "Build box", ...RUNNER, exec: true });

/** `hub` asks for a turn whose tools use `token`; back once the runner has it. */
async function turnFrom(
  hub: MachineHub,
  machineId: string,
  runner: Bridge,
  token = TOKEN,
  { runId = crypto.randomUUID() as string, reattach = false } = {},
) {
  const asked = () => runner.sent.filter((s) => s.type === "request" && s.op === "brain.turn").length;
  const before = asked();
  turns.push(
    hub
      .call(machineId, {
        op: "brain.turn",
        runId,
        kind: "claude_code",
        session: { id: crypto.randomUUID(), resume: true },
        cwd: "",
        system: "",
        prompt: "hi",
        mcp: { token },
        ...(reattach ? { reattach } : {}),
      })
      .catch(() => undefined),
  );
  await until(() => asked() > before, "the turn on the computer");
}

describe("a turn's tools are served by the process running it (ADR 0032)", () => {
  test("a turn taken over from a worker that is gone: the new worker serves the calls it makes with its first token", async () => {
    f = await setup({ machines: true });
    const seen: string[] = [];
    const socket = hubOn("socket", served("socket", seen));
    const gone = hubOn("gone", served("gone", seen));
    const next = hubOn("next", served("next", seen));
    const paired = await pair();
    const runner = bridge(socket);
    await runner.hello(paired.token);
    await turnFrom(gone, paired.machineId, runner, TOKEN, { runId: "run" });
    await runner.call("before");
    await turnFrom(next, paired.machineId, runner, `agr_${"n".repeat(43)}`, { runId: "run", reattach: true });
    await runner.call("after");
    expect(seen).toEqual(["gone:before", "next:after"]);
  });

  test("its lists and calls go through the real tools there; the socket's process spends a statement or none", async () => {
    const gh = fakeGithub();
    f = await setup({ machines: true, toolSources: [gh.source], reply: () => ({ chunks: ["ok"] }) });
    await grantScopes(f.db, f.org.id, f.agent.id, [{ connectionId: null, scope: "github:pr.read" }]);
    const here: string[] = [];
    const { db, count } = counted(f.db);
    const socket = hubOn("socket", served("socket", here), wire(), db);
    const worker = hubOn(
      "worker",
      createMissionHooks({ db: f.db, pubsub: f.pubsub, tools: f.tools } as Parameters<typeof createMissionHooks>[0]),
    );
    const paired = await pair();
    const msg = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "hi",
    });
    const [run] = await f.db
      .insert(schema.agentRuns)
      .values({
        orgId: f.org.id,
        agentId: f.agent.id,
        channelId: f.general.id,
        threadRootId: msg.id,
        triggerMessageId: msg.id,
        trigger: "mention",
        hop: 1,
        status: "running",
        startedAt: new Date(),
      })
      .returning();
    const token = await issueRunToolToken(f.db, {
      orgId: f.org.id,
      agentId: f.agent.id,
      machineId: paired.machineId,
      runId: run?.id,
    });
    const runner = bridge(socket);
    await runner.hello(paired.token);
    await turnFrom(worker, paired.machineId, runner, token);
    await until(async () => (await f.db.select().from(schema.machineRpc))[0]?.status === "running");
    await runner.call("warm-up", { repo: "a/b", pr: 1 }, token, "github_get_pr");

    count.statements = 0;
    const list = await runner.list("list-1", token);
    expect(list).toMatchObject({ ok: true });
    expect(count.statements).toBe(1);
    // The same list again: known by its hash, sent again byte for byte without a read.
    const again = await runner.list("list-2", token);
    expect(count.statements).toBe(1);
    expect(JSON.stringify(again)).toBe(JSON.stringify(list).replace("list-1", "list-2"));
    // And byte for byte what a process working it out itself sends: a list that changed makes the CLI read it anew.
    const direct = await createMissionHooks({ db: f.db, pubsub: f.pubsub, tools: f.tools } as Parameters<
      typeof createMissionHooks
    >[0]).mcpList?.(paired.machineId, { type: "mcp.list", callId: "x", taskId: "run", token });
    expect(JSON.stringify((list as { tools?: McpToolInfo[] }).tools)).toBe(
      JSON.stringify((direct as { tools?: McpToolInfo[] }).tools),
    );

    count.statements = 0;
    const call = await runner.call("call-1", { repo: "a/b", pr: 3 }, token, "github_get_pr");
    expect(call).toEqual({ type: "mcp.result", callId: "call-1", ok: true, text: "github_get_pr ok: a/b#3" });
    expect(count.statements).toBe(1);
    // Refusals come back as they are.
    expect(await runner.call("call-2", { repo: "a/b" }, token, "github_get_pr")).toMatchObject({
      ok: false,
      error: { code: "tool.invalid_input" },
    });
    expect(here).toEqual([]);
  });

  test("arguments, results with pictures and lists far past what a NOTIFY carries cross whole, keys in order", async () => {
    f = await setup({ machines: true });
    const seen: string[] = [];
    const socket = hubOn("socket", served("socket", seen));
    const image = { mediaType: "image/png" as const, data: "A".repeat(200_000) };
    let got = "";
    const inputSchema = { type: "object", required: ["zeta"], properties: { zeta: { type: "string" }, alpha: {} } };
    const tools = [{ name: "big", description: "d".repeat(100_000), inputSchema }];
    const worker = hubOn("worker", {
      mcp: async (_m, frame) => {
        got = JSON.stringify(frame.args);
        return { ok: true, text: `${"r".repeat(30_000)}\0end`, images: [image] };
      },
      mcpList: async () => ({ ok: true, tools }),
    });
    const paired = await pair();
    const runner = bridge(socket);
    await runner.hello(paired.token);
    await turnFrom(worker, paired.machineId, runner);

    const args = { zeta: "\0é".repeat(20_000), alpha: { y: 1, b: 2 } };
    const result = await runner.call("call-1", args);
    expect(got).toBe(JSON.stringify(args));
    // A NUL Postgres can't keep is dropped; the rest of the answer isn't lost with it.
    expect(result).toEqual({
      type: "mcp.result",
      callId: "call-1",
      ok: true,
      text: `${"r".repeat(30_000)}end`,
      images: [image],
    });
    const listed = await runner.list("list-1");
    expect(JSON.stringify((listed as { tools?: unknown }).tools)).toBe(JSON.stringify(tools));
    // The row that carried the arguments is gone once read.
    expect((await f.db.select().from(schema.machineRpc)).map((r) => r.request.op)).toEqual(["brain.turn"]);
    expect(seen).toEqual([]);
  });

  test("a process gone before taking: served where the socket is, and what follows doesn't wait for it", async () => {
    f = await setup({ machines: true });
    const seen: string[] = [];
    const socket = hubOn("socket", served("socket", seen));
    let asked = 0;
    const worker = hubOn("worker", served("worker", seen), wire({ heard: (e) => e.type !== "mcp.ask" || ++asked < 0 }));
    const paired = await pair();
    const runner = bridge(socket);
    await runner.hello(paired.token);
    await turnFrom(worker, paired.machineId, runner);

    expect(await runner.call("call-1")).toMatchObject({ ok: true, text: "from socket" });
    expect(asked).toBe(1);
    expect(await runner.call("call-2")).toMatchObject({ ok: true, text: "from socket" });
    expect(await runner.list("list-1")).toMatchObject({ ok: true, tools: [{ name: "tool_socket" }] });
    expect(asked).toBe(1);
    expect(seen).toEqual(["socket:call-1", "socket:call-2", "socket:list-1"]);
  });

  test("not taken in time, then taken late: it runs once, where the socket is", async () => {
    f = await setup({ machines: true });
    const seen: string[] = [];
    const socket = hubOn("socket", served("socket", seen));
    const late = Promise.withResolvers<void>();
    const worker = hubOn(
      "worker",
      served("worker", seen),
      wire({ heard: (e) => (e.type === "mcp.ask" ? late.promise : true) }),
    );
    const paired = await pair();
    const runner = bridge(socket);
    await runner.hello(paired.token);
    await turnFrom(worker, paired.machineId, runner);

    expect(await runner.call("call-1")).toMatchObject({ ok: true, text: "from socket" });
    late.resolve();
    await Bun.sleep(150);
    expect(seen).toEqual(["socket:call-1"]);
  });

  test("a slow call is waited for as long as its process says it works on it", async () => {
    f = await setup({ machines: true });
    const seen: string[] = [];
    const socket = hubOn("socket", served("socket", seen));
    const slow: Hook = async () => {
      await Bun.sleep(1_500);
      return { ok: true, text: "done" };
    };
    const worker = hubOn("worker", served("worker", seen, slow));
    const paired = await pair();
    const runner = bridge(socket);
    await runner.hello(paired.token);
    await turnFrom(worker, paired.machineId, runner);
    expect(await runner.call("call-1")).toMatchObject({ ok: true, text: "done" });
    expect(seen).toEqual(["worker:call-1"]);
  });

  test("out of hearing for a moment, a call still at work there is waited for once it is heard again", async () => {
    f = await setup({ machines: true });
    const seen: string[] = [];
    let deaf = false;
    const listening = wire({ heard: (e) => !(deaf && e.type === "mcp.told") });
    const socket = hubOn("socket", served("socket", seen), listening, f.db, 1_000);
    const slow: Hook = async () => {
      await Bun.sleep(3_000);
      return { ok: true, text: "done" };
    };
    const worker = hubOn("worker", served("worker", seen, slow));
    const paired = await pair();
    const runner = bridge(socket);
    await runner.hello(paired.token);
    await turnFrom(worker, paired.machineId, runner);
    await runner.callFrame("call-1");
    await until(() => seen.length === 1, "the call there");
    await Bun.sleep(200);
    deaf = true;
    await Bun.sleep(900);
    deaf = false;
    expect(await runner.answer("call-1")).toMatchObject({ ok: true, text: "done" });
    expect(seen).toEqual(["worker:call-1"]);
  });

  test("the database gone just as a call ends there: its answer is stored once it is back", async () => {
    f = await setup({ machines: true });
    const seen: string[] = [];
    const socket = hubOn("socket", served("socket", seen));
    let back = 0;
    const db = callsDb("update", async () => {
      back ||= Date.now() + 50;
      if (Date.now() < back) throw new Error("connection terminated");
    });
    const worker = hubOn("worker", served("worker", seen), wire(), db);
    const paired = await pair();
    const runner = bridge(socket);
    await runner.hello(paired.token);
    await turnFrom(worker, paired.machineId, runner);
    expect(await runner.call("call-1")).toMatchObject({ ok: true, text: "from worker" });
    expect(seen).toEqual(["worker:call-1"]);
  });

  test("a process that says it works on a call and dies before claiming it: the call runs where the socket is", async () => {
    f = await setup({ machines: true });
    const seen: string[] = [];
    const socket = hubOn("socket", served("socket", seen));
    let dead = false;
    let said = 0;
    const pubsub = wire({ out: (e) => !dead && (e.type !== "mcp.told" || ++said > 0), heard: () => !dead });
    const db = callsDb("insert", () => new Promise(() => {}));
    const worker = hubOn("worker", served("worker", seen), pubsub, db);
    const paired = await pair();
    const runner = bridge(socket);
    await runner.hello(paired.token);
    await turnFrom(worker, paired.machineId, runner);
    await runner.callFrame("call-1");
    await until(() => said > 0, "a word of it");
    dead = true;
    expect(await runner.answer("call-1")).toMatchObject({ ok: true, text: "from socket" });
    expect(seen).toEqual(["socket:call-1"]);
  });

  test("a large call nobody there read leaves nothing of itself in the table", async () => {
    f = await setup({ machines: true });
    const seen: string[] = [];
    const socket = hubOn("socket", served("socket", seen));
    const worker = hubOn("worker", served("worker", seen), wire({ heard: (e) => e.type !== "mcp.ask" }));
    const paired = await pair();
    const runner = bridge(socket);
    await runner.hello(paired.token);
    await turnFrom(worker, paired.machineId, runner);
    expect(await runner.call("call-1", { body: "b".repeat(9_000) })).toMatchObject({ ok: true, text: "from socket" });
    const ops = async () => (await f.db.select().from(schema.machineRpc)).map((r) => r.request.op);
    await until(async () => (await ops()).length === 1, "the row gone");
    expect(await ops()).toEqual(["brain.turn"]);
  });

  test("a workspace on a lent computer's internet: its pages are read where that computer's sockets arrive", async () => {
    f = await setup({ machines: true });
    const laptop = await pairMachine({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, {
      name: "Laptop",
      ...RUNNER,
      protocol: EGRESS_ONLY_PROTOCOL,
    });
    const only = (egressOnly: boolean) =>
      f.db.update(schema.machines).set({ egressOnly }).where(eq(schema.machines.id, laptop.machineId));
    await only(true);
    let at = Date.now();
    const lent = fakeSocket();
    const relayOf = () =>
      createEgressRelay({
        db: f.db,
        now: () => at,
        hub: {
          status: async () => ({ online: true }) as never,
          // Its data socket always reaches the process with the computers' sockets.
          call: async (_id, request: MachineRequest) => {
            if (request.op !== "egress.dial") throw new Error(`unexpected ${request.op}`);
            const hello = { type: "stream.hello" as const, token: "agm_unused", streamId: request.streamId };
            const stream = relay.claim(hello, laptop.machineId, lent.socket);
            // The site hangs up once it was spoken to.
            if (stream) void until(() => lent.sent.length > 0, "bytes").then(() => stream.closed());
            return { connected: true } as never;
          },
        },
      });
    const relay = relayOf();
    const seen: string[] = [];
    const reads = (name: string, of: typeof relay): MachineMissionHooks => {
      const fetches = createEgressFetch(of);
      return {
        ...served(name, seen, async () => {
          const through = await fetches.lentFetch(f.org.id);
          await through?.fetch("https://shop.example/").catch(() => undefined);
          return { ok: true, text: through ? "through the laptop" : "the usual way" };
        }),
        callsStayHere: of.carriesReads,
      };
    };
    const socket = hubOn("socket", reads("socket", relay));
    const worker = hubOn("worker", reads("worker", relayOf()));
    const paired = await pair();
    const runner = bridge(socket);
    await runner.hello(paired.token);
    await turnFrom(worker, paired.machineId, runner);

    expect(await runner.call("call-1")).toMatchObject({ ok: true, text: "through the laptop" });
    expect(lent.sent.length).toBeGreaterThan(0);
    expect(seen).toEqual(["socket:call-1"]);
    await only(false);
    at += 10_000;
    expect(await runner.call("call-2")).toMatchObject({ ok: true, text: "the usual way" });
    expect(seen).toEqual(["socket:call-1", "worker:call-2"]);
  });

  test("a process that dies half way: the call is cut off, and neither it nor its copy runs again", async () => {
    f = await setup({ machines: true });
    const seen: string[] = [];
    const socket = hubOn("socket", served("socket", seen));
    let dead = false;
    const never: Hook = () => new Promise(() => {});
    const worker = hubOn("worker", served("worker", seen, never), wire({ out: () => !dead, heard: () => !dead }));
    const paired = await pair();
    const runner = bridge(socket);
    await runner.hello(paired.token);
    await turnFrom(worker, paired.machineId, runner);

    await runner.callFrame("call-1");
    await until(() => seen.length === 1, "the call there");
    await Bun.sleep(400);
    expect(runner.answers("call-1")).toEqual([]);
    dead = true;
    expect(await runner.answer("call-1")).toMatchObject({ ok: false, error: { code: "bridge.cut_off" } });
    await runner.callFrame("call-1");
    expect(await runner.answer("call-1", 2)).toMatchObject({ ok: false, error: { code: "bridge.cut_off" } });
    expect(seen).toEqual(["worker:call-1"]);
  });

  /**
   * A `run_code` still running on the computer when its worker dies: `end` ends the command. The socket's process has
   * the same tools, as every process does. `own`: the turn is the socket's process's own, and `life` is that one's.
   */
  async function leftRunning(input: Record<string, unknown> = {}, own = false) {
    f = await setup({ machines: true });
    const paired = await pair();
    await grantScopes(f.db, f.org.id, f.agent.id, [{ connectionId: null, scope: "sandbox:run" }]);
    await setAgentComputerTarget({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.agent.id, paired.machineId);
    const life = { dead: false };
    const process = (name: string, db = f.db, pubsub = wire(), mcpRepeatWaitMs?: number) => {
      const hub = hubOn(name, {}, pubsub, db, mcpRepeatWaitMs);
      const artifacts = { ...f.artifactDeps, db, pubsub };
      const sandbox = { db, machines: { hub }, artifacts, skills: { blobs: artifacts.blobs } };
      const tools = createToolGateway({
        sources: [createSandboxToolSource(sandbox)],
      });
      hub.setMissionHooks(createMissionHooks({ db, pubsub, tools } as Parameters<typeof createMissionHooks>[0]));
      return hub;
    };
    const mortal = new Proxy(f.db, {
      get(target, prop) {
        if (life.dead) throw new Error("this process is dead");
        const value = Reflect.get(target, prop, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const mortalWire = wire({ out: () => !life.dead, heard: () => !life.dead });
    const socket = own ? process("socket", mortal, mortalWire) : process("socket");
    const worker = own ? socket : process("worker", mortal, mortalWire);
    const msg = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "hi",
    });
    const [run] = await f.db
      .insert(schema.agentRuns)
      .values({
        orgId: f.org.id,
        agentId: f.agent.id,
        channelId: f.general.id,
        threadRootId: msg.id,
        triggerMessageId: msg.id,
        trigger: "mention",
        hop: 1,
        status: "running",
        startedAt: new Date(),
      })
      .returning();
    const runId = run?.id as string;
    const token = await issueRunToolToken(f.db, {
      orgId: f.org.id,
      agentId: f.agent.id,
      machineId: paired.machineId,
      runId,
    });
    const runner = bridge(socket, { exec: () => "hang" });
    await runner.hello(paired.token);
    await turnFrom(worker, paired.machineId, runner, token, { runId });
    const execs = () =>
      runner.sent.filter((s) => s.type === "request" && s.op === "exec") as { id: string; answers?: unknown }[];
    const run_code = (on = runner) =>
      on.callFrame("call-1", { language: "bash", code: "make release", ...input }, token, "run_code", runId);
    await run_code();
    await until(() => execs().length === 1, "the command on the computer");
    const steps = async (kind: string) =>
      (await f.db.select().from(schema.agentRunSteps).where(eq(schema.agentRunSteps.runId, runId))).filter(
        (s) => s.kind === kind,
      );
    const end = (stdout: string) =>
      runner.frame({
        type: "result",
        id: execs()[0]?.id,
        ok: true,
        data: { exitCode: 0, stdout, stderr: "", timedOut: false },
      });
    /** Makes the command and its call `ms` older, then has a process clean old rows up. */
    const age = async (ms: number) => {
      const createdAt = new Date(Date.now() - ms);
      const command = and(
        eq(schema.machineRpc.machineId, paired.machineId),
        sql`${schema.machineRpc.request}->'answers'->>'callId' = 'call-1'`,
      );
      const { machineMcpCalls: calls } = schema;
      expect(await f.db.update(schema.machineRpc).set({ createdAt }).where(command).returning()).toHaveLength(1);
      expect(await f.db.update(calls).set({ createdAt }).where(eq(calls.callId, "call-1")).returning()).toHaveLength(1);
      const kept = { orgId: f.org.id, machineId: paired.machineId, result: { ok: true, text: "old" } };
      await f.db.insert(calls).values({ ...kept, callId: "answered-before", createdAt });
      await runner.call("another", {}, `${TOKEN}9`);
      const answered = () => f.db.select().from(calls).where(eq(calls.callId, "answered-before"));
      for (const since = Date.now(); (await answered()).length > 0; await Bun.sleep(10))
        if (Date.now() - since > 5_000) throw new Error("no process cleaned old rows up");
    };
    /** The process holding the socket restarts: the computer dials the next one, which waits `waitMs` for an answer. */
    const restarted = async (leave = () => socket.stop(), waitMs = 2_500, name = "socket-2") => {
      await leave();
      const hub = process(name, f.db, wire(), waitMs);
      const dial = async () => {
        const next = bridge(hub, { exec: () => "hang" });
        await next.hello(paired.token);
        return next;
      };
      return { ...(await dial()), dial, hub };
    };
    /** The turn, taken over by a process other than the one with the socket: its tool calls go there. */
    const turnOn = async (name: string, on: Bridge) =>
      turnFrom(process(name), paired.machineId, on, token, { runId, reattach: true });
    return { runId, life, socket, worker, runner, execs, run_code, steps, end, age, restarted, turnOn };
  }

  test.each(["killed", "stopped"])(
    "before: a process %s with a command running cut its call off; now the call gets the command's end, run once",
    async (how) => {
      const { life, worker, runner, execs, run_code, steps, end } = await leftRunning();
      expect(execs()[0]).not.toHaveProperty("answers");
      if (how === "stopped") {
        await worker.stop();
        await worker.drain(300);
      }
      life.dead = true;
      try {
        // Past the time a call of a gone process is given up on, with the command still running.
        await Bun.sleep(1_500);
        expect(runner.answers("call-1")).toEqual([]);
        await end("released 1.2");
        const answer = await runner.answer("call-1");
        expect(answer).toMatchObject({ ok: true, text: expect.stringContaining("released 1.2") });
        expect(await steps("tool_result")).toEqual([
          expect.objectContaining({
            data: expect.objectContaining({
              toolUseId: "call-1",
              name: "run_code",
              isError: false,
              content: expect.stringContaining("released 1.2"),
            }),
          }),
        ]);
        const audited = await f.db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "machine.exec"));
        expect(audited.map((a) => a.details)).toEqual([expect.objectContaining({ command: "bash: make release" })]);
        // Its copy (the link dropped with the answer on its way) reads the same answer: nothing runs again.
        await run_code();
        expect(await runner.answer("call-1", 2)).toMatchObject({ ok: true, text: (answer as { text: string }).text });
        expect(execs()).toHaveLength(1);
        expect(await steps("tool_call")).toHaveLength(1);
      } finally {
        life.dead = false;
      }
    },
  );

  // 15 minutes: past what an answer is kept for. An hour and 2 s: past what an ordinary request's row is, and within the
  // longest command's time.
  test.each([
    [15 * 60_000, "killed"],
    [3_602_000, "killed"],
    [3_602_000, "alive"],
  ])(
    "before: a command %d ms old lost its result; now its call gets it (its process %s), run once",
    async (ms, how) => {
      const { life, runner, execs, run_code, steps, end, age } = await leftRunning({ timeout_seconds: 3600 });
      await age(ms);
      life.dead = how === "killed";
      try {
        await Bun.sleep(1_500);
        expect(runner.answers("call-1")).toEqual([]);
        await end("released 1.2");
        expect(await runner.answer("call-1")).toMatchObject({
          ok: true,
          text: expect.stringContaining("released 1.2"),
        });
        expect(await steps("tool_result")).toEqual([
          expect.objectContaining({
            data: expect.objectContaining({ isError: false, content: expect.stringContaining("released 1.2") }),
          }),
        ]);
        // A copy is given the same answer, kept from when it was given and not from when the call was made.
        const { machineMcpCalls: calls } = schema;
        const [row] = await f.db.select().from(calls).where(eq(calls.callId, "call-1"));
        expect(Date.now() - (row?.createdAt.getTime() ?? 0)).toBeLessThan(60_000);
        await run_code();
        expect(await runner.answer("call-1", 2)).toMatchObject({
          ok: true,
          text: expect.stringContaining("released 1.2"),
        });
        expect(execs()).toHaveLength(1);
      } finally {
        life.dead = false;
      }
    },
  );

  test.each(["alive", "killed too, once it had asked again"])(
    "before: the socket's process restarted and the call sent again was cut off, its command still running; now it gets its end (the process asking %s)",
    async (how) => {
      const { life, run_code, steps, restarted } = await leftRunning();
      const next = await restarted();
      await run_code(next);
      const again = () =>
        next.sent.filter((s) => s.type === "request" && s.op === "exec") as { id: string; reattach?: unknown }[];
      await until(() => again().length === 1, "the command taken over");
      expect(again()[0]).toMatchObject({ reattach: true });
      life.dead = how !== "alive";
      try {
        // Past what a copy waits for an answer to land.
        await Bun.sleep(3_000);
        expect(next.answers("call-1")).toEqual([]);
        await next.frame({
          type: "result",
          id: again()[0]?.id,
          ok: true,
          data: { exitCode: 0, stdout: "released 1.2", stderr: "", timedOut: false },
        });
        const { ok, text } = (await next.answer("call-1")) as { ok: boolean; text: string };
        expect([ok, text]).toEqual([true, expect.stringContaining("released 1.2")]);
        // As long as it ran, not only since it was taken over (3 s).
        expect(text).toMatch(/exit code 0 \([4-9] s\)/);
        expect(await steps("tool_result")).toHaveLength(1);
        expect(again()).toHaveLength(1);
      } finally {
        life.dead = false;
      }
    },
    15_000,
  );

  test("before: a second drop while the call sent again waited cut it off; now it waits for the command taken over once more", async () => {
    const { run_code, restarted } = await leftRunning();
    const second = await restarted();
    await run_code(second);
    const asks = (on: Pick<Bridge, "sent">) =>
      on.sent.filter((s) => s.type === "request" && s.op === "exec") as { id: string; reattach?: unknown }[];
    await until(() => asks(second).length === 1, "the command taken over");
    // Past what a copy waits for an answer to land: it waits for the command by now.
    await Bun.sleep(3_000);
    const third = await second.dial();
    await run_code(third);
    await until(() => asks(third).length === 1, "the command taken over again");
    // Past what it looks for a newer ask after the drop: it waits for the one this link serves.
    await Bun.sleep(7_000);
    expect(third.answers("call-1")).toEqual([]);
    await third.frame({
      type: "result",
      id: asks(third)[0]?.id,
      ok: true,
      data: { exitCode: 0, stdout: "released 1.2", stderr: "", timedOut: false },
    });
    expect(await third.answer("call-1")).toMatchObject({ ok: true, text: expect.stringContaining("released 1.2") });
  }, 25_000);

  const asksOf = (on: Pick<Bridge, "sent">) =>
    on.sent.filter((s) => s.type === "request" && s.op === "exec") as {
      id: string;
      hold?: string;
      reattach?: unknown;
    }[];
  const endOf = (on: Pick<Bridge, "sent" | "frame">, stdout: string) =>
    on.frame({
      type: "result",
      id: asksOf(on)[0]?.id,
      ok: true,
      data: { exitCode: 0, stdout, stderr: "", timedOut: false },
    });

  test.each(["stops, gone before its computer is back", "stops", "hands its links over"])(
    "a command of the turn a process runs itself goes on when it %s: its call gets the command's end, recorded once",
    async (how) => {
      const { life, socket, runner, execs, run_code, steps, restarted } = await leftRunning({}, true);
      const gone = how.includes("gone");
      try {
        const at = Date.now();
        const next = await restarted(async () => {
          if (how === "hands its links over") await socket.handOverLinks(10);
          await socket.stop();
          expect(Date.now() - at).toBeLessThan(1_000);
          life.dead = gone;
        });
        await run_code(next);
        await untilWithin(() => asksOf(next).length === 1, "the command taken over", 12_000);
        // Neither ended nor answered for by the process that left.
        expect(runner.sent.filter((s) => s.type === "cancel")).toEqual([]);
        expect(await steps("tool_result")).toEqual([]);
        const [first] = asksOf(runner);
        expect(asksOf(next)[0]).toMatchObject({ hold: first?.hold as string, reattach: true });
        await endOf(next, "released 1.2");
        const { ok, text } = (await next.answer("call-1")) as { ok: boolean; text: string };
        expect([ok, text]).toEqual([true, expect.stringContaining("released 1.2")]);
        // As long as it ran, not only since it was taken over.
        if (gone) expect(text).toMatch(/exit code 0 \(([7-9]|1\d) s\)/);
        await Bun.sleep(300);
        expect(await steps("tool_call")).toHaveLength(1);
        expect(await steps("tool_result")).toHaveLength(1);
        expect([execs().length, asksOf(next).length]).toEqual([1, 1]);
      } finally {
        life.dead = false;
      }
    },
    20_000,
  );

  const leftRows = async () =>
    (await f.db.select().from(schema.machineRpc).where(sql`${schema.machineRpc.request}->'answers' is not null`)).map(
      (row) => ({ status: row.status, gone: row.reply?.gone === true }),
    );

  test.each(["gone before its computer is back", "alive for a while after"])(
    "a process that ends says which command it leaves, and the next one takes it over without waiting (%s)",
    async (how) => {
      const { life, socket, runner, execs, run_code, steps, restarted } = await leftRunning({}, true);
      try {
        // An answer that may still come is waited for far longer than this test takes.
        const next = await restarted(async () => {
          await socket.stop();
          await socket.drain(100);
          life.dead = how.startsWith("gone");
        }, 60_000);
        expect(await leftRows()).toEqual([{ status: "failed", gone: true }]);
        const at = Date.now();
        await run_code(next);
        await until(() => asksOf(next).length === 1, "the command taken over");
        expect(Date.now() - at).toBeLessThan(2_000);
        expect(asksOf(next)[0]).toMatchObject({ hold: asksOf(runner)[0]?.hold as string, reattach: true });
        // Past the look the process that left takes at its computer: it never asks for the command again.
        await Bun.sleep(2_500);
        await endOf(next, "released 1.2");
        expect(await next.answer("call-1")).toMatchObject({ ok: true, text: expect.stringContaining("released 1.2") });
        await Bun.sleep(300);
        expect(await steps("tool_call")).toHaveLength(1);
        expect(await steps("tool_result")).toHaveLength(1);
        expect([execs().length, asksOf(next).length]).toEqual([1, 1]);
        expect(runner.sent.filter((s) => s.type === "cancel")).toEqual([]);
      } finally {
        life.dead = false;
      }
    },
    15_000,
  );

  test("a person stopped the run whose command a process that ended left: the next one stops it without waiting", async () => {
    const { life, runId, run_code, restarted, socket } = await leftRunning({}, true);
    try {
      const next = await restarted(async () => {
        await socket.stop();
        await socket.drain(100);
        life.dead = true;
      }, 60_000);
      await cancelRun({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, runId);
      await run_code(next);
      await until(() => asksOf(next).length === 1, "the command told to stop");
      expect(asksOf(next)[0]).toMatchObject({ reattach: "stop" });
    } finally {
      life.dead = false;
    }
  }, 15_000);

  test("its computer back in time, the process that stops asks for the command again itself and leaves nothing", async () => {
    const { life, socket, run_code, steps, restarted } = await leftRunning({}, true);
    try {
      const next = await restarted(undefined, 60_000);
      await run_code(next);
      await until(() => asksOf(next).length === 1, "the command asked for again");
      await socket.drain(100);
      expect((await leftRows()).filter((row) => row.gone)).toEqual([]);
      await endOf(next, "released 1.2");
      expect(await next.answer("call-1")).toMatchObject({ ok: true, text: expect.stringContaining("released 1.2") });
      expect(await steps("tool_result")).toHaveLength(1);
      expect(asksOf(next)).toHaveLength(1);
    } finally {
      life.dead = false;
    }
  }, 15_000);

  test("a process that ends while it waits for another's command doesn't say it is left: the one that asked, alive, asks again, once", async () => {
    const { run_code, steps, restarted } = await leftRunning();
    const second = await restarted(undefined, 60_000);
    await run_code(second);
    await until(() => asksOf(second).length === 1, "the command asked for again");
    const third = await restarted(
      async () => {
        await second.hub.stop();
        await second.hub.drain(100);
      },
      60_000,
      "socket-3",
    );
    expect((await leftRows()).filter((row) => row.gone)).toEqual([]);
    await run_code(third);
    await until(() => asksOf(third).length === 1, "the command asked for once more");
    await Bun.sleep(2_500);
    await endOf(third, "released 1.2");
    expect(await third.answer("call-1")).toMatchObject({ ok: true, text: expect.stringContaining("released 1.2") });
    expect(await steps("tool_result")).toHaveLength(1);
    expect(asksOf(third)).toHaveLength(1);
  }, 20_000);

  test("before: a command left running was cut off when another process than the socket's took its turn over; now its call gets the end", async () => {
    const { life, socket, run_code, steps, restarted, turnOn } = await leftRunning({}, true);
    try {
      const next = await restarted(async () => {
        await socket.stop();
        await socket.drain(100);
        life.dead = true;
      });
      await turnOn("worker-2", next);
      await run_code(next);
      await until(() => asksOf(next).length === 1, "the command taken over");
      expect(asksOf(next)[0]).toMatchObject({ reattach: true });
      await endOf(next, "released 1.2");
      expect(await next.answer("call-1")).toMatchObject({ ok: true, text: expect.stringContaining("released 1.2") });
      expect(await steps("tool_result")).toHaveLength(1);
    } finally {
      life.dead = false;
    }
  }, 15_000);

  test("the process running the turn stops for good and the computer no longer has its command: the call is cut off, nothing runs again", async () => {
    const { life, run_code, steps, restarted, socket } = await leftRunning({}, true);
    try {
      const next = await restarted(async () => {
        await socket.stop();
        life.dead = true;
      });
      await run_code(next);
      await untilWithin(() => asksOf(next).length === 1, "the command asked for", 12_000);
      const error = { code: "not_found", message: "The command stopped on the computer" };
      await next.frame({ type: "result", id: asksOf(next)[0]?.id, ok: false, error });
      expect(await next.answer("call-1")).toMatchObject({ ok: false, error: { code: "bridge.cut_off" } });
      expect(asksOf(next)).toHaveLength(1);
      expect(await steps("tool_result")).toEqual([]);
    } finally {
      life.dead = false;
    }
  }, 20_000);

  test.each(["before its copy came", "while its copy waits", "once taken over"])(
    "a person stops the run whose process stopped, %s: its command is stopped on the computer",
    async (when) => {
      const { life, runId, run_code, restarted, socket } = await leftRunning({}, true);
      const stop = () => cancelRun({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, runId);
      try {
        const next = await restarted(async () => {
          await socket.stop();
          life.dead = true;
        });
        if (when === "before its copy came") await stop();
        await run_code(next);
        if (when === "while its copy waits") {
          await Bun.sleep(3_500);
          await stop();
        }
        await untilWithin(() => asksOf(next).length === 1, "the command asked for", 12_000);
        if (when === "once taken over") {
          await stop();
          await until(
            () => next.sent.some((s) => s.type === "cancel" && s.id === asksOf(next)[0]?.id),
            "the command canceled",
          );
        } else expect(asksOf(next)[0]).toMatchObject({ reattach: "stop" });
        expect(asksOf(next)).toHaveLength(1);
      } finally {
        life.dead = false;
      }
    },
    20_000,
  );

  test("a person's stop the stopping process answered itself, gone before the computer is back: the next one stops the command", async () => {
    const { life, runId, run_code, restarted, socket } = await leftRunning({}, true);
    try {
      const next = await restarted(async () => {
        await socket.stop();
        await cancelRun({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, runId);
        const { machineMcpCalls: calls } = schema;
        await until(
          async () => (await f.db.select().from(calls).where(eq(calls.callId, "call-1")))[0]?.result != null,
          "the call answered",
        );
        life.dead = true;
      });
      await run_code(next);
      expect(await next.answer("call-1")).toMatchObject({ ok: false, error: { message: "Failed: canceled" } });
      await until(() => asksOf(next).length === 1, "the command told to stop");
      expect(asksOf(next)[0]).toMatchObject({ reattach: "stop" });
    } finally {
      life.dead = false;
    }
  }, 20_000);

  test("the command's computer is another, back later than the one its call came from: waited for, then taken over", async () => {
    const { life, run_code, restarted, socket } = await leftRunning({}, true);
    const other = await pair();
    try {
      const next = await restarted(async () => {
        await socket.stop();
        await f.db
          .update(schema.machineRpc)
          .set({ machineId: other.machineId })
          .where(sql`${schema.machineRpc.request}->'answers' is not null`);
        life.dead = true;
      });
      await run_code(next);
      // Past what the call's answer and then a newer ask are waited for.
      await Bun.sleep(9_000);
      expect(next.answers("call-1")).toEqual([]);
      const back = bridge(next.hub, { exec: () => "hang" });
      await back.hello(other.token);
      await untilWithin(() => asksOf(back).length === 1, "the command taken over", 12_000);
      expect(asksOf(back)[0]).toMatchObject({ reattach: true });
      await endOf(back, "released 1.2");
      expect(await next.answer("call-1")).toMatchObject({ ok: true, text: expect.stringContaining("released 1.2") });
      expect(asksOf(next)).toEqual([]);
    } finally {
      life.dead = false;
    }
  }, 30_000);

  test("both processes killed with a command running: its copy is cut off, not kept waiting for a row nobody serves", async () => {
    const { life, run_code, restarted, runner } = await leftRunning({ timeout_seconds: 3600 });
    // The socket's process went without a word: its row still says the command is being served.
    life.dead = true;
    try {
      const next = await restarted();
      await f.db.update(schema.machineRpc).set({ status: "running", reply: null, repliedAt: null });
      await run_code(next);
      await Bun.sleep(2_500);
      expect(await next.answer("call-1")).toMatchObject({ ok: false, error: { code: "bridge.cut_off" } });
      expect(runner.answers("call-1")).toEqual([]);
    } finally {
      life.dead = false;
    }
  }, 15_000);

  test("a person stops the run: its command is stopped on the computer; a server shutting down leaves it running", async () => {
    const { runId, runner, execs, steps } = await leftRunning();
    const stops = () => runner.sent.filter((s) => s.type === "cancel" && s.id === execs()[0]?.id);
    await drainLocalRuns(0, { graceMs: 0 });
    await Bun.sleep(200);
    expect(stops()).toEqual([]);
    await cancelRun({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, runId);
    await until(() => stops().length === 1, "the command told to stop");
    const data = { exitCode: 137, stdout: "", stderr: "", timedOut: false, canceled: { killed: true } };
    await runner.frame({ type: "result", id: execs()[0]?.id, ok: true, data });
    await until(async () => (await steps("tool_result")).length === 1, "the call's end");
    expect((await steps("tool_result"))[0]?.data).toMatchObject({
      content: expect.stringContaining("canceled by a person"),
    });
  });

  test("the process asking is alive: it answers its command's call itself, once", async () => {
    const { runner, execs, steps, end } = await leftRunning();
    await Bun.sleep(1_000);
    await end("released 1.2");
    expect(await runner.answer("call-1")).toMatchObject({ ok: true, text: expect.stringContaining("released 1.2") });
    await Bun.sleep(500);
    expect(runner.answers("call-1")).toHaveLength(1);
    expect(await steps("tool_result")).toHaveLength(1);
    expect(execs()).toHaveLength(1);
  });

  test("its last word lost: the stored answer is read all the same", async () => {
    f = await setup({ machines: true });
    const seen: string[] = [];
    const socket = hubOn("socket", served("socket", seen));
    const worker = hubOn("worker", served("worker", seen), wire({ out: (e) => e.type !== "mcp.told" }));
    const paired = await pair();
    const runner = bridge(socket);
    await runner.hello(paired.token);
    await turnFrom(worker, paired.machineId, runner);
    expect(await runner.call("call-1")).toMatchObject({ ok: true, text: "from worker" });
    expect(seen).toEqual(["worker:call-1"]);
  });

  test("a copy after a reconnect, here or on another process, gets the one run's answer", async () => {
    f = await setup({ machines: true });
    const seen: string[] = [];
    const finish = Promise.withResolvers<void>();
    const socket = hubOn("socket", served("socket", seen));
    const other = hubOn("other", served("other", seen));
    const held: Hook = async () => {
      await finish.promise;
      return { ok: true, text: "once" };
    };
    const worker = hubOn("worker", served("worker", seen, held));
    const paired = await pair();
    const first = bridge(socket);
    await first.hello(paired.token);
    await turnFrom(worker, paired.machineId, first);
    await first.callFrame("call-1");
    await until(() => seen.length === 1, "the call there");

    const second = bridge(socket);
    await second.hello(paired.token);
    await second.callFrame("call-1");
    const third = bridge(other);
    await third.hello(paired.token);
    await turnFrom(worker, paired.machineId, third);
    await third.callFrame("call-1");
    await Bun.sleep(100);
    finish.resolve();
    expect(await third.answer("call-1")).toMatchObject({ ok: true, text: "once" });
    expect(seen).toEqual(["worker:call-1"]);
  });

  test("a call served here as its link is handed over: the copy the computer sends to the next process gets its answer", async () => {
    f = await setup({ machines: true });
    const seen: string[] = [];
    const finish = Promise.withResolvers<void>();
    const held: Hook = async () => {
      await finish.promise;
      return { ok: true, text: "once" };
    };
    const stopping = hubOn("stopping", served("stopping", seen, held));
    const next = hubOn("next", served("next", seen), wire(), f.db, 5_000);
    const paired = await pair();
    const first = bridge(stopping);
    await first.hello(paired.token);
    await first.callFrame("call-1");
    await until(() => seen.length === 1, "the call");
    // It is the computer's to ask again, so it holds nothing back.
    await stopping.handOverLinks(5_000);
    expect(first.closed()).toMatchObject({ code: 1012 });
    await stopping.stop();
    const second = bridge(next);
    await second.hello(paired.token);
    await second.callFrame("call-1");
    await Bun.sleep(50);
    finish.resolve();
    expect(await second.answer("call-1")).toMatchObject({ ok: true, text: "once" });
    expect(seen).toEqual(["stopping:call-1"]);
  });

  test("served here: a turn of this process's own, a token of no turn, a turn asked by an older version", async () => {
    f = await setup({ machines: true });
    const seen: string[] = [];
    const asks: string[] = [];
    const listening = wire({ out: (e) => asks.push(e.type) > 0 });
    const socket = hubOn("socket", served("socket", seen), listening);
    // An older version hears an unknown event and never says it takes frames.
    const old = createMachineHub({ db: f.db, pubsub: wire(), replicaId: "old", rpcPollMs: 10 });
    hubs.push(old);
    const paired = await pair();
    const runner = bridge(socket);
    await runner.hello(paired.token);
    await turnFrom(socket, paired.machineId, runner, `${TOKEN}1`);
    await turnFrom(old, paired.machineId, runner, `${TOKEN}2`);
    for (const token of [`${TOKEN}1`, `${TOKEN}2`, `${TOKEN}3`]) {
      expect(await runner.call(`call-${token.at(-1)}`, {}, token)).toMatchObject({ ok: true, text: "from socket" });
      expect(await runner.list(`list-${token.at(-1)}`, token)).toMatchObject({ ok: true });
    }
    expect(seen).toHaveLength(6);
    expect(asks).not.toContain("mcp.ask");
  });

  describe("how a turn ended with nobody left to hear it (`savedTurn`)", () => {
    const final = { type: "done", text: "All done." };
    /** A turn asked for by a process that is gone, ended on the computer after that: `end` says how. */
    async function endedAlone() {
      f = await setup({ machines: true });
      const socket = hubOn("socket", {});
      const next = hubOn("next", {});
      const paired = await pair();
      const runner = bridge(socket);
      await runner.hello(paired.token);
      const msg = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
        body: "hi",
      });
      const [run] = await f.db
        .insert(schema.agentRuns)
        .values({
          orgId: f.org.id,
          agentId: f.agent.id,
          channelId: f.general.id,
          threadRootId: msg.id,
          triggerMessageId: msg.id,
          trigger: "mention",
          hop: 1,
          status: "running",
          startedAt: new Date(),
        })
        .returning();
      const runId = run?.id as string;
      const turn = async (token: string, reattach = false) => {
        await turnFrom(hubOn(`worker-${token}`, {}), paired.machineId, runner, TOKEN, { runId, reattach });
        const asked = runner.sent.filter((s) => s.type === "request" && s.op === "brain.turn").at(-1) as { id: string };
        return (answer: Record<string, unknown>) => runner.frame({ type: "result", id: asked.id, ...answer });
      };
      const saved = (waitMs?: number) => next.savedTurn?.(paired.machineId, runId, waitMs);
      const ended = (count: number) =>
        until(
          async () =>
            (await f.db.select().from(schema.machineRpc)).filter((r) => r.repliedAt !== null).length === count,
          "the end in its row",
        );
      return { runId, turn, saved, ended };
    }

    test("its answer is there for the next process, waited for while it is being written, until a turn's end is recorded", async () => {
      const { runId, turn, saved, ended } = await endedAlone();
      const end = await turn("a");
      expect(await saved()).toBeNull();
      const soon = saved(5_000);
      await Bun.sleep(100);
      await end({ ok: true, data: { runId, final } });
      expect(await soon).toEqual({ runId, final } as never);
      // The take-over that found nothing there changes nothing.
      const gone = await turn("b", true);
      await gone({ ok: false, error: { code: "not_found", message: "The turn stopped on the computer" } });
      await ended(2);
      expect(await saved()).toEqual({ runId, final } as never);
      await addRunStep(f.db, { id: runId, orgId: f.org.id }, "model_call", {});
      expect(await saved()).toBeNull();
    });

    test("never an earlier turn's answer, nor a failed one", async () => {
      const { runId, turn, saved, ended } = await endedAlone();
      await (await turn("a"))({ ok: true, data: { runId, final } });
      await ended(1);
      const second = await turn("b");
      expect(await saved(50)).toBeNull();
      await second({ ok: true, data: { runId, final: { type: "error", code: "canceled", message: "canceled" } } });
      await ended(2);
      expect(await saved()).toBeNull();
    });
  });

  test("a command's live output reaches the process that asked for it", async () => {
    f = await setup({ machines: true });
    const socket = hubOn("socket", {});
    const worker = hubOn("worker", {});
    const paired = await pair();
    const runner = bridge(socket, {
      exec: (_req, out) => {
        // Characters JSON writes in six bytes, then more than a call shows.
        out("stderr", `${"\u001b".repeat(2_000)}warning`);
        out("stdout", "a".repeat(LIVE_OUTPUT_CHARS + 5_000));
        return { exitCode: 0, stdout: "all", stderr: "" };
      },
    });
    await runner.hello(paired.token);
    const heard = { stdout: "", stderr: "" };
    await worker.call(
      paired.machineId,
      { op: "exec", command: "make", timeoutSeconds: 5, stream: true },
      {
        onOutput: (stream, chunk) => {
          heard[stream] += chunk;
        },
      },
    );
    expect(heard.stderr).toBe(`${"\u001b".repeat(2_000)}warning`);
    // Past what a call shows by the time it is cut: whoever shows it says there was more.
    expect(heard.stderr.length + heard.stdout.length).toBeGreaterThan(LIVE_OUTPUT_CHARS);
  });
});
