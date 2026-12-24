import { afterEach, describe, expect, test } from "bun:test";
import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { PassThrough } from "node:stream";
import type { MachineRequest, RunnerFrame } from "@agenteschat/adapters/machine-protocol";
import { runAntigravityTurn } from "../../runner/brain-antigravity";
import {
  CODEX_INLINE_INSTRUCTIONS_MAX_BYTES,
  type CodexBrainEvent,
  CodexThreads,
  codexNeedsStdinInstructions,
  codexTurnArgs,
  runCodexTurn,
} from "../../runner/brain-codex";
import { MIN_FREE_BYTES } from "../../runner/desktop-session";
import { RequestRunner } from "../../runner/handlers";
import type { Spawn } from "../../runner/scope-gate";
import { removeDirs, tempDir } from "./helpers";

const dirs: string[] = [];
const savedEnv = new Map<string, string | undefined>();

function setEnv(key: string, value: string | undefined) {
  if (!savedEnv.has(key)) savedEnv.set(key, process.env[key]);
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

afterEach(() => {
  for (const [k, v] of savedEnv) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  savedEnv.clear();
  removeDirs(dirs);
});

function fakeSpawn(onSpawn: (args: readonly string[], stdinChunks: Buffer[], stdout: PassThrough) => void): Spawn {
  return ((_file, args) => {
    const emitter = new EventEmitter();
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const chunks: Buffer[] = [];
    stdin.on("data", (c: Buffer) => chunks.push(Buffer.from(c)));
    Object.assign(emitter, { stdin, stdout, stderr, pid: 4242, kill: () => true });
    stdin.on("finish", () => {
      queueMicrotask(() => {
        onSpawn(args, chunks, stdout);
        stdout.end();
        stderr.end();
        emitter.emit("close", 0);
      });
    });
    return emitter as unknown as ChildProcess;
  }) as Spawn;
}

describe("Codex Linux E2BIG stdin guard (>48 KB instructions)", () => {
  test("keeps <=48 KB instructions inline on Linux argv and moves >48 KB instructions to stdin on first turn only", async () => {
    const shortInstructions = "You are a helpful coding assistant.";
    const hugeInstructions = `Rules:\n${"A".repeat(CODEX_INLINE_INSTRUCTIONS_MAX_BYTES + 4096)}`;

    expect(codexNeedsStdinInstructions(shortInstructions, false)).toBe(false);
    expect(codexNeedsStdinInstructions(hugeInstructions, false)).toBe(true);

    const shortArgs = codexTurnArgs({
      cwd: "/workspace",
      lastFile: "/tmp/last.txt",
      runId: "run-12345678",
      instructions: shortInstructions,
      windows: false,
    });
    expect(shortArgs.some((a) => a.startsWith("developer_instructions="))).toBe(true);

    const hugeArgs = codexTurnArgs({
      cwd: "/workspace",
      lastFile: "/tmp/last.txt",
      runId: "run-12345678",
      instructions: hugeInstructions,
      windows: false,
    });
    expect(hugeArgs.some((a) => a.startsWith("developer_instructions="))).toBe(false);

    const root = tempDir("corvus-codex-stdin-");
    dirs.push(root);
    const threads = new CodexThreads(path.join(root, "threads.json"));
    const captured: { args: readonly string[]; stdin: string }[] = [];

    const spawnMock = fakeSpawn((args, chunks, stdout) => {
      captured.push({ args, stdin: Buffer.concat(chunks).toString("utf8") });
      stdout.write(`${JSON.stringify({ type: "thread.started", thread_id: "thr_huge_1" })}\n`);
      stdout.write(
        `${JSON.stringify({ type: "item.completed", item: { id: "msg1", type: "agent_message", text: "Pronto" } })}\n`,
      );
      stdout.write(`${JSON.stringify({ type: "turn.completed", usage: { input_tokens: 100, output_tokens: 10 } })}\n`);
    });

    const usage = new CodexThreads(path.join(root, "usage.json"));
    const events1: CodexBrainEvent[] = [];
    await runCodexTurn(
      {
        runId: "run-12345678",
        sessionId: "sess-12345678",
        cwd: root,
        system: hugeInstructions,
        prompt: "Verifique o saldo.",
        mcp: { token: "tok_test" },
      },
      {
        threads,
        usage,
        workDir: path.join(root, "work1"),
        emit: (e) => events1.push(e),
        signal: new AbortController().signal,
        platform: "linux",
        bin: "/bin/sh",
        codexVersion: () => "codex-cli 0.166.0",
        spawn: spawnMock,
      },
    );

    expect(events1.at(-1)).toMatchObject({ type: "done", text: "Pronto" });
    expect(captured[0]?.args.some((a) => a.startsWith("developer_instructions="))).toBe(false);
    expect(captured[0]?.stdin).toContain(hugeInstructions.slice(0, 128));
    expect(captured[0]?.stdin).toContain("Verifique o saldo.");

    // Second turn on the resumed thread sends only the new prompt on stdin.
    const events2: CodexBrainEvent[] = [];
    await runCodexTurn(
      {
        runId: "run-87654321",
        sessionId: "sess-12345678",
        cwd: root,
        system: hugeInstructions,
        prompt: "Agora gere o PDF.",
        mcp: { token: "tok_test" },
      },
      {
        threads,
        usage,
        workDir: path.join(root, "work2"),
        emit: (e) => events2.push(e),
        signal: new AbortController().signal,
        platform: "linux",
        bin: "/bin/sh",
        codexVersion: () => "codex-cli 0.166.0",
        spawn: spawnMock,
      },
    );
    expect(captured[1]?.args).toContain("resume");
    expect(captured[1]?.stdin).toBe("Agora gere o PDF.");
  });
});

describe("Antigravity silent empty-turn after tool error guard", () => {
  function agySpawn(lines: Record<string, unknown>[]): Spawn {
    return (() => {
      const emitter = new EventEmitter();
      const stdout = new PassThrough();
      const stderr = new PassThrough();
      Object.assign(emitter, { stdin: null, stdout, stderr, pid: 5151, kill: () => true });
      queueMicrotask(() => {
        for (const l of lines) stdout.write(`${JSON.stringify(l)}\n`);
        stdout.end();
        stderr.end();
        emitter.emit("close", 0);
      });
      return emitter as unknown as ChildProcess;
    }) as Spawn;
  }

  test("converts empty SUCCESS exit after tool ERROR into retryable antigravity_failed, but succeeds if agent recovers with text", async () => {
    const root = tempDir("corvus-agy-err-");
    dirs.push(root);
    const accountHome = path.join(root, "agy-home");
    const cwd = path.join(root, "cwd");
    mkdirSync(accountHome, { recursive: true });
    mkdirSync(cwd, { recursive: true });

    const failEvents: CodexBrainEvent[] = [];
    await runAntigravityTurn(
      {
        runId: "run-agy-err-1",
        sessionId: "sess-agy-1",
        cwd,
        system: "System",
        prompt: "Run query",
        mcp: { token: "tok" },
        account: { id: "acc1", home: accountHome },
      },
      {
        chats: new CodexThreads(path.join(root, "chats.json")),
        emit: (e) => failEvents.push(e),
        signal: new AbortController().signal,
        platform: "linux",
        bin: "/bin/sh",
        spawn: agySpawn([
          { event: "init", conversation_id: "conv_1", init: { tools: [] } },
          {
            event: "step_update",
            step_update: {
              step_type: "tool",
              state: "ERROR",
              tool_name: "run_command",
              tool_info: { name: "run_command", error: { message: "MCP socket timeout" } },
            },
          },
          { event: "result", result: { status: "SUCCESS", response: "" } },
        ]),
      },
    );

    expect(failEvents.at(-1)).toMatchObject({
      type: "error",
      code: "antigravity_failed",
      retryable: true,
      message: expect.stringContaining("MCP socket timeout"),
    });

    // When the model recovers after the tool error and produces an answer, the turn completes as `done`.
    const recoveredEvents: CodexBrainEvent[] = [];
    await runAntigravityTurn(
      {
        runId: "run-agy-ok-2",
        sessionId: "sess-agy-2",
        cwd,
        system: "System",
        prompt: "Run query",
        mcp: { token: "tok" },
        account: { id: "acc1", home: accountHome },
      },
      {
        chats: new CodexThreads(path.join(root, "chats2.json")),
        emit: (e) => recoveredEvents.push(e),
        signal: new AbortController().signal,
        platform: "linux",
        bin: "/bin/sh",
        spawn: agySpawn([
          { event: "init", conversation_id: "conv_2", init: { tools: [] } },
          {
            event: "step_update",
            step_update: {
              step_type: "tool",
              state: "ERROR",
              tool_name: "run_command",
              tool_info: { name: "run_command", error: { message: "transient failure" } },
            },
          },
          {
            event: "step_update",
            step_update: {
              step_type: "agent_response",
              state: "DONE",
              text_delta: "Recuperei pela rota alternativa.",
              usage: { input_tokens: 50, output_tokens: 10 },
            },
          },
          { event: "result", result: { status: "SUCCESS", response: "Recuperei pela rota alternativa." } },
        ]),
      },
    );

    expect(recoveredEvents.at(-1)).toMatchObject({
      type: "done",
      text: "Recuperei pela rota alternativa.",
    });
  });
});

describe("CORVUS_RUNNER_DISABLE_MEMORY_FLOOR admission override", () => {
  test("refuses brain.turn below MIN_FREE_BYTES when unset and admits when CORVUS_RUNNER_DISABLE_MEMORY_FLOOR=1", async () => {
    const frames: RunnerFrame[] = [];
    let ranTurns = 0;
    const makeTurnReq = (runId: string): MachineRequest => ({
      op: "brain.turn",
      runId,
      kind: "codex",
      cwd: "/tmp",
      session: { id: "sess-1", resume: false },
      system: "",
      prompt: "hi",
      mcp: { token: "tok" },
      agent: { id: "ag-1", handle: "dev" },
    });
    const req = makeTurnReq("run-mem-1");

    const makeRunner = () =>
      new RequestRunner(
        { workspaceReal: "/tmp", exec: true, token: "tok" },
        (frame) => frames.push(frame),
        () => {},
        async () => {
          ranTurns++;
          return { ok: true };
        },
        // Non-empty waiting turn already running so pastFloor doesn't bypass the first turn check
        { memAvailable: () => Math.floor(MIN_FREE_BYTES / 4), reclaimMs: 1 },
      );

    // Put 1 active turn in flight first when testing default floor refusal
    setEnv("CORVUS_RUNNER_DISABLE_MEMORY_FLOOR", undefined);
    let releaseFirst: (() => void) | undefined;
    const holdFrames: RunnerFrame[] = [];
    const runnerDefault = new RequestRunner(
      { workspaceReal: "/tmp", exec: true, token: "tok" },
      (frame) => holdFrames.push(frame),
      () => {},
      async () => {
        if (!releaseFirst) {
          await new Promise<void>((r) => {
            releaseFirst = r;
          });
        }
        return { done: true };
      },
      { memAvailable: () => Math.floor(MIN_FREE_BYTES / 4), reclaimMs: 1 },
    );

    const p1 = runnerDefault.start("req-1", req);
    await runnerDefault.start("req-2", makeTurnReq("run-mem-2"));
    expect(holdFrames).toContainEqual({
      type: "result",
      id: "req-2",
      ok: false,
      error: { code: "no_slot", message: expect.stringContaining("short of memory") },
    });
    releaseFirst?.();
    await p1;

    // With CORVUS_RUNNER_DISABLE_MEMORY_FLOOR=1, turns below MIN_FREE_BYTES are admitted immediately.
    setEnv("CORVUS_RUNNER_DISABLE_MEMORY_FLOOR", "1");
    const runnerNoFloor = makeRunner();
    await Promise.all([runnerNoFloor.start("req-a", req), runnerNoFloor.start("req-b", makeTurnReq("run-mem-b"))]);
    expect(ranTurns).toBe(2);
  });
});
