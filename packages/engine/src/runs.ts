import { providerAppealUrl } from "@agenteschat/adapters";
import { and, type Executor, eq, inArray, isNull, notInArray, or, type SQL, schema, sql } from "@agenteschat/db";
import { serverText } from "@agenteschat/i18n";
import type { AppLocale } from "@agenteschat/i18n/locale";
import { PROVIDERS, type ProviderCause, ProviderError, providerCause } from "@agenteschat/providers";
import { wakeLineOfRun } from "./approval-order";
import { contextFull, emptyAnswer } from "./brains/failure-causes";
import { BRAIN_NAMES, type ComputerBrainKind, planName, SYSTEM_REFUSED } from "./brains/types";
import { kickSignInLine } from "./computer-queue";
import { UNREADABLE_KEY } from "./errors";
import { cutText, pgSafeJson } from "./format";
import { queueTaskWorkEnded } from "./issue-work";
import { recordRunFinished } from "./operator-events";
import { AGENTS_PAUSED_WAIT, runState } from "./run-state";
import { markSetupUsed } from "./setup-checklist";
import { BILLING_HOLDS, standingErrorDetail, standingText } from "./standing";
import { cliErrorWords, redactCredentials } from "./tool-detail";
import type { ToolContext } from "./tools/types";

/** How often a running run's worker says it is alive; after `RUN_STALE_MS` without it, the run is recovered. */
export const RUN_HEARTBEAT_MS = 20_000;
export const RUN_STALE_MS = 2 * 60_000;

const { agentRuns, agentRunSteps, runToolTokens } = schema;

export type AgentRun = typeof agentRuns.$inferSelect;
export type RunStatus = AgentRun["status"];

/**
 * For a select over `agent_runs`: parked on a provider outage (`transcript.outage`), it resumes by itself. The marker
 * stays until a turn answers, so a run that waits on its computer or its plan since (`waitingMachineId`,
 * `waitingForBrain`) reads as that wait, never as the provider being down.
 */
export const outageParkedSql = sql<boolean>`(${agentRuns.status} = 'waiting_input' and ${runState} -> 'outage' is not null
  and ${agentRuns.waitingMachineId} is null and ${runState} -> 'waitingForBrain' is null)`;

/** `outageParkedSql` for a loaded run. */
export function outageParkedOf(run: Pick<AgentRun, "status" | "waitingMachineId" | "transcript">): boolean {
  const t = run.transcript as { outage?: unknown; waitingForBrain?: unknown } | null;
  return run.status === "waiting_input" && !run.waitingMachineId && Boolean(t?.outage) && !t?.waitingForBrain;
}

/** For a select over `agent_runs`: parked by an admin's pause of all agents (`agents-pause.ts`), until Resume. */
export const pausedByAdminSql = sql<boolean>`(${agentRuns.status} = 'waiting_input'
  and coalesce(${runState}->'waitingForBrain'->>'code' = ${AGENTS_PAUSED_WAIT}::text, false))`;

/** `pausedByAdminSql` for a raw select over `agent_runs r`. */
export const pausedRowSql = sql`(r.status = 'waiting_input'
  and coalesce(coalesce(r.state, r.transcript)->'waitingForBrain'->>'code' = ${AGENTS_PAUSED_WAIT}::text, false))`;

/**
 * For a select over `agent_runs`: it ended without answering, so its receipt reads "didn't reply": it passed and posted
 * nothing anywhere (the `passed` step is `silent`, `endQuietly`), or it was canceled before it started.
 * `agent_runs.id` is spelled out: a one-table select renders columns unqualified, and a bare "id" in the
 * subquery would be the step's.
 */
export const passedSql = sql<boolean>`((${agentRuns.status} = 'done' and ${agentRuns.replyMessageId} is null
  and exists (select 1 from ${agentRunSteps} where ${agentRunSteps.runId} = agent_runs.id
  and ${agentRunSteps.kind} = 'context' and ${agentRunSteps.data}->'passed'->>'silent' = 'true'))
  or (${agentRuns.status} = 'canceled' and ${agentRuns.startedAt} is null))`;

/**
 * For a select over `agent_runs`: waiting for its computer, in line for room (`queued`) or for it to be back (`away`),
 * or long work waiting in the agent's line of work (`line`, ADR 0121): nobody is asked anything. A run an admin's pause
 * of all agents parked reads as in line too, a word every app has: it goes on by itself on Resume.
 */
export const computerWaitSql = sql<
  "queued" | "away" | "line" | "offline" | "reconnecting" | null
>`(case when ${agentRuns.status} = 'waiting_input'
  and ${agentRuns.waitingMachineId} is not null then (case when ${runState}->'waitingForBrain'->>'code' = 'busy'
  then 'queued' when ${runState}->'waitingForBrain'->'noInternet'->>'cause' = 'ours' then 'reconnecting'
  when ${runState}->'waitingForBrain' ? 'noInternet' then 'offline'
  when ${runState}->'waitingForBrain'->>'restart' = 'true' then 'reconnecting' else 'away' end)
  when ${agentRuns.status} = 'running' and ${agentRuns.waitingMachineId} is not null then 'queued'
  when ${pausedByAdminSql} then 'queued'
  when ${agentRuns.status} = 'waiting_input' and ${runState}->'waitingForBrain'->>'code' = 'work_queue' then 'line' end)`;

/**
 * `computerWaitSql` for a loaded run, for its computer only. The head of a computer's line asks for room by claiming
 * its run: `running` with its machine kept is that ask, until the computer takes the turn. Nothing changed for anyone
 * reading: it still waits.
 */
export function computerWaitOf(run: Pick<AgentRun, "status" | "waitingMachineId" | "transcript">) {
  if (!run.waitingMachineId) return null;
  if (run.status === "running") return "queued" as const;
  if (run.status !== "waiting_input") return null;
  const wait = (
    run.transcript as {
      waitingForBrain?: { code?: string; noInternet?: { cause?: string }; restart?: boolean };
    } | null
  )?.waitingForBrain;
  if (wait?.code === "busy") return "queued" as const;
  if (wait?.noInternet) return wait.noInternet.cause === "ours" ? ("reconnecting" as const) : ("offline" as const);
  // Dropped by our own server stopping: it is us reconnecting, not the computer gone.
  return wait?.restart ? ("reconnecting" as const) : ("away" as const);
}

/** `r.status` as people read it (`computerWaitOf`), for a raw select over `agent_runs r`. */
export const shownStatusSql = sql`(case when r.status = 'running' and r.waiting_machine_id is not null
  then 'waiting_input' else r.status end)`;

/**
 * For a select over `agent_runs`: waiting on its plan's limit (`plan`) or its budget (`budget`), long work paused near
 * one too (`usage_pause`, by its `source`): it answers when that renews, nobody is asked.
 */
export const usageWaitSql = sql<"plan" | "budget" | null>`(case when ${agentRuns.status} = 'waiting_input'
  and ${agentRuns.waitingMachineId} is null then (case ${runState}->'waitingForBrain'->>'code'
  when 'plan_limit' then 'plan' when 'budget' then 'budget'
  when 'usage_pause' then coalesce(${runState}->'waitingForBrain'->>'source', 'plan') end) end)`;

/** `usageWaitSql` for a loaded run. */
export function usageWaitOf(run: Pick<AgentRun, "status" | "waitingMachineId" | "transcript">) {
  if (run.status !== "waiting_input" || run.waitingMachineId) return null;
  const wait = (run.transcript as { waitingForBrain?: { code?: string; source?: string } } | null)?.waitingForBrain;
  if (wait?.code === "plan_limit") return "plan" as const;
  if (wait?.code === "budget") return "budget" as const;
  if (wait?.code === "usage_pause") return wait.source === "budget" ? ("budget" as const) : ("plan" as const);
  return null;
}

/** A wait that ends by itself this soon is no news to someone waiting on the answer (`longWaitOf`). */
const SHORT_WAIT_MS = 90_000;

/** Its computer gone for now: any other refusal of one (signed out, its AI switched off there) a person puts right. */
const COMPUTER_AWAY: ReadonlySet<string> = new Set([
  "machine_offline",
  "machine_paused",
  "lent_offline",
  "lent_stalled",
  "no_internet",
]);

/** A run parked on its computer waits for the computer itself (away, dropped, full), not for its AI to work there. */
export const waitsForComputer = (code: string | null | undefined) =>
  !code || code === "busy" || code === "machine_dropped" || COMPUTER_AWAY.has(code);

/** A model its plan refuses for good (`refusalScope`): no reset ends it. */
const NEVER_RESETS: ReadonlySet<string> = new Set(["region", "off", "inactive"]);

/**
 * What a parked run waits on, and when it goes on, when known (ISO). `ai`: it has nothing to think with until a person
 * puts right what its note in the chat says; every other one ends by itself.
 */
export interface LongWait {
  on: "plan" | "budget" | "computer" | "provider" | "ai";
  until?: string;
}

/**
 * What a loaded run is parked on for long: its plan's limit, its budget, its computer, its provider or having no AI.
 * Null for one at work or that asked a person something, and for a wait that ends in moments: in a line for room, a computer just gone or
 * waking, a budget held only by calls under way, a try or a reset within `SHORT_WAIT_MS`.
 */
export function longWaitOf(
  run: Pick<AgentRun, "status" | "waitingMachineId" | "transcript">,
  now = new Date(),
): LongWait | null {
  if (run.status !== "waiting_input") return null;
  const t = run.transcript as {
    waitingForBrain?: { code?: string; quiet?: boolean; resetsAt?: string; scope?: string };
    outage?: { since?: number; at?: number };
  } | null;
  const soon = now.getTime() + SHORT_WAIT_MS;
  const usage = usageWaitOf(run);
  if (usage) {
    if (NEVER_RESETS.has(t?.waitingForBrain?.scope ?? "")) return { on: "ai" };
    const until = t?.waitingForBrain?.resetsAt;
    if (until ? Date.parse(until) <= soon : usage === "budget") return null;
    return { on: usage, ...(until ? { until } : {}) };
  }
  if (run.waitingMachineId) {
    const wait = t?.waitingForBrain;
    if (!wait || wait.quiet || wait.code === "busy" || wait.code === "machine_dropped") return null;
    return { on: COMPUTER_AWAY.has(wait.code ?? "") ? "computer" : "ai" };
  }
  if (!outageParkedOf(run)) return null;
  // One down for a while is said however soon the next try comes.
  const { since = 0, at = 0 } = t?.outage ?? {};
  return at <= soon && now.getTime() - since < SHORT_WAIT_MS ? null : { on: "provider" };
}

/**
 * Where a run's replies go: asked in the main timeline (a channel or a
 * DM), it answers in the main timeline; asked in a thread, in
 * that thread. The run keeps `threadRootId` (its trigger, when top-level) as
 * the conversation it belongs to. The one rule for the engine, its tools and
 * the bridge: cards and events of a run always land where its replies do.
 * It answers under the message that asked it even when that message is in the main timeline when `replyInThread`
 * (its channel replies in threads, ADR 0214) or `confidential` (its thread holds a confidential result, ADR 0190).
 * `inChannelRun` (run-scope.ts) is the same rule in SQL. A run's shape must carry `replyInThread`; a tool call's
 * context carries it when its run's does.
 */
export function replyThreadOf(
  run: (Pick<AgentRun, "threadRootId" | "triggerMessageId" | "replyInThread"> | ToolContext) & {
    confidential?: boolean;
  },
): string | null {
  return run.threadRootId === run.triggerMessageId && !run.replyInThread && !run.confidential ? null : run.threadRootId;
}

/**
 * Allowed transitions of `agent_runs.status` (docs/adr/0008-agent-runs.md):
 * `queued → running → ((waiting_approval | waiting_input) → running)* → done | failed`,
 * and any non-final state → `canceled` (a person stopped it). The last three are terminal. Suspending for an approval is a status
 * change; resuming is enqueueing a new `agent_run.execute` job.
 */
export const RUN_TRANSITIONS: Record<RunStatus, readonly RunStatus[]> = {
  queued: ["running", "failed", "canceled"],
  running: ["waiting_approval", "waiting_input", "done", "failed", "canceled"],
  waiting_approval: ["running", "failed", "canceled"],
  /** Waiting for a person to answer an `ask_user` question (or for it to expire). */
  waiting_input: ["running", "failed", "canceled"],
  done: [],
  failed: [],
  /** A person stopped it; whatever it wrote so far is kept. */
  canceled: [],
};

/** A run's error (and a routing decision's) when nobody could think: no AI connected. */
export const NO_AI = "no_ai" as const;
/** The `strategy` of a `no_ai` decision made on a billing hold: its receipt says `kept`, and it is answered after the plan. */
export const KEPT_ON_HOLD = "plan_hold";
/** A run's error when the person behind it is at their monthly AI limit (ADR 0141): its card says so. */
export const PERSON_LIMIT = "person_limit" as const;
/** An older run's error from when a run waited at most 30 minutes for room on its computer (still worded). */
export const COMPUTER_BUSY = "computer_busy" as const;
/** A run's error when it went in circles and its kind of run can't end with Continuar (a routine's). */
export const STUCK_ERROR = "stuck" as const;
/** A run's error when its computer's disk is full (`saysDiskFull`): every turn there fails until someone frees space. */
export const DISK_FULL = "disk_full" as const;
/**
 * A run's error when its computer's AI program started twice, each with a fresh tool token, without the tools of
 * agentes.chat (`lostAgentesTools`): the program on that computer needs a restart or an update.
 */
export const COMPUTER_TOOLS = "computer_tools" as const;

/**
 * Claude Code's words when the tools of agentes.chat never reached it (their MCP server didn't start or didn't list
 * any): `MCP tool mcp__agentes__permission_prompt … not found. Available MCP tools: none`.
 */
export const lostAgentesTools = (said: string) =>
  /\bmcp__agentes__\w+\b[^\n]{0,200}\bnot found\b|\bAvailable MCP tools: none\b/i.test(said);
/**
 * A run's error when its computer kept failing while the platform was restarting or recovering it
 * (`platformRecovering`): its words say that it is being brought back and to send the message again then.
 */
export const COMPUTER_RECOVERING = "computer_recovering" as const;
/**
 * A run's error when the AI account its agent thinks with doesn't answer the person behind the run ("Atender todos"),
 * and no other account of the order that does could take it: another account for the agent fixes it.
 */
export const PLAN_NOT_SHARED = "plan_not_shared" as const;

/** A run's error when its server stopped in the middle of a tool call (a deploy, a crash, a reboot). */
export const INTERRUPTED_BY_RESTART = "Interrupted by a server restart";

/**
 * The computer's own failure codes (`BrainFailure.code`: its program, the call to it): worded as the computer's problem,
 * the code kept only as a detail. The ones that call for a different step (signed out, outdated program, missing CLI,
 * plan limit) keep their own code, and a CLI's failure is the CLI's (`CLI_CODES`).
 */
const COMPUTER_ERRORS = new Set(["runner_error", "runner_failed"]);
/** Any other code a computer turn failed with (`brain_failed`…): the computer's problem too. */
const OTHER_FAILED = /^[a-z]+(?:_[a-z]+)*_failed$/;

/** A CLI's failed turn (`BrainFailure.code`), by the brain whose CLI it is. */
const CLI_CODES: Readonly<Record<string, ComputerBrainKind>> = {
  claude_failed: "claude_code",
  codex_failed: "codex",
  cursor_failed: "cursor",
  opencode_failed: "opencode",
  grok_failed: "grok",
  antigravity_failed: "antigravity",
  devin_failed: "devin",
};
/**
 * The runner's causes that are the provider's answer (runner protocol 50), never the CLI's or the computer's. A model
 * the sign-in or its endpoint doesn't serve (`model_unavailable`, also read from the CLI's words by
 * `withFailureCause`) reads as a key's would: "this model isn't available there, choose another".
 */
const PROVIDER_CAUSES: ReadonlySet<string> = new Set([
  "quota",
  "billing",
  "provider_transient",
  "auth_rejected",
  "account_disabled",
  "model_unavailable",
]);
/** The status a provider's cause stands for when the CLI gave none, so it reads as a key's would. */
const CAUSE_STATUS: Readonly<Record<string, number>> = {
  quota: 429,
  billing: 402,
  provider_transient: 503,
  model_unavailable: 404,
};
/** "API Error: 529 {…}": a provider's answer, as Claude Code words it. */
const API_ERROR = /\bAPI Error:? (\d{3})\b/;
/**
 * The runner's words when the CLI ended without its answer, how it ended then what it said on its way out: Claude
 * Code's (`ended without an answer (exit 1): …`) and the other CLIs' (`Codex exited with code 1: …`).
 */
const ENDED =
  /^\S.*? (?:ended without an answer \(((?:exit|signal) [^)]{0,100})\)|exited with code (\S+?))(?::\s*([\s\S]*))?$/;
/**
 * The CLI's turn ended failed and it said nothing more: Claude Code's result (`error_during_execution`, `an error`),
 * another CLI that left with exit 0 short of its answer (`ended without finishing the turn`).
 */
const BARE_RESULT = /^\S.*? ended (?:with (?:\w+|an error)|without finishing the turn)$/;

/** A CLI's own failed turn (`claude_failed`, `codex_failed`…), as against its computer's or its plan's. */
export const isCliFailure = (code: string) => Object.hasOwn(CLI_CODES, code);

/** A CLI's failure, from its code and what it said (`BrainFailure`). */
export interface CliFailure {
  code: string;
  message: string;
  provider?: { cause?: string; httpStatus?: number };
}

/**
 * Grok Build's words when it fails closed at its start: on Linux without bubblewrap (1.0.70: "Install bubblewrap with
 * `apt install -y bubblewrap`. Refusing to start with denied paths unprotected."), outside its pinned version range.
 */
const REFUSED_START = /\brefus(?:e|es|ing) to start\b/i;
/**
 * A CLI's sandbox that didn't start on its computer, before the model was asked: bubblewrap's `bwrap: …`, or Grok
 * Build's own "Sandbox initialization failed: …" / "Platform not supported: …" (no Landlock or Seatbelt there).
 */
const SANDBOX_FAILED = /\bbwrap: |\bsandbox initialization failed\b|\bplatform not supported\b/i;

/**
 * A CLI that refused to start on its computer, or whose sandbox didn't: every retry fails the same way until someone
 * installs or updates something there, whatever the runner called it.
 */
export const cliRefusedStart = (failure: CliFailure) =>
  isCliFailure(failure.code) && (REFUSED_START.test(failure.message) || SANDBOX_FAILED.test(failure.message));

/**
 * Who failed a CLI's turn: the provider, when it refused or failed the CLI's call (a status, or the runner's cause), as
 * a key's failure would read on that plan; else the CLI itself, with what it said (`cliErrorWords`, safe for anyone in
 * the conversation; empty when it said nothing), and how it ended when it ended without its answer. Never the computer:
 * it ran the CLI. Null for any other code.
 */
export function cliFailureOf(
  failure: CliFailure,
  account?: { provider?: string },
): { provider: ProviderError } | { brain: string; words: string; ended?: string } | null {
  const kind = CLI_CODES[failure.code];
  if (!kind) return null;
  const { cause, httpStatus } = failure.provider ?? {};
  const status =
    httpStatus ?? (Number(API_ERROR.exec(failure.message)?.[1]) || (cause ? CAUSE_STATUS[cause] : undefined));
  if (status || (cause && PROVIDER_CAUSES.has(cause))) {
    const words = cliErrorWords(failure.message);
    const provider = new ProviderError(words, false, status, undefined, words || undefined);
    provider.provider = planName(kind, account?.provider);
    return { provider };
  }
  const brain = BRAIN_NAMES[kind];
  const said = failure.message;
  // The runner's own sentence about its CLI, never one the CLI said itself ("MCP server exited with code 1").
  const runner = said.startsWith(`${brain} `) || said.startsWith(`The ${brain} `);
  if (runner && BARE_RESULT.test(said)) return { brain, words: "" };
  const ended = runner ? ENDED.exec(said) : null;
  if (!ended) return { brain, words: cliErrorWords(said) };
  return { brain, words: cliErrorWords(ended[3] ?? ""), ended: ended[1] ?? `exit ${ended[2]}` };
}

/** What a CLI's failure said (`cliFailureOf`'s words), or how it ended when it said nothing; empty for neither. */
export function cliWords(failure: CliFailure): string {
  const of = cliFailureOf(failure);
  if (!of) return "";
  return "brain" in of ? of.words || (of.ended ?? "") : (of.provider.said ?? "");
}

/** "Codex used a tool of its own (tool_call: view_image), so…": what a guard's stop (`tools_not_locked`) names. */
const STOPPED_FOR = /\btools?(?: of its own)?(?: here)? \((.*)\)(?:, so the turn stopped|\s*$)/s;

/**
 * The tools a guard's stop names, for the line a person reads: at most three, each cut to what a tool's name is made
 * of (the model writes it). Empty when the runner's words name none: an older runner's bare `tool_call` is an item's
 * type, not a tool.
 */
export function stoppedForTools(message: string): string {
  const names = (STOPPED_FOR.exec(message)?.[1] ?? "").split(", ").map((said) =>
    said
      .replace(/^(?:\w+: |MCP )/, "")
      .replace(/[^\w.:/-]+/g, "")
      .slice(0, 64),
  );
  return names
    .filter((n) => n && n !== "tool_call" && n !== "unknown")
    .slice(0, 3)
    .join(", ");
}

/**
 * A CLI's failure as its run stores it (`runErrorDetail` reads it back): the provider's as a key's
 * (`provider_error: cause@Claude: …`, `gave_up: …` after the outage's waits), else `cli_failed: Claude Code: what it
 * said`, `cli_sandbox: Grok Build` when its sandbox didn't start, `cli_empty: Codex` when it ended its turn with nothing
 * in it, `cli_full: Claude Code` when its session couldn't hold the work, or `cli_closed: Claude Code: exit 1` when it
 * ended without a word. Null for any other code.
 */
export function cliFailureText(
  failure: CliFailure,
  account?: { provider?: string },
  kind: "provider_error" | "gave_up" = "provider_error",
): string | null {
  const of = cliFailureOf(failure, account);
  if (!of) return null;
  if ("provider" in of) {
    const text = providerFailureText(kind, of.provider);
    const brain = CLI_CODES[failure.code];
    const refused = providerCause(of.provider) === "no_access" || failure.provider?.cause === "account_disabled";
    return brain && PLAN_BRAINS.has(brain) && refused ? text.replace(/^(\w+): \w+@/, "$1: plan_no_access@") : text;
  }
  if (SANDBOX_FAILED.test(failure.message)) return `cli_sandbox: ${of.brain}`;
  // It ended its turn with nothing in it: a CLI that answers nothing says why nowhere, so the line says what to do.
  if (contextFull(failure.message)) return `cli_full: ${of.brain}`;
  if (emptyAnswer({ message: failure.message, cause: failure.provider?.cause })) return `cli_empty: ${of.brain}`;
  if (of.words) return `cli_failed: ${of.brain}: ${of.words}`;
  return of.ended ? `cli_closed: ${of.brain}: ${of.ended}` : `cli_failed: ${of.brain}`;
}

/**
 * A computer brain's failure under a code the apps don't word (a runner's `unsupported`, `not_allowed`…): what its
 * runner said, as that brain's program's error (`cli_failed: OpenCode: …`), so a person never reads a bare code. Null
 * for a code the apps word (`runErrorDetail` gives it a code of its own, not the plain `run.failed` with the code as
 * its detail), which is stored as it is.
 */
export function brainFailureText(failure: CliFailure, kind: ComputerBrainKind): string | null {
  if (failure.code === SYSTEM_REFUSED) return `cli_system: ${BRAIN_NAMES[kind]}`;
  const known = runErrorDetail(failure.code);
  if (known && known.errorCode !== "run.failed") return null;
  const words = cliErrorWords(failure.message);
  return words ? `cli_failed: ${BRAIN_NAMES[kind]}: ${words}` : `cli_failed: ${BRAIN_NAMES[kind]}`;
}

/** `cli_failed: Claude Code: what it said` (`cliFailureText`); `cli_closed` when it ended without a word. */
const CLI_FAILURE = /^cli_(failed|closed|sandbox|system|empty|full): ([^:]+?)(?:: ([\s\S]*))?$/;

/** A run that stopped on an error of ours that kept repeating (`gave up` in the executor): its stored text's start. */
export const OUR_ERROR = "Stopped after an error";

/** Starts a `provider_error:`'s detail in older rows, when the provider refused the key's account. */
const PROVIDER_ACCOUNT = "account: ";

const OUR_KEY_CAUSES: ReadonlySet<ProviderCause> = new Set(["no_credit", "invalid_key", "no_access", "rate_limit"]);

/** A key refused for what the key is, on every call until someone fixes it: no retry and no wait gets past it. */
const KEY_REFUSALS: ReadonlySet<ProviderCause> = new Set(["no_credit", "invalid_key", "no_access"]);

/** Whether a provider refused the call for its key (no credit, a wrong key, no access), whoever's key it is. */
export function keyRefused(error: ProviderError) {
  const cause = providerCause(error);
  return cause !== null && KEY_REFUSALS.has(cause);
}

/**
 * A provider failure in the terms the apps word it: a known cause, `ours` (it came on the server's own key, so nothing
 * of the person's is wrong), or `said` (only the provider's own words, masked and cut, tell).
 */
export interface ProviderFailure {
  cause: ProviderCause | "ours" | "said";
  /** Who answered, as people read the name. */
  provider: string;
  /** Its words (or ours when it gave none), credentials masked, 200 characters at most. */
  detail: string;
}

/** `ProviderFailure` of a provider's error. */
export function providerFailureOf(error: ProviderError): ProviderFailure {
  const found = providerCause(error);
  const ours = error.platformKey && found !== null && OUR_KEY_CAUSES.has(found);
  return {
    cause: ours ? "ours" : (found ?? "said"),
    provider: error.provider ?? "",
    detail: cutText(redactCredentials(error.said ?? error.message), 200),
  };
}

/**
 * Computer brains signed in with a person's own plan: the provider refusing that sign-in (`plan_no_access`) is fixed by
 * the provider's link or another account, never by an API key.
 */
const PLAN_BRAINS: ReadonlySet<ComputerBrainKind> = new Set(["claude_code", "codex", "antigravity"]);

/** `cause@Provider: detail`, after a stored `provider_error:` or `gave_up:`. Older rows hold only the detail. */
const PROVIDER_FAILURE =
  /^(no_credit|invalid_key|no_access|plan_no_access|model_unavailable|rate_limit|down|timeout|unreachable|too_many_tools|small_context|said|ours)@(.*?): ([\s\S]*)$/;

/** A provider failure as a run stores it (`runErrorDetail` reads it back). */
export function providerFailureText(kind: "provider_error" | "gave_up", error: ProviderError) {
  const { cause, provider, detail } = providerFailureOf(error);
  return provider ? `${kind}: ${cause}@${provider}: ${detail}` : `${kind}: ${detail}`;
}

/** Older stored errors name Claude's provider by the company, "Anthropic": they read with today's label. */
const providerNow = (label: string) => (label === "Anthropic" ? PROVIDERS.anthropic.label : label);

/**
 * With `no_ai`: why (`NoAiCardReason`, kept in its `error` step by `failNoAi`) and the model a model's own limit names,
 * so the receipt under the message says the real cause ("a IA do plano parou com um erro"), not "no AI" for all of them.
 */
export const noAiDetail = (why: string | null | undefined, model?: string | null) =>
  why ? { errorCode: why, ...(model ? { errorParams: { model } } : {}) } : undefined;

/** For a select over `agent_runs`: a `no_ai` run's `error` step (`noAiDetail` reads it), else null. */
export const noAiWhySql = sql<{ code?: string; model?: string } | null>`(case when ${agentRuns.error} = 'no_ai' then
  (select ${agentRunSteps.data} from ${agentRunSteps} where ${agentRunSteps.runId} = agent_runs.id
  and ${agentRunSteps.kind} = 'error' and ${agentRunSteps.data}->>'reason' = 'no_ai'
  order by ${agentRunSteps.seq} desc limit 1) end)`;

/**
 * A failed run the money behind it stopped: its provider's account has no credit left, or the workspace's plan does (a
 * billing hold, a kept message's `plan_hold` included). Built on each call: this file and `standing.ts` import each
 * other's neighbours.
 */
export const creditStopSql = () =>
  sql<boolean>`coalesce(agent_runs.status = 'failed' and (agent_runs.error like 'provider_error: no_credit@%'
    or agent_runs.error like 'gave_up: no_credit@%'
    or agent_runs.error in (${sql.join(
      BILLING_HOLDS.map((reason) => sql`${standingText({ state: "hold", notice: "shown", reason })}`),
      sql`, `,
    )})
    or ${noAiWhySql}->>'code' = 'plan_hold'), false)`;

/**
 * A `no_ai` run that resumed (after an approval or a question) or met a signed-out tool in a later turn may
 * have done things; starting it over would do them again, and deleting it would take its approvals,
 * questions and steps with it.
 */
const WORK_STEPS = ["tool_call", "message", "approval"] as const;

/**
 * A tool call that only looked: a tool directory's search, or one of our own read tools. There is no read-only mark on
 * a tool, so these are named; anything else (a connected app's tool, a computer's command, a write) may have changed
 * something.
 */
const LOOKED_ONLY = sql`coalesce(${agentRunSteps.data}->>'name' like '%find_tools' or (${agentRunSteps.data}->'builtIn' = 'true'::jsonb
  and ${agentRunSteps.data}->>'name' ~ ${"^(web_search|web_fetch|read_\\w+|list_\\w+|search_\\w+|notebook_read|load_skill|set_status|say_now)$"}), false)`;

/** SQL: a step that did something. `lookedCounts`: so does a call that only looked. */
export const workStep = (lookedCounts: boolean) =>
  lookedCounts
    ? inArray(agentRunSteps.kind, [...WORK_STEPS])
    : or(
        inArray(agentRunSteps.kind, ["message", "approval"]),
        and(eq(agentRunSteps.kind, "tool_call"), sql`not ${LOOKED_ONLY}`),
      );

/** The step a failed run keeps once another run went on from it: the task manager stops listing it. */
export const wentOnSql = (runId: SQL) =>
  sql`exists (select 1 from ${agentRunSteps} go where go.run_id = ${runId} and go.kind = 'context'
    and go.data->>'continuedRunId' is not null)`;

/**
 * The stable code (and params) of a run's stored `error`, for the app to
 * word it in the person's language; the stored text stays as the fallback.
 */
export function runErrorDetail(error: string | null | undefined): {
  errorCode: string;
  errorParams?: Record<string, string>;
} | null {
  if (!error) return null;
  const simple = [
    "budget_exceeded",
    "too_many_tool_calls",
    "empty_reply",
    "empty_reply_limit",
    "model_refused",
    "agent_archived",
    NO_AI,
    PERSON_LIMIT,
    COMPUTER_BUSY,
    STUCK_ERROR,
    DISK_FULL,
    COMPUTER_TOOLS,
    COMPUTER_RECOVERING,
    PLAN_NOT_SHARED,
    // A Codex turn on a Windows computer where no sandbox holds its commands (the runner's own words say what to do).
    "windows_sandbox",
    // A code session's worktree isn't there for its agent's computer brain (ADR 0215): still being prepared, gone, or
    // on a computer the agent no longer uses.
    "code_session_unavailable",
  ];
  if (simple.includes(error)) return { errorCode: `run.${error}` };
  if (error === "timeout") return { errorCode: "run.computer_timeout", errorParams: { code: error } };
  const cli = CLI_FAILURE.exec(error);
  if (cli) {
    const [, how, brain = "", detail = ""] = cli;
    if (how !== "failed") return { errorCode: `run.cli_${how}`, errorParams: { brain } };
    return detail
      ? { errorCode: "run.cli_failed", errorParams: { brain, detail } }
      : { errorCode: "run.cli_stopped", errorParams: { brain } };
  }
  // Older rows kept only the CLI's code: whose CLI it was, not what it said.
  const cliKind = CLI_CODES[error];
  if (cliKind) return { errorCode: "run.cli_stopped", errorParams: { brain: BRAIN_NAMES[cliKind] } };
  // The runner refused a request of ours: nothing on the computer or the plan is wrong.
  if (error === "bad_request") return { errorCode: "run.our_error" };
  if (COMPUTER_ERRORS.has(error) || OTHER_FAILED.test(error))
    return { errorCode: "run.computer_failed", errorParams: { code: error } };
  // The agent's account folder isn't on its computer anymore: choose another account or add it again.
  if (error === "account_missing") return { errorCode: "run.account_missing" };
  // Ours, not the person's: the detail (a driver's message) stays for the log, never shown as the reason.
  if (error.startsWith(OUR_ERROR)) return { errorCode: "run.our_error" };
  const coded = PROVIDER_FAILURE.exec(error.replace(/^(?:provider_error|gave_up):\s*/, ""));
  if (coded) {
    const [, cause, provider = "", detail = ""] = coded;
    if (cause === "ours") return { errorCode: "run.our_error", errorParams: { provider } };
    // `why` over a code every app knows: one without words for it still shows the server's.
    if (cause === "small_context")
      return { errorCode: "run.provider_said", errorParams: { provider, detail, why: cause } };
    // The provider's own page for it (a sign-in to confirm, a plan to check), when its words carry one.
    const link = cause === "plan_no_access" ? providerAppealUrl(detail) : undefined;
    return { errorCode: `run.provider_${cause}`, errorParams: { provider, detail, ...(link ? { link } : {}) } };
  }
  if (error.startsWith("provider_error:")) {
    const detail = error.slice(15).trim();
    return detail.startsWith(PROVIDER_ACCOUNT)
      ? { errorCode: "run.provider_account", errorParams: { detail: detail.slice(PROVIDER_ACCOUNT.length) } }
      : { errorCode: "run.provider_error", errorParams: { detail } };
  }
  if (error.startsWith("gave_up:"))
    return { errorCode: "run.provider_unavailable", errorParams: { detail: error.slice(8).trim() } };
  const stop = personStopOf(error);
  if (stop) return { errorCode: "run.canceled", errorParams: { byUserId: stop.userId } };
  // A computer brain's background run cut after its tools ran, or with nothing to think with (`executor.ts`).
  const brain = /^(brain_interrupted|brain_unavailable): ?/.exec(error);
  if (brain) return { errorCode: `run.${brain[1]}`, errorParams: { detail: error.slice(brain[0].length) } };
  const standing = standingErrorDetail(error);
  if (standing) return standing;
  // Older rows hold the Portuguese texts these errors used to have, or an earlier wording: still recognized.
  if (
    error === INTERRUPTED_BY_RESTART ||
    error === "Interrupted by a server update" ||
    error === "Interrompida por uma atualização do servidor"
  ) {
    return { errorCode: "run.interrupted", errorParams: { reason: "deploy" } };
  }
  const none =
    /^Add an API key for (.+) in the workspace settings$/.exec(error) ??
    /^Configure uma chave da API da (.+) nas configurações do workspace$/.exec(error);
  if (none) return { errorCode: "run.missing_credential", errorParams: { provider: providerNow(none[1] as string) } };
  if (
    error.startsWith("This agent's API key was revoked") ||
    error.startsWith("A chave da API deste agente foi revogada")
  )
    return { errorCode: "run.credential_revoked" };
  if (error === UNREADABLE_KEY) return { errorCode: "run.credential_unreadable" };
  const wrong =
    // A provider's name has no comma: one way to split the sentence, never a quadratic search for it.
    /^This agent's model is from ([^,]+), but the chosen key is from (.+)$/.exec(error) ??
    /^O modelo deste agente é da ([^,]+), mas a chave escolhida é da (.+)$/.exec(error);
  if (wrong) {
    return {
      errorCode: "run.credential_wrong_provider",
      errorParams: { modelProvider: providerNow(wrong[1] as string), keyProvider: providerNow(wrong[2] as string) },
    };
  }
  if (error.startsWith("No provider registered for ")) return { errorCode: "run.our_error" };
  const unlisted = /^OpenRouter doesn't list (.+) anymore\./.exec(error);
  if (unlisted) return { errorCode: "run.model_unlisted", errorParams: { model: unlisted[1] as string } };
  return { errorCode: "run.failed", errorParams: { detail: error.slice(0, 300) } };
}

/** The detail of a run error its AI provider caused, on the person's key or the server's: worth another try. */
export function providerFailure(error: string | null | undefined) {
  const detail = runErrorDetail(error);
  const provider =
    detail?.errorCode.startsWith("run.provider_") ||
    (detail?.errorCode === "run.our_error" && detail.errorParams?.provider);
  return provider ? detail : null;
}

const CANCELED_BY = "canceled_by:";

/**
 * Who or what stopped a run (`stopRun`): a person, or `agentId` that stopped it at their word (the right hand); the
 * system with its reason (`agent_archived`, a closed workspace's, `mission_*`).
 */
export type StopActor = { type: "person"; id: string; agentId?: string } | { type: "system"; reason: string };

/** The run's error for a stop: `canceled_by:{userId}`, then `|agent:{agentId}`; the system's reason as it is. */
export const stopError = (actor: StopActor) =>
  actor.type === "system" ? actor.reason : `${CANCELED_BY}${actor.id}${actor.agentId ? `|agent:${actor.agentId}` : ""}`;

/**
 * The stop written under what the agent wrote, in the message's body (what a linked chat and the agent read later), in
 * `locale`; the apps say it from `meta.canceled`. Named by the agent that stopped it, as the apps name it, else the person.
 */
export const stopNote = (locale: AppLocale, person?: string | null, stopper?: string | null) => {
  const name = stopper || person;
  return `_${name ? serverText(locale, "run.canceledBy", { name }) : serverText(locale, "run.canceled")}._`;
};

/** A person's stop read back from its run's error (`stopError`); null for any other error. */
export function personStopOf(error: string | null | undefined) {
  if (!error?.startsWith(CANCELED_BY)) return null;
  const [userId = "", tail = ""] = error.slice(CANCELED_BY.length).split("|");
  return { userId, agentId: tail.startsWith("agent:") ? tail.slice("agent:".length) : null };
}

/**
 * Every reason the system stops a run with (`StopActor`), as its error holds it, then the three a closed workspace's
 * stop is read as (its error holds the refusal's text, never returned), then `other`.
 * ponytail: `routine_<code>` and `mission_<reason>` are put together where the stop is made (`routine-firing.ts`,
 * `routines.ts`, `dashboards/refresh.ts`, `executor.ts`, `missions.ts`): a word added there reads `other` until it is
 * listed here.
 */
export const SYSTEM_STOP_REASONS = [
  "agent_archived",
  "channel_deleted",
  "consultation_expired",
  "rerouted",
  "mission_stopped",
  "mission_closed",
  "mission_executor_changed",
  "code_session_closed",
  "routine_superseded",
  "routine_waiting_plan",
  "routine_waiting_budget",
  "routine_waiting_computer",
  "routine_waiting_ai",
  "routine_stalled",
  "routine_stale",
  "routine_waiting_plan_late",
  "routine_waiting_budget_late",
  "routine_stopped",
  "routine_paused",
  "routine_deleted",
  "routine_creator_left",
  "workspace_paused",
  "workspace_suspended",
  "workspace_deleting",
  "other",
] as const;
export type SystemStopReason = (typeof SYSTEM_STOP_REASONS)[number];

const WORKSPACE_STOPS: Record<string, SystemStopReason> = {
  "run.org_paused": "workspace_paused",
  "run.org_agents_paused": "workspace_paused",
  "run.org_suspended": "workspace_suspended",
  "run.org_deleting": "workspace_deleting",
};

/** The system's reason for a stop as one of `SYSTEM_STOP_REASONS`, from what the run's error or the audit kept of it. */
export function systemStopReason(reason: string): SystemStopReason {
  const listed = SYSTEM_STOP_REASONS.find((word) => word === reason);
  return listed ?? WORKSPACE_STOPS[standingErrorDetail(reason)?.errorCode ?? ""] ?? "other";
}

export const STOPPED_BY = ["person", "agent", "system"] as const;

/**
 * Who or what stopped a canceled run, from its error (`stopError`): the person, the agent that stopped it at that
 * person's word, or the system with its reason as a listed word. Never the error's text. Null: the run kept no error,
 * so nothing says who stopped it.
 */
export function stopOf(error: string | null | undefined): {
  by: (typeof STOPPED_BY)[number];
  userId: string | null;
  agentId: string | null;
  reason: SystemStopReason | null;
} | null {
  if (!error) return null;
  const person = personStopOf(error);
  // Older rows hold `canceled_by:mission` for a mission's stop with nobody behind it: no person's id, and which of
  // the mission's reasons it was is not kept.
  if (person && person.userId !== "mission")
    return { by: person.agentId ? "agent" : "person", ...person, reason: null };
  return { by: "system", userId: null, agentId: null, reason: systemStopReason(error) };
}

/** Who canceled: the person behind the stop, also when the right hand did it at their word. */
export const canceledBy = (error: string | null | undefined) => personStopOf(error)?.userId ?? null;

/** `canceledBy` in SQL, over a run's error column: the person's id, else null. */
export const canceledBySql = (error: SQL) =>
  sql<string | null>`(case when ${error} like ${sql.raw(`'${CANCELED_BY}%'`)}
    then split_part(substring(${error} from ${sql.raw(String(CANCELED_BY.length + 1))}), '|', 1) end)`;

/**
 * Whether Continuar can go on from how a run ended (`continueRun`): a person stopped it, or its AI provider cut its
 * background work off. A work that ended any other way is followed up instead (`endWork`).
 */
export function continuableEnd(run: Pick<AgentRun, "status" | "error" | "workId" | "transcript">) {
  if (!run.transcript) return false;
  if (run.status === "canceled") return canceledBy(run.error) !== null;
  return run.status === "failed" && Boolean(run.workId) && providerFailure(run.error) !== null;
}

export const isTerminal = (status: RunStatus) => RUN_TRANSITIONS[status].length === 0;
export const canTransition = (from: RunStatus, to: RunStatus) => RUN_TRANSITIONS[from].includes(to);

export class InvalidRunTransitionError extends Error {
  constructor(from: RunStatus, to: RunStatus) {
    super(`agent run can't go from ${from} to ${to}`);
    this.name = "InvalidRunTransitionError";
  }
}

/**
 * The transcript key where a tool boundary (`readAtToolBoundary`, `live-steer.ts`) keeps the messages it handed a
 * computer turn until the executor confirms them: off the inbox, but still on the run if its executor never hears.
 */
export const BOUNDARY_IN_FLIGHT = "boundaryInFlight";

const inFlightSql = sql`(${agentRuns.transcript} -> ${BOUNDARY_IN_FLIGHT}::text)`;

/**
 * An ending's inbox: what a boundary left in flight goes first, then the unread ones, once each. An ended run never
 * holds in-flight ids, so its releaseInbox or the ended-inbox sweep hands them on like any unread message.
 */
const foldedInboxSql = sql`(case when jsonb_typeof(${inFlightSql}) = 'array' then array(
  select u.id from unnest(array(select jsonb_array_elements_text(${inFlightSql})::uuid) || ${agentRuns.pendingMessageIds})
  with ordinality as u(id, n) group by u.id order by min(u.n)) else ${agentRuns.pendingMessageIds} end)`;

/**
 * Compare-and-set transition: succeeds only if the run is still in `from`.
 * Returns the updated run, or null when another worker moved it first.
 */
export async function transitionRun(
  db: Executor,
  runId: string,
  from: RunStatus,
  to: RunStatus,
  patch: {
    error?: string | null;
    replyMessageId?: string;
    /** A plain object, or `storedTranscript` (keeps what the bridge left on the row). */
    transcript?: Record<string, unknown> | SQL;
    /** Waiting for this computer (ADR 0032 §5), or asking it from its line; cleared by any move that doesn't name it. */
    waitingMachineId?: string | null;
    /** A failure: the brain's code and the provider's cause (`run.finished`; not stored on the run). */
    failure?: { code: string; cause?: string | null };
  } = {},
): Promise<AgentRun | null> {
  if (!canTransition(from, to)) throw new InvalidRunTransitionError(from, to);
  const { failure, ...set } = patch;
  const now = new Date();
  if (isTerminal(to)) {
    const t = set.transcript;
    set.transcript =
      t === undefined
        ? sql`(case when ${agentRuns.transcript} ? ${BOUNDARY_IN_FLIGHT}::text
            then ${agentRuns.transcript} - ${BOUNDARY_IN_FLIGHT}::text else ${agentRuns.transcript} end)`
        : "getSQL" in t
          ? sql`((${t}) - ${BOUNDARY_IN_FLIGHT}::text)`
          : Object.fromEntries(Object.entries(t).filter(([k]) => k !== BOUNDARY_IN_FLIGHT));
  }
  const [row] = await db
    .update(agentRuns)
    .set({
      status: to,
      updatedAt: now,
      ...(to === "running"
        ? { startedAt: sql`coalesce(${agentRuns.startedAt}, ${now.toISOString()}::timestamptz)`, heartbeatAt: now }
        : {}),
      // Back to work after waiting (a person, an approval, its computer): its "thinking for …" counts from here. A
      // first start keeps counting from when the run was created, as the person who wrote to it saw it.
      ...(to === "running" && from !== "queued" ? { workingSince: now } : {}),
      ...(isTerminal(to) ? { finishedAt: now, pendingMessageIds: foldedInboxSql } : {}),
      // Only a run waiting for its computer keeps the machine it waits for.
      waitingMachineId: null,
      ...set,
    })
    .where(and(eq(agentRuns.id, runId), eq(agentRuns.status, from)))
    .returning();
  // Out of work on a plan sign-in that has runs waiting for it: the first of them takes the slot now.
  const ask = (row?.transcript as { roomAsk?: { machineId?: string; signIn?: string } } | null)?.roomAsk;
  if (row && from === "running" && ask?.machineId && ask.signIn)
    await kickSignInLine(db, ask.machineId, ask.signIn).catch(() => {});
  if (row && isTerminal(to)) {
    await recordRunFinished(
      db,
      row,
      to === "failed"
        ? { code: failure?.code ?? runErrorDetail(row.error)?.errorCode ?? null, cause: failure?.cause ?? null }
        : undefined,
    );
    await releaseProfileTurns(db, row.id);
    // Canceling a model choice ends only the launch still waiting for it. Remote work lives past the run.
    const pending = (row.transcript as { pending?: { calls?: { codingLaunch?: unknown }[] } } | null)?.pending;
    if (pending?.calls?.some((call) => call.codingLaunch)) {
      const tasks = schema.codingTasks;
      await db
        .update(tasks)
        .set({ state: "stopped", updatedAt: now, revision: sql`${tasks.revision} + 1` })
        .where(
          and(eq(tasks.orgId, row.orgId), eq(tasks.runId, row.id), eq(tasks.state, "waiting"), isNull(tasks.session)),
        );
    }
    // Failed or stopped, its requests no longer hold the agent's later actions on their cards (ADR 0182). A run that
    // ends done settled its own on resuming (and woke the line there): no query for them on every reply.
    if (to !== "done") await wakeLineOfRun(db, row.id);
    else {
      await markSetupUsed(db, row.orgId, row.agentId);
      await queueTaskWorkEnded(db, row);
    }
  }
  return row ?? null;
}

/** A run's browser profile turns end with it (done, failed or canceled; ADR 0110 §4). */
export async function releaseProfileTurns(db: Executor, runId: string) {
  await db
    .update(schema.browserProfiles)
    .set({ heldByRunId: null, heldByAgentId: null, heldUntil: null, heldSince: null })
    .where(eq(schema.browserProfiles.heldByRunId, runId));
}

export type StepKind = (typeof schema.agentRunStepKindEnum.enumValues)[number];

/** Tries for a free number: tool calls that run side by side each lose at most to the others. */
const STEP_TRIES = 20;

/**
 * The tools a turn uses to talk, not to work: a reaction, a question card, the line it says before slow work, its
 * background works' own tools (`REACT_TOOL`, `ASK_USER_TOOL`, `ASK_CHOICES_TOOL`, `SAY_NOW_TOOL` and the four of
 * `work-tools.ts`, written out here: those modules import this one).
 */
const TALK_TOOLS = [
  "react",
  "ask_user",
  "ask_location",
  "ask_choices",
  "say_now",
  // A suggested code session (ADR 0215 §11) waits for the person: the run hasn't started the change.
  "suggest_code_session",
  "post_update",
  "steer_work",
  "stop_work",
  "work_in_background",
];

/**
 * Whether a run is at work on something: its trail has a call of a tool other than a way of talking (`TALK_TOOLS`).
 * One that has only talked so far ("oi", a reaction, a question) is a conversation, not a task (ADR 0112 addendum of
 * 2026-11-19): what the person adds is part of what it answers, in one message.
 */
export async function runAtWork(db: Executor, runId: string): Promise<boolean> {
  const [step] = await db
    .select({ id: schema.agentRunSteps.id })
    .from(schema.agentRunSteps)
    .where(
      and(
        eq(schema.agentRunSteps.runId, runId),
        eq(schema.agentRunSteps.kind, "tool_call"),
        notInArray(sql<string>`coalesce(${schema.agentRunSteps.data}->>'name', '')`, TALK_TOOLS),
      ),
    )
    .limit(1);
  return step !== undefined;
}

/**
 * Appends a step to a run's trail (numbered in order). Two at once read the same last number, and the unique
 * `(run_id, seq)` would fail the whole run: the loser takes the next one.
 *
 * The run's row is locked before the step is written, as its foreign key would only after: a transaction that holds the
 * run and adds a step of its own would wait on this one for the number, and this one on it for the run. So a transaction
 * that writes a step and also locks its run (`for update`) locks it first.
 *
 * `tokenId`: the bridge token of the call this step records. False: it was revoked, the call's turn ended, and the call
 * must not run. The token's row stays share-locked until the step is committed, so whoever revokes it and then reads
 * the steps finds this one, or this call finds it revoked. A plain read in the same statement would let both miss: its
 * snapshot is older than its commit.
 */
export async function addRunStep(
  db: Executor,
  run: Pick<AgentRun, "id" | "orgId">,
  kind: StepKind,
  data: Record<string, unknown>,
  tokenId?: string,
): Promise<boolean> {
  const safe = pgSafeJson(data);
  const next = sql`(select coalesce(max(${agentRunSteps.seq}), 0) + 1 from ${agentRunSteps} where ${agentRunSteps.runId} = ${run.id})`;
  const held = db
    .$with("held")
    .as(db.select({ id: agentRuns.id }).from(agentRuns).where(eq(agentRuns.id, run.id)).for("key share"));
  const afterRun = sql`0 * (select count(*) from ${held})::int`;
  const token =
    tokenId !== undefined
      ? db.$with("token").as(
          db
            .select({ live: sql<boolean>`${runToolTokens.revokedAt} is null`.as("live") })
            .from(runToolTokens)
            .where(eq(runToolTokens.id, tokenId))
            .for("share"),
        )
      : null;
  for (let i = 0; i < STEP_TRIES; i++) {
    const step = { orgId: run.orgId, runId: run.id, kind, data: safe };
    const [added] = token
      ? await db
          .with(token, held)
          .insert(agentRunSteps)
          // Both are read among the row's own values, so they are locked before the step is written. The token first, as
          // whoever revokes one in a transaction takes them: the run first would wait on it, and it on this one.
          .values({ ...step, seq: sql`${next} + 0 * (select count(*) from ${token})::int + ${afterRun}` })
          .onConflictDoNothing()
          .returning({ live: sql<boolean>`coalesce((select ${token.live} from ${token}), false)` })
      : await db
          .with(held)
          .insert(agentRunSteps)
          .values({ ...step, seq: sql`${next} + ${afterRun}` })
          .onConflictDoNothing()
          .returning({ live: sql<boolean>`true` });
    if (added) return added.live;
  }
  throw new Error(`No free step number on run ${run.id}`);
}
