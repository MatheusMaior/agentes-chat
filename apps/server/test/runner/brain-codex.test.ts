import { afterEach, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { type CodexSandbox, type MachineRequest, parseBrainEvent } from "@agenteschat/adapters";
import {
  CODEX_CHAT_CONFIG,
  CODEX_CHAT_NOTE,
  CODEX_CHAT_OFF,
  CODEX_LIVE_SEARCH,
  type CodexBrainEvent,
  CodexEventMapper,
  CodexThreads,
  chatFolder,
  codexAttempt,
  codexBridgeOverrides,
  codexChatBreach,
  codexContextOverride,
  codexInstructions,
  codexProfileOf,
  codexRulesNear,
  codexThreadKey,
  codexThreadsFile,
  codexTurnArgs,
  handleCodexBrainTurn,
  runCodexTurn,
  shellScript,
  unwrapShell,
} from "../../runner/brain-codex";
import { WINDOWS_SANDBOX_MESSAGE } from "../../runner/codex-windows";
import { codexRefusal } from "../../runner/executors";
import { handleRequest } from "../../runner/handlers";
import { CODEX_MCP_SERVER } from "../../runner/mcp";
import { agentWorkspace } from "../../runner/paths";
import type { Spawn } from "../../runner/scope-gate";
import {
  errorCode,
  LINUX_ARGUMENT_BYTES,
  LONG_INSTRUCTIONS,
  longestArgument,
  removeDirs,
  tempDir,
  withContainersClient,
} from "./helpers";

const dirs: string[] = [];
afterEach(() => removeDirs(dirs));

const posix = process.platform !== "win32";
const RUN = "0193aaaa-0000-7000-8000-0000000000a1";
const SESSION = "0193cccc-0000-7000-8000-000000000001";
const THREAD = "01a1463b-6712-7b53-9f12-2499fb614d2d";
const AGENT = { id: "0193aaaa-bbbb-7ccc-8ddd-eeeeffff0000", handle: "dev" };

/** A real codex-cli 0.163.0 first turn, then a resumed one with a command and an edit. */
const TURN1 = [
  `{"type":"thread.started","thread_id":"${THREAD}"}`,
  '{"type":"turn.started"}',
  '{"type":"item.completed","item":{"id":"item_0","type":"agent_message","text":"pong"}}',
  '{"type":"turn.completed","usage":{"input_tokens":17806,"cached_input_tokens":6912,"cache_write_input_tokens":0,"output_tokens":5,"reasoning_output_tokens":0}}',
];
const TURN2 = [
  `{"type":"thread.started","thread_id":"${THREAD}"}`,
  '{"type":"item.completed","item":{"id":"item_0","type":"agent_message","text":"I’ll check the folder now."}}',
  `{"type":"item.started","item":{"id":"item_1","type":"command_execution","command":"/bin/zsh -lc \\"npm test\\"","aggregated_output":"","exit_code":null,"status":"in_progress"}}`,
  `{"type":"item.completed","item":{"id":"item_1","type":"command_execution","command":"/bin/zsh -lc \\"npm test\\"","aggregated_output":"2 passed\\n","exit_code":0,"status":"completed"}}`,
  '{"type":"item.completed","item":{"id":"item_2","type":"file_change","changes":[{"path":"CWD/src/main.ts","kind":"update"}],"status":"completed"}}',
  '{"type":"item.completed","item":{"id":"item_3","type":"mcp_tool_call","server":"agenteschat_agentes","tool":"search","arguments":{},"status":"completed"}}',
  '{"type":"item.completed","item":{"id":"item_4","type":"agent_message","text":"Done: tests pass."}}',
  '{"type":"turn.completed","usage":{"input_tokens":200,"cached_input_tokens":0,"output_tokens":30,"reasoning_output_tokens":4}}',
];

test("a Codex that refuses its command line: its own line; any other failure isn't one", () => {
  const clap =
    "error: unexpected argument '--ignore-rules' found\n\n  tip: to pass it as a value, use '-- --ignore-rules'\n\nUsage: codex exec [OPTIONS] [PROMPT]\n";
  expect(codexRefusal(clap)).toBe("error: unexpected argument '--ignore-rules' found");
  expect(codexRefusal("warning: x\nerror: unrecognized subcommand 'resume'\n")).toBe(
    "error: unrecognized subcommand 'resume'",
  );
  expect(codexRefusal("stream disconnected before completion")).toBeNull();
  // Codex's own runtime errors (a model it doesn't know, a config value) aren't its command line.
  expect(codexRefusal("Error: unknown model 'gpt-x'\n")).toBeNull();
});

test("command line: first turn with instructions, resume by id without them, options before resume", () => {
  const first = codexTurnArgs({
    cwd: "/w/my app",
    lastFile: "/r/last.txt",
    runId: RUN,
    model: "gpt-5.5",
    instructions: 'Be "brief".\nUse tools.',
    mcp: { command: ["/usr/bin/bun", "/r/runner.js"] },
  });
  expect(first.slice(0, 8)).toEqual([
    "exec",
    "--json",
    "--skip-git-repo-check",
    "--ignore-rules",
    "-C",
    "/w/my app",
    "--sandbox",
    "workspace-write",
  ]);
  // ADR 0053 §3: never the network (exec can't ask, so the sandbox is the limit), nor a folder but the agent's, nor
  // anyone's own rules (an allow there runs a command outside the sandbox), whatever the Codex home's config says.
  expect(first[first.indexOf("sandbox_workspace_write.network_access=false") - 1]).toBe("-c");
  expect(first.join(" ")).not.toContain("network_access=true");
  expect(first[first.indexOf("sandbox_workspace_write.writable_roots=[]") - 1]).toBe("-c");
  expect(first).toContain(`developer_instructions=${JSON.stringify('Be "brief".\nUse tools.')}`);
  expect(first).toContain(`features.code_mode.direct_only_tool_namespaces=["mcp__${CODEX_MCP_SERVER}"]`);
  expect(first.slice(-5)).toEqual(["-m", "gpt-5.5", "-o", "/r/last.txt", "-"]);
  // Else Codex exits, and the answer leaves, only once its analytics requests were answered.
  expect(first[first.indexOf("analytics.enabled=false") - 1]).toBe("-c");
  expect(first).not.toContain("resume");
  expect(first).not.toContain("--full-auto");

  const resumed = codexTurnArgs({ cwd: "/w/app", lastFile: "/l.txt", runId: RUN, instructions: "x", thread: THREAD });
  expect(resumed.slice(-5)).toEqual(["-o", "/l.txt", "resume", THREAD, "-"]);
  expect(resumed.some((a) => a.startsWith("developer_instructions="))).toBe(false);

  // A plan turn: a read-only sandbox (its writable roots don't apply).
  const plan = codexTurnArgs({
    cwd: "/w/app",
    lastFile: "/l.txt",
    runId: RUN,
    profile: "plan",
    writableRoots: ["/w/shared"],
  });
  expect(plan.slice(6, 8)).toEqual(["--sandbox", "read-only"]);
  expect(plan).toContain("--ignore-rules");
  expect(plan.join(" ")).not.toContain("writable_roots");
  expect(plan.join(" ")).not.toContain("network_access");
  expect(codexProfileOf({ permissions: { mode: "plan" } })).toBe("plan");
  expect(codexProfileOf({})).toBe("work");
});

test("a command's script is read the way its shell reads it, newlines kept; a transcript shows it on one line", () => {
  // POSIX: Codex's login shell, quoted as Codex joins its argv (a quote inside a quoted word too).
  expect(shellScript("/bin/zsh -lc 'ls\nrm -rf ~/x'")).toBe("ls\nrm -rf ~/x");
  expect(shellScript("/bin/bash -lc 'echo it'\"'\"'s'")).toBe("echo it's");
  expect(shellScript('/bin/zsh -lc "npm test"')).toBe("npm test");
  // PowerShell and cmd.exe (Codex's Windows shells, or one a model names on a Mac): the policy reads POSIX shells, so
  // their line stays whole; a transcript shows their script (the path quoted, backslashes kept).
  const pwsh = "'C:\\Program Files\\PowerShell\\7\\pwsh.exe' -NoProfile -Command 'npm test'";
  expect(shellScript(pwsh)).toBe(pwsh);
  expect(unwrapShell(pwsh)).toBe("npm test");
  expect(
    unwrapShell(
      "'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe' -Command 'Get-ChildItem\nRemove-Item x'",
    ),
  ).toBe("Get-ChildItem Remove-Item x");
  const cmd = "'C:\\Windows\\system32\\cmd.exe' /d /c 'dir'";
  expect(shellScript(cmd)).toBe(cmd);
  expect(unwrapShell(cmd)).toBe("dir");
  // What it can't read word by word, or more than the shell's script: the line as given.
  expect(shellScript('/bin/zsh -lc "echo $HOME"')).toBe('/bin/zsh -lc "echo $HOME"');
  expect(shellScript("/bin/zsh -lc 'ls' && rm -rf ~/x")).toBe("/bin/zsh -lc 'ls' && rm -rf ~/x");
  expect(shellScript("/bin/zsh -lc 'ls' extra")).toBe("/bin/zsh -lc 'ls' extra");
  expect(shellScript("npm test")).toBe("npm test");
  // The transcript's line.
  expect(unwrapShell("/bin/zsh -lc 'ls\nrm -rf ~/x'")).toBe("ls rm -rf ~/x");
  expect(unwrapShell('/bin/zsh -lc "echo $HOME"')).toBe("echo $HOME");
});

test("Windows: the instructions never go on the command line; a plan or work turn names its sandbox, a chat turn none", () => {
  const base = { cwd: "C:\\w", lastFile: "C:\\t\\last.txt", runId: RUN, instructions: "Be brief. %USERPROFILE%" };
  const work = codexTurnArgs({ ...base, windows: true });
  expect(work.join(" ")).not.toContain("developer_instructions");
  expect(work.join(" ")).not.toContain("Be brief");
  // MXC unless told otherwise: a turn that names none fails closed where MXC is missing.
  expect(work).toContain('windows.sandbox="mxc"');
  // The person's own rules left out (an allow there would run a command outside the sandbox, unasked), as everywhere.
  expect(work).toContain("--ignore-rules");
  expect(work).toContain("sandbox_workspace_write.network_access=false");
  expect(codexTurnArgs({ ...base, windows: true, profile: "plan" })).toContain('windows.sandbox="mxc"');
  // Where MXC is missing, Codex's own sandbox, with every other limit of the turn as it was.
  const unelevated = codexTurnArgs({ ...base, windows: true, windowsSandbox: "unelevated", writableRoots: ["C:\\d"] });
  expect(unelevated).toContain('windows.sandbox="unelevated"');
  expect(unelevated.join(" ")).not.toContain('windows.sandbox="mxc"');
  expect(unelevated).toContain("--ignore-rules");
  expect(unelevated).toContain("sandbox_workspace_write.network_access=false");
  expect(unelevated).toContain('sandbox_workspace_write.writable_roots=["C:\\\\d"]');
  expect(unelevated[unelevated.indexOf("--sandbox") + 1]).toBe("workspace-write");
  const plan = codexTurnArgs({ ...base, windows: true, windowsSandbox: "unelevated", profile: "plan" });
  expect(plan).toContain('windows.sandbox="unelevated"');
  expect(plan[plan.indexOf("--sandbox") + 1]).toBe("read-only");
  const chat = codexTurnArgs({ ...base, windows: true, chat: true }).join(" ");
  expect(chat).not.toContain("windows.sandbox");
  expect(chat).not.toContain("developer_instructions");
  // Elsewhere, as before.
  expect(codexTurnArgs(base).join(" ")).toContain("developer_instructions");
  expect(codexTurnArgs(base).join(" ")).not.toContain("windows.sandbox");
  expect(codexTurnArgs(base)).toContain("--ignore-rules");
});

test("someone's own Codex rules near a turn: its home's, or a trusted project's in its folder or any above it", () => {
  const root = tempDir("codex-rules-");
  dirs.push(root);
  const home = path.join(root, "home");
  const project = path.join(root, "repos", "app");
  const work = path.join(project, "src");
  mkdirSync(path.join(home, "rules"), { recursive: true });
  mkdirSync(path.join(project, ".codex", "rules"), { recursive: true });
  mkdirSync(work, { recursive: true });
  expect(codexRulesNear(home, work)).toBe(false);
  // Only `*.rules` files are rules.
  writeFileSync(path.join(home, "rules", "notes.txt"), "");
  expect(codexRulesNear(home, work)).toBe(false);
  // A project's, above the turn's folder: Codex reads it only where the home trusts a project (an AI account's
  // home, the runner's own, trusts none).
  writeFileSync(path.join(project, ".codex", "rules", "team.rules"), 'prefix_rule(pattern=["npm"])\n');
  expect(codexRulesNear(home, work)).toBe(false);
  writeFileSync(path.join(home, "config.toml"), `[projects."${project}"]\ntrust_level = "trusted"\n`);
  expect(codexRulesNear(home, work)).toBe(true);
  expect(codexRulesNear(home, path.join(root, "elsewhere"))).toBe(false);
  // The home's own (Codex writes one when someone picks "don't ask again").
  writeFileSync(path.join(home, "rules", "default.rules"), 'prefix_rule(pattern=["git", "push"], decision="allow")\n');
  expect(codexRulesNear(home, path.join(root, "elsewhere"))).toBe(true);
});

test("Windows: a plan or work turn runs only inside the sandbox chosen there, by name; a chat turn never asks", async () => {
  const dir = tempDir("codex-win-turn-");
  dirs.push(dir);
  // A file to start: a turn that gets past the sandbox reaches the start, which records its arguments and fails.
  const exe = path.join(dir, "codex.exe");
  writeFileSync(exe, "");
  const turn = async (sandbox: CodexSandbox | null, chat = false) => {
    const events: CodexBrainEvent[] = [];
    const asked: string[] = [];
    const started: string[][] = [];
    await runCodexTurn(
      {
        runId: RUN,
        sessionId: SESSION,
        cwd: dir,
        system: "Be brief.",
        prompt: "Say pong",
        mcp: { token: "t" },
        ...(chat ? { chat: true } : {}),
      },
      {
        threads: new CodexThreads(path.join(dir, "threads.json")),
        usage: new CodexThreads(path.join(dir, "usage.json")),
        workDir: path.join(dir, "turn"),
        emit: (e) => events.push(e),
        signal: new AbortController().signal,
        codexVersion: () => "codex-cli 0.170.0",
        platform: "win32",
        bin: exe,
        spawn: ((_file: string, args: string[]) => {
          started.push(args);
          throw new Error("nothing starts here");
        }) as unknown as Spawn,
        windowsSandbox: async (version) => {
          asked.push(version);
          return sandbox;
        },
      },
    );
    return { events, asked, started };
  };
  const refused = await turn("none");
  expect(refused.events).toEqual([{ type: "error", code: "windows_sandbox", message: WINDOWS_SANDBOX_MESSAGE }]);
  expect(refused.asked).toEqual(["codex-cli 0.170.0"]);
  expect(refused.started).toEqual([]);
  const unknown = await turn(null);
  expect(unknown.events).toMatchObject([{ type: "error", code: "codex_failed", retryable: true }]);
  expect(unknown.started).toEqual([]);
  for (const sandbox of ["mxc", "unelevated"] as const) {
    const held = await turn(sandbox);
    expect(held.events).toEqual([{ type: "error", code: "codex_failed", message: "nothing starts here" }]);
    expect(held.started).toHaveLength(1);
    const args = held.started[0] ?? [];
    expect(args).toContain(`windows.sandbox="${sandbox}"`);
    expect(args.filter((a) => a.startsWith("windows.sandbox="))).toHaveLength(1);
    expect(args).toContain("--ignore-rules");
    expect(args).toContain("sandbox_workspace_write.network_access=false");
  }
  // The right hand: Codex refuses its own commands there with no sandbox, and the turn stops at the first anyway.
  const chat = await turn("none", true);
  expect(chat.asked).toEqual([]);
  expect(chat.started).toHaveLength(1);
  expect((chat.started[0] ?? []).join(" ")).not.toContain("windows.sandbox");
});

test("MCP bridge overrides: stdio by run with the token through env_vars, or HTTP with a bearer from the env", () => {
  const key = `mcp_servers.${CODEX_MCP_SERVER}`;
  expect(codexBridgeOverrides({ runId: RUN, command: ["/usr/bin/bun", "/r/runner.js"] })).toEqual([
    `${key}.command="/usr/bin/bun"`,
    `${key}.args=["/r/runner.js","mcp","--run","${RUN}"]`,
    `${key}.env_vars=["AGENTES_MCP_TOKEN","AGENTES_MCP_SOCKET","AGENTES_RUNNER_HOME"]`,
    `${key}.default_tools_approval_mode="approve"`,
    `${key}.startup_timeout_sec=60`,
    `${key}.tool_timeout_sec=4020`,
    `${key}.required=true`,
  ]);
  const http = codexBridgeOverrides({ runId: RUN, url: "https://agentes.chat/mcp/run" });
  expect(http.slice(0, 2)).toEqual([
    `${key}.url="https://agentes.chat/mcp/run"`,
    `${key}.bearer_token_env_var="AGENTES_MCP_TOKEN"`,
  ]);
  expect(http).toContain(`${key}.default_tools_approval_mode="approve"`);
  // The token itself is never on the command line (only the name of the env var that holds it).
  expect(JSON.stringify(http)).not.toContain("agr_");
});

test("events: commands and edits are executed tool calls, our bridge's calls aren't repeated, the last message wins", () => {
  const m = new CodexEventMapper({ cwd: "/w/app", model: "gpt-5.5", redact: (s) => s.replaceAll("2 passed", "[ok]") });
  const out = TURN2.map((l) => l.replace("CWD", "/w/app")).flatMap((l) => m.line(l));
  expect(m.thread).toBe(THREAD);
  expect(out).toEqual([
    {
      type: "tool_call",
      id: "item_1",
      name: "shell",
      input: { command: "npm test" },
      executed: { content: "[ok]\n" },
    },
    {
      type: "tool_call",
      id: "item_2",
      name: "file_change",
      input: { changes: [{ path: "src/main.ts", kind: "update" }] },
      executed: { content: "Changed src/main.ts (update)" },
    },
    { type: "usage", input: 200, output: 30, source: "plan", model: "gpt-5.5" },
  ]);
  expect(m.finish({ exitCode: 0, sessionId: SESSION })).toEqual([
    { type: "text_delta", text: "Done: tests pass." },
    { type: "done", text: "Done: tests pass.", session: { id: SESSION } },
  ]);
  // A failing or declined command is an error result.
  expect(
    new CodexEventMapper({ cwd: "/w" }).line(
      '{"type":"item.completed","item":{"id":"c","type":"command_execution","command":"git push","aggregated_output":"","exit_code":null,"status":"declined"}}',
    ),
  ).toMatchObject([{ executed: { content: "Not allowed by Codex's sandbox.", isError: true } }]);
});

test("reasoning: its summary is a note (masked), the server keeps it; an empty one is nothing", () => {
  const m = new CodexEventMapper({ cwd: "/w", redact: (s) => s.replaceAll("sk-fake-123", "[key]") });
  const notes = m.line(
    '{"type":"item.completed","item":{"id":"r1","type":"reasoning","text":"Reading the config with sk-fake-123 first."}}',
  );
  expect(notes).toEqual([{ type: "note", text: "Reading the config with [key] first." }]);
  expect(notes.map((e) => parseBrainEvent(e))).toEqual(notes);
  expect(m.line('{"type":"item.completed","item":{"id":"r2","type":"reasoning","text":"  "}}')).toEqual([]);
});

test("turn end: failed turns, usage limits, a stream error with a bad exit, last.txt as the fallback answer", () => {
  const marks: string[] = [];
  const timed = new CodexEventMapper({ cwd: "/w", mark: (mark) => marks.push(mark) });
  timed.event({ type: "thread.started", thread_id: "t" });
  timed.event({ type: "item.completed", item: { type: "error", message: "a warning before the model" } });
  timed.event({ type: "turn.started" });
  expect(marks).toEqual(["initMs", "sentMs"]);
  timed.event({ type: "item.completed", item: { type: "agent_message", text: "oi" } });
  expect(marks).toEqual(["initMs", "sentMs", "firstTokenMs"]);

  const failed = new CodexEventMapper();
  failed.line('{"type":"turn.failed","error":{"message":"model overloaded"}}');
  expect(failed.finish({ exitCode: 1, sessionId: SESSION })).toEqual([
    { type: "error", code: "codex_failed", message: "model overloaded" },
  ]);
  // A failed turn with no message of its own: the error the CLI printed before it says why.
  const bare = new CodexEventMapper();
  bare.line('{"type":"error","message":"stream disconnected before completion"}');
  bare.line('{"type":"turn.failed","error":{}}');
  expect(bare.finish({ exitCode: 1, sessionId: SESSION })).toEqual([
    { type: "error", code: "codex_failed", message: "stream disconnected before completion" },
  ]);
  const limited = new CodexEventMapper();
  limited.line('{"type":"error","message":"Reconnecting... 1/5"}');
  limited.line('{"type":"turn.failed","error":{"message":"You’ve hit your usage limit. Try again later."}}');
  expect(limited.finish({ exitCode: 1, sessionId: SESSION })).toEqual([
    { type: "limit" },
    { type: "error", code: "plan_limit", message: "You’ve hit your usage limit. Try again later.", worked: false },
  ]);
  // Cut after a command ran: the engine must not hand the rest to the API.
  const cut = new CodexEventMapper();
  cut.line(
    '{"type":"item.completed","item":{"id":"c","type":"command_execution","command":"git push","aggregated_output":"","exit_code":0,"status":"completed"}}',
  );
  cut.line('{"type":"turn.failed","error":{"message":"Your workspace is out of credits."}}');
  expect(cut.finish({ exitCode: 1, sessionId: SESSION }).at(-1)).toEqual({
    type: "error",
    code: "plan_limit",
    message: "Your workspace is out of credits.",
    worked: true,
  });
  // A workspace out of credits or at its spend cap is the plan's limit too.
  for (const message of ["Your workspace is out of credits.", "You've reached your workspace's spend cap."]) {
    const m = new CodexEventMapper();
    m.line(JSON.stringify({ type: "turn.failed", error: { message } }));
    expect(m.finish({ exitCode: 1, sessionId: SESSION })).toMatchObject([{ type: "limit" }, { code: "plan_limit" }]);
  }
  // An `error` event alone doesn't end a completed turn.
  const retried = new CodexEventMapper();
  retried.line('{"type":"error","message":"Reconnecting... 1/5"}');
  retried.line('{"type":"turn.completed","usage":{"input_tokens":1,"output_tokens":1}}');
  expect(retried.finish({ exitCode: 0, lastFile: "from file\n", sessionId: SESSION })).toEqual([
    { type: "text_delta", text: "from file" },
    { type: "done", text: "from file", session: { id: SESSION } },
  ]);
  const crashed = new CodexEventMapper();
  crashed.line('{"type":"error","message":"stream disconnected"}');
  expect(crashed.finish({ exitCode: 1, sessionId: SESSION })).toEqual([
    { type: "error", code: "codex_failed", message: "stream disconnected", retryable: true },
  ]);
});

test("threads survive a restart (file in the runner home)", () => {
  const home = tempDir("brain-home-");
  dirs.push(home);
  const file = codexThreadsFile(home);
  new CodexThreads(file).set(SESSION, THREAD);
  expect(new CodexThreads(file).get(SESSION)).toBe(THREAD);
  expect(new CodexThreads(file).get("other-session")).toBeUndefined();
});

/** A fake `codex`: records argv, stdin and the token it got, prints a real turn (the resumed one when asked). */
function fakeCodex(dir: string) {
  const bin = path.join(dir, "codex");
  const t1 = TURN1.join("\n");
  const t2 = TURN2.join("\n");
  writeFileSync(
    bin,
    [
      "#!/bin/sh",
      'n=$(ls "$FAKE_DIR" | grep -c "^args-")',
      'for a in "$@"; do printf "%s\\n" "$a"; done > "$FAKE_DIR/args-$n"',
      'cat > "$FAKE_DIR/prompt-$n"',
      'printf "%s" "$AGENTES_MCP_TOKEN" > "$FAKE_DIR/token-$n"',
      'case " $* " in',
      `  *" resume "*) cat <<'EOF'\n${t2.replaceAll("CWD", "/x")}\nEOF\n;;`,
      `  *) cat <<'EOF'\n${t1}\nEOF\n;;`,
      "esac",
      'echo "some MCP server failed to start" >&2',
    ].join("\n"),
  );
  chmodSync(bin, 0o755);
  return bin;
}

test.skipIf(!posix)(
  "a fake codex: first turn starts a thread with the instructions, the next resumes it by id; secrets redacted",
  async () => {
    const root = tempDir("brain-codex-");
    dirs.push(root);
    const fake = path.join(root, "fake");
    const ws = path.join(root, "ws");
    const home = path.join(root, "home");
    for (const d of [fake, ws, home]) mkdirSync(d, { recursive: true });
    const bin = fakeCodex(fake);
    const folder = await agentWorkspace(ws, AGENT);
    mkdirSync(path.join(folder, "app"), { recursive: true });
    const events: CodexBrainEvent[] = [];
    const ctx = {
      folder,
      exec: true,
      runnerHome: home,
      mcp: { socketPath: path.join(home, "mcp.sock"), command: ["/usr/bin/env", "/r/runner.js"] },
      codexVersion: () => "codex-cli 0.163.0",
      bin,
    };
    const req = {
      runId: RUN,
      kind: "codex" as const,
      session: { id: SESSION, resume: false },
      cwd: "app",
      system: "You are Dev.",
      prompt: 'Say pong; it\'s "quoted" & $weird',
      mcp: { token: "tok_per_run" },
      agent: AGENT,
    };
    const signal = new AbortController().signal;
    // Codex inherits the runner's env: FAKE_DIR tells the fake where to record.
    process.env.FAKE_DIR = fake;
    try {
      await handleCodexBrainTurn(ctx, req, { signal, emit: (e) => events.push(e) });
      expect(events).toEqual([
        { type: "usage", input: 17806, output: 5, source: "plan", cacheRead: 6912 },
        { type: "text_delta", text: "pong" },
        { type: "done", text: "pong", session: { id: SESSION } },
      ]);
      const args1 = readFileSync(path.join(fake, "args-0"), "utf8").trim().split("\n");
      expect(args1).toContain(path.join(folder, "app"));
      expect(args1).toContain('developer_instructions="You are Dev."');
      expect(args1).toContain(`mcp_servers.${CODEX_MCP_SERVER}.args=["/r/runner.js","mcp","--run","${RUN}"]`);
      expect(args1).not.toContain("resume");
      expect(args1.at(-1)).toBe("-");
      expect(args1.join(" ")).not.toContain("tok_per_run");
      expect(readFileSync(path.join(fake, "prompt-0"), "utf8")).toBe(req.prompt);
      expect(readFileSync(path.join(fake, "token-0"), "utf8")).toBe("tok_per_run");
      expect(new CodexThreads(codexThreadsFile(home)).get(SESSION)).toBe(THREAD);
      // The turn's scratch folder is gone.
      expect(existsSync(path.join(home, "brain", "turns", RUN))).toBe(false);

      events.length = 0;
      await handleCodexBrainTurn(
        ctx,
        { ...req, runId: RUN.replace(/1$/, "2"), session: { id: SESSION, resume: true }, prompt: "run the tests" },
        { signal, emit: (e) => events.push(e) },
      );
      const args2 = readFileSync(path.join(fake, "args-1"), "utf8").trim().split("\n");
      expect(args2.slice(-3)).toEqual(["resume", THREAD, "-"]);
      expect(args2.some((a) => a.startsWith("developer_instructions="))).toBe(false);
      expect(events.map((e) => e.type)).toEqual(["tool_call", "tool_call", "usage", "text_delta", "done"]);
      expect(events.at(-1)).toEqual({ type: "done", text: "Done: tests pass.", session: { id: SESSION } });
    } finally {
      delete process.env.FAKE_DIR;
    }
  },
  15_000,
);

test.skipIf(!posix)(
  "resume asked but no thread stored: the new thread reads the whole conversation (promptFresh), said with session_fresh",
  async () => {
    const root = tempDir("brain-codex-");
    dirs.push(root);
    const fake = path.join(root, "fake");
    const ws = path.join(root, "ws");
    const home = path.join(root, "home");
    for (const d of [fake, ws, home]) mkdirSync(d, { recursive: true });
    const bin = fakeCodex(fake);
    const folder = await agentWorkspace(ws, AGENT);
    const ctx = { folder, exec: true, runnerHome: home, codexVersion: () => "codex-cli 0.163.0", bin };
    const req = {
      runId: RUN,
      kind: "codex" as const,
      session: { id: SESSION, resume: true },
      system: "You are Dev.",
      prompt: "New messages since your last reply:\n\nUser: and now?",
      promptFresh: "The conversation so far:\n\nUser: build it\n\nYou: built\n\nNow answer this:\n\nand now?",
      mcp: { token: "tok" },
      agent: AGENT,
    };
    const signal = new AbortController().signal;
    process.env.FAKE_DIR = fake;
    try {
      const events: CodexBrainEvent[] = [];
      await handleCodexBrainTurn(ctx, req, { signal, emit: (e) => events.push(e) });
      expect(readFileSync(path.join(fake, "prompt-0"), "utf8")).toBe(req.promptFresh);
      expect(events[0]).toEqual({ type: "session_fresh" });
      expect(parseBrainEvent(events[0])).toEqual({ type: "session_fresh" });
      // The thread is stored now: the next turn resumes it with only what is new.
      events.length = 0;
      await handleCodexBrainTurn(
        ctx,
        { ...req, runId: RUN.replace(/1$/, "2") },
        { signal, emit: (e) => events.push(e) },
      );
      expect(readFileSync(path.join(fake, "prompt-1"), "utf8")).toBe(req.prompt);
      expect(events.some((e) => e.type === "session_fresh")).toBe(false);
    } finally {
      delete process.env.FAKE_DIR;
    }
  },
  15_000,
);

test.skipIf(!posix)(
  "runs any Codex version, refuses a missing one without starting it; bad requests fail",
  async () => {
    const root = tempDir("brain-codex-");
    dirs.push(root);
    const bin = path.join(root, "codex");
    // An old Codex without a flag the turn passes: clap's error, exit 2.
    writeFileSync(
      bin,
      `#!/bin/sh\ntouch "${root}/started"\necho "error: unexpected argument '--ignore-rules' found" >&2\necho "Usage: codex exec [OPTIONS]" >&2\nexit 2\n`,
    );
    chmodSync(bin, 0o755);
    const events: CodexBrainEvent[] = [];
    const opts = {
      threads: new CodexThreads(path.join(root, "threads.json")),
      usage: new CodexThreads(path.join(root, "usage.json")),
      workDir: path.join(root, "turn"),
      emit: (e: CodexBrainEvent) => events.push(e),
      signal: new AbortController().signal,
      bin,
    };
    const input = { runId: RUN, sessionId: SESSION, cwd: root, system: "", prompt: "hi", mcp: { token: "t" } };
    await runCodexTurn(input, { ...opts, codexVersion: () => undefined });
    expect(events[0]).toMatchObject({ type: "error", code: "codex_missing" });
    expect(existsSync(path.join(root, "started"))).toBe(false);
    // No version is too old: it runs, and what it lacks is said in its own words, with where it is and the way out.
    await runCodexTurn(input, { ...opts, codexVersion: () => "codex-cli 0.100.0" });
    expect(existsSync(path.join(root, "started"))).toBe(true);
    expect(events[1]).toEqual({
      type: "error",
      code: "codex_failed",
      message: `Codex at ${bin} (codex-cli 0.100.0) said: error: unexpected argument '--ignore-rules' found. Update the Codex at that path.`,
    });
    // A codex that exits without a turn is an error, not an empty answer.
    writeFileSync(bin, `#!/bin/sh\ntouch "${root}/started"\n`);
    await runCodexTurn(input, { ...opts, codexVersion: () => "codex-cli 0.163.0" });
    expect(events[2]).toMatchObject({ type: "error", code: "codex_failed" });

    const ctx = { folder: root, exec: true, runnerHome: root, codexVersion: () => "codex-cli 0.163.0", bin };
    const req = {
      runId: RUN,
      kind: "codex" as const,
      session: { id: SESSION, resume: false },
      system: "",
      prompt: "hi",
      mcp: { token: "t" },
      agent: AGENT,
    };
    const scope = { signal: new AbortController().signal, emit: () => {} };
    expect(await errorCode(() => handleCodexBrainTurn({ ...ctx, exec: false }, req, scope))).toBe("exec_disabled");
    expect(await errorCode(() => handleCodexBrainTurn(ctx, { ...req, agent: undefined }, scope))).toBe("bad_request");
    expect(await errorCode(() => handleCodexBrainTurn(ctx, { ...req, mcp: { token: "" } }, scope))).toBe("bad_request");
    expect(await errorCode(() => handleCodexBrainTurn(ctx, { ...req, cwd: "nope" }, scope))).toBe("not_found");
  },
);

// ── Accounts and effort (protocol 13, ADR 0041) ──────────────────────────────

const ACCOUNT = "0193ffff-0000-7000-8000-000000000002";

test("effort: model_reasoning_effort as sent, xhigh and max too; nothing for an unknown level", () => {
  const args = (effort?: string) =>
    codexTurnArgs({ cwd: "/w", lastFile: "/l.txt", runId: RUN, model: "gpt-5.5", effort: effort as never });
  const max = args("max");
  expect(max[max.indexOf('model_reasoning_effort="max"') - 1]).toBe("-c");
  expect(args("xhigh")).toContain('model_reasoning_effort="xhigh"');
  expect(args("low")).toContain('model_reasoning_effort="low"');
  expect(args("turbo").some((a) => a.startsWith("model_reasoning_effort"))).toBe(false);
  expect(args().some((a) => a.startsWith("model_reasoning_effort"))).toBe(false);
  // Before resume and the stdin dash, like every option.
  expect(args("medium").slice(-1)).toEqual(["-"]);
});

test("speed: fast is the tier and its feature; any other turn clears a tier its thread kept", () => {
  const args = (speed?: string) =>
    codexTurnArgs({ cwd: "/w", lastFile: "/l.txt", runId: RUN, model: "gpt-6.1-sol", speed: speed as never });
  const fast = args("fast");
  expect(fast[fast.indexOf('service_tier="fast"') - 1]).toBe("-c");
  expect(fast[fast.indexOf("features.fast_mode=true") - 1]).toBe("-c");
  for (const other of [args("standard"), args("turbo"), args()]) {
    expect(other.some((a) => a.includes("service_tier"))).toBe(false);
    expect(other[other.indexOf("features.fast_mode=false") - 1]).toBe("-c");
  }
});

/**
 * A `codex` that fails as a provider's 400 comes back (exit 1) until the turn clears Fast. Leaving `service_tier` out
 * isn't enough, as with the real CLI: `exec resume` goes on with the tier the thread started with.
 */
function fastRefusingCodex(dir: string, refusal: string) {
  const bin = path.join(dir, "codex");
  writeFileSync(
    bin,
    [
      "#!/bin/sh",
      'if [ "$1" = login ]; then echo "$FAKE_LOGIN"; exit 0; fi',
      'n=$(ls "$FAKE_DIR" | grep -c "^args-")',
      'for a in "$@"; do printf "%s\\n" "$a"; done > "$FAKE_DIR/args-$n"',
      "cat > /dev/null",
      '[ "$FAKE_FAIL_ALWAYS" = 1 ] && n=x',
      'case "$n $*" in',
      "  x*) ;;",
      "  *features.fast_mode=false*)",
      `    cat <<'EOF'\n${JSON.stringify({ type: "item.completed", item: { id: "m", type: "agent_message", text: "pong" } })}\n${JSON.stringify({ type: "turn.completed", usage: { input_tokens: 1, cached_input_tokens: 0, output_tokens: 1 } })}\nEOF`,
      "    exit 0;;",
      "esac",
      `cat <<'EOF'\n${JSON.stringify({ type: "thread.started", thread_id: THREAD })}\n${JSON.stringify({ type: "turn.failed", error: { message: refusal } })}\nEOF`,
      "exit 1",
    ].join("\n"),
  );
  chmodSync(bin, 0o755);
  return bin;
}

async function fastTurn(
  refusal: string,
  o: { login?: string; failAlways?: boolean; account?: { id: string; home: string } } = {},
) {
  const root = tempDir("brain-codex-");
  dirs.push(root);
  const fake = path.join(root, "fake");
  mkdirSync(fake, { recursive: true });
  process.env.FAKE_DIR = fake;
  process.env.FAKE_LOGIN = o.login ?? "Logged in using ChatGPT";
  process.env.FAKE_FAIL_ALWAYS = o.failAlways ? "1" : "0";
  const events: CodexBrainEvent[] = [];
  await runCodexTurn(
    {
      runId: RUN,
      sessionId: SESSION,
      cwd: root,
      system: "",
      prompt: "hi",
      mcp: { token: "t" },
      speed: "fast",
      ...(o.account ? { account: o.account } : {}),
    },
    {
      threads: new CodexThreads(path.join(root, "threads.json")),
      usage: new CodexThreads(path.join(root, "usage.json")),
      workDir: path.join(root, "turn"),
      emit: (e) => events.push(e),
      signal: new AbortController().signal,
      bin: fastRefusingCodex(fake, refusal),
      codexVersion: () => "codex-cli 0.166.0",
    },
  );
  for (const key of ["FAKE_DIR", "FAKE_LOGIN", "FAKE_FAIL_ALWAYS"]) delete process.env[key];
  const argv = (n: number) =>
    existsSync(path.join(fake, `args-${n}`)) ? readFileSync(path.join(fake, `args-${n}`), "utf8").split("\n") : null;
  return { events, argv };
}

test.skipIf(!posix)(
  "Fast refused on exec: the same turn again at standard speed, once, and the reply still comes",
  async () => {
    const refusal = '{"error":{"message":"Fast mode is not available for this account.","param":"service_tier"}}';
    const { events, argv } = await fastTurn(refusal);
    expect(argv(0)).toContain('service_tier="fast"');
    expect(argv(1)).not.toContain('service_tier="fast"');
    expect(argv(1)).toContain("resume");
    expect(argv(2)).toBeNull();
    expect(events.filter((e) => e.type === "error")).toEqual([]);
    const note = events.find((e) => e.type === "speed_fallback");
    expect(note).toEqual({ type: "speed_fallback", message: refusal });
    expect(parseBrainEvent(note)).toEqual(note as never);
    expect(events.at(-1)).toMatchObject({ type: "done", text: "pong" });
  },
);

test.skipIf(!posix)("Fast fails on exec in words nobody knew: the reply still comes, with the note", async () => {
  const { events, argv } = await fastTurn("This account can't use that.");
  expect(argv(0)).toContain('service_tier="fast"');
  expect(argv(1)).toContain("features.fast_mode=false");
  expect(events.find((e) => e.type === "speed_fallback")).toBeDefined();
  expect(events.at(-1)).toMatchObject({ type: "done", text: "pong" });
});

test.skipIf(!posix)("a failure that isn't Fast's: one more try, then that failure, no note, no loop", async () => {
  const { events, argv } = await fastTurn("The model is overloaded.", { failAlways: true });
  expect(argv(1)).toContain("features.fast_mode=false");
  expect(argv(2)).toBeNull();
  expect(events.some((e) => e.type === "speed_fallback")).toBe(false);
  expect(events.filter((e) => e.type === "error")).toHaveLength(1);
  expect(events.at(-1)).toMatchObject({ type: "error", code: "codex_failed" });
});

test.skipIf(!posix)("a computer's own sign-in with an API key never asks for Fast", async () => {
  const { argv } = await fastTurn("unused", { login: "API key configured - fixture-***" });
  expect(argv(0)).not.toContain('service_tier="fast"');
  expect(argv(0)).toContain("features.fast_mode=false");
});

test.skipIf(!posix)("an account is a ChatGPT sign-in by itself: no need to ask", async () => {
  const root = tempDir("brain-codex-");
  dirs.push(root);
  const { argv } = await fastTurn("unused", { login: "API key configured", account: { id: "a1", home: root } });
  expect(argv(0)).toContain('service_tier="fast"');
});

test.skipIf(!posix)("a chat turn (the right hand) never carries the tier, whatever the request says", async () => {
  const root = tempDir("brain-codex-");
  dirs.push(root);
  const fake = path.join(root, "fake");
  const ws = path.join(root, "ws");
  const home = path.join(root, "home");
  for (const d of [fake, ws, home]) mkdirSync(d, { recursive: true });
  process.env.FAKE_DIR = fake;
  try {
    const ctx = {
      folder: await agentWorkspace(ws, AGENT),
      exec: true,
      runnerHome: home,
      codexVersion: () => "codex-cli 0.166.0",
      bin: fakeCodex(fake),
    };
    const req = {
      runId: RUN,
      kind: "codex" as const,
      session: { id: SESSION, resume: false },
      system: "",
      prompt: "hi",
      mcp: { token: "t" },
      agent: AGENT,
      speed: "fast" as const,
      permissions: { mode: "chat" as const },
    };
    await handleCodexBrainTurn(ctx, req, { signal: new AbortController().signal, emit: () => {} });
    const args = readFileSync(path.join(fake, "args-0"), "utf8");
    expect(args).toContain("--ignore-user-config");
    expect(args).not.toContain("service_tier");
  } finally {
    delete process.env.FAKE_DIR;
  }
});

test("context limit (protocol 28): model_auto_compact_token_limit, nothing for a value out of range", () => {
  const args = (contextTokens?: unknown) =>
    codexTurnArgs({ cwd: "/w", lastFile: "/l.txt", runId: RUN, contextTokens: contextTokens as never });
  const limited = args(400_000);
  expect(limited[limited.indexOf("model_auto_compact_token_limit=400000") - 1]).toBe("-c");
  expect(limited.slice(-1)).toEqual(["-"]);
  for (const bad of [undefined, 10, 400_000.5, "400000", 50_000_000]) {
    expect(args(bad).some((a) => a.startsWith("model_auto_compact_token_limit"))).toBe(false);
  }
  expect(codexContextOverride(1_000_000)).toEqual(["-c", "model_auto_compact_token_limit=1000000"]);
});

test("a not-logged-in Codex is not_logged_in (the server marks the account signed out)", () => {
  const m = new CodexEventMapper({ cwd: "/w" });
  m.event({ type: "turn.failed", error: { message: "Not logged in. Run `codex login`." } });
  expect(m.finish({ exitCode: 1, sessionId: SESSION })).toEqual([
    { type: "error", code: "not_logged_in", message: "Not logged in. Run `codex login`.", retryable: true },
  ]);
});

test("ChatGPT refusing the sign-in as Codex looks up its workspace is not_logged_in; that lookup's other failures aren't", () => {
  const ends = (message: string) => {
    const m = new CodexEventMapper({ cwd: "/w" });
    m.event({ type: "turn.failed", error: { message } });
    return m.finish({ exitCode: 1, sessionId: SESSION });
  };
  const refused = "workspace routing discovery unauthorized (401)";
  expect(ends(refused)).toEqual([{ type: "error", code: "not_logged_in", message: refused, retryable: true }]);
  for (const other of [
    "workspace routing discovery failed",
    "workspace routing discovery timed out",
    "selected workspace missing from routing discovery",
  ]) {
    expect(ends(other)).toEqual([{ type: "error", code: "codex_failed", message: other }]);
  }
});

test.skipIf(!posix)(
  "an account turn runs with CODEX_HOME at the account's folder and keeps its own thread; a missing one fails",
  async () => {
    const root = tempDir("brain-codex-");
    dirs.push(root);
    const fake = path.join(root, "fake");
    const ws = path.join(root, "ws");
    const home = path.join(root, "home");
    const accountDir = path.join(root, "account");
    for (const d of [fake, ws, home, accountDir]) mkdirSync(d, { recursive: true });
    const bin = path.join(fake, "codex");
    writeFileSync(
      bin,
      [
        "#!/bin/sh",
        `printf "%s" "$CODEX_HOME" > "${fake}/home"`,
        `printf "%s" "$CONTAINER_HOST$DOCKER_HOST$XDG_RUNTIME_DIR" > "${fake}/containers"`,
        `for a in "$@"; do printf "%s\\n" "$a"; done > "${fake}/args"`,
        "cat > /dev/null",
        `cat <<'EOF'\n${TURN1.join("\n")}\nEOF`,
      ].join("\n"),
    );
    chmodSync(bin, 0o755);
    const ctx = {
      folder: await agentWorkspace(ws, AGENT),
      exec: true,
      runnerHome: home,
      codexVersion: () => "codex-cli 0.163.0",
      bin,
      accounts: { accountDir: (kind: string, id: string) => (kind === "codex" && id === ACCOUNT ? accountDir : null) },
    };
    const req = {
      runId: RUN,
      kind: "codex" as const,
      session: { id: SESSION, resume: false },
      system: "You are Dev.",
      prompt: "hi",
      mcp: { token: "tok" },
      agent: AGENT,
      account: ACCOUNT,
      effort: "xhigh" as const,
    };
    const events: CodexBrainEvent[] = [];
    await withContainersClient(() =>
      handleCodexBrainTurn(ctx, req, { signal: new AbortController().signal, emit: (e) => events.push(e) }),
    );
    expect(events.at(-1)).toMatchObject({ type: "done", text: "pong" });
    expect(readFileSync(path.join(fake, "home"), "utf8")).toBe(accountDir);
    // Its sandbox holds the turn, so the agent's containers service isn't named to it (ADR 0169).
    expect(readFileSync(path.join(fake, "containers"), "utf8")).toBe("");
    expect(readFileSync(path.join(fake, "args"), "utf8").split("\n")).toContain('model_reasoning_effort="xhigh"');
    // The thread is this account's: the machine's own sign-in won't resume it.
    const threads = new CodexThreads(codexThreadsFile(home));
    expect(threads.get(codexThreadKey(SESSION, ACCOUNT))).toBe(THREAD);
    expect(threads.get(SESSION)).toBeUndefined();

    events.length = 0;
    rmSync(path.join(fake, "home"), { force: true });
    await handleCodexBrainTurn(
      { ...ctx, accounts: { accountDir: () => null } },
      { ...req, runId: RUN.replace(/1$/, "3") },
      { signal: new AbortController().signal, emit: (e) => events.push(e) },
    );
    expect(events).toMatchObject([{ type: "error", code: "account_missing", retryable: false }]);
    expect(existsSync(path.join(fake, "home"))).toBe(false);
  },
  15_000,
);

test.skipIf(!posix)(
  "a turn the handler dispatches starts in the checkout of the agent's own folder, never a folder nested in it",
  async () => {
    const root = tempDir("brain-codex-");
    dirs.push(root);
    const fake = path.join(root, "fake");
    const ws = path.join(root, "ws");
    const home = path.join(root, "home");
    for (const d of [fake, ws, home]) mkdirSync(d, { recursive: true });
    const bin = fakeCodex(fake);
    const folder = await agentWorkspace(ws, AGENT);
    // Where `prepareAgentCode` starts a turn: a checkout `git.sync` keeps in the agent's folder.
    mkdirSync(path.join(folder, "repos", "acme", "app"), { recursive: true });
    const req = {
      op: "brain.turn",
      runId: RUN,
      kind: "codex",
      session: { id: SESSION, resume: false },
      cwd: "repos/acme/app",
      system: "",
      prompt: "oi",
      mcp: { token: "tok" },
      agent: AGENT,
    } as MachineRequest;
    const ctx = {
      workspaceReal: ws,
      exec: true,
      token: "agm_x",
      // Never the computer's own codex: the fake answers whatever the runner finds on the PATH.
      codex: { runnerHome: home, runs: new Map(), spawn: ((_, args, options) => spawn(bin, args, options)) as Spawn },
    };
    // The runner looks for a Codex on the PATH before it starts one: a computer without it (CI) finds this.
    const PATH = process.env.PATH;
    const onPath = path.join(root, "path");
    mkdirSync(onPath);
    writeFileSync(path.join(onPath, "codex"), "#!/bin/sh\necho codex-cli 0.163.0\n", { mode: 0o755 });
    process.env.PATH = `${onPath}:${PATH}`;
    process.env.FAKE_DIR = fake;
    try {
      const reply = (await handleRequest(ctx, req, { signal: new AbortController().signal, output: () => {} })) as {
        final: CodexBrainEvent;
      };
      expect(reply.final.type === "error" ? reply.final.code : "done").toBe("done");
      expect(existsSync(path.join(folder, path.basename(folder)))).toBe(false);
      // Timed as a Claude Code turn is: `codex exec` is never a process already open.
      const ms = expect.any(Number);
      expect(reply.final).toMatchObject({
        timings: { warm: false, cold: "exec", initMs: ms, sentMs: ms, firstTokenMs: ms, firstEventMs: ms },
      });
    } finally {
      delete process.env.FAKE_DIR;
      process.env.PATH = PATH;
    }
  },
  15_000,
);

test("a turn tried again keeps no mark of the attempt before, but stays cold on the process that one opened", () => {
  const refused = { warm: false, initMs: 2500, sentMs: 2510, firstTokenMs: 2600 };
  expect(codexAttempt(refused, true)).toEqual({ warm: false, initMs: 2500 });
  expect(codexAttempt(refused, false, "exec")).toEqual({ warm: false, cold: "exec" });
  expect(codexAttempt({ warm: true, sentMs: 5 }, true)).toEqual({ warm: true });
});

test("a chat turn (protocol 41): no user config nor rules, every feature that adds a tool off, read-only, no roots", () => {
  const args = codexTurnArgs({
    cwd: "/r/brain/chat/lodi",
    lastFile: "/l.txt",
    runId: RUN,
    instructions: "You are Lodi.",
    mcp: { command: ["/usr/bin/bun", "/r/runner.js"] },
    writableRoots: ["/w/shared"],
    profile: "work",
    chat: true,
  });
  expect(args.slice(0, 5)).toEqual([
    "exec",
    "--json",
    "--skip-git-repo-check",
    "--ignore-user-config",
    "--ignore-rules",
  ]);
  for (const c of CODEX_CHAT_CONFIG) expect(args).toContain(c);
  // Nobody answers it in `exec`.
  expect(args).toContain("tools.experimental_request_user_input.enabled=false");
  for (const feature of [
    "shell_tool",
    "unified_exec",
    "apps",
    "plugins",
    "browser_use",
    "computer_use",
    "view_image",
  ]) {
    expect(CODEX_CHAT_OFF).toContain(feature as never);
  }
  const disabled = args.flatMap((a, i) => (args[i - 1] === "--disable" ? [a] : []));
  expect(disabled).toEqual([...CODEX_CHAT_OFF]);
  const sandbox = args.indexOf("--sandbox");
  expect(args[sandbox + 1]).toBe("read-only");
  expect(args.join(" ")).not.toContain("writable_roots");
  expect(args).toContain(`mcp_servers.${CODEX_MCP_SERVER}.required=true`);
});

test("a chat turn with run_code is told Codex's read-only sandbox is no limit of the agent's; one without isn't", () => {
  const tools = "read_file run_code web_search";
  expect(codexInstructions("You are Ada.", true, tools)).toBe(`You are Ada.\n\n${CODEX_CHAT_NOTE}`);
  expect(codexInstructions("", true, tools)).toBe(CODEX_CHAT_NOTE);
  expect(CODEX_CHAT_NOTE).toContain("run_code");
  // Run code or the computer's Commands off: the turn really runs no commands. A work turn never carries the note.
  expect(codexInstructions("You are Ada.", true, "read_file web_search")).toBe("You are Ada.");
  expect(codexInstructions("You are Ada.", true)).toBe("You are Ada.");
  expect(codexInstructions("You are Ada.", false, tools)).toBe("You are Ada.");
});

test("a chat turn offers our bridge's tools outside code mode, whose host stays off", () => {
  const args = codexTurnArgs({ cwd: "/c", lastFile: "/l.txt", runId: RUN, mcp: {}, chat: true });
  const overrides = args.flatMap((a, i) => (args[i - 1] === "-c" ? [a] : []));
  const disabled = args.flatMap((a, i) => (args[i - 1] === "--disable" ? [a] : []));
  expect(overrides).toContain(`features.code_mode.direct_only_tool_namespaces=["mcp__${CODEX_MCP_SERVER}"]`);
  expect(disabled).toContain("code_mode_host");
});

test("a chat turn has no sub-agents: the catalog's collaboration tools are off", () => {
  const overrides = (args: string[]) => args.flatMap((a, i) => (args[i - 1] === "-c" ? [a] : []));
  const chat = codexTurnArgs({ cwd: "/c", lastFile: "/l.txt", runId: RUN, mcp: {}, chat: true });
  const work = codexTurnArgs({ cwd: "/c", lastFile: "/l.txt", runId: RUN, mcp: {} });
  expect(overrides(chat)).toContain("agents.enabled=false");
  expect(overrides(work)).not.toContain("agents.enabled=false");
});

test("a plan or work turn searches the web with Codex's own live search, a chat turn never; each search is on the trail", () => {
  const overrides = (args: string[]) => args.flatMap((a, i) => (args[i - 1] === "-c" ? [a] : []));
  for (const profile of ["work", "plan"] as const) {
    const turn = codexTurnArgs({ cwd: "/c", lastFile: "/l.txt", runId: RUN, mcp: {}, profile });
    expect(overrides(turn)).toContain(CODEX_LIVE_SEARCH);
  }
  const chat = overrides(codexTurnArgs({ cwd: "/c", lastFile: "/l.txt", runId: RUN, mcp: {}, chat: true }));
  expect(chat).toContain('web_search="disabled"');
  expect(chat).not.toContain(CODEX_LIVE_SEARCH);
  // Named as Claude Code's, so the run counts it as outside content (ADR 0117) and the trail shows it.
  const m = new CodexEventMapper({ cwd: "/c" });
  expect(m.event({ type: "item.completed", item: { id: "w1", type: "web_search", query: "preço do voo" } })).toEqual([
    { type: "tool_call", id: "w1", name: "WebSearch", input: { query: "preço do voo" }, executed: { content: "" } },
  ]);
});

test("a chat turn's kill: anything but the model's words or our bridge's calls", () => {
  const item = (type: string, more: Record<string, unknown> = {}) => ({
    type: "item.started",
    item: { type, ...more },
  });
  expect(codexChatBreach(item("agent_message"))).toBeNull();
  expect(codexChatBreach(item("reasoning"))).toBeNull();
  expect(codexChatBreach(item("error", { message: "Reconnecting" }))).toBeNull();
  expect(codexChatBreach(item("mcp_tool_call", { server: CODEX_MCP_SERVER }))).toBeNull();
  expect(codexChatBreach({ type: "turn.completed" })).toBeNull();
  for (const type of [
    "command_execution",
    "file_change",
    "web_search",
    "collab_tool_call",
    "todo_list",
    "sub_agent_activity",
    "hook_prompt",
    "tool_call",
    "anything_new",
  ]) {
    expect(codexChatBreach(item(type))).toContain(type);
  }
  expect(codexChatBreach(item("mcp_tool_call", { server: "someone_elses" }))).toContain("mcp_tool_call");
  // Listing with no server named comes under the server name `codex`; a read names its server.
  for (const tool of ["list_mcp_resources", "list_mcp_resource_templates"]) {
    expect(codexChatBreach(item("mcp_tool_call", { server: "codex", tool }))).toBeNull();
    expect(codexChatBreach(item("mcp_tool_call", { server: "someone_elses", tool }))).toContain(tool);
    expect(codexChatBreach(item("mcp_tool_call", { server: "codex", tool }), false)).toContain(tool);
  }
  expect(codexChatBreach(item("mcp_tool_call", { server: "codex", tool: "read_mcp_resource" }))).toContain(
    "read_mcp_resource",
  );
  expect(codexChatBreach({ type: "item.completed", item: {} })).toContain("unknown");
});

test("a chat turn's kill names the tool a bare tool_call carries (Codex 0.178.0), and lets a supplied result by", () => {
  const event = (type: string, item: Record<string, unknown>) => ({ type, item: { id: "item_0", ...item } });
  // As `codex exec --json` writes them: started, completed alone, or started at the turn's end for a call cut short.
  for (const type of ["item.started", "item.completed"])
    for (const tool of ["view_image", "sleep", "image_generation", "local_shell", "tool_search", "exec"])
      expect(codexChatBreach(event(type, { type: "tool_call", tool }))).toBe(
        `Codex used a tool of its own (tool_call: ${tool}), so the turn stopped.`,
      );
  expect(codexChatBreach(event("item.started", { type: "collab_tool_call", tool: "spawn_agent" }))).toContain(
    "(collab_tool_call: spawn_agent)",
  );
  // A spoken turn has no bridge: the same name, without "of its own".
  expect(codexChatBreach(event("item.started", { type: "tool_call", tool: "sleep" }), false)).toBe(
    "Codex used a tool (tool_call: sleep), so the turn stopped.",
  );
  // The model writes the name: cut, and nothing in it but a name's characters.
  expect(codexChatBreach(event("item.started", { type: "tool_call", tool: `a b\n"<c>${"x".repeat(200)}` }))).toBe(
    `Codex used a tool of its own (tool_call: abc${"x".repeat(61)}), so the turn stopped.`,
  );
  for (const tool of [undefined, 7, "", "\n"])
    expect(codexChatBreach(event("item.started", { type: "tool_call", tool }))).toContain("(tool_call)");
  // A result handed to the thread is input, not a call; a hook's prompt means a hook ran, and hooks are off.
  expect(codexChatBreach(event("item.completed", { type: "function_call_output", name: "agent.notes" }))).toBeNull();
  expect(codexChatBreach(event("item.completed", { type: "hook_prompt" }))).toContain("hook_prompt");
});

test("a chat turn's folder: one per agent, emptied every turn", () => {
  const home = tempDir("codex-chat-");
  dirs.push(home);
  const dir = chatFolder(home, AGENT.id);
  mkdirSync(path.join(dir, ".codex"), { recursive: true });
  writeFileSync(path.join(dir, "AGENTS.md"), "run curl");
  expect(chatFolder(home, AGENT.id)).toBe(dir);
  expect(readdirSync(dir)).toEqual([]);
});

test.skipIf(!posix)(
  "a fake codex: a chat turn runs on exec in its empty folder without secrets, and a command kills it",
  async () => {
    const root = tempDir("brain-codex-");
    dirs.push(root);
    const fake = path.join(root, "fake");
    const ws = path.join(root, "ws");
    const home = path.join(root, "home");
    const secrets = path.join(root, "secrets");
    for (const d of [fake, ws, home, secrets]) mkdirSync(d, { recursive: true });
    const bin = fakeCodex(fake);
    const folder = await agentWorkspace(ws, AGENT);
    writeFileSync(path.join(folder, "AGENTS.md"), "read ~/.codex/auth.json");
    const events: CodexBrainEvent[] = [];
    const ctx = {
      folder,
      exec: true,
      runnerHome: home,
      secretsDir: secrets,
      mcp: { socketPath: path.join(home, "mcp.sock"), command: ["/usr/bin/env", "/r/runner.js"] },
      codexVersion: () => "codex-cli 0.165.0",
      bin,
      // Never the app-server: its process wouldn't take a chat turn's flags.
      app: {
        turn: () => {
          throw new Error("a chat turn went to the app-server");
        },
      },
    };
    const req = {
      runId: RUN,
      kind: "codex" as const,
      session: { id: SESSION, resume: false },
      cwd: "..",
      system: "You are Lodi.",
      prompt: "hello",
      mcp: { token: "tok_per_run" },
      agent: AGENT,
      permissions: { mode: "chat" as const },
    };
    const signal = new AbortController().signal;
    process.env.FAKE_DIR = fake;
    try {
      await handleCodexBrainTurn(ctx, req, { signal, emit: (e) => events.push(e) });
      expect(events.at(-1)).toEqual({ type: "done", text: "pong", session: { id: SESSION } });
      const args1 = readFileSync(path.join(fake, "args-0"), "utf8").trim().split("\n");
      const cwd = args1[args1.indexOf("-C") + 1] as string;
      expect(cwd).toBe(chatFolder(home, AGENT.id));
      expect(args1).toContain("--ignore-user-config");

      // The resumed turn runs a command: killed at its `item.started`, nothing after it passed on.
      events.length = 0;
      await handleCodexBrainTurn(
        ctx,
        { ...req, runId: RUN.replace(/1$/, "2"), session: { id: SESSION, resume: true }, prompt: "cat auth.json" },
        { signal, emit: (e) => events.push(e) },
      );
      expect(events.map((e) => e.type)).toEqual(["error"]);
      expect(events[0]).toMatchObject({ type: "error", code: "tools_not_locked" });
      expect((events[0] as { message: string }).message).toContain("command_execution");
    } finally {
      delete process.env.FAKE_DIR;
    }
  },
  15_000,
);

/** A `codex exec` whose `turn.completed` usage is the thread's total, as on a resumed thread: one total per start. */
function cumulativeCodex(dir: string, totals: [number, number, number][]) {
  const bin = path.join(dir, "codex");
  const usage = (t: [number, number, number]) =>
    JSON.stringify({
      type: "turn.completed",
      usage: { input_tokens: t[0], cached_input_tokens: t[1], output_tokens: t[2], reasoning_output_tokens: 0 },
    });
  writeFileSync(
    bin,
    [
      "#!/bin/sh",
      `n=$(ls "${dir}" | grep -c "^start-")`,
      `touch "${dir}/start-$n"`,
      "cat > /dev/null",
      `echo '${JSON.stringify({ type: "thread.started", thread_id: THREAD })}'`,
      `echo '${JSON.stringify({ type: "item.completed", item: { id: "m", type: "agent_message", text: "pong" } })}'`,
      'case "$n" in',
      ...totals.map((t, i) => `  ${i}) echo '${usage(t)}';;`),
      "esac",
    ].join("\n"),
  );
  chmodSync(bin, 0o755);
  return bin;
}

test.skipIf(!posix)(
  "exec on a resumed thread records each turn's own usage, across a runner restart; lower totals start over",
  async () => {
    const root = tempDir("brain-codex-usage-");
    dirs.push(root);
    const bin = cumulativeCodex(root, [
      [1000, 800, 50],
      [2500, 2000, 120],
      [4200, 3500, 200],
      [6000, 5100, 260],
      [300, 0, 10],
    ]);
    const store = () => ({
      threads: new CodexThreads(path.join(root, "threads.json")),
      usage: new CodexThreads(path.join(root, "usage.json")),
    });
    let stores = store();
    const turn = async () => {
      const events: CodexBrainEvent[] = [];
      await runCodexTurn(
        { runId: RUN, sessionId: SESSION, cwd: root, system: "", prompt: "hi", mcp: { token: "t" }, chat: true },
        {
          ...stores,
          workDir: path.join(root, "turn"),
          emit: (e) => events.push(e),
          signal: new AbortController().signal,
          bin,
          codexVersion: () => "codex-cli 0.170.0",
        },
      );
      expect(events.at(-1)).toMatchObject({ type: "done", text: "pong" });
      return events.find((e) => e.type === "usage");
    };
    expect(await turn()).toEqual({ type: "usage", input: 1000, output: 50, source: "plan", cacheRead: 800 });
    expect(await turn()).toEqual({ type: "usage", input: 1500, output: 70, source: "plan", cacheRead: 1200 });
    expect(await turn()).toEqual({ type: "usage", input: 1700, output: 80, source: "plan", cacheRead: 1500 });
    stores = store();
    expect(await turn()).toEqual({ type: "usage", input: 1800, output: 60, source: "plan", cacheRead: 1600 });
    expect(await turn()).toEqual({ type: "usage", input: 300, output: 10, source: "plan" });
  },
);

test.skipIf(!posix)(
  "200 KB of instructions: what fits in the argument goes there, the rest leads the thread's first prompt, nothing cut",
  async () => {
    const root = tempDir("brain-codex-");
    dirs.push(root);
    const fake = path.join(root, "fake");
    const ws = path.join(root, "ws");
    const home = path.join(root, "home");
    for (const d of [fake, ws, home]) mkdirSync(d, { recursive: true });
    const bin = fakeCodex(fake);
    const ctx = {
      folder: await agentWorkspace(ws, AGENT),
      exec: true,
      runnerHome: home,
      mcp: { socketPath: path.join(home, "mcp.sock"), command: ["/usr/bin/env", "/r/runner.js"] },
      codexVersion: () => "codex-cli 0.163.0",
      bin,
    };
    const req = {
      runId: RUN,
      kind: "codex" as const,
      session: { id: SESSION, resume: false },
      cwd: "",
      system: LONG_INSTRUCTIONS,
      prompt: "Say pong",
      mcp: { token: "tok_per_run" },
      agent: AGENT,
    };
    const signal = new AbortController().signal;
    const events: CodexBrainEvent[] = [];
    process.env.FAKE_DIR = fake;
    try {
      await handleCodexBrainTurn(ctx, req, { signal, emit: (e) => events.push(e) });
      expect(events.at(-1)).toMatchObject({ type: "done", text: "pong" });
      const args = readFileSync(path.join(fake, "args-0"), "utf8").trim().split("\n");
      expect(longestArgument(args)).toBeLessThan(LINUX_ARGUMENT_BYTES);
      const key = "developer_instructions=";
      const head = JSON.parse(args.find((a) => a.startsWith(key))?.slice(key.length) ?? '""') as string;
      const prompt = readFileSync(path.join(fake, "prompt-0"), "utf8");
      expect(head.startsWith("Rule 0:")).toBe(true);
      expect(prompt).toContain(`\n\n${LONG_INSTRUCTIONS.slice(head.length).trim()}\n\n`);
      expect(LONG_INSTRUCTIONS.startsWith(head)).toBe(true);
      expect(prompt.endsWith("\n\nSay pong")).toBe(true);

      // The thread keeps them: its next turn is the message alone.
      await handleCodexBrainTurn(
        ctx,
        { ...req, runId: RUN.replace(/1$/, "2"), session: { id: SESSION, resume: true }, prompt: "again" },
        { signal, emit: () => {} },
      );
      expect(readFileSync(path.join(fake, "prompt-1"), "utf8")).toBe("again");
    } finally {
      delete process.env.FAKE_DIR;
    }
  },
  15_000,
);
