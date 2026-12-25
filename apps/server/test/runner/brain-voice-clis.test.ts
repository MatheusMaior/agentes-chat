import { afterEach, expect, test } from "bun:test";
import { type SpawnOptions, spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { MachineRequest, RunnerFrame, WireBrainEvent } from "@agenteschat/adapters/machine-protocol";
import { VoiceBrains } from "../../runner/brain-voice";
import { agentsGoLast } from "../../runner/exec";
import { type HandlerContext, handleRequest } from "../../runner/handlers";
import type { Spawn } from "../../runner/scope-gate";
import { removeDirs, tempDir, waitFor } from "./helpers";

const posix = process.platform !== "win32";
const AGENT = { id: "0193aaaa-bbbb-7ccc-8ddd-eeeeffff0000", handle: "dev" };
const ACCOUNT = "0193ffff-0000-7000-8000-000000000001";
const LOGS = {
  codex: "CODEX",
  grok: "GROK",
  cursor: "CURSOR",
  antigravity: "AGY",
  opencode: "OPENCODE",
  devin: "DEVIN",
};
type Kind = keyof typeof LOGS;
const KINDS = Object.keys(LOGS) as Kind[];
const FAKES = { ...Object.fromEntries(KINDS.map((k) => [k, k])), antigravity: "agy" } as Record<Kind, string>;

const dirs: string[] = [];
const HOME = process.env.HOME;
afterEach(() => {
  removeDirs(dirs);
  process.env.HOME = HOME;
  for (const name of Object.values(LOGS)) delete process.env[`FAKE_${name}_LOG`];
});

/** Where each CLI looks for its sign-in in the account's folder. */
const SIGN_IN: Record<Kind, [string, string] | null> = {
  codex: ["auth.json", "{}"],
  grok: ["auth.json", "{}"],
  cursor: ["auth.json", "{}"],
  antigravity: [".gemini/antigravity-cli/antigravity-oauth-token", '{"access_token":"fake"}'],
  opencode: null,
  devin: [".local/share/devin/credentials.toml", "fake"],
};

function setup(kind: Kind) {
  const root = tempDir("voice-cli-");
  dirs.push(root);
  const account = path.join(root, "account");
  const ws = path.join(root, "ws");
  const runnerHome = path.join(root, "runner");
  process.env.HOME = path.join(root, "agent-home");
  for (const d of [account, ws, runnerHome, process.env.HOME]) mkdirSync(d);
  const signIn = SIGN_IN[kind];
  if (signIn) {
    mkdirSync(path.dirname(path.join(account, signIn[0])), { recursive: true });
    writeFileSync(path.join(account, signIn[0]), signIn[1]);
  }
  const log = path.join(root, "cli.log");
  process.env[`FAKE_${LOGS[kind]}_LOG`] = log;
  const fake = path.join(import.meta.dir, `fake-${FAKES[kind]}.mjs`);
  const pids: number[] = [];
  const fakeSpawn = ((_file: string, args: string[], options: SpawnOptions) => {
    // Bun would keep the fake's own source in the folders searched below.
    const env = { ...options.env, BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0" };
    const child = spawn(process.execPath, [fake, ...args], { ...options, env });
    if (child.pid) pids.push(child.pid);
    return child;
  }) as unknown as Spawn;
  const voiceRoot = path.join(root, "voice");
  const ctx = {
    workspaceReal: ws,
    exec: true,
    token: "agm_x",
    voice: new VoiceBrains({ root: voiceRoot }),
    accounts: { accountDir: () => account, listedModels: () => undefined },
    codex: {
      codexVersion: () => "codex-cli 0.163.0",
      runnerHome,
      runs: new Map(),
      spawn: fakeSpawn,
      mcp: { socketPath: path.join(root, "mcp.sock"), command: ["agentes-runner"] },
    },
  } as unknown as HandlerContext;
  const stop = new AbortController();
  const frames: RunnerFrame[] = [];
  const say = async (notes: string, over: Record<string, unknown> = {}) => {
    const req = {
      op: "brain.turn",
      kind,
      runId: crypto.randomUUID(),
      session: { id: crypto.randomUUID(), resume: false },
      cwd: "",
      system: "",
      prompt: ".",
      mcp: { token: "" },
      permissions: { mode: "chat" },
      effort: "low",
      inCall: true,
      account: ACCOUNT,
      agent: AGENT,
      voice: { callId: "c", system: "You are Pico.", messages: [{ role: "user", content: "Ana: hi" }], notes, ...over },
    } as unknown as MachineRequest;
    const scope = { signal: stop.signal, output: () => {}, emit: (f: RunnerFrame) => void frames.push(f) };
    return ((await handleRequest(ctx, req, scope)) as { final: WireBrainEvent }).final;
  };
  const events = () => frames.flatMap((f) => (f.type === "brain.event" ? [f.event] : []));
  const words = () => events().flatMap((e) => (e.type === "text_delta" ? [e.text] : []));
  const logged = () => (existsSync(log) ? readFileSync(log, "utf8") : "");
  return { ctx, account, voiceRoot, runnerHome, say, stop, events, words, logged, pids, frames };
}

/** Every file under `dir`, by its path and its text. */
const filesIn = (dir: string): string =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .map(
      (e) => path.join(e.parentPath, e.name) + (e.isFile() ? `\n${readFileSync(path.join(e.parentPath, e.name))}` : ""),
    )
    .join("\n");

/** The conversations the fakes keep, by the ids they give. */
const SESSION_FILES = /c0ffee00-|sessions\/.*9a0c0000-|c3b60000-.*\.db|opencode-sessions/;

for (const kind of KINDS) {
  test.if(posix)(
    `${kind}: speaks with the whole call, no bridge, and nothing of the call left on the disk`,
    async () => {
      const t = setup(kind);
      expect((await t.say("WORDS about the zebra.")).type).toBe("done");
      expect(t.words().join("").length).toBeGreaterThan(3);
      expect(t.frames.at(-1)?.type).toBe("brain.done");
      const log = t.logged();
      if (kind !== "codex") expect(log).toContain("zebra");
      expect(log).toContain("You are Pico.");
      expect(log).not.toContain("mcp --run");
      expect(log).not.toContain('"token":"');
      expect(log).not.toContain('"mcpServers":[{');
      expect(readdirSync(t.voiceRoot)).toEqual([]);
      // Nor a file of the CLI's own named after it, but for a list the fakes keep of the ids they gave.
      const left = filesIn(t.account) + filesIn(t.runnerHome);
      expect(left).not.toContain("zebra");
      expect(left).not.toMatch(SESSION_FILES);
      if (kind === "codex") expect(log).toContain("--ephemeral");
      if (kind === "devin") expect(log).toContain('"signedIn":true');
    },
  );

  test.if(posix)(`${kind}: a call to our own bridge stops it, and what comes after is never said`, async () => {
    const t = setup(kind);
    const final = await t.say("BRIDGE_ONLY");
    expect(final).toMatchObject({ type: "error", code: "tools_not_locked" });
    expect(t.words().join("")).not.toMatch(/good|done/i);
  });

  test.if(posix)(`${kind}: canceled, its process dies and nothing more goes out`, async () => {
    const t = setup(kind);
    const run = t.say("SLOW zebra");
    await waitFor(() => (kind === "codex" ? t.logged() !== "" : t.words().length > 0));
    const sent = t.frames.length;
    t.stop.abort();
    expect(await run).toMatchObject({ type: "error", code: "canceled" });
    expect(t.frames.length).toBe(sent);
    await waitFor(() => t.pids.every((pid) => !alive(pid)));
    expect(existsSync(t.voiceRoot) ? readdirSync(t.voiceRoot) : []).toEqual([]);
    const left = filesIn(t.account) + filesIn(t.runnerHome);
    expect(left).not.toContain("zebra");
    expect(left).not.toMatch(SESSION_FILES);
  });
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const shown = { pictures: [{ name: "Ana's screen now", mediaType: "image/png", data: btoa("pixels") }] };

test.if(posix)("Codex sees what people show; another CLI is told it can't", async () => {
  const codex = setup("codex");
  expect(await codex.say("Look.", shown)).toMatchObject({ type: "done" });
  expect(JSON.parse(codex.logged().split("\n")[0] ?? "").pictures).toEqual(["pixels"]);
  expect(codex.words().join("")).toContain("Picture 1: Ana's screen now.");
  const grok = setup("grok");
  await grok.say("WORDS", shown);
  expect(grok.logged()).toContain("You can't see pictures here: Ana's screen now.");
});

test("a CLI that starts for each answer has nothing to open at the join", async () => {
  const t = setup("codex");
  const warm = { op: "brain.warm", kind: "codex", agent: AGENT, voice: { callId: "c", system: "" } };
  const scope = { signal: t.stop.signal, output: () => {} };
  expect(await handleRequest(t.ctx, warm as unknown as MachineRequest, scope)).toEqual({ open: false, started: false });
});

test.if(posix)("on a person's own computer, an answer spoken in a call isn't put behind their programs", async () => {
  const t = setup("codex");
  const bin = path.join(t.runnerHome, "bin");
  const said = path.join(t.runnerHome, "nice");
  mkdirSync(bin);
  writeFileSync(path.join(bin, "codex"), `#!/bin/sh\nsleep 0.2\nps -o nice= -p $$ > '${said}'\n`, { mode: 0o755 });
  delete t.ctx.codex?.spawn;
  const PATH = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${PATH}`;
  agentsGoLast(true);
  try {
    await t.say("WORDS");
  } finally {
    agentsGoLast(false);
    process.env.PATH = PATH;
  }
  expect(Number(readFileSync(said, "utf8"))).toBe(os.getPriority());
});
