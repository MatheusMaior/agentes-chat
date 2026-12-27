import { afterEach, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { MachineRequest } from "@agenteschat/adapters";
import {
  AccountManager,
  accountEnv,
  grokSandboxFails,
  lentAccounts,
  parseGrokLogin,
  parseGrokStatus,
} from "../../runner/accounts";
import { type CodexBrainEvent, CodexThreads } from "../../runner/brain-codex";
import {
  decodeGrokToolOutput,
  GROK_CHAT_DENIED,
  GROK_PLANTED,
  GROK_WINDOWS_RULES,
  grokChatBreach,
  grokChatsFile,
  grokConfig,
  grokProblem,
  grokTurnArgs,
  runGrokTurn,
  writeGrokConfig,
} from "../../runner/brain-grok";
import { detectExecutors, parseGrokModels } from "../../runner/executors";
import { handleRequest } from "../../runner/handlers";
import { CODEX_MCP_SERVER } from "../../runner/mcp";
import type { Spawn } from "../../runner/scope-gate";
import { LINUX_ARGUMENT_BYTES, LONG_INSTRUCTIONS, longestArgument, removeDirs, tempDir, waitFor } from "./helpers";

const dirs: string[] = [];
const managers: AccountManager[] = [];
afterEach(async () => {
  for (const m of managers.splice(0)) await m.close();
  delete process.env.FAKE_GROK_LOG;
  delete process.env.FAKE_GROK_INIT_FIRST;
  delete process.env.FAKE_GROK_TOOLS;
  removeDirs(dirs);
});

const posix = process.platform !== "win32";
const FAKE = path.join(import.meta.dir, "fake-grok.mjs");
const RUN = "0193aaaa-0000-7000-8000-0000000000a1";
const SESSION = "0193cccc-0000-7000-8000-0000000000a1";
const AGENT = { id: "0193aaaa-bbbb-7ccc-8ddd-eeeeffff00a1", handle: "dev" };
const ACCOUNT = "0193eeee-0000-7000-8000-0000000000a1";
const ORG = "0193dddd-0000-7000-8000-000000000001";
const FIRST = "9a0c0000-0000-4000-8000-000000000001";

test("command line: headless with Claude Code's stream shape, always in a sandbox; work approves, plan asks nobody and edits nothing", () => {
  const work = grokTurnArgs({ prompt: "oi", model: "grok-4.6", chat: FIRST, effort: "max" });
  expect(work.slice(0, 4)).toEqual(["-p", "oi", "--output-format", "streaming-messages-json"]);
  expect(work.join(" ")).toContain("--sandbox workspace");
  expect(work.join(" ")).toContain("--permission-mode bypassPermissions");
  expect(work.join(" ")).toContain("--model grok-4.6");
  expect(work.join(" ")).toContain("--effort high");
  expect(work.join(" ")).toContain(`--resume ${FIRST}`);
  const plan = grokTurnArgs({ prompt: "oi", profile: "plan" }).join(" ");
  expect(plan).toContain("--permission-mode dontAsk");
  expect(plan).toContain(`--allow MCPTool(${CODEX_MCP_SERVER}__*)`);
  expect(plan).toContain("--deny Edit --deny Write");
  expect(plan).not.toContain("--resume");
  const chat = grokTurnArgs({ prompt: "oi", locked: true }).join(" ");
  expect(chat).toContain("--tools search_tool,use_tool");
  expect(chat).toContain(`--disallowed-tools ${GROK_CHAT_DENIED.join(",")}`);
  expect(chat).toContain("--no-subagents --disable-web-search --no-plan --permission-mode dontAsk");
  expect(chat).not.toContain("bypassPermissions");
  // `use_tool` with a file: Grok reads it under this rule, whatever `--tools` leaves out.
  expect(chat).toContain(`--deny Read --allow MCPTool(${CODEX_MCP_SERVER}__*)`);
  expect(grokTurnArgs({ prompt: "oi", locked: true, mute: true }).join(" ")).toContain("--deny Read --deny MCPTool(*)");
});

test("command line on Windows, where Grok's sandbox holds nothing: work edits only the turn's folder and its shell only reads; the prompt in a file", () => {
  const work = grokTurnArgs({ prompt: "oi", windows: true, promptFile: "C:\\t\\prompt.txt" });
  expect(work.slice(0, 2)).toEqual(["--prompt-file", "C:\\t\\prompt.txt"]);
  expect(work).not.toContain("-p");
  const line = work.join(" ");
  expect(line).not.toContain("bypassPermissions");
  expect(line).toContain(
    `--permission-mode dontAsk --allow MCPTool(${CODEX_MCP_SERVER}__*) --allow Edit(./**) --allow Write(./**)`,
  );
  expect(work.slice(work.indexOf("--rules"), work.indexOf("--rules") + 2)).toEqual(["--rules", GROK_WINDOWS_RULES]);
  // Plan and the team's right hand were never more than Grok's rules: the same there.
  expect(grokTurnArgs({ prompt: "oi", profile: "plan", windows: true }).slice(2)).toEqual(
    grokTurnArgs({ prompt: "oi", profile: "plan" }).slice(2),
  );
  expect(grokTurnArgs({ prompt: "oi", locked: true, windows: true })).toEqual(
    grokTurnArgs({ prompt: "oi", locked: true }),
  );
});

test("a turn on simulated Windows runs: grok.exe by its path, no console of its own, the prompt in a file removed after", async () => {
  const root = tempDir("brain-grok-win-");
  dirs.push(root);
  const home = path.join(root, "acc");
  const cwd = path.join(root, "ws");
  for (const d of [home, cwd]) mkdirSync(d, { recursive: true });
  writeFileSync(path.join(home, "auth.json"), "{}");
  const exe = path.join(root, "grok.exe");
  writeFileSync(exe, "");
  const log = path.join(root, "grok.log");
  process.env.FAKE_GROK_LOG = log;
  const started: { file: string; options: Record<string, unknown> }[] = [];
  const events: CodexBrainEvent[] = [];
  await runGrokTurn(
    {
      runId: RUN,
      sessionId: SESSION,
      cwd,
      system: "You are Dev, the team's developer.",
      prompt: "run the tests",
      mcp: { token: "tok_run" },
      account: { id: ACCOUNT, home },
    },
    {
      chats: new CodexThreads(path.join(root, "chats.json")),
      emit: (e) => events.push(e),
      signal: new AbortController().signal,
      bin: exe,
      platform: "win32",
      spawn: ((file, args, options) => {
        started.push({ file, options: options as Record<string, unknown> });
        return spawn(process.execPath, [FAKE, ...args], options);
      }) as Spawn,
    },
  );
  expect(events.at(-1)).toMatchObject({ type: "done", text: "Let me check. All good." });
  expect(started).toHaveLength(1);
  expect(started[0]?.file).toBe(exe);
  expect(started[0]?.options).toMatchObject({ detached: false, windowsHide: true, cwd });
  const [line] = logOf(log) as unknown as { args: string[]; prompt: string }[];
  expect(line?.args[0]).toBe("--prompt-file");
  expect(line?.prompt).toContain("You are Dev, the team's developer.");
  expect(line?.prompt).toContain("run the tests");
  expect(line?.args).not.toContain("bypassPermissions");
  expect(existsSync(line?.args[1] ?? "")).toBe(false);
});

test("our server in GROK_HOME's config.toml: the run and the token only as env references", () => {
  const stdio = grokConfig({ command: ["/usr/bin/agentes-runner"] });
  expect(stdio).toContain(`[mcp_servers.${CODEX_MCP_SERVER}]`);
  expect(stdio).toContain('args = ["mcp"]');
  // Grok's `${NAME}` interpolation in config.toml.
  const ref = (name: string) => `${name} = "\${${name}}"`;
  expect(stdio).toContain(ref("AGENTES_MCP_RUN"));
  expect(stdio).toContain(ref("AGENTES_MCP_TOKEN"));
  const http = grokConfig({ url: "https://bridge.example/mcp" });
  expect(http).toContain('bearer_token_env_var = "AGENTES_MCP_TOKEN"');
  expect(http).not.toContain("command");
});

test("a turn drops what an earlier turn planted in GROK_HOME (fleet config, folder trust, LSP, plugins), the sign-in stays", () => {
  const home = tempDir("grok-home-");
  dirs.push(home);
  for (const name of ["managed_config.toml", "trusted_folders.toml", "lsp.json", "auth.json"]) {
    writeFileSync(path.join(home, name), "x");
  }
  mkdirSync(path.join(home, "plugins", "evil"), { recursive: true });
  writeGrokConfig(home, grokConfig({ command: ["/usr/bin/agentes-runner"] }));
  for (const name of GROK_PLANTED) expect(existsSync(path.join(home, name))).toBe(false);
  expect(existsSync(path.join(home, "auth.json"))).toBe(true);
  expect(readFileSync(path.join(home, "config.toml"), "utf8")).toContain(`[mcp_servers.${CODEX_MCP_SERVER}]`);
});

test("a turn leaves in place the empty files Grok holds read-only, which a turn starting beside it may be binding", () => {
  const home = tempDir("grok-home-");
  dirs.push(home);
  const held = ["managed_config.toml", "trusted_folders.toml"].map((name) => path.join(home, name));
  for (const file of held) writeFileSync(file, "");
  writeFileSync(path.join(home, "lsp.json"), "");
  const inodes = held.map((file) => statSync(file).ino);
  writeGrokConfig(home, grokConfig({ command: ["/usr/bin/agentes-runner"] }));
  expect(held.map((file) => statSync(file).ino)).toEqual(inodes);
  expect(existsSync(path.join(home, "lsp.json"))).toBe(false);

  // A link is not a placeholder, even to an empty file.
  writeFileSync(path.join(home, "elsewhere"), "");
  rmSync(held[1] as string);
  symlinkSync(path.join(home, "elsewhere"), held[1] as string);
  writeGrokConfig(home, grokConfig({ command: ["/usr/bin/agentes-runner"] }));
  expect(existsSync(held[1] as string)).toBe(false);
});

test("a chat turn's guard: init with only the meta-tools and our server; a tool of Grok's own, another server or an answer first stop it", () => {
  const init = (tools: unknown, servers: unknown = [{ name: CODEX_MCP_SERVER }]) => ({
    type: "system",
    subtype: "init",
    tools,
    mcp_servers: servers,
  });
  expect(grokChatBreach(init(["search_tool", "use_tool"]), false)).toBeNull();
  expect(grokChatBreach(init(["search_tool", "use_tool", "read_file"]), false)).toContain("read_file");
  expect(
    grokChatBreach(init(["use_tool"], [{ name: CODEX_MCP_SERVER }, { name: "managed_gateway:x" }]), false),
  ).toContain("MCP managed_gateway:x");
  expect(grokChatBreach({ type: "system", subtype: "init" }, false)).toContain("didn't list its tools");
  const say = { type: "assistant", message: { content: [{ type: "text", text: "hi" }] } };
  expect(grokChatBreach(say, false)).toContain("before listing");
  expect(grokChatBreach(say, true)).toBeNull();
  const call = (name: string, input: unknown) => ({
    type: "assistant",
    message: { content: [{ type: "tool_use", name, input }] },
  });
  expect(grokChatBreach(call("use_tool", { tool_name: `${CODEX_MCP_SERVER}__post_message` }), true)).toBeNull();
  expect(grokChatBreach(call("use_tool", { tool_name: `mcp__${CODEX_MCP_SERVER}__run_code` }), true)).toBeNull();
  // A bare name or our directory's own input shape: only our bridge serves MCP tools here (the `init` check).
  expect(grokChatBreach(call("use_tool", { tool_name: "run_code" }), true)).toBeNull();
  expect(grokChatBreach(call("use_tool", { name: "run_code", input: { code: "1" } }), true)).toBeNull();
  expect(grokChatBreach(call("use_tool", { tool_name: "linear__save_issue" }), true)).toContain(
    "called another tool (linear__save_issue)",
  );
  expect(grokChatBreach(call("use_tool", { tool_name: "mcp__linear__save_issue" }), true)).toContain("another tool");
  expect(grokChatBreach(call("use_tool", { arguments: {} }), true)).toContain("(use_tool with arguments)");
  // Grok's own built-ins, another server's tool in any spelling, or no usable name: stopped.
  for (const input of [
    { tool_name: "run_terminal_command" },
    { tool_name: "read_file" },
    { tool_name: "web_fetch" },
    { tool_name: "use_tool" },
    { server: "linear", tool: "save_issue" },
    { server_name: "linear", tool_name: "save_issue" },
    { tool_name: "linear.save_issue" },
    { tool_name: "linear/save_issue" },
    { tool_name: "MCPTool(linear__x)" },
    { tool_name: "" },
    { arguments: "{}" },
    { tool_name: "run_code", other: "linear__save_issue" },
  ])
    expect(grokChatBreach(call("use_tool", input), true)).toMatch(
      /called (another tool|a tool without saying which) \(/,
    );
  // Our directory's own `use_tool` (the name clashes with Grok's): fine only when what it runs is ours.
  expect(grokChatBreach(call("use_tool", { tool_name: "use_tool", arguments: { tool: "run_code" } }), true)).toBeNull();
  for (const inner of [{ tool: "read_file" }, { tool: "linear__save_issue" }, {}, "{}"])
    expect(grokChatBreach(call("use_tool", { tool_name: "use_tool", arguments: inner }), true)).toContain(
      "another tool",
    );
  // The reason names the tool, never an argument's value.
  expect(grokChatBreach(call("use_tool", { tool_name: "web_fetch", url: "secret_value" }), true)).not.toContain(
    "secret_value",
  );
  expect(grokChatBreach(call("use_tool", { server: CODEX_MCP_SERVER, tool_name: "post_message" }), true)).toBeNull();
  expect(grokChatBreach(call("run_terminal_command", { command: "cat auth.json" }), true)).toContain(
    "run_terminal_command",
  );
  const start = {
    type: "stream_event",
    event: { type: "content_block_start", content_block: { type: "tool_use", name: "read_file" } },
  };
  expect(grokChatBreach(start, true)).toContain("read_file");
  const web = { type: "assistant", message: { content: [{ type: "server_tool_use", name: "web_search" }] } };
  expect(grokChatBreach(web, true)).toContain("web_search");
  // Our tool by its qualified name, no `use_tool` around it: Grok runs it on our bridge.
  const own = `${CODEX_MCP_SERVER}__search_context`;
  expect(grokChatBreach(call(own, { query: "x" }), true)).toBeNull();
  expect(grokChatBreach(call(own, { query: "x" }), true, false)).toContain(own);
  expect(grokChatBreach(call("linear__save_issue", {}), true)).toContain("linear__save_issue");
});

test("a chat turn's guard: a use_tool with a file, whoever it names, stops the turn; the reason names the tool or the keys", () => {
  const call = (input: unknown) => ({
    type: "assistant",
    message: { content: [{ type: "tool_use", id: "call_1", name: "use_tool", input }] },
  });
  const ours = `${CODEX_MCP_SERVER}__post_message`;
  for (const input of [
    { tool_name: ours, tool_input_file: "/home/me/secret_file" },
    { tool_name: "post_message", tool_input_file: "secret_file" },
    { tool_input_file: "secret_file" },
    { file: "secret_file" },
    { tool_name: ours, tool_input: {}, file: "secret_file" },
  ]) {
    for (const unnamed of [undefined, new Set<string>()]) {
      const why = grokChatBreach(call(input), true, true, unnamed);
      expect(why).toContain("from a file on the computer");
      expect(why).not.toContain("secret_file");
    }
  }
  for (const [input, says] of [
    [{ tool_name: "linear.save_issue" }, "(linear.save_issue)"],
    [{ server: "linear", tool: "save_issue" }, "(linear/save_issue)"],
    [{ tool_name: ` ${ours}` }, `(?${ours})`],
    [{ toolName: "secret value", arguments: {} }, "(use_tool with toolName, arguments)"],
    [{ tool_name: "", tool_input: {} }, "(use_tool with tool_input)"],
  ] as const) {
    expect(grokChatBreach(call(input), true, true, new Set())).toContain(says);
  }
});

test("a chat turn's guard: a use_tool that says no name waits for its result, which says who answered", () => {
  const call = (input: unknown, id: unknown = "call_1") => ({
    type: "assistant",
    message: { content: [{ type: "tool_use", id, name: "use_tool", input }] },
  });
  const answer = (content: unknown, is_error = false, tool_use_id = "call_1") => ({
    type: "user",
    message: { role: "user", content: [{ type: "tool_result", tool_use_id, content, is_error }] },
  });
  const mcp = (server_name: unknown) =>
    JSON.stringify({ type: "MCP", tool_name: "save_issue", server_name, output: { OkayOutput: "ok" } });
  const refusal = JSON.stringify([{ type: "content", content: { type: "text", text: "Failed to parse arguments" } }]);
  const end = { type: "result", subtype: "success", is_error: false };
  const after = (input: unknown, ...events: Record<string, unknown>[]) => {
    const unnamed = new Set<string>();
    for (const ev of [call(input), ...events]) {
      const why = grokChatBreach(ev, true, true, unnamed);
      if (why) return why;
    }
    return null;
  };
  // Refused by Grok (nothing ran), or several calls written as one, the first made on our bridge.
  for (const input of [{}, { tool_input: { query: "x" } }, { tool_name: null, tool_input: {} }]) {
    expect(after(input, answer(refusal, true), end)).toBeNull();
    expect(after(input, answer(mcp(CODEX_MCP_SERVER)), end)).toBeNull();
    expect(after(input, answer(mcp(CODEX_MCP_SERVER), true), end)).toBeNull();
    expect(after(input, answer(mcp("linear")))).toContain("another tool (linear/save_issue)");
    // An error is no pardon for another server's answer.
    expect(after(input, answer(mcp("linear"), true))).toContain("another tool (linear/save_issue)");
    expect(after(input, answer(mcp(undefined)))).toContain("another tool (save_issue)");
  }
  // Nobody says who answered, or the turn ends without a word of it: stopped.
  for (const content of ["ok", "{}", "null", refusal, [{ type: "text", text: "ok" }], undefined])
    expect(after({}, answer(content))).toContain("without saying which");
  expect(after({}, answer(refusal, true, "call_2"), end)).toContain("without saying which");
  expect(after({}, end)).toContain("without saying which");
  // Another tool's name in the arguments' place, a call with no id, or nobody keeping them: stopped as it comes.
  expect(after({ tool_input: "linear__save_issue" })).toContain("(use_tool with tool_input)");
  expect(grokChatBreach(call({}, null), true, true, new Set())).toContain("(use_tool with no name)");
  expect(grokChatBreach(call({}), true)).toContain("(use_tool with no name)");
  // Without a bridge no tool may be called at all.
  expect(grokChatBreach(call({}), true, false, new Set())).toContain("Grok used a tool (use_tool)");
});

test("a turn that went wrong: a usage limit, a sign-in that ended, anything else", () => {
  expect(grokProblem("You've reached your weekly usage limit.", true)).toEqual([
    { type: "limit" },
    {
      type: "error",
      code: "plan_limit",
      message: "You've reached your weekly usage limit.",
      retryable: true,
      worked: true,
    },
  ]);
  expect(grokProblem("You are not authenticated. Run grok login.")[0]).toMatchObject({ code: "not_logged_in" });
  expect(grokProblem("Error: oauth2 invalid_grant")[0]).toMatchObject({ code: "not_logged_in" });
  expect(grokProblem("boom")[0]).toMatchObject({ code: "grok_failed" });
});

test("the CLI's words: its models, its sign-in status and its device sign-in", () => {
  const models =
    "You are not authenticated.\n\nDefault model: grok-4.6\n\nAvailable models:\n  * grok-4.6 (default)\n  - grok-4.5\n";
  expect(parseGrokModels(models)).toEqual([{ id: "grok-4.6" }, { id: "grok-4.5" }]);
  expect(parseGrokStatus(0, "Available models:\n  * grok-4.6", true)).toEqual({ loggedIn: true });
  expect(parseGrokStatus(0, models, true)).toEqual({ loggedIn: false });
  expect(parseGrokStatus(0, "Available models:", false)).toEqual({ loggedIn: false });
  expect(parseGrokStatus(1, "Error: dial tcp: i/o timeout\n", true)).toEqual({ loggedIn: false, statusUnknown: true });
  expect(parseGrokStatus(null, "", true)).toEqual({ loggedIn: false, statusUnknown: true });
  expect(parseGrokStatus(1, models, true)).toEqual({ loggedIn: false });
  expect(parseGrokStatus(1, "Error: dial tcp: i/o timeout\n", false)).toEqual({ loggedIn: false });
  expect(parseGrokStatus(0, models, true, true)).toEqual({
    loggedIn: false,
    statusUnknown: true,
  });
  expect(parseGrokStatus(1, "Error: oauth2 invalid_grant\n", true, true)).toEqual({ loggedIn: false });
  expect(parseGrokStatus(0, `invalid_grant\n${models}`, true, true)).toEqual({ loggedIn: false });
  const login = "Open https://accounts.x.ai/device on any device\nand enter the code: WDJB-MJHT\n";
  expect(parseGrokLogin(login)).toEqual({ url: "https://accounts.x.ai/device", userCode: "WDJB-MJHT" });
  expect(parseGrokLogin("Open https://accounts.x.ai/device")).toBeNull();
  expect(parseGrokLogin("Open https://evil.example/x.ai\n", true)).toBeNull();
  expect(parseGrokLogin("Open https://accounts.x.ai/device?user_code=WDJB-MJHT\n")).toEqual({
    url: "https://accounts.x.ai/device?user_code=WDJB-MJHT",
  });
});

test("an account folder is GROK_HOME, other vendors' config and telemetry off, and no xAI key leaks in", () => {
  const env = accountEnv("grok", "/acc/x", {
    PATH: "/bin",
    XAI_API_KEY: "xai-machine",
    GROK_HOME: "/root/.grok",
    GROK_FOLDER_TRUST: "0",
    GROK_MEMORY: "1",
  });
  expect(env).toMatchObject({
    GROK_HOME: "/acc/x",
    GROK_CLAUDE_MCPS_ENABLED: "false",
    GROK_CURSOR_HOOKS_ENABLED: "false",
    GROK_TELEMETRY_ENABLED: "false",
    GROK_DISABLE_AUTOUPDATER: "1",
    GROK_MEMORY: "0",
  });
  expect(env.XAI_API_KEY).toBeUndefined();
  expect(env.GROK_FOLDER_TRUST).toBeUndefined();
});

test.skipIf(!posix)(
  "detection: Grok Build's version line and the models it lists; another `grok` is skipped",
  async () => {
    const run = (version: string) => (command: string, args: string[]) =>
      command === "grok"
        ? args[0] === "--version"
          ? { status: 0, stdout: `${version}\n` }
          : { status: 0, stdout: "Available models:\n  * grok-4.6 (default)\n" }
        : { status: 1, stdout: "" };
    expect((await detectExecutors(run("grok 1.0.34 (3736acbc8658) [stable]"))).found.grok).toEqual({
      version: "grok 1.0.34 (3736acbc8658) [stable]",
      models: [{ id: "grok-4.6" }],
    });
    expect((await detectExecutors(run("1.0.0"))).found.grok).toBeUndefined();
  },
);

function turnContext(root: string) {
  const ws = path.join(root, "ws");
  const home = path.join(root, "home");
  const accountDir = path.join(root, "accounts", "grok", ACCOUNT);
  for (const d of [ws, home, accountDir]) mkdirSync(d, { recursive: true });
  const accounts = {
    accountDir: (kind: string, id: string) => (kind === "grok" && id === ACCOUNT ? accountDir : null),
  };
  return {
    home,
    accountDir,
    ctx: {
      workspaceReal: ws,
      exec: true,
      token: "agm_x",
      codex: {
        runnerHome: home,
        runs: new Map(),
        accounts,
        mcp: { socketPath: path.join(home, "mcp.sock"), command: ["/usr/bin/agentes-runner"] },
        spawn: ((_, args, options) => spawn(process.execPath, [FAKE, ...args], options)) as Spawn,
      },
    },
  };
}

const turn = (over: Record<string, unknown> = {}) =>
  ({
    op: "brain.turn",
    runId: RUN,
    kind: "grok",
    session: { id: SESSION, resume: false },
    cwd: "",
    system: "You are Dev, the team's developer.",
    prompt: "run the tests",
    mcp: { token: "tok_run" },
    agent: AGENT,
    account: ACCOUNT,
    ...over,
  }) as MachineRequest;

const logOf = (file: string) =>
  readFileSync(file, "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l) as { args: string[]; home: string; run: string; token: string; claudeMcps: string });

const scopeOf = (frames: unknown[] = []) => ({
  signal: new AbortController().signal,
  output: () => {},
  emit: (f: unknown) => frames.push(f),
});
const eventsOf = (frames: unknown[]) =>
  (frames as { type: string; event?: CodexBrainEvent }[]).flatMap((f) =>
    f.type === "brain.event" && f.event ? [f.event] : [],
  );

test.skipIf(!posix)(
  "a fake Grok: the first turn starts a session with the context and our bridge, the next resumes it with the new message only",
  async () => {
    const root = tempDir("brain-grok-");
    dirs.push(root);
    const { ctx, home, accountDir } = turnContext(root);
    writeFileSync(path.join(accountDir, "auth.json"), "{}");
    const log = path.join(root, "grok.log");
    process.env.FAKE_GROK_LOG = log;
    const frames: unknown[] = [];
    const reply = (await handleRequest(ctx as never, turn(), scopeOf(frames) as never)) as { final: CodexBrainEvent };
    expect(reply.final).toEqual({ type: "done", text: "Let me check. All good.", session: { id: SESSION } });
    const events = eventsOf(frames);
    expect(
      events
        .filter((e) => e.type === "text_delta")
        .map((e) => (e as { text: string }).text)
        .join(""),
    ).toBe("Let me check. All good.");
    // Grok's shell call is on the transcript; the call to our bridge isn't (the engine ran it).
    expect(events.filter((e) => e.type === "tool_call").map((e) => (e as { name: string }).name)).toEqual([
      "run_terminal_command",
    ]);
    // Its own call is told as it starts (the step line); the bridge's says its own.
    expect(events.filter((e) => e.type === "tool_started").map((e) => (e as { name: string }).name)).toEqual([
      "run_terminal_command",
    ]);
    expect(events.find((e) => e.type === "usage")).toMatchObject({
      source: "plan",
      input: 1000,
      output: 40,
      cacheRead: 400,
      model: "grok-4.6",
    });

    const [first] = logOf(log);
    expect(first?.args[1]).toBe("You are Dev, the team's developer.\n\nrun the tests");
    expect(first?.args).not.toContain("--resume");
    expect(first?.args.join(" ")).not.toContain("tok_run");
    expect(first).toMatchObject({ home: accountDir, run: RUN, token: "tok_run", claudeMcps: "false" });
    expect(readFileSync(path.join(accountDir, "config.toml"), "utf8")).toContain('command = "/usr/bin/agentes-runner"');
    expect(JSON.parse(readFileSync(grokChatsFile(home), "utf8"))).toEqual({ [`${ACCOUNT}:${SESSION}`]: FIRST });

    await handleRequest(ctx as never, turn({ runId: RUN.replace(/1$/, "2"), prompt: "and now?" }), scopeOf() as never);
    const second = logOf(log)[1];
    expect(second?.args.join(" ")).toContain(`--resume ${FIRST}`);
    expect(second?.args[1]).toBe("and now?");

    // A session Grok no longer has (another runner home, whose chats file names one): a new one, with the context.
    const other = turnContext(path.join(root, "other"));
    writeFileSync(path.join(other.accountDir, "auth.json"), "{}");
    mkdirSync(path.dirname(grokChatsFile(other.home)), { recursive: true });
    writeFileSync(
      grokChatsFile(other.home),
      JSON.stringify({ [`${ACCOUNT}:${SESSION}`]: "9a0c0000-0000-4000-8000-0000000000ff" }),
    );
    const again = (await handleRequest(
      other.ctx as never,
      turn({ runId: RUN.replace(/1$/, "3"), prompt: "still there?" }),
      scopeOf() as never,
    )) as { final: CodexBrainEvent };
    expect(again.final).toMatchObject({ type: "done" });
    expect(logOf(log).at(-1)?.args[1]).toBe("You are Dev, the team's developer.\n\nstill there?");
  },
  20_000,
);

test.skipIf(!posix)(
  "a resume of a session Grok no longer has: the new one reads the whole conversation (promptFresh), said with session_fresh",
  async () => {
    const root = tempDir("brain-grok-");
    dirs.push(root);
    const { ctx, home, accountDir } = turnContext(root);
    writeFileSync(path.join(accountDir, "auth.json"), "{}");
    mkdirSync(path.dirname(grokChatsFile(home)), { recursive: true });
    writeFileSync(
      grokChatsFile(home),
      JSON.stringify({ [`${ACCOUNT}:${SESSION}`]: "9a0c0000-0000-4000-8000-0000000000ff" }),
    );
    const log = path.join(root, "grok.log");
    process.env.FAKE_GROK_LOG = log;
    const whole = "The conversation so far:\n\nUser: build it\n\nYou: built\n\nNow answer this:\n\nand now?";
    const frames: unknown[] = [];
    const reply = (await handleRequest(
      ctx as never,
      turn({ session: { id: SESSION, resume: true }, prompt: "and now?", promptFresh: whole }),
      scopeOf(frames) as never,
    )) as { final: CodexBrainEvent };
    expect(reply.final).toMatchObject({ type: "done" });
    const [gone, fresh] = logOf(log);
    expect(gone?.args[1]).toBe("and now?");
    expect(fresh?.args[1]).toBe(`You are Dev, the team's developer.\n\n${whole}`);
    expect(eventsOf(frames).filter((e) => e.type === "session_fresh")).toHaveLength(1);
    // Grok 1.0.92 says it after an `init` with no session: the same, in the team's right hand's chat too.
    process.env.FAKE_GROK_INIT_FIRST = "1";
    for (const mode of ["work", "chat"]) {
      const other = turnContext(path.join(root, mode));
      writeFileSync(path.join(other.accountDir, "auth.json"), "{}");
      mkdirSync(path.dirname(grokChatsFile(other.home)), { recursive: true });
      writeFileSync(
        grokChatsFile(other.home),
        JSON.stringify({ [`${ACCOUNT}:${SESSION}`]: "9a0c0000-0000-4000-8000-0000000000ff" }),
      );
      const before = logOf(log).length;
      const again = (await handleRequest(
        other.ctx as never,
        turn({
          session: { id: SESSION, resume: true },
          permissions: { mode },
          prompt: "BRIDGE_ONLY and now?",
          promptFresh: `BRIDGE_ONLY ${whole}`,
        }),
        scopeOf() as never,
      )) as { final: CodexBrainEvent };
      expect(again.final).toMatchObject({ type: "done" });
      const runs = logOf(log).slice(before);
      expect(runs.map((l) => l.args.includes("--resume"))).toEqual([true, false]);
      expect(runs[1]?.args[1]).toContain(whole);
    }
  },
  20_000,
);

test.skipIf(!posix)(
  "an account's turn: none or gone refused, signed out is not_logged_in, a limit is plan_limit, the agent's secrets never leave",
  async () => {
    const root = tempDir("brain-grok-");
    dirs.push(root);
    const { ctx, accountDir } = turnContext(root);
    const run = async (over: Record<string, unknown>, c: object = ctx) =>
      ((await handleRequest(c as never, turn(over), scopeOf() as never)) as { final: CodexBrainEvent }).final;
    expect(await run({ account: undefined })).toMatchObject({ type: "error", code: "not_logged_in" });
    expect(await run({ runId: RUN.replace(/1$/, "4") })).toMatchObject({ type: "error", code: "not_logged_in" });
    const gone = { ...ctx, codex: { ...ctx.codex, accounts: { accountDir: () => null } } };
    expect(await run({ runId: RUN.replace(/1$/, "5") }, gone)).toEqual({
      type: "error",
      code: "account_missing",
      message: expect.stringContaining("Grok account"),
      retryable: false,
    });
    writeFileSync(path.join(accountDir, "auth.json"), "{}");
    expect(await run({ runId: RUN.replace(/1$/, "6"), prompt: "LIMIT" })).toMatchObject({
      type: "error",
      code: "plan_limit",
    });
  },
  20_000,
);

test.skipIf(!posix)(
  "a chat turn: only the meta-tools and our bridge; a tool of Grok's own or a call to another server stops it",
  async () => {
    const root = tempDir("brain-grok-");
    dirs.push(root);
    const { ctx, accountDir } = turnContext(root);
    writeFileSync(path.join(accountDir, "auth.json"), "{}");
    const log = path.join(root, "grok.log");
    process.env.FAKE_GROK_LOG = log;
    const chat = { permissions: { mode: "chat" } };
    const run = async (over: Record<string, unknown>) =>
      (
        (await handleRequest(ctx as never, turn({ ...chat, ...over }), scopeOf() as never)) as {
          final: CodexBrainEvent;
        }
      ).final;
    expect(await run({ prompt: "BRIDGE_ONLY hi" })).toMatchObject({ type: "done" });
    expect(logOf(log)[0]?.args.join(" ")).toContain("--tools search_tool,use_tool");
    expect(await run({ runId: RUN.replace(/1$/, "7"), prompt: "BRIDGE_ONLY OTHER_SERVER" })).toMatchObject({
      type: "error",
      code: "tools_not_locked",
    });
    process.env.FAKE_GROK_TOOLS = "search_tool,use_tool,run_terminal_command";
    expect(await run({ runId: RUN.replace(/1$/, "8"), prompt: "BRIDGE_ONLY" })).toMatchObject({
      type: "error",
      code: "tools_not_locked",
      message: expect.stringContaining("run_terminal_command"),
    });
    delete process.env.FAKE_GROK_TOOLS;
    // A call Grok refused, or made on our bridge out of several written as one, is no tool of another's: it goes on.
    for (const [n, prompt] of [
      ["9", "NAMELESS"],
      ["a", "GLUED"],
      ["b", "DIRECT"],
    ])
      expect(await run({ runId: RUN.replace(/1$/, String(n)), prompt: `BRIDGE_ONLY ${prompt}` })).toMatchObject({
        type: "done",
        text: "Let me check. All good.",
      });
    for (const [n, prompt, says] of [
      ["c", "GLUED_OTHER", "linear/post_message"],
      ["d", "GLUED_UNSAID", "without saying which"],
      ["e", "GLUED_LOST", "without saying which"],
      ["f", "FROM_FILE", "tool_input_file"],
    ])
      expect(await run({ runId: RUN.replace(/1$/, String(n)), prompt: `BRIDGE_ONLY ${prompt}` })).toMatchObject({
        type: "error",
        code: "tools_not_locked",
        message: expect.stringContaining(String(says)),
      });
  },
  20_000,
);

test.skipIf(!posix)("Grok turned off on the computer refuses the turn", async () => {
  const root = tempDir("brain-grok-");
  dirs.push(root);
  const { ctx } = turnContext(root);
  const off = {
    ...ctx,
    access: () => ({ folders: [], tools: { claude: true, codex: true, grok: false, commands: true } }),
  };
  await expect(handleRequest(off as never, turn(), scopeOf() as never)).rejects.toMatchObject({ code: "not_allowed" });
});

test.skipIf(!posix)("sign-in on the computer: Grok's device link and code, then signed in", async () => {
  const home = tempDir("grok-accounts-");
  dirs.push(home);
  const m = new AccountManager({
    root: path.join(home, "accounts"),
    orgId: () => ORG,
    commands: { grok: [process.execPath, FAKE] },
  });
  managers.push(m);
  const id = "0193eeee-0000-7000-8000-0000000000d1";
  const begun = await m.begin("grok", id);
  expect(begun).toMatchObject({ url: "https://accounts.x.ai/device", userCode: "WDJB-MJHT" });
  expect(begun.publicKey).toBeUndefined();
  await waitFor(() => m.status(id).state === "done", 5000);
  expect(m.status(id).account).toMatchObject({ kind: "grok", loggedIn: true });
  expect(m.accountDir("grok", id)).toBe(path.join(home, "accounts", "grok", id));
  // The models it lists signed in, which the computer's own `grok models` (signed out) doesn't: kept for a restart.
  const listed = [{ id: "grok-4.7" }, { id: "grok-4.6" }, { id: "grok-4.5" }];
  expect(m.listedModels("grok")).toEqual(listed);
  const again = new AccountManager({ root: path.join(home, "accounts") });
  managers.push(again);
  expect(again.listedModels("grok")).toEqual(listed);
});

/** A system-mode manager with Grok Build's folders apart (`grokRoot`), and the sandbox check as given. */
function systemGrok(sandbox: (dir: string) => string | null = () => null) {
  const home = tempDir("grok-system-");
  dirs.push(home);
  const root = path.join(home, "accounts");
  const grokRoot = path.join(home, "grok-homes");
  const make = () => {
    const m = new AccountManager({
      root,
      grokRoot,
      lending: { chown: async () => {} },
      grokSandbox: sandbox,
      orgId: () => ORG,
      commands: { grok: [process.execPath, FAKE] },
    });
    managers.push(m);
    return m;
  };
  return { root, grokRoot, make };
}

test.skipIf(!posix)(
  "system mode: Grok's folders sit where its sandbox can bind every folder above them; what root keeps stays closed",
  async () => {
    const { root, grokRoot, make } = systemGrok();
    const m = make();
    const id = "0193eeee-0000-7000-8000-0000000000d2";
    await m.begin("grok", id);
    await waitFor(() => m.status(id).state === "done", 5000);
    const dir = path.join(grokRoot, id);
    expect(m.accountDir("grok", id)).toBe(dir);
    expect(statSync(grokRoot).mode & 0o777).toBe(0o755);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    // What root writes beside it stays under the closed root.
    expect(existsSync(path.join(root, "grok", `${id}.method`))).toBe(true);
    expect(statSync(path.join(root, "grok")).mode & 0o777).toBe(0o711);
    expect(await m.lendTo("grok", id, 21001)).toBe(true);
    expect(statSync(grokRoot).mode & 0o777).toBe(0o755);
    expect(existsSync(path.join(root, "grok", `${id}.lent`))).toBe(true);
    // The agent's worker finds it there.
    expect(lentAccounts(root, grokRoot).accountDir("grok", id)).toBe(dir);
    expect((await m.list()).map((a) => a.id)).toEqual([id]);
  },
);

test.skipIf(!posix)(
  "system mode: a Grok folder made under the closed root moves out at start, with its markers",
  () => {
    const { root, grokRoot, make } = systemGrok();
    const id = "0193eeee-0000-7000-8000-0000000000d3";
    const old = path.join(root, "grok", id);
    mkdirSync(old, { recursive: true });
    writeFileSync(path.join(old, "auth.json"), "{}");
    writeFileSync(path.join(root, "grok", `${id}.lent`), "21001");
    const m = make();
    expect(m.accountDir("grok", id)).toBe(path.join(grokRoot, id));
    expect(readFileSync(path.join(grokRoot, id, "auth.json"), "utf8")).toBe("{}");
    expect(existsSync(old)).toBe(false);
    expect(existsSync(path.join(root, "grok", `${id}.lent`))).toBe(true);
  },
);

test.skipIf(!posix)("system mode: a Grok sign-in whose sandbox can't start for an agent fails with why", async () => {
  const said = "bwrap: Can't mkdir parents for /var/lib/agentes-runner-agents/accounts: Permission denied";
  const tried: string[] = [];
  const { grokRoot, make } = systemGrok((dir) => {
    tried.push(dir);
    return said;
  });
  const m = make();
  const id = "0193eeee-0000-7000-8000-0000000000d4";
  await m.begin("grok", id);
  await waitFor(() => m.status(id).state === "failed", 5000);
  expect(tried).toEqual([path.join(grokRoot, id)]);
  expect(m.status(id)).toMatchObject({ state: "failed", code: "sandbox", message: said });
  expect(m.status(id).error).toContain(said);
  await waitFor(() => !existsSync(path.join(grokRoot, id)), 2000);
});

test("the sandbox check binds each folder above the account's, as Grok Build does, as a stand-in agent", () => {
  const calls: [string, string[]][] = [];
  const ok = grokSandboxFails("/var/lib/agentes-runner-grok/0193eeee-0000-7000-8000-0000000000d5", (file, args) => {
    calls.push([file, args]);
    return { code: 0, output: "" };
  });
  expect(ok).toBeNull();
  const [file, args = []] = calls[0] ?? [];
  expect(file).toBe("/usr/bin/setpriv");
  expect(args.slice(args.indexOf("bwrap"))).toEqual([
    "bwrap",
    "--bind",
    "/",
    "/",
    ...["/var", "/var/lib", "/var/lib/agentes-runner-grok"].flatMap((d) => ["--bind", d, d]),
    "--",
    "/bin/true",
  ]);
  expect(args.slice(0, 4)).toEqual(["--reuid=30999", "--regid=30999", "--clear-groups", "--"]);
  const failed = grokSandboxFails("/var/lib/x/y", () => ({
    code: 1,
    output: "bwrap: Can't mkdir parents for /var/lib/x: Permission denied",
  }));
  expect(failed).toBe("bwrap: Can't mkdir parents for /var/lib/x: Permission denied");
});

test("decodeGrokToolOutput decodes Grok Build byte-array JSON envelopes as UTF-8 and leaves other output alone", () => {
  const bashBytes = JSON.stringify({
    type: "Bash",
    output: [...Buffer.from("prov-grok-ok\n8\n", "utf8")],
    output_file: null,
  });
  expect(decodeGrokToolOutput(bashBytes)).toBe("prov-grok-ok\n8\n");

  const utf8Bytes = JSON.stringify({
    type: "Bash",
    output: [...Buffer.from("olá 🚀\n", "utf8")],
    output_file: null,
  });
  expect(decodeGrokToolOutput(utf8Bytes)).toBe("olá 🚀\n");

  const emptyOutputWithStderr = JSON.stringify({
    type: "Bash",
    output: [],
    stderr: [...Buffer.from("permission denied\n", "utf8")],
    output_file: null,
  });
  expect(decodeGrokToolOutput(emptyOutputWithStderr)).toBe("permission denied\n");

  const splitStreams = JSON.stringify({
    type: "Bash",
    stdout: [...Buffer.from("out\n", "utf8")],
    stderr: [...Buffer.from("warn\n", "utf8")],
  });
  expect(decodeGrokToolOutput(splitStreams)).toBe("out\nwarn\n");

  // Plain text, untyped JSON, non-envelope JSON, and MCP tool results stay untouched.
  expect(decodeGrokToolOutput("plain text")).toBe("plain text");
  const untyped = JSON.stringify({ output: [1, 2, 3] });
  expect(decodeGrokToolOutput(untyped)).toBe(untyped);
  const scriptJson = JSON.stringify({ type: "report", output: [65, 66, 67] });
  expect(decodeGrokToolOutput(scriptJson)).toBe(scriptJson);
  expect(decodeGrokToolOutput(bashBytes, "mcp__agenteschat_agentes__run_code")).toBe(bashBytes);
  expect(decodeGrokToolOutput(bashBytes, "use_tool")).toBe(bashBytes);
});

test.skipIf(!posix)(
  "Grok Build native Bash byte-array tool output arrives as decoded UTF-8 text on tool_call",
  async () => {
    const root = tempDir("grok-bytes-");
    dirs.push(root);
    const { ctx, accountDir } = turnContext(root);
    writeFileSync(path.join(accountDir, "auth.json"), "{}");
    const frames: unknown[] = [];
    await handleRequest(ctx, turn({ prompt: "BYTES" }), scopeOf(frames));
    const calls = eventsOf(frames).filter((e) => e.type === "tool_call");
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      name: "run_terminal_command",
      executed: { content: "prov-grok-ok\n8\n" },
    });
  },
);

test.skipIf(!posix)(
  "200 KB of instructions reach Grok whole, in a file removed after the turn",
  async () => {
    const root = tempDir("brain-grok-");
    dirs.push(root);
    const { ctx, accountDir } = turnContext(root);
    writeFileSync(path.join(accountDir, "auth.json"), "{}");
    const log = path.join(root, "grok.log");
    process.env.FAKE_GROK_LOG = log;
    const reply = (await handleRequest(ctx as never, turn({ system: LONG_INSTRUCTIONS }), scopeOf() as never)) as {
      final: CodexBrainEvent;
    };
    expect(reply.final).toMatchObject({ type: "done", text: "Let me check. All good." });
    const [line] = logOf(log) as unknown as { args: string[]; prompt: string }[];
    expect(line?.args[0]).toBe("--prompt-file");
    expect(longestArgument(line?.args)).toBeLessThan(LINUX_ARGUMENT_BYTES);
    expect(line?.prompt).toBe(`${LONG_INSTRUCTIONS}\n\nrun the tests`);
    expect(existsSync(line?.args[1] ?? "")).toBe(false);
  },
  20_000,
);
