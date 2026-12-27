import { type ChildProcess, spawn } from "node:child_process";
import type { EventEmitter } from "node:events";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { ARGUMENT_MAX_BYTES } from "@agenteschat/adapters/argument-limit";
import type { CommandProfile } from "@agenteschat/adapters/command-policy";
import type { AgentScope, BrainEffort } from "@agenteschat/adapters/machine-protocol";
import { freshPromptOf, isAccountId } from "@agenteschat/adapters/machine-protocol";
import {
  ACCOUNT_MISSING_MESSAGE,
  ACCOUNT_SIGNED_OUT,
  type AccountFolders,
  type AccountGrant,
  accountEnv,
  accountSignIn,
  withoutContainers,
  withoutSignIns,
} from "./accounts";
import { ClaudeStreamParser, LIMIT_TEXT } from "./brain";
import {
  type CodexBrainEvent,
  CodexThreads,
  chatFolder,
  codexProfileOf,
  codexThreadKey,
  forgetAnswer,
  type SpokenAnswer,
} from "./brain-codex";
import { ConsoleDecoder } from "./console-text";
import { RunnerError } from "./errors";
import { killTree } from "./exec";
import { cliSpawn, GROK_BIN } from "./executors";
import { CLI_TOOL_TIMEOUT_MS, CODEX_MCP_ENV, CODEX_MCP_SERVER, redactDeep, toolLabel } from "./mcp";
import { resolveForAgent } from "./paths";
import type { Spawn } from "./scope-gate";
import { agentSecrets } from "./secrets";
import { turnZoneEnv } from "./turn-zone";

/**
 * The Grok branch of `brain.turn` (protocol 43, ADR 0142): one agent turn as one run of xAI's Grok Build CLI
 * (`grok -p --output-format streaming-messages-json`), whose lines are Claude Code's `stream-json` shape and go through
 * the same parser. Flags as `grok --help` and Grok Build 1.0.34's docs (`docs/user-guide/14-headless-mode.md`, `18-sandbox.md`,
 * `22-permissions-and-safety.md`) list them, read 2026-11-04.
 *
 * - Always an account: `GROK_HOME` is the account's folder (its `auth.json`), and its `config.toml` holds our MCP
 *   server alone, rewritten when it differs. Every value that changes per turn (the run, the token) reaches the
 *   server through the env, so the account's turns of several agents share one file. No account (the computer's own
 *   `~/.grok`): refused, our bridge would have to go into the person's own config.
 * - The chat: `system`/`init` names Grok's session (`session_id`); our session → that session lives in
 *   `<runner home>/brain/grok-chats.json` (per account). The first turn of a chat leads its prompt with the engine's
 *   context, whole; a runner that lost it, or a resume Grok can't find, starts a new chat with it again. Linux
 *   refuses an argument of 128 KiB or more (`E2BIG`), so a prompt past `ARGUMENT_MAX_BYTES` goes in a file
 *   (`--prompt-file`), as every prompt does on Windows.
 * - ADR 0053 §3: `work` is `--permission-mode bypassPermissions` inside Grok's `workspace` sandbox (writes in the
 *   turn's folder only); `plan` is `dontAsk` (read-only tools and our bridge) with edits denied. Every turn runs in a
 *   sandbox profile, which also keeps it off Grok's shared leader process.
 * - Windows (protocol 82, ADR 0142 §10): Grok's sandbox is unix-only (`xai-grok-sandbox`'s `apply` is a no-op there),
 *   so `work` is `dontAsk` too: its edit tools write only in the turn's folder, its shell runs only Grok's read-only
 *   commands, and every other command goes through our tools (`run_code`). The prompt goes in a file
 *   (`--prompt-file`): a Windows command line holds 32,767 characters.
 * - `chat` (the team's right hand, ADR 0137 §4): built-in tools down to the MCP meta-tools (`search_tool`, `use_tool`),
 *   every built-in Grok documents also denied, no subagents, web or plan mode, nothing read from the computer, in an
 *   empty folder with none of the agent's secrets. `grokChatBreach` kills the turn on an `init` listing anything else, a
 *   server but ours, an answer before `init`, or a call that isn't to our bridge.
 * - Our bridge's calls (`use_tool` / `search_tool`) are not repeated as `tool_call`: the engine ran them. Grok's own
 *   tools are, as what the turn tried. Usage is the plan's (`source: "plan"`).
 * - No live steering: `-p` takes nothing mid-turn (`brain.steer` answers `unsupported`).
 */

const KILL_GRACE_MS = 5000;

/** `brain.turn` with `kind: "grok"`. */
export interface GrokBrainTurnRequest {
  runId: string;
  kind: "grok";
  /** The zone of the turn's "Now" (`turnZoneEnv`). */
  timeZone?: string;
  session: { id: string; resume: boolean };
  cwd?: string;
  model?: string;
  system: string;
  prompt: string;
  /** `FRESH_PROMPT_PROTOCOL`: the turn as a new session reads it (`freshPromptOf`). */
  promptFresh?: string;
  mcp: { token: string; url?: string; tools?: string };
  agent?: AgentScope;
  account?: string;
  effort?: BrainEffort;
  permissions?: { mode?: "plan" | "work" | "chat" };
  keepAlive?: boolean;
}

/** Where our session → Grok session ids live in the runner home. */
export const grokChatsFile = (runnerHome: string) => path.join(runnerHome, "brain", "grok-chats.json");

/** The env name our bridge's run id comes through (`agentes-runner mcp` with no `--run` reads it). */
export const GROK_RUN_ENV = "AGENTES_MCP_RUN";

/** The tools Grok Build keeps for MCP whatever `--tools` says: they reach our bridge by its qualified names. */
export const GROK_META_TOOLS: readonly string[] = ["search_tool", "use_tool"];

/**
 * Every built-in tool Grok Build 1.0.34 documents, denied in a `chat` turn on top of `--tools` that lists only the
 * meta-tools (its shell's id is spelled both ways in its docs). `Agent` blocks its subagents. A name a version
 * doesn't know is ignored by it; one it adds that these miss stops the turn at `init` (`grokChatBreach`).
 */
export const GROK_CHAT_DENIED = [
  "run_terminal_cmd",
  "run_terminal_command",
  "get_command_or_subagent_output",
  "read_file",
  "search_replace",
  "write_file",
  "edit_file",
  "grep",
  "list_dir",
  "web_search",
  "web_fetch",
  "x_search",
  "code_interpreter",
  "todo_write",
  "spawn_subagent",
  "memory_search",
  "Agent",
] as const;

/**
 * `$GROK_HOME/config.toml` with our server alone (TOML; a JSON string is a TOML basic string): stdio (`agentes-runner
 * mcp`, the run, token, socket and home from the env) or the bridge's URL with the token as a bearer from the env.
 */
export function grokConfig(input: { command?: string[]; url?: string }): string {
  const q = JSON.stringify;
  const key = `mcp_servers.${CODEX_MCP_SERVER}`;
  const timeouts = ["startup_timeout_sec = 60", `tool_timeout_sec = ${CLI_TOOL_TIMEOUT_MS / 1000}`];
  if (input.url) {
    return [`[${key}]`, `url = ${q(input.url)}`, `bearer_token_env_var = ${q(CODEX_MCP_ENV[0])}`, ...timeouts, ""].join(
      "\n",
    );
  }
  const [command, ...args] = input.command ?? [];
  const names = [...CODEX_MCP_ENV, GROK_RUN_ENV];
  return [
    `[${key}]`,
    `command = ${q(command ?? "agentes-runner")}`,
    `args = ${q([...args, "mcp"])}`,
    ...timeouts,
    "",
    `[${key}.env]`,
    ...names.map((name) => `${name} = ${q(`\${${name}}`)}`),
    "",
  ].join("\n");
}

/**
 * What a turn could plant in `GROK_HOME` (the `workspace` sandbox lets its shell write there, and an account's turns
 * of several agents and Lodi share it) that a later turn would load as trusted, outside every tool and the chat guard:
 * a fleet config with hooks, MCP servers and plugins, the folder-trust store, user LSP servers and auto-trusted user
 * plugins (Grok Build 1.0.34's docs `10-hooks.md`, `26-config-reference.md`, `05-configuration.md`, `09-plugins.md`).
 * Removed before every turn, except an empty one of `GROK_HELD`. Its `hooks/` the sandbox itself keeps read-only, and
 * `requirements.toml` only counts signed.
 */
export const GROK_PLANTED = ["managed_config.toml", "trusted_folders.toml", "lsp.json", "plugins"] as const;

/**
 * The ones Grok Build (1.0.70, on Linux) creates empty to hold them read-only in its `workspace` sandbox. Removing one
 * while another turn of the same account is starting stops that turn with a sandbox error; empty, it carries nothing.
 */
const GROK_HELD = new Set<string>(["managed_config.toml", "trusted_folders.toml"]);

/** A regular file with nothing in it, without following a link. */
function isEmptyFile(file: string) {
  const stat = lstatSync(file, { throwIfNoEntry: false });
  return stat?.isFile() === true && stat.size === 0;
}

/**
 * Writes `<home>/config.toml` (written whole, then renamed) when it isn't that already, after dropping `GROK_PLANTED`.
 */
export function writeGrokConfig(home: string, text: string) {
  for (const name of GROK_PLANTED) {
    const planted = path.join(home, name);
    if (GROK_HELD.has(name) && isEmptyFile(planted)) continue;
    rmSync(planted, { recursive: true, force: true });
  }
  const file = path.join(home, "config.toml");
  try {
    if (readFileSync(file, "utf8") === text) return;
  } catch {
    // not there yet
  }
  mkdirSync(home, { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, text, { mode: 0o600 });
  renameSync(tmp, file);
}

/** What a Windows `work` turn is told about its own tools there (`--rules`). */
export const GROK_WINDOWS_RULES =
  "On this Windows computer your own shell runs only read-only commands and your edit tools write only inside the working folder. Run any other command with the run_code tool.";

/** `--effort`: Grok's canonical levels, `xhigh` and `max` as `high` (a model accepts only the levels its menu has). */
const grokEffort = (effort?: BrainEffort) => (effort === "xhigh" || effort === "max" ? "high" : effort);

/** The `grok` arguments for one turn. */
export function grokTurnArgs(input: {
  prompt: string;
  chat?: string;
  model?: string;
  effort?: BrainEffort;
  profile?: CommandProfile;
  /** The team's right hand: the meta-tools alone. */
  locked?: boolean;
  /** Not even our bridge's tools. */
  mute?: boolean;
  /** On Windows, where Grok's sandbox holds nothing: `work` keeps to Grok's permission rules. */
  windows?: boolean;
  /** The file the prompt was written to, instead of `-p` (Windows, and a prompt too long for an argument). */
  promptFile?: string;
}): string[] {
  const ours = `MCPTool(${CODEX_MCP_SERVER}__*)`;
  const effort = grokEffort(input.effort);
  return [
    ...(input.promptFile ? ["--prompt-file", input.promptFile] : ["-p", input.prompt]),
    "--output-format",
    "streaming-messages-json",
    "--include-partial-messages",
    "--sandbox",
    "workspace",
    ...(input.locked
      ? [
          "--tools",
          GROK_META_TOOLS.join(","),
          "--disallowed-tools",
          GROK_CHAT_DENIED.join(","),
          "--no-subagents",
          "--disable-web-search",
          "--no-plan",
          "--permission-mode",
          "dontAsk",
          // `use_tool` also takes a call from a file (`GROK_FILE_FORMS`), which Grok reads under this rule.
          "--deny",
          "Read",
          ...(input.mute ? ["--deny", "MCPTool(*)"] : ["--allow", ours]),
        ]
      : input.profile === "plan"
        ? ["--permission-mode", "dontAsk", "--allow", ours, "--deny", "Edit", "--deny", "Write", "--no-plan"]
        : input.windows
          ? [
              "--permission-mode",
              "dontAsk",
              "--allow",
              ours,
              "--allow",
              "Edit(./**)",
              "--allow",
              "Write(./**)",
              "--allow",
              "WebFetch",
              "--no-plan",
              "--rules",
              GROK_WINDOWS_RULES,
            ]
          : ["--permission-mode", "bypassPermissions", "--no-plan"]),
    ...(input.model ? ["--model", input.model] : []),
    ...(effort ? ["--effort", effort] : []),
    ...(input.chat ? ["--resume", input.chat] : []),
  ];
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

const decodeByteArray = (v: unknown): string | null => {
  if (!Array.isArray(v)) return null;
  for (const n of v) {
    if (typeof n !== "number" || !Number.isInteger(n) || n < 0 || n > 255) return null;
  }
  return Buffer.from(v).toString("utf8");
};

/**
 * Grok Build 1.0.73+ can serialize native shell tool results as JSON envelopes whose `output` (or `stdout`/`stderr`)
 * is a UTF-8 byte array (`{"type":"Bash","output":[112,114,...],"output_file":...}`). Decode those envelopes to plain
 * UTF-8 text so the transcript and follow-through judge read the real command output instead of numeric byte arrays.
 * Skips MCP / bridge tool results and requires Grok's native shell envelope shape so legitimate JSON payloads stay intact.
 */
export function decodeGrokToolOutput(raw: string, toolName?: string): string {
  if (toolName && (toolName.startsWith("mcp__") || toolName === "use_tool" || toolName === "find_tools")) return raw;
  const trimmed = raw.trimStart();
  if (!trimmed.startsWith("{")) return raw;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return raw;
  }
  if (!isRecord(parsed) || typeof parsed.type !== "string") return raw;
  const hasOutputFile = "output_file" in parsed;
  const isShellEnvelope = hasOutputFile || parsed.type === "Bash";
  const output = hasOutputFile ? decodeByteArray(parsed.output) : null;
  const stdout = isShellEnvelope ? decodeByteArray(parsed.stdout) : null;
  const stderr = isShellEnvelope ? decodeByteArray(parsed.stderr) : null;
  const errText = stderr ?? (typeof parsed.stderr === "string" ? parsed.stderr : "");
  if (output !== null) {
    const parts = [output, errText].filter(Boolean);
    if (parts.length > 0) return parts.join(output.endsWith("\n") ? "" : "\n");
    return typeof parsed.error === "string" ? parsed.error : "";
  }
  if (stdout !== null || stderr !== null) {
    const outText = stdout ?? (typeof parsed.stdout === "string" ? parsed.stdout : "");
    const parts = [outText, errText].filter(Boolean);
    if (parts.length > 0) return parts.join(outText.endsWith("\n") ? "" : "\n");
    return typeof parsed.error === "string" ? parsed.error : "";
  }
  return raw;
}
const QUALIFIED = /^[A-Za-z_][\w-]*__[\w-]+$/;

/** The tool a `use_tool` input names, by its name key alone (never its arguments, which may hold anything). */
const useToolName = (input: unknown) => {
  const name = isRecord(input) ? (input.tool_name ?? input.tool ?? input.name) : undefined;
  return typeof name === "string" && /^[\w-]{1,80}$/.test(name) ? name : null;
};
const NOT_OURS = new Set([...GROK_CHAT_DENIED, ...GROK_META_TOOLS].map((n) => n.toLowerCase()));

/** `use_tool` taking its call, or the call's arguments, from a file on the computer: never a call to our bridge alone. */
const GROK_FILE_FORMS = ["file", "tool_input_file"] as const;
const fromFile = (input: unknown) =>
  isRecord(input) ? GROK_FILE_FORMS.find((k) => input[k] !== undefined && input[k] !== null) : undefined;

/** Every qualified name among the input's values is ours. */
const onlyOurNames = (input: Record<string, unknown>) =>
  Object.values(input).every((v) => typeof v !== "string" || !QUALIFIED.test(v) || isOurName(v));
/** Our tool called by its qualified name with no `use_tool` around it: Grok runs it on our bridge too. */
const isOurGrokTool = (name: string) => name.startsWith(`${CODEX_MCP_SERVER}__`);
const isOurName = (n: string) => isOurGrokTool(n.replace(/^mcp__/, ""));

/**
 * A `use_tool` that says no name at all: `{}` or its arguments alone. The model wrote it badly, and Grok shows it before
 * it settles it: it refuses the call, or, of several written as one, makes the first (seen on 1.0.70 and 1.0.92). Its
 * result says who answered (`answerBreach`).
 */
const saysNoName = (input: unknown): input is Record<string, unknown> =>
  isRecord(input) &&
  Object.keys(input).every((k) => k === "tool_input" || (k === "tool_name" && input[k] === null)) &&
  onlyOurNames(input);

/** What a `use_tool` that isn't ours called: the names the model wrote, else the input's keys, never a value. */
function otherTool(input: unknown): string {
  const { server, server_name, tool_name, tool, name, ...rest } = isRecord(input) ? input : {};
  const asked = toolLabel(tool_name ?? tool ?? name);
  if (asked) return `Grok called another tool (${toolLabel(server ?? server_name, asked)})`;
  const keys = Object.keys(rest)
    .slice(0, 8)
    .map((k) => toolLabel(k));
  return `Grok called a tool without saying which (use_tool with ${keys.join(", ") || "no name"})`;
}

/**
 * A `use_tool` call reaches our bridge alone. Its name is ours qualified (Grok may spell it `mcp__<server>__<tool>`), or
 * bare and none of Grok's own: the `init` check proved our bridge is the only MCP server. A server it names, and every
 * qualified name among its other values, is ours too. A bare `use_tool` is our own tool directory's only when the
 * tool it runs passes the same check: the names clash.
 */
function useToolIsOurs(input: unknown): boolean {
  const raw = useToolName(input);
  if (!raw || !isRecord(input) || fromFile(input)) return false;
  const name = raw.replace(/^mcp__/, "");
  if (["server", "server_name"].some((k) => k in input && input[k] !== CODEX_MCP_SERVER)) return false;
  if (!onlyOurNames(input)) return false;
  if (name === "use_tool") return useToolIsOurs(input.arguments ?? input.input);
  return isOurName(name) || (!name.includes("__") && !NOT_OURS.has(name.toLowerCase()));
}

/**
 * What a `chat` turn's tool block may be: a meta-tool or our bridge's tool by its name, and `use_tool` only toward our
 * bridge (its input once whole). One that says no name waits in `unnamed` for its result.
 */
function blockBreach(
  block: Record<string, unknown>,
  whole: boolean,
  bridge: boolean,
  unnamed?: Set<string>,
): string | null {
  if (block.type === "server_tool_use") return `Grok used a tool of its own (${String(block.name).slice(0, 64)})`;
  if (block.type !== "tool_use") return null;
  const name = typeof block.name === "string" ? block.name : "";
  if (!bridge) return `Grok used a tool (${name.slice(0, 64) || "unknown"})`;
  if (isOurGrokTool(name)) return null;
  if (!GROK_META_TOOLS.includes(name)) return `Grok used a tool of its own (${name.slice(0, 64) || "unknown"})`;
  if (!whole || name !== "use_tool" || useToolIsOurs(block.input)) return null;
  const file = fromFile(block.input);
  if (file) return `Grok called a tool from a file on the computer (use_tool with ${file})`;
  if (unnamed && typeof block.id === "string" && saysNoName(block.input)) {
    unnamed.add(block.id);
    return null;
  }
  return otherTool(block.input);
}

/** Who answered a call that said no name: our bridge, or nobody, as Grok refused it. Anything else is a breach. */
function answerBreach(result: Record<string, unknown>): string | null {
  let answer: unknown;
  try {
    answer = typeof result.content === "string" ? JSON.parse(result.content) : undefined;
  } catch {
    // Not Grok's `{"type":"MCP",…}`, which names the server.
  }
  if (isRecord(answer) && answer.type === "MCP") {
    if (answer.server_name === CODEX_MCP_SERVER) return null;
    return otherTool({ server: answer.server_name, tool: answer.tool_name });
  }
  return result.is_error === true ? null : otherTool(null);
}

/**
 * A `chat` turn's guard (protocol 43), line by line: the `init` must list only the meta-tools (and our bridge's
 * qualified names) and our server alone; nothing may come before it; every tool block must be a meta-tool or our
 * bridge's tool, and `use_tool` must name our bridge's tools. Null when the line is fine. Without a `bridge` no tool may
 * be called: our server is still named (the account's one config file has it), and has nothing to offer without a run.
 * `unnamed` holds the turn's calls that said no name until their results say who answered; without it they stop the
 * turn as they come.
 */
export function grokChatBreach(
  ev: Record<string, unknown>,
  sawInit: boolean,
  bridge = true,
  unnamed?: Set<string>,
): string | null {
  const stop = (why: string) => `${why}, so the turn stopped.`;
  if (ev.type === "system" && ev.subtype === "init") {
    if (!Array.isArray(ev.tools) || !Array.isArray(ev.mcp_servers)) {
      return "Grok Build didn't list its tools, so the turn stopped before it began.";
    }
    const tools = ev.tools.filter(
      (t) => typeof t !== "string" || !(GROK_META_TOOLS.includes(t) || (bridge && isOurGrokTool(t))),
    );
    const servers = ev.mcp_servers.filter((s) => (isRecord(s) ? s.name : undefined) !== CODEX_MCP_SERVER);
    if (tools.length === 0 && servers.length === 0) return null;
    const names = [...tools.map(String), ...servers.map((s) => `MCP ${String(isRecord(s) ? s.name : s)}`)];
    return `Grok Build offers tools of its own here (${names.slice(0, 8).join(", ")}), so the turn stopped before it could use them.`;
  }
  if (ev.type === "system") return null;
  if (!sawInit) return stop("Grok Build answered before listing its tools");
  if (ev.type === "stream_event") {
    const e = isRecord(ev.event) ? ev.event : {};
    const block = e.type === "content_block_start" && isRecord(e.content_block) ? e.content_block : null;
    const why = block ? blockBreach(block, false, bridge) : null;
    return why ? stop(why) : null;
  }
  if (ev.type === "result" && ev.is_error !== true && unnamed?.size) {
    return stop(otherTool(null));
  }
  const content = isRecord(ev.message) && Array.isArray(ev.message.content) ? ev.message.content.filter(isRecord) : [];
  for (const block of content) {
    let why: string | null = null;
    if (ev.type === "assistant") why = blockBreach(block, true, bridge, unnamed);
    else if (ev.type === "user" && block.type === "tool_result" && unnamed?.delete(String(block.tool_use_id))) {
      why = answerBreach(block);
    }
    if (why) return stop(why);
  }
  return null;
}

const GROK_LIMIT = /usage limit|rate.?limit|quota|weekly (?:limit|pool)|out of (?:credits|usage)|upgrade your plan/i;
/** Grok can't authenticate (signed out, a refused token). */
export const GROK_AUTH =
  /not (?:authenticated|logged in|signed in)|grok login|unauthori[sz]ed|\b401\b|invalid (?:token|credentials)|\binvalid_grant\b/i;
const SESSION_GONE = /session[^\n]*(?:not found|does not exist|no such)|no session/i;

/** How a turn that went wrong ends: `limit` then `plan_limit`, `not_logged_in`, or `grok_failed`. */
export function grokProblem(problem: string, worked = false): CodexBrainEvent[] {
  if (GROK_LIMIT.test(problem) || LIMIT_TEXT.test(problem)) {
    return [{ type: "limit" }, { type: "error", code: "plan_limit", message: problem, retryable: true, worked }];
  }
  if (GROK_AUTH.test(problem)) return [{ type: "error", code: "not_logged_in", message: problem, retryable: true }];
  return [{ type: "error", code: "grok_failed", message: problem, retryable: true }];
}

export interface GrokTurnInput {
  runId: string;
  sessionId: string;
  cwd: string;
  model?: string;
  effort?: BrainEffort;
  system: string;
  prompt: string;
  /** The whole conversation (`freshPromptOf`): what a new session reads instead of `prompt`, when resume was asked. */
  promptFresh?: string;
  mcp: { token: string; url?: string };
  /** The account: its folder is `GROK_HOME`, its chats are its own. */
  account: { id: string; home: string };
  profile?: CommandProfile;
  /** The team's right hand (`cwd` its empty `chatFolder`): killed at a tool of Grok's own. */
  chat?: boolean;
  /** Said in a live call: no bridge, any tool at all stops it, and nothing of it is kept. */
  spoken?: SpokenAnswer;
}

export interface GrokTurnOptions {
  chats: CodexThreads;
  emit: (event: CodexBrainEvent) => void;
  signal: AbortSignal;
  mcpCommand?: string[];
  socketPath?: string;
  runnerHome?: string;
  env?: Record<string, string>;
  redact?: (text: string) => string;
  /** Streamed text holds back this many characters (the longest secret − 1). */
  redactHold?: number;
  /** Tests: the executable. */
  bin?: string;
  spawn?: Spawn;
  platform?: NodeJS.Platform;
}

/** Runs one Grok turn and emits its events; ends with exactly one `done` or `error`. Never throws. */
export async function runGrokTurn(input: GrokTurnInput, opts: GrokTurnOptions): Promise<void> {
  const fail = (code: string, message: string, retryable?: boolean) =>
    opts.emit({ type: "error", code, message, ...(retryable ? { retryable } : {}) });
  const platform = opts.platform ?? process.platform;
  const windows = platform === "win32";
  try {
    writeGrokConfig(
      input.account.home,
      grokConfig(input.mcp.url ? { url: input.mcp.url } : { command: opts.mcpCommand }),
    );
  } catch (err) {
    return fail("grok_failed", `Couldn't set up the agent's tools for Grok: ${(err as Error).message}`, true);
  }
  const chatKey = codexThreadKey(input.sessionId, input.account.id);
  const base: NodeJS.ProcessEnv = {
    ...withoutContainers(input.chat ? withoutSignIns(process.env) : process.env),
    ...(opts.env ?? {}),
    ...(input.spoken
      ? {}
      : {
          [GROK_RUN_ENV]: input.runId,
          [CODEX_MCP_ENV[0]]: input.mcp.token,
          ...(opts.socketPath ? { [CODEX_MCP_ENV[1]]: opts.socketPath } : {}),
          ...(opts.runnerHome ? { [CODEX_MCP_ENV[2]]: opts.runnerHome } : {}),
        }),
  };
  const env = accountEnv("grok", input.account.home, base, platform);
  const clean = (text: string) => (opts.redact ? opts.redact(text) : text);
  const hold = opts.redact ? (opts.redactHold ?? 0) : 0;

  // One retry, as a new chat, when Grok can't find the chat it was to resume.
  for (let attempt = 0; ; attempt++) {
    const chat = opts.chats.get(chatKey);
    const fresh = chat ? undefined : input.promptFresh;
    if (fresh) opts.emit({ type: "session_fresh" });
    const prompt = [chat ? "" : input.system.trim(), fresh ?? input.prompt].filter(Boolean).join("\n\n");
    let promptDir: string | undefined;
    try {
      if (windows || Buffer.byteLength(prompt) > ARGUMENT_MAX_BYTES) {
        promptDir = mkdtempSync(path.join(os.tmpdir(), "agentes-grok-"));
        writeFileSync(path.join(promptDir, "prompt.txt"), prompt, { mode: 0o600 });
      }
    } catch (err) {
      if (promptDir) rmSync(promptDir, { recursive: true, force: true });
      return fail("grok_failed", `Couldn't hand Grok the prompt: ${(err as Error).message}`, true);
    }
    const args = grokTurnArgs({
      prompt,
      ...(promptDir ? { promptFile: path.join(promptDir, "prompt.txt") } : {}),
      ...(chat ? { chat } : {}),
      ...(input.model ? { model: input.model } : {}),
      ...(input.effort ? { effort: input.effort } : {}),
      profile: input.profile ?? "work",
      ...(input.chat ? { locked: true } : {}),
      ...(input.spoken ? { mute: true } : {}),
      ...(windows ? { windows } : {}),
    });
    const parser = new ClaudeStreamParser();
    parser.formatToolResult = decodeGrokToolOutput;
    parser.beginTurn();
    let child: ChildProcess;
    try {
      const run = cliSpawn([opts.bin ?? GROK_BIN], args, env.PATH, platform);
      child = (opts.spawn ?? spawn)(run.file, run.args, {
        cwd: input.cwd,
        env: run.env ? { ...env, ...run.env } : env,
        stdio: ["ignore", "pipe", "pipe"],
        // Its own process group (posix). On Windows that would open a console window of its own.
        detached: !windows,
        windowsHide: true,
        ...(run.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
      });
    } catch (err) {
      if (promptDir) rmSync(promptDir, { recursive: true, force: true });
      return fail("grok_failed", err instanceof Error ? err.message : String(err));
    }
    let stderr = "";
    const stderrText = new ConsoleDecoder();
    child.stderr?.on("data", (c: Buffer) => {
      stderr = (stderr + stderrText.write(c)).slice(-2000);
    });
    let tail = "";
    let streamed = false;
    const flush = (text: string, whole: boolean) => {
      const out = clean(tail + text);
      const at = whole ? out.length : Math.max(0, out.length - hold);
      tail = out.slice(at);
      if (at > 0) {
        streamed = true;
        opts.emit({ type: "text_delta", text: out.slice(0, at) });
      }
    };
    let final: CodexBrainEvent | undefined;
    let sawInit = false;
    // An `init` with no session: Grok 1.0.92 sends one before it says it can't find the chat it was to resume.
    let began = false;
    let breach: string | null = null;
    const unnamed = new Set<string>();
    const lines = createInterface({ input: child.stdout as NonNullable<ChildProcess["stdout"]> });
    (lines as unknown as EventEmitter).on("line", (line: string) => {
      if (breach || final) return;
      let ev: unknown;
      try {
        ev = JSON.parse(line);
      } catch {
        return;
      }
      if (!isRecord(ev)) return;
      if (input.chat) {
        breach = grokChatBreach(ev, sawInit, !input.spoken, unnamed);
        if (breach) {
          killTree(child, "SIGKILL");
          return;
        }
      }
      if (ev.type === "system" && ev.subtype === "init") {
        sawInit = true;
        began ||= Boolean(ev.session_id);
      }
      const parsed = parser.push(line);
      if (parser.session) opts.chats.set(chatKey, parser.session);
      for (const event of parsed.events as CodexBrainEvent[]) {
        if (event.type === "text_delta") {
          flush(event.text, false);
          continue;
        }
        // Our bridge's calls: the engine ran them.
        if (
          (event.type === "tool_call" || event.type === "tool_started") &&
          (GROK_META_TOOLS.includes(event.name) || isOurGrokTool(event.name))
        ) {
          continue;
        }
        flush("", true);
        if (event.type === "tool_started") {
          // Without the input the parser reads: only a code session shows it, never Grok Build's (ADR 0215).
          opts.emit({ type: "tool_started", id: event.id, name: event.name });
          continue;
        }
        opts.emit(
          event.type === "tool_call"
            ? {
                ...event,
                input: redactDeep(event.input, clean),
                ...(event.executed ? { executed: { ...event.executed, content: clean(event.executed.content) } } : {}),
              }
            : event,
        );
      }
      if (parsed.final) final = parsed.final as CodexBrainEvent;
    });
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    const abort = () => {
      killTree(child, "SIGTERM");
      killTimer = setTimeout(() => killTree(child, "SIGKILL"), KILL_GRACE_MS);
    };
    if (opts.signal.aborted) abort();
    else opts.signal.addEventListener("abort", abort, { once: true });
    const exit = await new Promise<{ code: number | null; error?: Error }>((resolve) => {
      let settled = false;
      const proc = child as unknown as EventEmitter;
      proc.on("error", (error: Error) => {
        if (!settled) {
          settled = true;
          resolve({ code: null, error });
        }
      });
      proc.on("close", (code: number | null) => {
        if (!settled) {
          settled = true;
          resolve({ code });
        }
      });
    });
    opts.signal.removeEventListener("abort", abort);
    if (killTimer) clearTimeout(killTimer);
    lines.close();
    if (promptDir) rmSync(promptDir, { recursive: true, force: true });
    if (opts.signal.aborted) return fail("canceled", "The turn was canceled.");
    if (breach) return fail("tools_not_locked", breach);
    if (exit.error) {
      const missing = (exit.error as NodeJS.ErrnoException).code === "ENOENT";
      return fail(
        missing ? "grok_missing" : "grok_failed",
        missing ? "Grok Build, xAI's CLI, is not installed on this computer." : exit.error.message,
        true,
      );
    }
    if (chat && !began && attempt === 0 && SESSION_GONE.test(stderr)) {
      opts.chats.delete(chatKey);
      continue;
    }
    flush("", true);
    if (final?.type === "done") {
      if (final.text && !streamed) opts.emit({ type: "text_delta", text: clean(final.text) });
      opts.emit({ type: "done", text: clean(final.text), session: { id: input.sessionId } });
      return;
    }
    const why =
      final?.type === "error"
        ? final.message
        : exit.code === 0
          ? "Grok Build ended without finishing the turn"
          : `Grok Build exited with code ${exit.code ?? "?"}${stderr.trim() ? `: ${stderr.trim()}` : ""}`;
    // The parser named it Claude's: it is Grok's, by Grok's words.
    const events =
      final?.type === "error" && (final.code === "plan_limit" || final.code === "not_logged_in")
        ? [final]
        : grokProblem(clean(why), final?.type === "error" ? final.worked : false);
    for (const event of events) opts.emit(event);
    return;
  }
}

/** What the runner's `brain.turn` handler hands the Grok branch. */
export interface GrokBrainContext {
  folder: string;
  exec: boolean;
  runnerHome: string;
  secretsDir?: string;
  mcp?: { socketPath: string; command: string[] };
  chats?: CodexThreads;
  bin?: string;
  grants?: string[];
  accounts?: AccountFolders;
  /** In a worker, a sign-in root keeps for all agents (protocol 67): the copy this turn gets (`AccountManager.grant`). */
  grant?: AccountGrant;
  spawn?: Spawn;
  /** One answer in a live call: a `chat` turn in this folder, with no bridge. */
  spoken?: SpokenAnswer;
}

const chatStores = new Map<string, CodexThreads>();

/** `brain.turn` with `kind: "grok"`: the turn's folder in the agent's own folder, its account and secrets, the turn. */
export async function handleGrokBrainTurn(
  ctx: GrokBrainContext,
  req: GrokBrainTurnRequest,
  scope: { signal: AbortSignal; emit: (event: CodexBrainEvent) => void },
): Promise<void> {
  if (!ctx.exec) throw new RunnerError("not_allowed", "Grok Build is turned off on this computer");
  if (!req.agent) throw new RunnerError("bad_request", "A brain turn belongs to an agent");
  if (typeof req.runId !== "string" || !/^[a-zA-Z0-9-]{8,64}$/.test(req.runId)) {
    throw new RunnerError("bad_request", "runId is invalid");
  }
  if (typeof req.session?.id !== "string" || !/^[a-zA-Z0-9-]{8,64}$/.test(req.session.id)) {
    throw new RunnerError("bad_request", "session.id is invalid");
  }
  if (!ctx.spoken && (typeof req.mcp?.token !== "string" || !req.mcp.token))
    throw new RunnerError("bad_request", "mcp.token is required");
  // ADR 0041: the account's folder or nothing (the computer's own `~/.grok` would need our bridge in its config).
  const accountId: unknown = req.account;
  if (accountId === undefined || accountId === null || accountId === "") {
    scope.emit({
      type: "error",
      code: "not_logged_in",
      message: "Grok thinks only with a Grok account connected for the agent. Connect one on the agent's page.",
      retryable: false,
    });
    return;
  }
  if (!isAccountId(accountId)) throw new RunnerError("bad_request", "Invalid account id");
  let signIn: Awaited<ReturnType<typeof accountSignIn>>;
  try {
    signIn = await accountSignIn(ctx.accounts, "grok", accountId, ctx.grant);
  } catch (err) {
    scope.emit({
      type: "error",
      code: "grok_failed",
      message: `This computer couldn't hand the agent its Grok sign-in (${(err as Error).message}). Try again.`,
      retryable: true,
    });
    return;
  }
  if (signIn === "signed_out") {
    scope.emit({ type: "error", code: "not_logged_in", message: ACCOUNT_SIGNED_OUT, retryable: true });
    return;
  }
  if (signIn === "missing") {
    scope.emit({ type: "error", code: "account_missing", message: ACCOUNT_MISSING_MESSAGE.grok, retryable: false });
    return;
  }
  const home = signIn.home;
  try {
    // A `chat` turn starts in an empty folder of its own, whatever the request names.
    const chat = req.permissions?.mode === "chat";
    const folder = ctx.spoken ? ctx.spoken.cwd : chat ? chatFolder(ctx.runnerHome, String(req.agent.id)) : ctx.folder;
    let cwd = folder;
    if (!chat && typeof req.cwd === "string" && req.cwd.trim() !== "") {
      const resolved = await resolveForAgent(folder, ctx.grants, req.cwd);
      if (!resolved.exists) throw new RunnerError("not_found", `The folder ${req.cwd} doesn't exist`);
      cwd = resolved.abs;
    }
    const secrets = chat ? null : await agentSecrets(ctx.secretsDir, req.agent);
    const file = grokChatsFile(ctx.runnerHome);
    const chats = ctx.chats ?? chatStores.get(file) ?? new CodexThreads(file);
    chatStores.set(file, chats);
    await runGrokTurn(
      {
        runId: req.runId,
        sessionId: req.session.id,
        cwd,
        ...(typeof req.model === "string" && req.model ? { model: req.model } : {}),
        ...(req.effort ? { effort: req.effort } : {}),
        system: typeof req.system === "string" ? req.system : "",
        prompt: typeof req.prompt === "string" ? req.prompt : "",
        promptFresh: freshPromptOf(req),
        mcp: { token: req.mcp.token, ...(typeof req.mcp.url === "string" && req.mcp.url ? { url: req.mcp.url } : {}) },
        account: { id: accountId, home },
        profile: codexProfileOf(req),
        ...(chat ? { chat } : {}),
        ...(ctx.spoken ? { spoken: ctx.spoken } : {}),
      },
      {
        chats,
        emit: scope.emit,
        signal: scope.signal,
        runnerHome: ctx.runnerHome,
        ...(ctx.mcp ? { mcpCommand: ctx.mcp.command, socketPath: ctx.mcp.socketPath } : {}),
        env: { ...secrets?.env, ...turnZoneEnv(req.timeZone) },
        ...(secrets ? { redact: secrets.redact, redactHold: secrets.hold } : {}),
        ...(ctx.bin ? { bin: ctx.bin } : {}),
        ...(ctx.spawn ? { spawn: ctx.spawn } : {}),
      },
    );
    if (ctx.spoken) {
      const session = chats.get(codexThreadKey(req.session.id, accountId));
      await forgetAnswer(ctx.spoken, session, [path.join(home, "sessions")]);
    }
  } finally {
    signIn.release?.();
  }
}
