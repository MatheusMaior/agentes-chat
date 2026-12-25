import type {
  BrainEffort,
  BrainProgressKind,
  BrainRefusedBy,
  BrainSpeed,
  BrainStallPhase,
  BrainTurnRequest,
  BrainTurnTimings,
  ProviderFailureCause,
  WireWorkflowAgent,
} from "@agenteschat/adapters";
import type { ToolImage } from "@agenteschat/providers";
import { CLI_PINS, type PinCli } from "@agenteschat/providers/cli-pins";
import { planOf } from "@agenteschat/providers/plans";
import type { CodeSetup } from "../git/machine";

export type BrainKind = "model" | "claude_code" | "codex" | "cursor" | "opencode" | "grok" | "antigravity" | "devin";

/** A brain that runs on the agent's computer with a person's plan (ADR 0114 adds Cursor). */
export type ComputerBrainKind = Exclude<BrainKind, "model">;

/** What people call each computer brain's CLI, in messages. */
export const BRAIN_NAMES: Readonly<Record<ComputerBrainKind, string>> = {
  claude_code: "Claude Code",
  codex: "Codex",
  cursor: "Cursor",
  opencode: "OpenCode",
  grok: "Grok Build",
  antigravity: "Antigravity CLI",
  devin: "Devin CLI",
};

/** The pin list's name for each computer brain's CLI (`CLI_PINS`). */
const PIN_OF_BRAIN: Readonly<Record<ComputerBrainKind, PinCli>> = {
  claude_code: "claude",
  codex: "codex",
  cursor: "cursor",
  opencode: "opencode",
  grok: "grok",
  antigravity: "antigravity",
  devin: "devin",
};

/** `hello.os` as the pin list names systems. */
const PIN_SYSTEM: Readonly<Record<string, string>> = { darwin: "darwin-", linux: "linux-", windows: "win32-" };

/**
 * Whether a computer brain runs on a computer's system (`hello.os`): its vendor makes a build of its CLI for that
 * system and the pin list carries it (`CLI_PINS`, ADR 0228 §6). Six do for macOS, Linux and Windows; on Windows each
 * account's sign-in stays in its own folder (`accountEnv`). The Devin CLI's pin has no Windows build: there it doesn't
 * read an account's folder as its home (ADR 0253). A system nobody reported, or one the list doesn't name, passes: the
 * runner says.
 */
export function brainRunsOn(kind: ComputerBrainKind, os: string | null | undefined): boolean {
  const prefix = os ? PIN_SYSTEM[os] : undefined;
  if (!prefix) return true;
  return Object.keys(CLI_PINS[PIN_OF_BRAIN[kind]].builds).some((p) => p.startsWith(prefix));
}

/** A turn refused because its brain doesn't run on its computer's system (`brainRunsOn`): no runner asked, no retry. */
export const SYSTEM_REFUSED = "brain_system";

/** The plan each computer brain thinks with, as people buy it. */
export const BRAIN_PLAN_NAMES: Readonly<Record<ComputerBrainKind, string>> = {
  claude_code: "Claude",
  codex: "ChatGPT",
  cursor: "Cursor",
  opencode: "OpenCode",
  grok: "Grok",
  antigravity: "Gemini",
  devin: "Devin",
};

/**
 * A turn's permissions as its brain can keep them for an agent that always asks (ADR 0173). `prompts`: every call of
 * the CLI's own tools can reach our prompt (Claude Code on a runner that reads `permissions.asks`). Any other brain,
 * and an older runner, gets a `plan` turn: its own tools only read, so every change goes through our tools, which ask.
 */
export function askingPermissions(
  permissions: BrainTurnRequest["permissions"],
  prompts: boolean,
): BrainTurnRequest["permissions"] {
  if (permissions?.asks !== "always" || prompts || (permissions.mode ?? "work") !== "work") return permissions;
  return { ...permissions, mode: "plan" };
}

/** Brains that run on the agent's computer with a person's plan. */
export const isComputerBrain = (v: unknown): v is ComputerBrainKind =>
  v === "claude_code" ||
  v === "codex" ||
  v === "cursor" ||
  v === "opencode" ||
  v === "grok" ||
  v === "antigravity" ||
  v === "devin";

/**
 * Brains whose shell runs in a sandbox of the CLI's own (ADR 0053 §3, 0114, 0142, 0143), the limit of what their turns
 * do. Claude Code's own sandbox is never switched on here, and OpenCode has none.
 */
export const isSandboxedBrain = (v: unknown) => v === "codex" || v === "cursor" || v === "grok" || v === "antigravity";

/** The plan's name in a note: the coding plan's maker, else Claude's or ChatGPT's. */
export function planName(kind: BrainKind, provider?: string): string {
  const plan = planOf(provider);
  if (plan) return provider === "opencode" ? plan.name : plan.maker;
  return isComputerBrain(kind) ? BRAIN_PLAN_NAMES[kind] : "Claude";
}

/** The account a computer brain runs with (ADR 0041): a folder on the agent's machine. */
export interface BrainAccount {
  id: string;
  /** What people call it, for messages anyone may read (`accountDisplayName`): never the automatic "Claude 2". */
  label: string;
  status: "active" | "signed_out";
  /** A key account's coding plan (`zai`…), which names the models it runs. */
  provider?: string;
  /** Its provider holds it (`machine_accounts.provider_hold`): no turn goes to it, with the appeal link if any. */
  hold?: { appealUrl?: string };
}

/** A tool as the engine offers it to a brain (same data the Tool Gateway lists for the run). */
export interface BrainTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>; // JSON Schema object
  /** The same in every run of the agent (`ToolSpec.stable`): the model brain's cached start of the tool list. */
  stable?: boolean;
  /**
   * A computer brain's harness lists it with its schema from the first round instead of holding it behind its own
   * tool search (the bridge's `tools/list`).
   */
  upFront?: boolean;
}

/** What a computer brain needs to reach the agent's machine. */
export interface BrainSession {
  /** Stable per thread (or per mission session): the executor's session id. */
  id: string;
  /** True when the session already exists on the machine (resume), false to start it. */
  resume: boolean;
  machineId: string;
  /** Folder on the machine (relative to the agent folder), e.g. "" or a mission repo dir. */
  cwd: string;
  /** Start in the agent's own folder, never one of its checkouts: the folder of its session before was gone. */
  ownFolder?: boolean;
  /** A code session's turn (ADR 0215): `cwd` is its worktree. */
  codeSession?: boolean;
  /**
   * Resumed from the conversation's last run: what that run's conversation said of the tools and lines here
   * (`Transcript.sessionParts`; null: nothing kept), so the turn reads them again when they changed.
   */
  partsRead?: string | null;
  /** With `partsRead`: that run's blocks of what it can do here, so the turn says only their changed lines. */
  refreshRead?: string[];
  /**
   * A new session where the conversation had a recent one: why that one wasn't picked up, `size`, and the names of
   * the parts of its prompt key that changed (`Transcript.promptParts`), else `prompt`.
   */
  notPickedUp?: string[];
}

export interface BrainTurn {
  runId: string;
  orgId: string;
  agentId: string;
  /** The person behind the run (ADR 0141): the model brain's calls count for them; null: nobody's. */
  personId?: string | null;
  channelId: string;
  threadRootId: string | null;
  /** The engine-built context (context.ts): system text + conversation, same for every brain. */
  system: string;
  /**
   * Computer brains: what holds for this conversation only ("# This conversation", `conversationText`), left out of
   * `system` so that is the same in every conversation of the agent. Read once per session (`systemWithConversation`
   * where a brain takes none apart).
   */
  conversation?: string;
  messages: Array<{ role: "user" | "assistant"; content: string }>;
  /** Tools this run may use (from the Tool Gateway, scopes applied). */
  tools: BrainTool[];
  /** Model id or alias for this brain ("claude-opus-5-5", "opus", "sonnet", "gpt-…"); undefined = brain default. */
  model?: string;
  /** Computer brains only. */
  session?: BrainSession;
  /** Computer brains: the account to run with (absent: the computer's own sign-in). */
  account?: BrainAccount;
  /** How hard it thinks (absent: the CLI's or the API's default); the model brain only gets one from "Automático". */
  effort?: BrainEffort;
  /** Codex: `fast` on a conversation's turn of an agent set to it (`brainSpeedFor`); absent: standard speed. */
  speed?: BrainSpeed;
  /** Computer brains: the agent's context limit in tokens (`agents.context_tokens`); absent: the model's window. */
  contextTokens?: number;
  /** Computer brains: a person waits on this turn (the line's first rank); the runner holds a slot for one. */
  personWaiting?: boolean;
  /** Computer brains: work asked for in a live call the agent is in; its computer puts it first while the turn runs. */
  inCall?: boolean;
  /**
   * Computer brains: this turn only answers a routine's question about its script, its firing's work done (ADR 0317
   * §1). It gets our tools and nothing else, so its shell can't act outside the firing's record either: the gateway
   * keeps those tools to reads and the script (`scriptAnswerAllows`).
   */
  scriptAnswer?: true;
  /**
   * Computer brains: the IANA zone of "Now" in the context (the person's, else the workspace's, a routine's own), which
   * the CLI's clock reads too, so the date it sees is the one the person lives.
   */
  timeZone?: string;
  /** The text the person/system sent that starts this turn (also the last user message). */
  trigger: string;
  /**
   * Computer brains: the checkouts' sync already started for this turn (during the quiet window), used instead of
   * starting one (`prepareAgentCode`).
   */
  code?: Promise<CodeSetup | null>;
  /**
   * Computer brains: the run's turn already runs on `session`'s computer, started by a worker that is gone
   * (`Transcript.reattach`): it is taken over there, never started. Not there any more, the turn ends in `turn_gone`.
   * A turn left running there for the next worker, this one stopping, ends in `turn_left`.
   */
  reattach?: true;
}

export interface ToolResult {
  content: string;
  isError?: boolean;
  /** Pictures and PDFs the tool returned, for the CLI to show (`MCP_IMAGES_PROTOCOL`). */
  images?: ToolImage[];
  /** The call is gated: the run pauses until a person decides (ADR 0015 approval or ask_user). */
  pause?: { kind: "approval" | "input"; id: string };
}

/** A person's message handed to a computer brain's turn in progress (live steering). */
export interface SteerMessage {
  /** A fresh UUID per handoff: `steer_read` names it once the turn read it. */
  uuid: string;
  /** Rendered as the loop renders messages read between turns. */
  text: string;
  /** "Parar e mandar": read now (the running tool moved to the background); a brain that can't is `unsupported`. */
  urgent?: boolean;
}

/**
 * `accepted`: handed to the turn (read later: `steer_read`). `unsupported`:
 * this turn can't take messages mid-turn (they wait for its end), or not an
 * urgent one (the turn is stopped and started again instead). `no_turn`: the
 * turn isn't there (just ended, or not started yet).
 */
export type SteerReply =
  | { status: "accepted"; accepted: string[] }
  | { status: "unsupported" | "no_turn"; reason?: string };

export interface BrainIO {
  signal: AbortSignal;
  /** Model brain: the engine executes tool calls through the Tool Gateway. */
  executeTool(call: { id: string; name: string; input: unknown }): Promise<ToolResult>;
  /**
   * Computer brains that can take messages mid-turn (Claude Code on runner
   * protocol 15) hand the engine a way to, once the turn is on its way, and
   * `null` when it ends. Brains that can't never call it.
   */
  steerable?(steer: ((messages: SteerMessage[]) => Promise<SteerReply>) | null): void;
  /** A step before the model has the turn (`inPhase`): `null` once it is over. */
  phase?(phase: BrainPhase | null): void;
}

/** What a turn waits on before its model: `code`, the agent's checkouts being updated (`prepareAgentCode`). */
export type BrainPhase = "code";

export type BrainEvent =
  | { type: "text_delta"; text: string }
  /**
   * A note the model wrote between its calls that its API keeps apart from the reply's text (Claude's progress update,
   * a reasoning summary): the work's narration, never the reply. An older server drops it.
   */
  | { type: "note"; text: string }
  /** `executed` present = already executed elsewhere (computer brains via the MCP bridge): the engine only records/displays it. */
  | { type: "tool_call"; id: string; name: string; input: unknown; executed?: ToolResult }
  | {
      type: "usage";
      /** Every input token the turn read (cache included); `cacheRead`/`cacheWrite` say how much of it was cache. */
      input: number;
      output: number;
      source: "api" | "plan";
      model?: string;
      cacheRead?: number;
      cacheWrite?: number;
      /**
       * Computer brains: the API calls the turn made, the most uncached input and whole input one of them read, and
       * the whole input its last one read (the session's size as the turn ends).
       */
      calls?: number;
      maxUncached?: number;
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
      /** The computer dropped because our own server stopped (a restart): never from the runner's wire. */
      serverStop?: boolean;
      /** A `plan_limit`: whether the turn used a tool before it was cut (absent: an older runner, counted as worked). */
      worked?: boolean;
      /** Claude Code (runner protocol 50): why the provider refused or failed it, and its HTTP status. */
      cause?: ProviderFailureCause;
      httpStatus?: number;
      /** How the turn went until it failed (`done.timings`), from a newer runner. */
      timings?: BrainTurnTimings;
    }
  /** Messages handed mid-turn (`BrainIO.steerable`) that the turn read, by their `uuid`. */
  | { type: "steer_read"; uuids: string[] }
  /**
   * A computer brain finished an answer and went on (a message handed mid-turn read after it, work moved to the
   * background): its own message now (ADR 0112). `done` holds only what came after it.
   */
  | { type: "answer"; text: string }
  /** Fast failed (`message`: the provider's words) and this turn answered at standard speed. */
  | { type: "speed_fallback"; message: string }
  /** Resume was asked, but the computer's CLI started a new session, given the whole conversation (`promptFresh`). */
  | { type: "session_fresh" }
  /**
   * A computer brain started a call of its own: shown only, its `tool_call` with `executed` follows. `input`: what it
   * was given, from a newer runner (a code session shows its line while it runs, ADR 0215).
   */
  | { type: "tool_started"; id: string; name: string; input?: unknown }
  /** What a command of the brain's own prints while it runs (Codex's), by its call: shown live in a code session. */
  | { type: "tool_output"; id: string; stream: "stdout" | "stderr"; text: string }
  /** A file a tool of the brain's own made, in the agent's folder (Codex's image generation): shown with the reply. */
  | { type: "file"; path: string }
  /**
   * The computer stopped the brain's CLI for its silence (where it was, the tool that ran and on what, how long): the
   * turn goes on in a resumed session (`resumed`), or ends (`brain_stalled`). Kept on the run's trail.
   */
  | { type: "stalled"; phase: BrainStallPhase; tool?: string; label?: string; silentMs: number; resumed: boolean }
  /** Its CLI refused a call of its own before it ran or reached the bridge (Codex's automatic review). Kept on the trail. */
  | { type: "refused"; by: BrainRefusedBy; tool: string; label?: string; why?: string }
  /**
   * A call of the brain's own that runs subagents (Claude Code's `Agent`, `Workflow`, ADR 0215) while they work: the
   * subagent's latest call, how many it made, a workflow's agents, `ended` once over. Shown live only.
   */
  | {
      type: "tool_progress";
      id: string;
      kind: BrainProgressKind;
      step?: { name: string; input?: unknown };
      calls?: number;
      agents?: WireWorkflowAgent[];
      ended?: { failed?: boolean };
    };

export interface Brain {
  kind: BrainKind;
  run(turn: BrainTurn, io: BrainIO): AsyncIterable<BrainEvent>;
  /**
   * The run was claimed: its computer starts the CLI its turn will most likely use now, while the engine builds the
   * turn (`brain.warm`). Best effort, never fails; `turn` has no words yet. True: the computer said the session's CLI
   * is open now, so the turn starts no process.
   */
  warm?(turn: BrainTurn): Promise<boolean | undefined>;
}
