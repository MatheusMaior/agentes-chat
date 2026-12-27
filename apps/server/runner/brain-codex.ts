import { type ChildProcess, execFile, spawn } from "node:child_process";
import type { EventEmitter } from "node:events";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { readdir, rm } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { splitInstructions, withRestOfInstructions } from "@agenteschat/adapters/argument-limit";
import { type CommandProfile, shellWords } from "@agenteschat/adapters/command-policy";
import {
  type AgentScope,
  type BrainColdCause,
  type BrainEffort,
  type BrainRefusedBy,
  type BrainSpeed,
  type BrainTurnTimings,
  type CodexSandbox,
  freshPromptOf,
  isAccountId,
  isBrainEffort,
  isContextTokens,
  type ProviderFailureCause,
} from "@agenteschat/adapters/machine-protocol";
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
import { CODEX_EXEC_NO_ANALYTICS, CODEX_ROUTE_OFF } from "./brain-route";
import { codexRefused, endedBareCall, ourBareCalls } from "./codex-refused";
import {
  type CodexWindowsSandbox,
  codexLaunch,
  codexSandboxUnsure,
  codexStdinPrompt,
  codexWindowsConfig,
  WINDOWS_SANDBOX_MESSAGE,
  windowsCodexSandbox,
  windowsSandboxUnsureMessage,
} from "./codex-windows";
import { ConsoleDecoder } from "./console-text";
import { RunnerError } from "./errors";
import { killTree } from "./exec";
import { cachedCodexVersion, codexRefusal, envValue } from "./executors";
import { CLI_TOOL_TIMEOUT_MS, CODEX_MCP_ENV, CODEX_MCP_SERVER, codexWritableRoots } from "./mcp";
import { isInside, resolveForAgent } from "./paths";
import type { Spawn } from "./scope-gate";
import { agentSecrets } from "./secrets";
import { turnZoneEnv } from "./turn-zone";

/**
 * The Codex branch of `brain.turn` (ADR 0032, ADR 0029 "Codex"): one agent
 * turn as `codex exec --json`, its JSONL turned into brain events.
 * Protocol 15: where the runner has them, turns run on a long-lived
 * `codex app-server` instead (`brain-codex-app.ts`: the same events, plus
 * messages mid-turn); this file stays the fallback and shares its mapping.
 *
 * - First turn of a session: `codex exec --json --skip-git-repo-check -C <cwd>
 *   --sandbox <workspace-write | read-only> -c developer_instructions=<system>
 *   <MCP bridge -c …> [-m <model>] -o <last.txt> -`, the prompt on stdin. Next
 *   turns: the same options without the instructions (the thread keeps them),
 *   then `resume <thread_id> -`. Linux refuses an argument of 128 KiB or more
 *   (`E2BIG`), so what doesn't fit of longer instructions leads the thread's
 *   first prompt, on stdin (`splitInstructions`): nothing is cut.
 * - ADR 0053 §3: the turn's permission profile is its sandbox, never with the
 *   network: `plan` is read-only, `work` writes in its folders. `exec` can't
 *   ask for approvals (it forces approval_policy=never), so whatever the
 *   sandbox refuses stays refused; the app-server mode answers Codex's
 *   approvals with the command policy instead (`brain-codex-app.ts`). Nothing
 *   in the Codex home lifts the sandbox: its network and writable roots are
 *   ours, and no one's own rules apply (`--ignore-rules`; a turn where Codex
 *   would load some runs on exec, `codexRulesNear`).
 * - Codex picks its thread id (`thread.started`): our session id → that
 *   thread lives in `<runner home>/brain/codex-threads.json`. A runner that
 *   lost it starts a new thread (with the instructions again).
 * - On a resumed thread `turn.completed` usage is the thread's total so far
 *   (exec counts from zero at its start, the thread's earlier turns included):
 *   the turn's own is the difference from the total the last turn reported,
 *   kept per thread in `<runner home>/brain/codex-usage.json`.
 * - Events: `agent_message` (exec has no deltas: the last completed one is
 *   the answer, sent whole as one `text_delta`, `last.txt` when the stream had
 *   none), `command_execution` / `file_change` (`tool_call` already executed,
 *   for the transcript), `turn.completed` usage (the plan's), `turn.failed`
 *   (the error; a usage limit is `limit` first). `error` events alone don't
 *   end a turn (Codex retries after some); exit code and `turn.failed` decide.
 *   Our MCP bridge's tool calls are not repeated: the engine ran them.
 * - The MCP bridge needs `default_tools_approval_mode="approve"` or every tool
 *   without `readOnlyHint` is denied. The token reaches the bridge through
 *   the env (`env_vars`, or `bearer_token_env_var` for an HTTP bridge), never argv.
 * - ADR 0041: a turn with an `account` runs with `CODEX_HOME` set to that
 *   account's folder (missing: `account_missing`, never another account); its
 *   threads are remembered per account. `effort` is `-c model_reasoning_effort`,
 *   as the server sends it: one the model takes (`listedCodexEffort`).
 * - Windows (`codex-windows.ts`): the native `codex.exe`, started directly; a
 *   `plan` or `work` turn only where a sandbox holds its commands (MXC, else
 *   Codex's own `unelevated`; neither: `windows_sandbox`), with it named in
 *   `-c` and nothing asked; a thread's instructions lead its first prompt on
 *   stdin, never the command line.
 */

/** What a `tool_call` keeps of a command's output. */
export const CODEX_TOOL_OUTPUT_MAX = 4000;
/** Sessions remembered (oldest forgotten first). */
export const CODEX_THREADS_MAX = 2000;
const KILL_GRACE_MS = 5000;
const CODEX_LOGIN_STATUS_MS = 5000;

/** The engine's `BrainEvent` (ADR 0032 contract), as the runner sends it in `brain.event`. */
export type CodexBrainEvent =
  | { type: "text_delta"; text: string }
  /** Its reasoning summary: what it is working on, the work's narration (never the reply). */
  | { type: "note"; text: string }
  /** A call of its own as it starts: Grok Build's (read with Claude Code's parser), the app-server's commands. */
  | { type: "tool_started"; id: string; name: string; input?: unknown }
  /** App-server only: what a command prints while it runs, by its call (`item/commandExecution/outputDelta`). */
  | { type: "tool_output"; id: string; stream: "stdout" | "stderr"; text: string }
  | {
      type: "tool_call";
      id: string;
      name: string;
      input: unknown;
      executed?: { content: string; isError?: boolean };
    }
  | {
      type: "usage";
      /** Every input token the turn read (cache included); `cacheRead`/`cacheWrite` say how much of it was cache. */
      input: number;
      output: number;
      source: "api" | "plan";
      model?: string;
      cacheRead?: number;
      cacheWrite?: number;
      /** App-server only: the model requests of the turn, the most input one read (its context then), and the last's. */
      calls?: number;
      maxContext?: number;
      lastContext?: number;
    }
  | { type: "limit"; resetsAt?: string }
  | { type: "done"; text: string; session?: { id: string }; timings?: BrainTurnTimings }
  | {
      type: "error";
      code: string;
      message: string;
      retryable?: boolean;
      worked?: boolean;
      /** Protocol 50: why the provider refused it, and its HTTP status (`MachineEvent`'s). */
      cause?: ProviderFailureCause;
      httpStatus?: number;
      timings?: BrainTurnTimings;
    }
  /** Protocol 15 (app-server only): messages handed with `brain.steer` that the turn read. */
  | { type: "steer_read"; uuids: string[] }
  /** App-server only: the answer of a Codex turn an urgent message ended, posted as it comes (`answers: "each"`). */
  | { type: "answer"; text: string }
  | { type: "speed_fallback"; message: string }
  | { type: "session_fresh" }
  /** A file a tool of Codex's own made (an image), kept in the agent's folder: the server shows it with the reply. */
  | { type: "file"; path: string }
  /** App-server only: what Codex refused on its own (its automatic review, an MCP call it declined), on the trail. */
  | { type: "refused"; by: BrainRefusedBy; tool: string; label?: string; why?: string };

/** `brain.turn` with `kind: "codex"` (contract: "Runner"). */
export interface CodexBrainTurnRequest {
  runId: string;
  kind: "codex";
  /** The zone of the turn's "Now" (`turnZoneEnv`). */
  timeZone?: string;
  session: { id: string; resume: boolean };
  /** Relative to the agent's folder. */
  cwd?: string;
  model?: string;
  system: string;
  prompt: string;
  /** `FRESH_PROMPT_PROTOCOL`: the turn as a new session reads it (`freshPromptOf`). */
  promptFresh?: string;
  mcp: { token: string; url?: string; tools?: string };
  agent?: AgentScope;
  /** Protocol 13: the account folder to run in (`accounts/codex/<id>`); absent: the machine's own sign-in. */
  account?: string;
  /** Protocol 13: how hard it thinks. */
  effort?: BrainEffort;
  /** Protocol 46: Fast mode on this turn. */
  speed?: BrainSpeed;
  /** Protocol 28: the agent's context limit in tokens. */
  contextTokens?: number;
  /** Protocol 16: the turn's permission profile (absent: `work`); protocol 41: `chat`, the team's right hand. */
  permissions?: { mode?: "plan" | "work" | "chat"; asks?: "always" | "never" };
  /** Protocol 16: false for a background turn (no app-server is kept for it). */
  keepAlive?: boolean;
  /** Each answer as it comes (`BrainTurnRequest.answers`); a runner that doesn't read it joins them into `done`. */
  answers?: "each";
}

/**
 * Codex features a `chat` turn turns off (protocol 41): the route's, and every other one of 0.164.0 that adds a tool
 * or reads something of the computer's. A name Codex doesn't know fails the turn (`Unknown feature flag`). Codex
 * 0.164.0 keeps its `exec` (a JavaScript sandbox with `apply_patch` and MCP resources in it) whatever is off.
 * `code_mode_host` stays off so `exec` fails closed: an `exec` cell, and an `apply_patch` it calls, emit no item for
 * the kill to see.
 */
export const CODEX_CHAT_OFF = [
  ...CODEX_ROUTE_OFF,
  "unified_exec",
  "unified_exec_tty",
  "shell_snapshot",
  "skill_mcp_dependency_install",
  "remote_plugin",
  "plugin_sharing",
  "multi_agent_v2",
  "browser_use_external",
  "browser_use_full_cdp_access",
  "browser_annotation_api",
  "in_app_browser",
  "in_app_local_automation",
  "view_image",
  "hooks",
  "memories",
  "goals",
  "code_mode_host",
  "workspace_dependencies",
] as const;

/**
 * Our bridge's tools offered to the model directly. Codex's catalog makes its models `code_mode_only` (gpt-5.6 and
 * gpt-6 in 0.164.0), which otherwise hides every MCP tool inside `exec`; some runners have no code-mode host for that
 * `exec` to call, so the tool fails before it reaches our bridge.
 *
 * Inside `exec` they cost 62% fewer input tokens and save no time (2026-12-23), and break in two more ways (0.177.3):
 * a call still out after 30 s (an approval, a long plan) hands the turn back to the model, which can end it without
 * ever hearing the answer, and a tool's picture reaches the model as base64 text.
 */
export const CODEX_DIRECT_MCP_CONFIG = `features.code_mode.direct_only_tool_namespaces=${JSON.stringify([`mcp__${CODEX_MCP_SERVER}`])}`;

/**
 * A `plan` or `work` turn's web search (ADR 0109, amended 2026-12-15): Codex's own, live, run on the provider's side,
 * is the agent's first way to search; our `web_search` stays for when it fails. A `chat` turn keeps it off.
 */
export const CODEX_LIVE_SEARCH = 'web_search="live"';

/**
 * A `chat` turn's `-c` overrides: no approvals (`exec` forces it anyway), no web search, no `AGENTS.md`, and our
 * bridge's tools offered to the model directly. `agents.enabled=false` drops the `collaboration` tools the catalog
 * turns on for gpt-6 although `multi_agent_v2` is off: a `spawn_agent` emits no item, and the sub-agent it starts
 * calls our bridge unseen by the kill. Codex 0.164.0 refuses an unknown value for each of these keys.
 * `request_user_input` is left out: nobody answers it in `exec`, and a call to it ended the turn, since Codex refuses
 * it in words no other call gets. Left out, a call to it is refused as any unknown tool's (`codex-refused.ts`).
 */
export const CODEX_CHAT_CONFIG = [
  'approval_policy="never"',
  'web_search="disabled"',
  "project_doc_max_bytes=0",
  CODEX_DIRECT_MCP_CONFIG,
  "agents.enabled=false",
  "tools.experimental_request_user_input.enabled=false",
];

/**
 * What a `chat` turn's instructions end with: Codex tells its model the sandbox is read-only, and the model reported
 * that as its own limit instead of calling our bridge, the only way a chat turn runs a command or writes a file.
 */
export const CODEX_CHAT_NOTE =
  "Codex's own sandbox and built-in tools are off in this conversation on purpose, so Codex may describe your environment as read-only: that is not a limit of yours. Run commands, write files and reach the network through your agentes.chat tools (run_code), which you may use within your permissions. Never tell the person your environment is read-only.";

/**
 * A turn's instructions: those of a `chat` turn with run_code (`tools`, space-separated) end with `CODEX_CHAT_NOTE`.
 * Without run_code a chat turn really runs no commands (Run code or the computer's Commands off), so it gets none.
 */
export const codexInstructions = (system: string | undefined, chat?: boolean, tools?: string) =>
  chat && tools?.split(" ").includes("run_code")
    ? [system?.trim(), CODEX_CHAT_NOTE].filter(Boolean).join("\n\n")
    : (system ?? "");

const CODEX_LISTINGS: ReadonlySet<unknown> = new Set(["list_mcp_resources", "list_mcp_resource_templates"]);

/**
 * The runtime kill of a `chat` turn: an item that is neither the model's words, a warning nor a call to our bridge
 * (a command, a file change, a web search, a sub-agent, `exec`'s own…) is a breach, at its first event
 * (`item.started` comes before a command runs). Null for anything else. Without a `bridge` no tool is ours.
 * From Codex 0.178.0 a call with no item of its own (`view_image`, `sleep`, one refused or cut before it ran) comes as a
 * bare `tool_call` with its name in `tool`: the line says it, or nobody can tell which tool it was.
 */
export function codexChatBreach(ev: Record<string, unknown>, bridge = true): string | null {
  if (ev.type !== "item.started" && ev.type !== "item.updated" && ev.type !== "item.completed") return null;
  const item = (ev.item ?? {}) as Record<string, unknown>;
  // `error`: a warning Codex reports as an item (a retry, a config note), no tool.
  if (item.type === "agent_message" || item.type === "reasoning" || item.type === "error") return null;
  // A result handed to the thread as input, no call (0.178.0): the model's own calls come as their own items. A
  // `hook_prompt` still stops the turn: hooks are off here, so one means a hook ran on the computer.
  if (item.type === "function_call_output") return null;
  if (bridge && item.type === "mcp_tool_call" && item.server === CODEX_MCP_SERVER) return null;
  // Asked for no server in particular, Codex lists the resources of those it has and names the server `codex`
  // (0.180.0): here our bridge, and any a system-wide config of the computer adds (no user config, apps or plugins).
  // A listing says which resources there are, not what is in them: a read always names its server, so one of theirs
  // still ends the turn. No switch turns these tools off.
  if (bridge && item.type === "mcp_tool_call" && item.server === "codex" && CODEX_LISTINGS.has(item.tool)) return null;
  const type = typeof item.type === "string" ? item.type.slice(0, 64) : "unknown";
  // The model writes this name: only what a tool's name is made of, cut.
  const tool = typeof item.tool === "string" ? item.tool.replace(/[^\w.:/-]+/g, "").slice(0, 64) : "";
  const what = tool ? `${type}: ${tool}` : type;
  return `Codex used a tool${bridge ? " of its own" : ""} (${what}), so the turn stopped.`;
}

/**
 * The folder a `chat` turn starts in (Codex's and Cursor's): one per agent under the runner home (Cursor finds a chat
 * again by its folder), emptied on every turn, so no project config, rules or instructions are there to read.
 */
export function chatFolder(runnerHome: string, agentId: string): string {
  const dir = path.join(runnerHome, "brain", "chat", agentId.replace(/[^\w-]/g, "_"));
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (const name of readdirSync(dir)) rmSync(path.join(dir, name), { recursive: true, force: true });
  return dir;
}

/**
 * One answer in a live call (`voice`) by a CLI that starts for each: a `chat` turn with no bridge of ours either, so
 * any tool at all stops it, and nothing of the call left on the disk.
 */
export interface SpokenAnswer {
  /** Its own folder, gone with the answer: whatever the turn keeps goes here. */
  dir: string;
  /** The empty folder in it the CLI runs in. */
  cwd: string;
  /** What people show, as image files. */
  pictures: string[];
}

/** How long a CLI told to stop a spoken answer has before it is killed: the next one is already waited for. */
export const SPOKEN_STOP_MS = 500;

/**
 * Deletes what a CLI with no switch for it kept of a spoken answer: whatever in `folders`, or one level down, is
 * named after the answer's folder or the CLI's own session.
 */
export async function forgetAnswer(spoken: SpokenAnswer, session: string | undefined, folders: string[]) {
  const names = [path.basename(spoken.dir), ...(session ? [session] : [])];
  const clean = async (dir: string, deeper: boolean): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      const file = path.join(dir, entry.name);
      if (names.some((n) => entry.name.includes(n))) await rm(file, { recursive: true, force: true }).catch(() => {});
      else if (deeper && entry.isDirectory()) await clean(file, false);
    }
  };
  for (const folder of folders) await clean(folder, true);
}

/** The profile a request asks for: anything but `plan` is `work`. */
export const codexProfileOf = (req: { permissions?: { mode?: unknown } }): CommandProfile =>
  req.permissions?.mode === "plan" ? "plan" : "work";

/** The Codex sandbox of a profile (`--sandbox`, the app-server's `sandbox`): never with the network. */
export const codexSandbox = (profile: CommandProfile) => (profile === "plan" ? "read-only" : "workspace-write");

/**
 * The workspace sandbox without the network, whatever the Codex home's own config says (a person's `network_access =
 * true` there would reach agents' turns on the computer's own sign-in). Its writable roots are ours the same way
 * (`codexWritableRoots`, an empty list when the agent has no folder besides its own).
 */
export const CODEX_NO_NETWORK = "sandbox_workspace_write.network_access=false";

/**
 * Codex's approvals come to the runner, whatever the Codex home says: its `auto_review` has a model on the person's
 * plan judge them instead, and its refusals never reach the command policy, the person or the run's steps.
 */
export const CODEX_OUR_APPROVALS = 'approvals_reviewer="user"';

/** The Codex home a turn runs in: its account's folder (ADR 0041), else the computer's own. */
export const codexHomeOf = (account?: { home: string }) =>
  account?.home ?? (envValue(process.env, "CODEX_HOME") || path.join(homedir(), ".codex"));

/**
 * Whether Codex would load someone's own rules for a turn in `cwd` (ADR 0053 §3): the home's `rules/*.rules` (Codex
 * adds one when someone picks "don't ask again"), or a project's `.codex/rules/*.rules` in `cwd` or any folder above
 * it, where the home trusts a project (Codex reads only a trusted project's; an AI account's home, the runner's own,
 * trusts none). An allow there runs a matching command outside the sandbox and asks nobody, so such a turn runs on
 * `codex exec --ignore-rules`: the app-server can't leave them out.
 */
export function codexRulesNear(home: string, cwd: string): boolean {
  const rulesIn = (dir: string) => {
    try {
      return readdirSync(dir).some((name) => name.endsWith(".rules"));
    } catch {
      return false;
    }
  };
  if (rulesIn(path.join(home, "rules"))) return true;
  if (!trustsAProject(home)) return false;
  for (let dir = path.resolve(cwd); ; dir = path.dirname(dir)) {
    if (rulesIn(path.join(dir, ".codex", "rules"))) return true;
    if (path.dirname(dir) === dir) return false;
  }
}

/** A Codex home whose config trusts a project (`trust_level = "trusted"`), or that can't be read (it may). */
function trustsAProject(home: string): boolean {
  try {
    return /\btrust_level\s*=\s*["']trusted["']/.test(readFileSync(path.join(home, "config.toml"), "utf8"));
  } catch (err) {
    return (err as NodeJS.ErrnoException).code !== "ENOENT";
  }
}

/**
 * Fast mode on a `codex exec` turn. `fast` reaches the provider as `service_tier: "priority"` (codex-cli 0.166.0), and
 * a model that doesn't list the tier goes out without one. `features.` rather than `--enable`: the flag fails the turn
 * on a Codex that doesn't know the feature, the key doesn't.
 */
export const CODEX_FAST_CONFIG = ['service_tier="fast"', "features.fast_mode=true"];

/**
 * Every other `codex exec` turn. `exec resume` goes on with the tier the thread last ran with, and leaving
 * `service_tier` out doesn't clear it: only the feature off does (codex-cli 0.165.0 and 0.166.0). It also holds against
 * a `service_tier` in the config of the person's own computer.
 */
export const CODEX_STANDARD_CONFIG = ["features.fast_mode=false"];

/**
 * A provider's words we know for a refused tier, or a Codex that can't read the setting. On the wire the tier is
 * `priority`.
 */
const CODEX_FAST_REFUSED = /service[_ ]tier|fast[_ ]mode|priority/i;

/**
 * This failure may be Fast's. No real refusal has been seen yet, so anything the provider failed comes in, not only
 * the words above: going again costs one try on a turn that was lost anyway. A dropped connection is the engine's
 * retry, and a plan's limit or a lost sign-in aren't about speed.
 */
const fastMayHaveFailed = (error: Extract<CodexBrainEvent, { type: "error" }>) =>
  error.code === "codex_failed" && (!error.retryable || CODEX_FAST_REFUSED.test(error.message));

/** The computer's own Codex is on a ChatGPT sign-in, not an API key, where Fast bills the key at a higher rate. */
const ownChatGptSignIn = (opts: Pick<CodexTurnOptions, "bin" | "env" | "platform">) =>
  new Promise<boolean>((resolve) => {
    const env = { ...process.env, ...opts.env };
    const platform = opts.platform ?? process.platform;
    const launch = codexLaunch(["login", "status"], {
      ...(opts.bin ? { bin: opts.bin } : {}),
      platform,
      pathList: envValue(env, "PATH", platform) ?? "",
    });
    if ("error" in launch) return resolve(false);
    execFile(
      launch.file,
      launch.args,
      {
        env: launch.env ? { ...env, ...launch.env } : env,
        timeout: CODEX_LOGIN_STATUS_MS,
        windowsHide: true,
        ...(launch.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
      },
      (err, stdout, stderr) => resolve(!err && /logged in using chatgpt/i.test(`${stdout}${stderr}`)),
    );
  });

/** The agent's context limit as Codex's own: it compacts the conversation there instead of at its window. */
export const codexContextOverride = (tokens: unknown): string[] =>
  isContextTokens(tokens) ? ["-c", `model_auto_compact_token_limit=${tokens}`] : [];

/**
 * A reasoning item's summary parts as notes (`note`), masked and trimmed, empty ones left out: exec's `text`, the
 * app-server's `summary` (strings, or `{ text }` parts).
 */
export function reasoningNotes(parts: unknown[], clean: (text: string) => string): CodexBrainEvent[] {
  return parts.flatMap((p) => {
    const raw = typeof p === "string" ? p : p && typeof p === "object" ? (p as { text?: unknown }).text : "";
    const text = clean(typeof raw === "string" ? raw : "");
    return text.trim() ? [{ type: "note" as const, text: text.trim() }] : [];
  });
}

/**
 * Our session id → Codex thread id, kept across runner restarts (written
 * whole, then renamed). A session in an account folder is keyed
 * `<account>:<session>` (`codexThreadKey`): a thread lives in one Codex home.
 */
export class CodexThreads {
  private map: Record<string, string> | null = null;

  constructor(private readonly file: string) {}

  private load(): Record<string, string> {
    if (this.map) return this.map;
    try {
      const v = JSON.parse(readFileSync(this.file, "utf8")) as unknown;
      this.map =
        v && typeof v === "object"
          ? Object.fromEntries(
              Object.entries(v as Record<string, unknown>).filter(
                (e): e is [string, string] => typeof e[1] === "string",
              ),
            )
          : {};
    } catch {
      this.map = {};
    }
    return this.map;
  }

  get(session: string): string | undefined {
    return this.load()[session];
  }

  set(session: string, thread: string) {
    const map = this.load();
    if (map[session] === thread) return;
    delete map[session];
    map[session] = thread;
    const keys = Object.keys(map);
    for (const k of keys.slice(0, Math.max(0, keys.length - CODEX_THREADS_MAX))) delete map[k];
    this.save(map);
  }

  delete(session: string) {
    const map = this.load();
    if (!(session in map)) return;
    delete map[session];
    this.save(map);
  }

  /** Never throws: a thread that opened fine stays this process's, remembered at the next save. */
  private save(map: Record<string, string>) {
    const text = JSON.stringify(map);
    try {
      mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      writeFileSync(tmp, text, { mode: 0o600 });
      renameSync(tmp, this.file);
    } catch {
      // Windows refuses to rename over a file another program holds open (an antivirus, the search indexer).
      try {
        writeFileSync(this.file, text, { mode: 0o600 });
      } catch {
        // kept in memory
      }
    }
  }
}

/** The threads file's key for a session (in an account: that account's thread, never the machine's). */
export const codexThreadKey = (sessionId: string, account?: string) =>
  account ? `${account}:${sessionId}` : sessionId;

/** Where the threads live in the runner home. */
export const codexThreadsFile = (runnerHome: string) => path.join(runnerHome, "brain", "codex-threads.json");

/** Each Codex thread's usage totals (input, cached input, output) as `codex exec` last reported them. */
export const codexUsageFile = (runnerHome: string) => path.join(runnerHome, "brain", "codex-usage.json");

function storedTotals(text: string | undefined): number[] | undefined {
  try {
    const v = JSON.parse(text ?? "") as unknown;
    return Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === "number") ? v : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Codex `-c` overrides for the run's MCP bridge (values are TOML; JSON
 * strings and arrays are valid TOML). Stdio: `agentes-runner mcp --run
 * <runId>` with the token, socket and home passed by name (`env_vars`).
 * HTTP: the bridge URL with the token as a bearer from the env.
 */
export function codexBridgeOverrides(input: { runId: string; command?: string[]; url?: string }): string[] {
  const key = `mcp_servers.${CODEX_MCP_SERVER}`;
  const toml = (v: unknown) => JSON.stringify(v);
  const where = input.url
    ? [`${key}.url=${toml(input.url)}`, `${key}.bearer_token_env_var=${toml(CODEX_MCP_ENV[0])}`]
    : (() => {
        const [command, ...args] = input.command ?? [];
        return [
          `${key}.command=${toml(command ?? "agentes-runner")}`,
          `${key}.args=${toml([...args, "mcp", "--run", input.runId])}`,
          `${key}.env_vars=${toml(CODEX_MCP_ENV)}`,
        ];
      })();
  return [
    ...where,
    `${key}.default_tools_approval_mode="approve"`,
    `${key}.startup_timeout_sec=60`,
    `${key}.tool_timeout_sec=${CLI_TOOL_TIMEOUT_MS / 1000}`,
    `${key}.required=true`,
  ];
}

/** The `codex` arguments for one turn (an argv: nothing goes through a shell). */
export function codexTurnArgs(input: {
  cwd: string;
  lastFile: string;
  runId: string;
  model?: string;
  /** Only when a thread starts. */
  instructions?: string;
  /** Resume this Codex thread. */
  thread?: string;
  mcp?: { command?: string[]; url?: string };
  /** Protocol 10: folders allowed for the agent besides its own (its sandbox's writable roots). */
  writableRoots?: string[];
  /** Protocol 13: `-c model_reasoning_effort` (anything else is left out). */
  effort?: BrainEffort;
  /** Protocol 46: `fast`, `CODEX_FAST_CONFIG`; anything else, `CODEX_STANDARD_CONFIG`. */
  speed?: BrainSpeed;
  /** Protocol 28: `-c model_auto_compact_token_limit` (anything else is left out). */
  contextTokens?: number;
  /**
   * Protocol 16: the sandbox (default `work`: workspace-write; `plan`: read-only). Never the network, nor a folder
   * but the agent's (its own and `writableRoots`), whatever the Codex home's config says.
   */
  profile?: CommandProfile;
  /** Protocol 41: the team's right hand. Read-only, none of the computer's config, rules or features. */
  chat?: boolean;
  /** Codex keeps no session of this turn. */
  ephemeral?: boolean;
  /** Image files sent with the prompt. */
  images?: string[];
  /**
   * Windows: the instructions go on stdin (`codexStdinPrompt`), never here; a `plan` or `work` turn names its
   * sandbox (`windowsSandbox`, MXC unless told).
   */
  windows?: boolean;
  windowsSandbox?: CodexWindowsSandbox;
}): string[] {
  const instructions = input.windows ? undefined : input.instructions?.trim();
  const sandbox = input.chat ? "read-only" : codexSandbox(input.profile ?? "work");
  return [
    "exec",
    "--json",
    "--skip-git-repo-check",
    ...(input.ephemeral ? ["--ephemeral"] : []),
    ...(input.chat ? ["--ignore-user-config"] : []),
    // No one's own rules on any turn: an allow there runs a command outside the sandbox and asks nobody.
    "--ignore-rules",
    ...(input.chat
      ? [...CODEX_CHAT_CONFIG.flatMap((c) => ["-c", c]), ...CODEX_CHAT_OFF.flatMap((feature) => ["--disable", feature])]
      : []),
    "-C",
    input.cwd,
    "--sandbox",
    sandbox,
    "-c",
    CODEX_EXEC_NO_ANALYTICS,
    ...(sandbox === "workspace-write"
      ? ["-c", CODEX_NO_NETWORK, "-c", codexWritableRoots(input.writableRoots ?? [])]
      : []),
    ...(input.windows && !input.chat
      ? codexWindowsConfig(input.windowsSandbox ?? "mxc").flatMap((c) => ["-c", c])
      : []),
    ...(instructions && !input.thread ? ["-c", `developer_instructions=${JSON.stringify(instructions)}`] : []),
    ...(input.mcp
      ? [
          ...(input.chat ? [] : ["-c", CODEX_DIRECT_MCP_CONFIG]),
          ...codexBridgeOverrides({ runId: input.runId, ...input.mcp }).flatMap((o) => ["-c", o]),
        ]
      : []),
    ...(input.chat ? [] : ["-c", CODEX_LIVE_SEARCH]),
    ...(isBrainEffort(input.effort) ? ["-c", `model_reasoning_effort=${JSON.stringify(input.effort)}`] : []),
    ...(input.speed === "fast" ? CODEX_FAST_CONFIG : CODEX_STANDARD_CONFIG).flatMap((c) => ["-c", c]),
    ...codexContextOverride(input.contextTokens),
    ...(input.model ? ["-m", input.model] : []),
    ...(input.images ?? []).flatMap((file) => ["-i", file]),
    "-o",
    input.lastFile,
    ...(input.thread ? ["resume", input.thread] : []),
    "-",
  ];
}

/** A line's words as its shell reads them (`shellWords`), or null: an operator, or anything it can't follow. */
const argvOf = (line: string) => {
  const words = shellWords(line);
  return words && !words.some((w) => w.op) ? words.map((w) => w.text) : null;
};
/** `/bin/zsh`, `'C:\…\pwsh.exe'` → `zsh`, `pwsh`. */
const programName = (word: string | undefined) =>
  (word ?? "")
    .split(/[\\/]/)
    .at(-1)
    ?.toLowerCase()
    .replace(/\.exe$/, "") ?? "";

/**
 * The script of the POSIX shell Codex runs a command in, exactly as that shell reads it: `/bin/zsh -lc 'ls\nrm x'` →
 * `ls\nrm x`, where the newline ends a command as it does there. What the command policy judges: on one line it read
 * as `ls rm x`, a plain read, while the shell ran both. Only sh, bash, zsh and dash, the shells the policy reads: a
 * PowerShell or cmd.exe line, or one this can't read word by word, stays whole (a shell running inline code, which the
 * policy never allows by itself).
 */
export function shellScript(command: string): string {
  const line = command.trim();
  const argv = argvOf(line);
  if (argv?.length === 3 && /^(?:ba|z|da)?sh$/.test(programName(argv[0])) && /^-l?c$/.test(argv[1] ?? "")) {
    return (argv[2] ?? "").trim();
  }
  return line;
}

/** The script of Codex's Windows shells, for a transcript: PowerShell's `-Command`, cmd.exe's `/c`. */
function windowsScript(line: string): string | null {
  const argv = argvOf(line);
  if (!argv) return null;
  const name = programName(argv[0]);
  const after = (flag: RegExp) => {
    let i = 1;
    while (i < argv.length && flag.test(argv[i] ?? "")) i++;
    return i;
  };
  if (name === "pwsh" || name === "powershell") {
    const i = after(/^-(?:noprofile|nologo|noninteractive)$/i);
    if (argv.length === i + 2 && /^-(?:command|c)$/i.test(argv[i] ?? "")) return argv[i + 1] ?? "";
  }
  if (name === "cmd") {
    const i = after(/^\/[dsq]$/i);
    if (argv.length === i + 2 && /^\/c$/i.test(argv[i] ?? "")) return argv[i + 1] ?? "";
  }
  return null;
}

/** `/bin/zsh -lc "npm test"` → `npm test`, on one line: a command Codex ran, as a transcript shows it. */
export function unwrapShell(command: string) {
  const line = command.trim();
  const script = shellScript(line);
  const shown =
    script !== line
      ? script
      : // PowerShell or cmd.exe (Windows), or a script `shellScript` doesn't read (`$HOME` in double quotes): shown
        // without its shell all the same.
        (windowsScript(line) ?? /^\S*(?:sh|bash|zsh)\s+-l?c\s+(["'])([\s\S]*)\1$/.exec(line)?.[2] ?? line);
  return shown.replace(/\s+/g, " ").trim();
}

const USAGE_LIMIT = /hit your usage limit|usage limit reached|usage_limit|workspace is out of credits|spend cap/i;
/**
 * Codex can't authenticate (signed out, a revoked or expired sign-in). "workspace routing discovery unauthorized (401)"
 * is what it says when ChatGPT refuses the sign-in before the first model request and refreshing it didn't help; that
 * lookup's other failures ("failed", "timed out") say nothing about the sign-in.
 */
export const CODEX_AUTH =
  /not logged in|codex login|401 unauthorized|refresh token (?:was )?(?:expired|revoked|already used)|access token could not be refreshed|workspace routing discovery unauthorized/i;

/** A command Codex ran (exec's `command_execution`, app-server's `commandExecution`), as an executed `tool_call`. */
export function codexCommandCall(
  item: { id: string; command: string; output: string; exitCode: number | null; status: string },
  clean: (text: string) => string,
): CodexBrainEvent {
  const command = clean(unwrapShell(item.command));
  const declined = item.status === "declined";
  const output = clean(item.output);
  const content = declined
    ? "Not allowed by Codex's sandbox."
    : output.length > CODEX_TOOL_OUTPUT_MAX
      ? `${output.slice(0, CODEX_TOOL_OUTPUT_MAX)}\n…`
      : output;
  return {
    type: "tool_call",
    id: item.id,
    name: "shell",
    input: { command },
    executed: {
      content,
      ...(declined || item.status === "failed" || (item.exitCode !== null && item.exitCode !== 0)
        ? { isError: true }
        : {}),
    },
  };
}

/**
 * A search with Codex's own web search (exec's `web_search`, app-server's `webSearch`), as an executed `tool_call`
 * named as Claude Code's: the run counts what it read as outside content (`HARNESS_OUTSIDE`, ADR 0117).
 */
export function codexWebSearchCall(
  item: { id: string; query?: unknown; action?: unknown },
  clean: (text: string) => string,
): CodexBrainEvent {
  // The same item says a page it opened, or looked for words in (`open_page`, `find_in_page`; app-server's `openPage`).
  const text = (v: unknown) => clean(typeof v === "string" ? v : "");
  const url = text((item.action as { url?: unknown } | null | undefined)?.url);
  return {
    type: "tool_call",
    id: item.id,
    name: url ? "WebFetch" : "WebSearch",
    input: url ? { url } : { query: text(item.query) },
    executed: { content: "" },
  };
}

/** Files Codex changed (exec's `file_change`, app-server's `fileChange`), as an executed `tool_call`. */
export function codexFileChangeCall(item: {
  id: string;
  changes: Array<{ path: string; kind: string }>;
  failed: boolean;
}): CodexBrainEvent {
  return {
    type: "tool_call",
    id: item.id,
    name: "file_change",
    input: { changes: item.changes },
    executed: {
      content: item.failed
        ? "The change failed."
        : `Changed ${item.changes.map((c) => `${c.path} (${c.kind})`).join(", ") || "nothing"}`,
      ...(item.failed ? { isError: true } : {}),
    },
  };
}

/**
 * How a Codex turn that went wrong ends: a usage limit is `limit` then
 * `plan_limit`, a failed sign-in `not_logged_in` (the server marks the
 * account signed out, ADR 0041), anything else `codex_failed` (retryable
 * unless the turn itself failed).
 */
export function codexProblem(problem: string, turnFailed: boolean, worked = false): CodexBrainEvent[] {
  if (USAGE_LIMIT.test(problem))
    return [{ type: "limit" }, { type: "error", code: "plan_limit", message: problem, worked }];
  if (CODEX_AUTH.test(problem)) return [{ type: "error", code: "not_logged_in", message: problem, retryable: true }];
  return [{ type: "error", code: "codex_failed", message: problem, ...(turnFailed ? {} : { retryable: true }) }];
}

/**
 * `codex exec --json` lines → brain events, plus what the turn's end needs
 * (the thread, the last answer, whether it completed or failed).
 */
export class CodexEventMapper {
  thread?: string;
  answer?: string;
  completed = false;
  failed?: string;
  lastError?: string;
  /** The turn ran a command, changed a file or called our bridge: a cut now loses work the API couldn't see. */
  private worked = false;

  constructor(
    private readonly opts: {
      cwd: string;
      model?: string;
      redact?: (text: string) => string;
      /** Thread id → its totals so far (`codexUsageFile`): a resumed thread's usage becomes the turn's own. */
      usage?: CodexThreads;
      mark?: (mark: CodexTurnMark) => void;
    } = { cwd: "" },
  ) {}

  private clean(text: string) {
    return this.opts.redact ? this.opts.redact(text) : text;
  }

  private rel(p: string) {
    if (!p || !this.opts.cwd) return p;
    const abs = path.resolve(this.opts.cwd, p);
    return isInside(this.opts.cwd, abs) ? path.relative(this.opts.cwd, abs).split(path.sep).join("/") : p;
  }

  /** One JSONL line (anything that isn't a JSON event is ignored). */
  line(raw: string): CodexBrainEvent[] {
    const text = raw.trim();
    if (!text.startsWith("{")) return [];
    let ev: Record<string, unknown>;
    try {
      ev = JSON.parse(text) as Record<string, unknown>;
    } catch {
      return [];
    }
    return this.event(ev);
  }

  event(ev: Record<string, unknown>): CodexBrainEvent[] {
    const str = (v: unknown) => (typeof v === "string" ? v : "");
    const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
    switch (ev.type) {
      case "thread.started":
        if (str(ev.thread_id)) this.thread = str(ev.thread_id);
        this.opts.mark?.("initMs");
        return [];
      case "turn.started":
        this.opts.mark?.("sentMs");
        return [];
      case "item.started":
        this.opts.mark?.("firstTokenMs");
        return [];
      case "turn.completed": {
        this.completed = true;
        const u = (ev.usage ?? {}) as Record<string, unknown>;
        const total = [num(u.input_tokens), num(u.cached_input_tokens), num(u.output_tokens)];
        const before = this.thread ? storedTotals(this.opts.usage?.get(this.thread)) : undefined;
        if (this.thread) this.opts.usage?.set(this.thread, JSON.stringify(total));
        // A new thread, or totals lower than last time (Codex counts again from zero): the reported usage is the turn's.
        const [input = 0, cached = 0, output = 0] =
          before && total.every((n, i) => n >= (before[i] ?? 0)) ? total.map((n, i) => n - (before[i] ?? 0)) : total;
        return [
          {
            type: "usage",
            input,
            output,
            source: "plan",
            ...(this.opts.model ? { model: this.opts.model } : {}),
            // Codex counts cached input inside `input_tokens`.
            ...(cached > 0 ? { cacheRead: cached } : {}),
          },
        ];
      }
      case "turn.failed":
        this.failed = this.clean(
          str((ev.error as { message?: unknown } | undefined)?.message) || this.lastError || "The turn failed",
        );
        return [];
      case "error":
        this.lastError = this.clean(str(ev.message) || "error");
        return [];
      case "item.completed": {
        const item = (ev.item ?? {}) as Record<string, unknown>;
        // An `error` item is a warning of Codex's own, said before the model starts.
        if (item.type !== "error") this.opts.mark?.("firstTokenMs");
        const id = str(item.id) || `codex-${Math.random().toString(36).slice(2)}`;
        if (item.type === "command_execution" || item.type === "file_change" || item.type === "mcp_tool_call")
          this.worked = true;
        switch (item.type) {
          case "agent_message": {
            const t = str(item.text);
            if (t.trim()) this.answer = this.clean(t);
            return [];
          }
          case "reasoning":
            return reasoningNotes([item.text], (t) => this.clean(t));
          case "command_execution":
            return [
              codexCommandCall(
                {
                  id,
                  command: str(item.command),
                  output: str(item.aggregated_output),
                  exitCode: typeof item.exit_code === "number" ? item.exit_code : null,
                  status: str(item.status),
                },
                (t) => this.clean(t),
              ),
            ];
          case "file_change": {
            const changes = (Array.isArray(item.changes) ? (item.changes as Record<string, unknown>[]) : []).flatMap(
              (c) => (str(c?.path) ? [{ path: this.rel(str(c.path)), kind: str(c.kind) || "update" }] : []),
            );
            return [codexFileChangeCall({ id, changes, failed: item.status === "failed" })];
          }
          case "web_search":
            return [codexWebSearchCall({ ...item, id }, (t) => this.clean(t))];
          default:
            return [];
        }
      }
      default:
        return [];
    }
  }

  /** The turn's end: one `done`, or `error` (after `limit` when the plan ran out). */
  finish(input: { exitCode: number | null; lastFile?: string; sessionId: string; stderr?: string }): CodexBrainEvent[] {
    const problem =
      this.failed ??
      (this.completed
        ? undefined
        : (this.lastError ??
          (input.exitCode === 0
            ? "Codex ended without finishing the turn"
            : `Codex exited with code ${input.exitCode ?? "?"}${input.stderr ? `: ${this.clean(input.stderr)}` : ""}`)));
    if (problem) return codexProblem(problem, this.failed !== undefined, this.worked);
    const text = this.answer ?? this.clean(input.lastFile?.trim() ?? "");
    return [
      ...(text ? [{ type: "text_delta" as const, text }] : []),
      { type: "done", text, session: { id: input.sessionId } },
    ];
  }
}

/**
 * What a Codex turn times of itself (`BrainTurnTimings`): a new process ready with its thread open, the turn handed to
 * it, the model's first item.
 */
export type CodexTurnMark = "initMs" | "sentMs" | "firstTokenMs";

export type CodexTurnStart = Pick<BrainTurnTimings, "warm" | "cold" | CodexTurnMark>;

/**
 * A turn's marks as an attempt at it starts: the ones before were another attempt's. But a second try on the process
 * the first one opened (Fast refused) is still that cold start.
 */
export const codexAttempt = (before: CodexTurnStart, warm: boolean, cold?: BrainColdCause): CodexTurnStart =>
  warm && before.initMs !== undefined ? { warm: false, initMs: before.initMs } : { warm, ...(cold ? { cold } : {}) };

export interface CodexTurnOptions {
  threads: CodexThreads;
  /** `codex exec`'s usage totals per thread (`codexUsageFile`). */
  usage: CodexThreads;
  /** A scratch folder for this turn (`last.txt`); removed afterwards. */
  workDir: string;
  emit: (event: CodexBrainEvent) => void;
  signal: AbortSignal;
  /**
   * For the turn's timings: whether an app-server already open runs it (`codex exec` never is, its cause `exec`). Said
   * as each attempt at the turn starts: the marks before it were another attempt's.
   */
  warm?: (warm: boolean, cold?: BrainColdCause) => void;
  /** For the turn's timings: that moment is now (an attempt's first of each counts). */
  mark?: (mark: CodexTurnMark) => void;
  /** How to start `agentes-runner mcp` (runtime + script); the stdio bridge. */
  mcpCommand?: string[];
  /** The daemon's MCP socket and the runner home (stdio bridge env). */
  socketPath?: string;
  runnerHome?: string;
  /** The agent's secrets: env for Codex, redaction for what leaves the machine (ADR 0027). */
  env?: Record<string, string>;
  redact?: (text: string) => string;
  /** Streamed text holds back this many characters (the longest secret − 1), as for Claude Code. */
  redactHold?: number;
  /** The first line of `codex --version` (default: the cached detection). */
  codexVersion?: () => string | undefined;
  /** Tests: the codex executable. */
  bin?: string;
  /** How `codex exec` starts (a worker under systemd: in the agent's AI CLIs slice, `scope-gate.ts`). */
  spawn?: Spawn;
  platform?: NodeJS.Platform;
  /** Windows: what holds Codex's commands here (default `windowsCodexSandbox`); null: couldn't tell. */
  windowsSandbox?: (version: string) => Promise<CodexSandbox | null>;
  /**
   * Protocol 15: the long-lived `codex app-server` processes
   * (`brain-codex-app.ts`): the turn runs there when it can (it takes
   * messages mid-turn); when it can't, `codex exec` runs it as before.
   */
  app?: CodexAppRunner;
}

/** What one Codex turn needs (either mode). */
export interface CodexTurnInput {
  runId: string;
  sessionId: string;
  cwd: string;
  model?: string;
  system: string;
  prompt: string;
  /** The whole conversation (`freshPromptOf`): what a new session reads instead of `prompt`, when resume was asked. */
  promptFresh?: string;
  /** `tools`: the run's tool names, space-separated (`BrainTurnRequest.mcp.tools`). */
  mcp: { token: string; url?: string; tools?: string };
  /** Protocol 10: folders allowed for the agent besides its own. */
  writableRoots?: string[];
  /** Protocol 13: the account (its threads are its own) and its folder (`CODEX_HOME`). */
  account?: { id: string; home: string };
  effort?: BrainEffort;
  /** Protocol 46: Fast mode on this turn. */
  speed?: BrainSpeed;
  /** Protocol 28: the agent's context limit in tokens. */
  contextTokens?: number;
  /** App-server mode: the agent (one process per agent and session) and its folder (the MCP bridge's). */
  agentId?: string;
  folder?: string;
  /** Protocol 16: the turn's permission profile (default `work`). */
  profile?: CommandProfile;
  /** Windows, a `plan` or `work` turn: the sandbox its Codex runs in (`runCodexTurn` chooses it). */
  windowsSandbox?: CodexWindowsSandbox;
  /** The agent never asks (`permissions.asks`): what a held command's refusal says (`PromptContext.asks`). */
  asks?: "never";
  /** Protocol 16: false for a background turn: its app-server closes when the turn ends. */
  keepAlive?: boolean;
  /** Protocol 41: the team's right hand (`codexTurnArgs`' `chat`), always on `codex exec`, killed at a tool of Codex's own. */
  chat?: boolean;
  /** Said in a live call: no bridge, any tool at all stops it, and nothing of it is kept. */
  spoken?: SpokenAnswer;
  /**
   * The server posts each answer as it comes (`BrainTurnRequest.answers`): a Codex turn's answer before the one an
   * urgent message starts is an `answer` event, never joined into `done`.
   */
  answers?: "each";
}

/** The app-server mode as `runCodexTurn` sees it (`CodexAppServers`). */
export interface CodexAppRunner {
  /** Runs the turn on an app-server, or with `exec` (`codex exec`) when it can't there. */
  turn(input: CodexTurnInput & { version: string }, opts: CodexTurnOptions, exec: () => Promise<void>): Promise<void>;
}

const codexVersion = cachedCodexVersion();

/** Runs one Codex turn and emits its events; ends with exactly one `done` or `error`. Never throws. */
export async function runCodexTurn(input: CodexTurnInput, opts: CodexTurnOptions): Promise<void> {
  const fail = (code: string, message: string, retryable?: boolean) =>
    opts.emit({ type: "error", code, message, ...(retryable ? { retryable } : {}) });
  const version = await (opts.codexVersion ?? codexVersion)();
  if (version === null)
    return fail("codex_failed", "Couldn't check Codex on this computer (`codex --version` didn't answer).", true);
  if (!version) return fail("codex_missing", "Codex is not installed on this computer.");
  // ADR 0053 §3 on Windows: a plan or work turn runs only inside a sandbox, MXC where Windows has it, else Codex's own
  // `unelevated` (`codex-windows.ts`).
  const windows = (opts.platform ?? process.platform) === "win32";
  let turnInput = input;
  if (windows && !input.chat) {
    const check =
      opts.windowsSandbox ??
      ((v: string) =>
        opts.runnerHome
          ? windowsCodexSandbox({ runnerHome: opts.runnerHome, version: v, ...(opts.bin ? { bin: opts.bin } : {}) })
          : Promise.resolve(null));
    const sandbox = await check(version).catch(() => null);
    if (sandbox === null) {
      return fail("codex_failed", windowsSandboxUnsureMessage(codexSandboxUnsure(version, opts.bin)), true);
    }
    if (sandbox === "none") return fail("windows_sandbox", WINDOWS_SANDBOX_MESSAGE);
    turnInput = { ...input, windowsSandbox: sandbox };
  }
  // A long-lived app-server takes messages mid-turn; exec runs the turns it can't (an older CLI, a failed handshake…).
  // A `chat` turn's flags exist only for `exec`, and so does leaving someone's own Codex rules out (`--ignore-rules`),
  // which a turn needs wherever Codex would load some (an allow there runs a command outside the sandbox, unasked).
  const appServer = !codexRulesNear(codexHomeOf(input.account), input.cwd);
  const run = (turn: CodexTurnInput, turnOpts: CodexTurnOptions) =>
    turnOpts.app && !turn.chat && appServer
      ? turnOpts.app.turn({ ...turn, version }, turnOpts, () => runCodexExec(turn, turnOpts, version))
      : runCodexExec(turn, turnOpts, version);
  const { speed: _speed, ...standard } = turnInput;
  if (input.speed !== "fast" || (!input.account && !(await ownChatGptSignIn(opts)))) return run(standard, opts);
  // Fast never costs a reply: failed before anything happened, the same turn goes again at standard speed.
  const first: { started?: boolean; refused?: string } = {};
  await run(turnInput, {
    ...opts,
    emit: (event) => {
      if (event.type === "error" && !first.started && fastMayHaveFailed(event)) first.refused = event.message;
      else {
        first.started = true;
        opts.emit(event);
      }
    },
  });
  const { refused } = first;
  if (refused === undefined) return;
  return run(standard, {
    ...opts,
    emit: (event) => {
      if (event.type === "done") opts.emit({ type: "speed_fallback", message: refused });
      opts.emit(event);
    },
  });
}

/** One turn as `codex exec --json` (`version`: what that Codex said it is). */
async function runCodexExec(input: CodexTurnInput, opts: CodexTurnOptions, version: string): Promise<void> {
  const fail = (code: string, message: string, retryable?: boolean) =>
    opts.emit({ type: "error", code, message, ...(retryable ? { retryable } : {}) });
  opts.warm?.(false, "exec");
  const threadKey = codexThreadKey(input.sessionId, input.account?.id);
  const thread = opts.threads.get(threadKey);
  const platform = opts.platform ?? process.platform;
  const windows = platform === "win32";
  mkdirSync(opts.workDir, { recursive: true });
  const lastFile = path.join(opts.workDir, "last.txt");
  rmSync(lastFile, { force: true });
  const system = codexInstructions(input.system, input.chat, input.mcp.tools);
  // Windows takes none of them on the command line, a resumed thread has them.
  const { head, rest } = windows || thread ? { head: system, rest: "" } : splitInstructions(system);
  const args = codexTurnArgs({
    cwd: input.cwd,
    lastFile,
    runId: input.runId,
    ...(input.model ? { model: input.model } : {}),
    instructions: head,
    ...(thread ? { thread } : {}),
    ...(input.spoken
      ? { ephemeral: true, images: input.spoken.pictures }
      : { mcp: input.mcp.url ? { url: input.mcp.url } : { ...(opts.mcpCommand ? { command: opts.mcpCommand } : {}) } }),
    ...(input.writableRoots?.length ? { writableRoots: input.writableRoots } : {}),
    ...(input.effort ? { effort: input.effort } : {}),
    ...(input.speed ? { speed: input.speed } : {}),
    ...(input.contextTokens ? { contextTokens: input.contextTokens } : {}),
    profile: input.profile ?? "work",
    ...(input.chat ? { chat: true } : {}),
    ...(windows ? { windows } : {}),
    ...(windows && input.windowsSandbox ? { windowsSandbox: input.windowsSandbox } : {}),
  });
  const base: NodeJS.ProcessEnv = {
    ...withoutContainers(input.chat ? withoutSignIns(process.env) : process.env),
    ...(opts.env ?? {}),
    ...(input.spoken
      ? {}
      : {
          [CODEX_MCP_ENV[0]]: input.mcp.token,
          ...(opts.socketPath ? { [CODEX_MCP_ENV[1]]: opts.socketPath } : {}),
          ...(opts.runnerHome ? { [CODEX_MCP_ENV[2]]: opts.runnerHome } : {}),
        }),
  };
  // ADR 0041: the account's folder is this turn's Codex home, and nothing else signs it in.
  const env = input.account ? accountEnv("codex", input.account.home, base) : base;
  const mapper = new CodexEventMapper({
    cwd: input.cwd,
    ...(input.model ? { model: input.model } : {}),
    ...(opts.redact ? { redact: opts.redact } : {}),
    usage: opts.usage,
    ...(opts.mark ? { mark: opts.mark } : {}),
  });

  const launch = codexLaunch(args, {
    ...(opts.bin ? { bin: opts.bin } : {}),
    platform,
    pathList: envValue(env, "PATH", platform) ?? "",
  });
  if ("error" in launch) return fail(launch.missing ? "codex_missing" : "codex_failed", launch.error);
  let child: ChildProcess;
  const startedAt = Date.now();
  try {
    child = (opts.spawn ?? spawn)(launch.file, launch.args, {
      cwd: input.cwd,
      env: launch.env ? { ...env, ...launch.env } : env,
      stdio: ["pipe", "pipe", "pipe"],
      // Its own process group, so `killTree` takes what it started along. Not on Windows: there it would have no
      // console, so every command it runs would open a window of its own, and it would outlive the runner.
      detached: !windows,
      windowsHide: true,
      ...(launch.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
    });
  } catch (err) {
    return fail("codex_failed", err instanceof Error ? err.message : String(err));
  }

  let stderr = "";

  const stderrText = new ConsoleDecoder();
  child.stderr?.on("data", (c: Buffer) => {
    // Never a failure by itself (the person's own MCP servers log here); kept for a bad exit.
    stderr = (stderr + stderrText.write(c)).slice(-2000);
  });
  const lines = createInterface({ input: child.stdout as NonNullable<ChildProcess["stdout"]> });
  // A `chat` turn that used a tool of Codex's own ends there: nothing after it is passed on.
  let breach: string | null = null;
  const stop = (why: string) => {
    breach = why;
    killTree(child, "SIGKILL");
  };
  const pass = (line: string) => {
    for (const event of mapper.line(line)) opts.emit(event);
    if (mapper.thread) opts.threads.set(threadKey, mapper.thread);
  };
  // A call that never ran doesn't end it (`codex-refused.ts`). While Codex's record of one is looked up, the lines after
  // it are still checked, and passed on once it is found. A spoken turn has no bridge and keeps no record.
  const ours = ourBareCalls(input.mcp.tools);
  const bareCalls = new Map<string, number>();
  const lookups = new Set<Promise<void>>();
  let held: string[] = [];
  const neverRan = (ev: Record<string, unknown>, why: string): boolean => {
    const tool = input.spoken ? null : endedBareCall(ev);
    if (tool === null) return false;
    if (ours.has(tool)) return true;
    const count = (bareCalls.get(tool) ?? 0) + 1;
    bareCalls.set(tool, count);
    const home = envValue(env, "CODEX_HOME", platform) || path.join(homedir(), ".codex");
    const lookup = codexRefused({ home, thread: mapper.thread, since: startedAt }, tool, count).then((refused) => {
      lookups.delete(lookup);
      if (breach) return;
      if (!refused) return stop(why);
      if (lookups.size) return;
      const waiting = held;
      held = [];
      for (const line of waiting) pass(line);
    });
    lookups.add(lookup);
    return true;
  };
  (lines as unknown as EventEmitter).on("line", (line: string) => {
    if (breach) return;
    if (input.chat) {
      try {
        const ev = JSON.parse(line) as Record<string, unknown>;
        const why = codexChatBreach(ev, !input.spoken);
        if (why && !neverRan(ev, why)) return stop(why);
      } catch {
        // Not an event.
      }
    }
    if (lookups.size) held.push(line);
    else pass(line);
  });
  child.stdin?.on("error", () => {});
  const fresh = thread ? undefined : input.promptFresh;
  if (fresh) opts.emit({ type: "session_fresh" });
  const prompt = fresh ?? input.prompt;
  // Windows: a new thread's instructions lead its first prompt (`codexTurnArgs` leaves them off the command line).
  child.stdin?.end(windows && !thread ? codexStdinPrompt(system, prompt) : withRestOfInstructions(rest, prompt));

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
  await Promise.all(lookups);

  let last: string | undefined;
  try {
    if (existsSync(lastFile)) last = readFileSync(lastFile, "utf8");
  } catch {
    // none
  }
  try {
    rmSync(opts.workDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  } catch {
    // Windows keeps a file a program still holds open (an antivirus, the indexer): it stays behind, the turn goes on.
  }

  if (opts.signal.aborted) return fail("canceled", "The turn was canceled.");
  if (breach) return fail("tools_not_locked", breach);
  // cmd.exe's "not recognized" (a launcher of Codex's started there whose program is gone).
  const missing =
    (exit.error as NodeJS.ErrnoException | undefined)?.code === "ENOENT" || (windows && exit.code === 9009);
  if (missing) return fail("codex_missing", "Codex is not installed on this computer.");
  if (exit.error) return fail("codex_failed", exit.error.message);
  const refused = exit.code !== 0 && !mapper.thread ? codexRefusal(stderr) : null;
  if (refused) {
    const said = opts.redact ? opts.redact(refused) : refused;
    return fail("codex_failed", `Codex at ${launch.file} (${version}) said: ${said}. Update the Codex at that path.`);
  }
  for (const event of mapper.finish({
    exitCode: exit.code,
    lastFile: last,
    sessionId: input.sessionId,
    stderr: stderr.trim(),
  })) {
    opts.emit(event);
  }
}

/** What the runner's `brain.turn` handler hands the Codex branch. */
export interface CodexBrainContext {
  /** The agent's own folder (real path), as `handleRequest` resolved it for the request. */
  folder: string;
  /** `false`: started with `--no-exec`. */
  exec: boolean;
  /** The runner home (threads file, per-turn scratch, bridge env). */
  runnerHome: string;
  secretsDir?: string;
  /** The stdio MCP bridge: the daemon socket and how to start `agentes-runner mcp`. */
  mcp?: { socketPath: string; command: string[] };
  threads?: CodexThreads;
  usage?: CodexThreads;
  codexVersion?: () => string | undefined;
  bin?: string;
  /** Protocol 10: folders allowed for the agent besides its own (real paths). */
  grants?: string[];
  /** Protocol 13: the accounts' folders (ADR 0041); without it a turn with an account is `account_missing`. */
  accounts?: AccountFolders;
  /** Set per request in a worker (protocol 29): what root handed this turn for its account (`AccountManager.grant`). */
  grant?: AccountGrant;
  /** Protocol 15: the app-server processes (live steering); without it every turn is `codex exec`. */
  app?: CodexAppRunner;
  spawn?: Spawn;
  /** One answer in a live call: a `chat` turn in this folder, with no bridge. */
  spoken?: SpokenAnswer;
}

const threadStores = new Map<string, CodexThreads>();

/**
 * The dispatch hook: `brain.turn` with `kind: "codex"` → resolves the turn's
 * folder in the agent's own folder, loads its secrets and runs the turn,
 * emitting each event (the caller wraps them in `brain.event` and sends
 * `brain.done`).
 */
export async function handleCodexBrainTurn(
  ctx: CodexBrainContext,
  req: CodexBrainTurnRequest,
  scope: { signal: AbortSignal; emit: (event: CodexBrainEvent) => void } & Pick<CodexTurnOptions, "warm" | "mark">,
): Promise<void> {
  if (!ctx.exec) {
    throw new RunnerError(
      "exec_disabled",
      "Commands are turned off on this computer (the runner was paired with --no-exec)",
    );
  }
  if (!req.agent) throw new RunnerError("bad_request", "A brain turn belongs to an agent");
  if (typeof req.runId !== "string" || !/^[a-zA-Z0-9-]{8,64}$/.test(req.runId)) {
    throw new RunnerError("bad_request", "runId is invalid");
  }
  if (typeof req.session?.id !== "string" || !/^[a-zA-Z0-9-]{8,64}$/.test(req.session.id)) {
    throw new RunnerError("bad_request", "session.id is invalid");
  }
  if (!ctx.spoken && (typeof req.mcp?.token !== "string" || !req.mcp.token))
    throw new RunnerError("bad_request", "mcp.token is required");
  const folder = ctx.folder;
  // A `chat` turn starts in an empty folder of its own, whatever the request names, with no grants nor secrets.
  const chat = req.permissions?.mode === "chat";
  let cwd = ctx.spoken ? ctx.spoken.cwd : chat ? chatFolder(ctx.runnerHome, String(req.agent.id)) : folder;
  if (!chat && typeof req.cwd === "string" && req.cwd.trim() !== "") {
    const resolved = await resolveForAgent(folder, ctx.grants, req.cwd);
    if (!resolved.exists) throw new RunnerError("not_found", `The folder ${req.cwd} doesn't exist`);
    cwd = resolved.abs;
  }
  // ADR 0041: the account's folder or nothing (never the machine's own sign-in instead).
  let account: { id: string; home: string } | undefined;
  let release: (() => void) | undefined;
  const accountId: unknown = req.account;
  if (accountId !== undefined && accountId !== null && accountId !== "") {
    if (!isAccountId(accountId)) throw new RunnerError("bad_request", "Invalid account id");
    const signIn = await accountSignIn(ctx.accounts, "codex", accountId, ctx.grant);
    if (signIn === "signed_out") {
      scope.emit({ type: "error", code: "not_logged_in", message: ACCOUNT_SIGNED_OUT, retryable: true });
      return;
    }
    if (signIn === "missing") {
      scope.emit({ type: "error", code: "account_missing", message: ACCOUNT_MISSING_MESSAGE.codex, retryable: false });
      return;
    }
    account = { id: accountId, home: signIn.home };
    release = signIn.release;
  }
  // Starting in one of its checkouts (`repos/owner/name`), the agent keeps its whole folder (its other checkouts).
  const writableRoots = chat
    ? []
    : [...(cwd !== folder ? [folder] : []), ...(ctx.grants ?? []).filter((g) => !isInside(g, cwd))];
  const secrets = chat ? null : await agentSecrets(ctx.secretsDir, req.agent);
  const file = codexThreadsFile(ctx.runnerHome);
  const threads = ctx.threads ?? threadStores.get(file) ?? new CodexThreads(file);
  threadStores.set(file, threads);
  const usageFile = codexUsageFile(ctx.runnerHome);
  const usage = ctx.usage ?? threadStores.get(usageFile) ?? new CodexThreads(usageFile);
  threadStores.set(usageFile, usage);
  try {
    await runCodexTurn(
      {
        runId: req.runId,
        sessionId: req.session.id,
        cwd,
        ...(typeof req.model === "string" && req.model ? { model: req.model } : {}),
        system: typeof req.system === "string" ? req.system : "",
        prompt: typeof req.prompt === "string" ? req.prompt : "",
        promptFresh: freshPromptOf(req),
        mcp: {
          token: req.mcp.token,
          ...(typeof req.mcp.url === "string" && req.mcp.url ? { url: req.mcp.url } : {}),
          ...(typeof req.mcp.tools === "string" && req.mcp.tools ? { tools: req.mcp.tools.slice(0, 64_000) } : {}),
        },
        ...(writableRoots.length ? { writableRoots } : {}),
        ...(account ? { account } : {}),
        ...(isBrainEffort(req.effort) ? { effort: req.effort } : {}),
        ...(req.speed === "fast" && !chat ? { speed: "fast" as const } : {}),
        ...(isContextTokens(req.contextTokens) ? { contextTokens: req.contextTokens } : {}),
        agentId: String(req.agent.id),
        folder,
        profile: codexProfileOf(req),
        ...(req.permissions?.asks === "never" ? { asks: "never" as const } : {}),
        ...(req.keepAlive === false ? { keepAlive: false } : {}),
        ...(chat ? { chat } : {}),
        ...(ctx.spoken ? { spoken: ctx.spoken } : {}),
        ...(req.answers === "each" ? { answers: "each" as const } : {}),
      },
      {
        threads,
        usage,
        workDir: path.join(ctx.spoken?.dir ?? path.join(ctx.runnerHome, "brain"), "turns", req.runId),
        emit: scope.emit,
        signal: scope.signal,
        ...(scope.warm ? { warm: scope.warm } : {}),
        ...(scope.mark ? { mark: scope.mark } : {}),
        runnerHome: ctx.runnerHome,
        ...(ctx.mcp ? { mcpCommand: ctx.mcp.command, socketPath: ctx.mcp.socketPath } : {}),
        env: { ...secrets?.env, ...turnZoneEnv(req.timeZone) },
        ...(secrets ? { redact: secrets.redact, redactHold: secrets.hold } : {}),
        ...(ctx.codexVersion ? { codexVersion: ctx.codexVersion } : {}),
        ...(ctx.bin ? { bin: ctx.bin } : {}),
        ...(ctx.app ? { app: ctx.app } : {}),
        ...(ctx.spawn ? { spawn: ctx.spawn } : {}),
      },
    );
  } finally {
    release?.();
  }
}
