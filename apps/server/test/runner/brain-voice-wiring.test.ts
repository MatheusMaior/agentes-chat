import { afterEach, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PassThrough } from "node:stream";
import {
  MACHINE_PROTOCOL_VERSION,
  type MachineRequest,
  type RunnerFrame,
  VOICE_BRAIN_PROTOCOL,
  type WireBrainEvent,
} from "@agenteschat/adapters/machine-protocol";
import { AccountBrains, type AgentWorkers } from "../../runner/account-brains";
import type { AccountManager } from "../../runner/accounts";
import { AGENT_USERS_FILE, type AgentUser } from "../../runner/agent-users";
import { BrainManager, brainKey } from "../../runner/brain";
import { VoiceBrains } from "../../runner/brain-voice";
import { MIN_FREE_BYTES } from "../../runner/desktop-session";
import { RunnerError } from "../../runner/errors";
import {
  type HandlerContext,
  HeldTurns,
  handleRequest,
  PERSON_TURN_MIN_FREE_BYTES,
  RequestRunner,
  type RequestScope,
  VOICE_MIN_FREE_BYTES,
} from "../../runner/handlers";
import { Supervisor, type WorkerState } from "../../runner/supervisor";
import { runWorker } from "../../runner/worker";
import { removeDirs, tempDir, waitFor } from "./helpers";

const dirs: string[] = [];
const closing: (() => unknown)[] = [];
afterEach(async () => {
  for (const close of closing.splice(0)) await close();
  removeDirs(dirs);
  delete process.env.FAKE_CLAUDE_LOG;
  delete process.env.FAKE_CLAUDE_EXTRA_TOOL;
});

const posix = process.platform !== "win32";
const FAKE = path.join(import.meta.dir, "fake-claude.mjs");
const ANA = { id: "a1b2c3d4-0000-4000-8000-000000000001", handle: "ana", name: "Ana" };
const ACCOUNT = "0193ffff-0000-7000-8000-000000000001";
const SESSION = "0193aaaa-0000-7000-8000-000000000001";
const KEY = brainKey(ANA.id, SESSION);
const ANA_USER: AgentUser = { id: ANA.id, user: "ag-a1b2c3d4", uid: 21000 };

const base = { kind: "claude_code", session: { id: SESSION, resume: false }, cwd: "", effort: "low", agent: ANA };
const answer = (notes = "Answer Ana.", over: Record<string, unknown> = {}) =>
  ({
    ...base,
    op: "brain.turn",
    runId: crypto.randomUUID(),
    system: "",
    prompt: ".",
    mcp: { token: "" },
    permissions: { mode: "chat" },
    inCall: true,
    account: ACCOUNT,
    voice: {
      callId: "call-1",
      system: "You are Pico.",
      messages: [{ role: "user", content: "Ana: hi" }],
      notes,
    },
    ...over,
  }) as unknown as Extract<MachineRequest, { op: "brain.turn" }>;
const warm = (end?: true, kind = "claude_code") =>
  ({
    ...base,
    kind,
    op: "brain.warm",
    account: ACCOUNT,
    voice: { callId: "call-1", system: "You are Pico.", ...(end ? { end } : {}) },
  }) as unknown as MachineRequest;

function scope() {
  const stop = new AbortController();
  const emitted: RunnerFrame[] = [];
  const scope: RequestScope = { signal: stop.signal, output: () => {}, emit: (f) => emitted.push(f) };
  const events = () => emitted.flatMap((f) => (f.type === "brain.event" ? [f.event] : []));
  return { stop, emitted, events, scope };
}
type Reply = { final: WireBrainEvent };

interface Start {
  pid: number;
  args: string[];
  configDir: string | null;
  oauthToken: string | null;
}
const startsIn = (log: string) => {
  try {
    return readFileSync(log, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as Start)
      .filter((l) => l.args);
  } catch {
    return [];
  }
};
const alive = (pid: number | undefined) => {
  try {
    process.kill(pid ?? 0, 0);
    return true;
  } catch {
    return false;
  }
};

test("the runner says it speaks in calls", () => {
  expect(MACHINE_PROTOCOL_VERSION).toBeGreaterThanOrEqual(VOICE_BRAIN_PROTOCOL);
});

// ── Worker mode: the agent's own sign-in ─────────────────────────────────────

const STATE: WorkerState = {
  access: { folders: [], tools: { claude: true, codex: false, commands: true, browser: false } },
  paused: { paused: false },
  limits: { maxConcurrentTasks: 3, taskMaxSeconds: 3600, brainIdleMinutes: 10, brainMaxProcesses: 3 },
};

/** A supervisor with a real worker (`runWorker`) on in-memory pipes, on an account whose token root keeps. */
function workerMode() {
  const home = tempDir("voice-sup-");
  writeFileSync(path.join(home, AGENT_USERS_FILE), JSON.stringify([ANA_USER]));
  const agentHome = tempDir("voice-agent-");
  const ownHome = tempDir("voice-worker-");
  dirs.push(home, agentHome, ownHome);
  const log = path.join(home, "spawns.log");
  process.env.FAKE_CLAUDE_LOG = log;
  const state = { thinksWith: ACCOUNT as string | null };
  const sup = new Supervisor({
    home,
    user: () => ANA_USER,
    token: "agm_machine",
    server: "https://agentes.test",
    start: (user) => {
      const stdin = new PassThrough();
      const stdout = new PassThrough();
      const done = runWorker({
        agentId: user.id,
        home: ownHome,
        dir: agentHome,
        input: stdin,
        output: stdout,
        log: () => {},
        self: { command: [process.execPath, "/nonexistent/agentes-runner.mjs"], compiled: false },
        claudeCommand: [process.execPath, FAKE],
      });
      closing.push(() => done);
      return { stdin, stdout, exited: done, kill: () => stdin.end() };
    },
    state: () => STATE,
    grant: async () => ({ kind: "token", token: "sk-ant-oat01-fake-token-for-tests-only" }),
    usage: () => {},
    account: () => state.thinksWith,
    send: () => true,
    log: () => {},
  });
  closing.unshift(() => sup.close(2000));
  const ctx = {
    workspaceReal: agentHome,
    exec: true,
    token: "agm_machine",
    systemMode: () => true,
    workers: sup,
    accounts: { list: async () => [] } as unknown as AccountManager,
  } as unknown as HandlerContext;
  sup.boot();
  sup.attach();
  return { sup, ctx, log, ownHome, state };
}

test.if(posix)(
  "a worker: opened at the join, seen from root as open, cut and answered on one process, gone with its account",
  async () => {
    const t = workerMode();
    expect(await t.sup.warmBrain(KEY)).toBe(false);
    expect(await handleRequest(t.ctx, warm(), scope().scope)).toEqual({ open: true, started: true });
    expect(await t.sup.warmBrain(KEY)).toBe(true);
    const a = scope();
    const first = (await handleRequest(t.ctx, answer(), a.scope)) as Reply;
    expect(first.final).toMatchObject({ type: "done", text: "answer 1" });
    expect(a.emitted.at(-1)?.type).toBe("brain.done");
    const b = scope();
    const cut = handleRequest(t.ctx, answer("SLOW"), b.scope);
    cut.catch(() => {});
    await waitFor(() => b.events().some((e) => e.type === "text_delta"));
    b.stop.abort();
    const next = (await handleRequest(t.ctx, answer(), scope().scope)) as Reply;
    expect(next.final).toMatchObject({ type: "done", text: "answer 3" });
    // The one who stopped it still hears what it used, and nothing after.
    await waitFor(() => b.events().at(-1)?.type === "usage");
    const [start, ...more] = startsIn(t.log);
    expect(more).toEqual([]);
    expect(start?.configDir).toBe(path.join(t.ownHome, "accounts", "claude_code", ACCOUNT));
    expect(start?.oauthToken).toStartWith("sk-ant-oat01-");
    t.state.thinksWith = null;
    t.sup.stateChanged();
    await waitFor(() => !alive(start?.pid), 8000);
  },
);

test.if(posix)("a worker: one of our own tools kills it", async () => {
  process.env.FAKE_CLAUDE_EXTRA_TOOL = "mcp__agentes__search";
  const t = workerMode();
  const out = (await handleRequest(t.ctx, answer(), scope().scope)) as Reply;
  expect(out.final).toMatchObject({ type: "error", code: "tools_not_locked" });
});

test.if(posix)("a worker's session ends mid-answer: the answer ends too, never taken up again later", async () => {
  const t = workerMode();
  const s = scope();
  const run = handleRequest(t.ctx, answer("SLOW"), s.scope).then(
    () => "ok",
    (err: unknown) => (err instanceof RunnerError ? err.code : String(err)),
  );
  await waitFor(() => s.events().some((e) => e.type === "text_delta"));
  t.sup.detach();
  expect(await run).toBe("dropped");
});

// ── A sign-in several agents share: root runs the CLI ────────────────────────

test.if(posix)("a shared sign-in: root's process speaks, and the agent's worker opens no bridge for it", async () => {
  const stores = tempDir("voice-stores-");
  dirs.push(stores);
  const log = path.join(stores, "spawns.log");
  const asked: string[] = [];
  const workers: AgentWorkers = {
    agentReady: async () => ANA_USER,
    turnContext: async (_agent, ask) => {
      asked.push(ask.text ? "text" : "where");
      return { folder: stores, cwd: stores };
    },
    bridge: async () => void asked.push("bridge"),
    tell: () => {},
    hold: () => () => {},
    reclaimBrains: async () => false,
  };
  const hosted = new AccountBrains({
    root: path.join(stores, "account-brains"),
    stores,
    accounts: {
      isCliShared: () => true,
      cliSharedState: () => "ready",
      sharedCommand: (prefix) => [...prefix, process.execPath, FAKE],
      noteRateLimit: () => {},
    },
    users: {
      ensure: (id) => ({ id, user: "agc-0193ffff", uid: 30000, gid: 998 }),
      room: () => {},
      bridge: () => "/run/agentes-bridge/21000/mcp.sock",
      carry: () => {},
      setAside: () => {},
    },
    workers,
    grants: async () => [],
    relay: ["agentes-runner"],
    shared: () => undefined,
    recheck: async () => {},
    launcher: (() => ({
      prefix: [],
      env: { PATH: process.env.PATH ?? "", HOME: stores, FAKE_CLAUDE_LOG: log },
      home: stores,
    })) as never,
  });
  closing.push(() => hosted.close());
  const ctx = {
    workspaceReal: stores,
    exec: true,
    token: "agm_machine",
    systemMode: () => true,
    workers: { run: () => Promise.reject(new Error("the worker got a call's request")) },
    accountBrains: hosted,
    accounts: {
      list: async () => [],
      refused: async () => {},
      invalidate: () => {},
      refresh: async () => [],
    } as unknown as AccountManager,
  } as unknown as HandlerContext;
  expect(await handleRequest(ctx, warm(), scope().scope)).toEqual({ open: true, started: true });
  expect(hosted.warm(KEY)).toBe(true);
  const out = (await handleRequest(ctx, answer(), scope().scope)) as Reply;
  expect(out.final).toMatchObject({ type: "done", text: "answer 1" });
  const cut = scope();
  const run = handleRequest(ctx, answer("SLOW"), cut.scope);
  await waitFor(() => cut.events().some((e) => e.type === "text_delta"));
  cut.stop.abort();
  await run;
  expect(cut.events().at(-1)?.type).toBe("usage");
  expect(((await handleRequest(ctx, answer(), scope().scope)) as Reply).final).toMatchObject({ text: "answer 3" });
  expect(startsIn(log)).toHaveLength(1);
  expect(asked).toEqual(["where"]);
  // A route on that sign-in waits for the call.
  const route = { op: "brain.route", kind: "claude_code", account: ACCOUNT, agent: ANA, yieldIdle: true };
  const asks = { ...route, system: "Pick.", prompt: "Who?", schema: { type: "object" } } as unknown as MachineRequest;
  expect(await handleRequest(ctx, asks, scope().scope)).toEqual({ busy: true });
  hosted.keepAccount(null, [], ANA.id);
  await waitFor(() => !alive(startsIn(log)[0]?.pid));
});

// ── Room ─────────────────────────────────────────────────────────────────────

function admission(free: { now: number }, open: { now: boolean }) {
  const ran: string[] = [];
  const release: (() => void)[] = [];
  const closed: number[] = [];
  const logs: string[] = [];
  const seen: string[] = [];
  const sent: { id: string; ok: boolean; data?: unknown; error?: { code: string } }[] = [];
  const runner = new RequestRunner(
    {
      workspaceReal: "/tmp",
      exec: true,
      token: "agm_x",
      warmBrain: async (key: string) => key === KEY && open.now,
      reclaimBrains: async (_spare: string, count: number) => {
        closed.push(count);
        return false;
      },
    } as unknown as HandlerContext,
    (f) => void (f.type === "result" && sent.push(f as never)),
    (l) => logs.push(l),
    (_ctx, req, s) => {
      ran.push(req.op === "brain.turn" && req.voice ? "voice" : req.op);
      return new Promise((resolve) => {
        release.push(() => resolve({ runId: "x", final: { type: "done", text: "" } }));
        s.signal.addEventListener("abort", () => resolve({}));
      });
    },
    { memAvailable: () => free.now, now: () => 1_000_000 },
    { started: (_id, req) => seen.push(req.op), finished: () => {} },
    new HeldTurns(),
  );
  closing.push(() => runner.close());
  return { runner, ran, release, closed, logs, seen, sent };
}

test("five quick answers on an open process leave the agent's own admission as it was, and no line of theirs", async () => {
  const t = admission({ now: MIN_FREE_BYTES }, { now: true });
  for (let i = 0; i < 5; i++) {
    const done = t.runner.start(`v${i}`, answer());
    await waitFor(() => t.release.length === i + 1);
    t.release[i]?.();
    await done;
  }
  expect(t.ran).toEqual(["voice", "voice", "voice", "voice", "voice"]);
  expect(t.logs).toEqual([]);
  expect(t.seen).toEqual([]);
  void t.runner.start("work", { op: "brain.turn", runId: "run-work", agent: ANA } as unknown as MachineRequest);
  await waitFor(() => t.ran.length === 6);
  expect(t.sent.every((f) => f.ok)).toBe(true);
});

test("starting a process needs its own small room; short of it idle CLIs close first, then the answer is refused", async () => {
  const free = { now: VOICE_MIN_FREE_BYTES };
  const t = admission(free, { now: false });
  void t.runner.start("a", answer());
  await waitFor(() => t.ran.length === 1);
  // What the first one still takes counts.
  await t.runner.start("b", answer());
  expect(t.closed).toEqual([1]);
  expect(t.sent.at(-1)).toMatchObject({ id: "b", ok: false, error: { code: "no_slot" } });
  await t.runner.start("w", warm());
  expect(t.sent.at(-1)).toMatchObject({ id: "w", ok: true, data: { open: false, started: false } });
  expect(t.closed).toEqual([1]);
  // Leaving needs no room, nor does a CLI that opens nothing early.
  void t.runner.start("e", warm(true));
  void t.runner.start("c", warm(undefined, "codex"));
  await waitFor(() => t.ran.length === 3);
});

test("an answer by a CLI that starts for each takes a coding CLI's room, and only while it runs", async () => {
  const free = { now: PERSON_TURN_MIN_FREE_BYTES };
  const t = admission(free, { now: false });
  for (let i = 0; i < 3; i++) {
    const done = t.runner.start(`c${i}`, answer("Answer.", { kind: "codex" }));
    await waitFor(() => t.release.length === i + 1);
    t.release[i]?.();
    await done;
  }
  free.now = VOICE_MIN_FREE_BYTES;
  await t.runner.start("c3", answer("Answer.", { kind: "codex" }));
  expect(t.sent.at(-1)).toMatchObject({ id: "c3", ok: false, error: { code: "no_slot" } });
  expect(t.sent.filter((f) => f.ok)).toHaveLength(3);
});

test("a dropped link stops an answer at once, while the agent's own turn runs on", async () => {
  const t = admission({ now: 64e9 }, { now: true });
  void t.runner.start("work", { op: "brain.turn", runId: "run-work", agent: ANA } as unknown as MachineRequest);
  const stopped: string[] = [];
  const runner = new RequestRunner(
    { workspaceReal: "/tmp", exec: true, token: "agm_x", warmBrain: async () => true } as unknown as HandlerContext,
    () => {},
    () => {},
    (_ctx, req, s) =>
      new Promise(() => {
        s.signal.addEventListener("abort", () => stopped.push(String((req as { runId?: string }).runId)));
      }),
    { memAvailable: () => 64e9 },
    undefined,
    new HeldTurns(),
  );
  void runner.start("work", { op: "brain.turn", runId: "run-work", agent: ANA } as unknown as MachineRequest);
  const spoken = answer();
  void runner.start("v", spoken);
  await waitFor(() => runner.size === 2);
  await new Promise((r) => setTimeout(r, 5));
  runner.close();
  expect(stopped).toEqual([spoken.runId]);
});

test.if(posix)("a computer with one user: the same, on its own sign-in", async () => {
  const home = tempDir("voice-solo-");
  dirs.push(home);
  process.env.FAKE_CLAUDE_LOG = path.join(home, "spawns.log");
  const voice = new VoiceBrains({ root: path.join(home, "voice"), claudeCommand: [process.execPath, FAKE] });
  closing.push(() => voice.close());
  const ctx = { workspaceReal: home, exec: true, token: "agm_x", voice } as unknown as HandlerContext;
  expect(await handleRequest(ctx, { ...warm(), account: undefined } as MachineRequest, scope().scope)).toEqual({
    open: true,
    started: true,
  });
  const out = (await handleRequest(ctx, answer("Answer.", { account: undefined }), scope().scope)) as Reply;
  expect(out.final).toMatchObject({ type: "done", text: "answer 1" });
});

test.if(posix)("an agent that never speaks in a call never starts a process for one, nor keeps a file", async () => {
  const home = tempDir("voice-none-");
  dirs.push(home);
  const log = path.join(home, "spawns.log");
  process.env.FAKE_CLAUDE_LOG = log;
  const claudeCommand = [process.execPath, FAKE];
  const brains = new BrainManager({
    root: path.join(home, "brains"),
    claudeCommand,
    claudeHome: path.join(home, "no-claude-home"),
    mcp: { socketPath: path.join(home, "mcp.sock"), command: ["node", "runner.mjs"] },
    deltaMs: 5,
  });
  const root = path.join(home, "voice");
  const voice = new VoiceBrains({ root, claudeCommand });
  closing.push(
    () => voice.close(),
    () => brains.close(),
  );
  const ctx = { workspaceReal: home, exec: true, token: "agm_x", brains, voice } as unknown as HandlerContext;
  const ordinary = { voice: undefined, account: undefined, inCall: undefined, prompt: "hi" };
  await handleRequest(ctx, { ...warm(), voice: undefined, account: undefined } as MachineRequest, scope().scope);
  const out = (await handleRequest(ctx, answer("", ordinary), scope().scope)) as Reply;
  expect(out.final.type).toBe("done");
  expect(startsIn(log).length).toBeGreaterThan(0);
  expect(startsIn(log).filter((s) => s.args.includes("--no-session-persistence"))).toEqual([]);
  expect(voice.holds(null)).toBe(false);
  expect(existsSync(root)).toBe(false);
});
