import {
  type AgentScope,
  ANTIGRAVITY_PROTOCOL,
  ANTIGRAVITY_WINDOWS_PROTOCOL,
  BRAIN_PROFILES_PROTOCOL,
  BRAIN_PROTOCOL,
  type BrainEffort,
  type BrainTurnRequest,
  brainTopic,
  CLI_COPIES_PROTOCOL,
  CODEX_FOLDER_PROTOCOL,
  CODEX_WINDOWS_PROTOCOL,
  CURSOR_PROTOCOL,
  DEVIN_PROTOCOL,
  GROK_PROTOCOL,
  GROK_WINDOWS_PROTOCOL,
  LOCKED_BRAIN_PROTOCOL,
  OPENCODE_ACP_PROTOCOL,
  OPENCODE_PROTOCOL,
  type PubSub,
  parseBrainEvent,
  STEER_PROTOCOL,
  splitInstructions,
  withRestOfInstructions,
} from "@agenteschat/adapters";
import { listedEffort } from "@agenteschat/providers/catalog";
import { antigravityTakesEffort } from "@agenteschat/providers/plans";
import { defaultBrainModel } from "../brain-settings";
import { fetchesCli } from "../cli-fetch";
import type { CodeSetup } from "../git/machine";
import { type MachineCaller, TurnLeftError } from "../machine-hub";
import { MachineDroppedError, MachineOfflineError, MachinePausedError, pausedMessage } from "../machines";
import { runnerUpdateWay } from "../runner-update";
import {
  accountFields,
  accountUnavailable,
  busyRefusal,
  callTurnThroughDrops,
  cliOutdated,
  contextFields,
  earlierTurnsEnd,
  speedFields,
  steerOnMachine,
  TurnGoneError,
} from "./claude-code";
import { noteModelRefusal, skipRefusedModel, withFailureCause } from "./failure-causes";
import { inPhase } from "./phase";
import { promptFields, systemWithConversation } from "./prompt";
import {
  askingPermissions,
  type Brain,
  type BrainEvent,
  type BrainIO,
  type BrainTurn,
  brainRunsOn,
  type SteerMessage,
  type SteerReply,
  SYSTEM_REFUSED,
} from "./types";

/**
 * The Codex brain (ADR 0032, ADR 0029 "Codex"): one agent turn runs on the
 * agent's connected computer (a long-lived `codex app-server`, or
 * `codex exec --json` where that can't run), through the runner's
 * `brain.turn` op. The runner owns the Codex side (command line, our session
 * → Codex thread id, JSONL → `BrainEvent`, the MCP bridge config); this brain
 * checks the computer can run it, builds the request (context on the first
 * turn, the new messages on a resumed one) and passes the events through,
 * making sure the turn ends with exactly one `done` or `error`.
 *
 * Tools run through the runner's MCP bridge (the engine's Tool Gateway with
 * the run's identity), so `io.executeTool` is never used here; Codex's own
 * commands and file edits arrive as `tool_call` with `executed` (transcript
 * only). Usage is the person's plan (`source: "plan"`, cost zero).
 *
 * Live steering (runner protocol 15): once the turn is sent, the brain hands
 * the engine `steer` (`BrainIO.steerable`, `brain.steer`); an app-server turn
 * takes the messages (`turn/steer`) and says which it read (`steer_read`); an
 * exec turn answers `unsupported` and they wait for its end, as before.
 *
 * Permissions (ADR 0053 §3): every turn carries its profile (`plan` reads in a
 * read-only sandbox without network; `work` has each of Codex's approvals
 * answered by the command policy) and a background turn `keepAlive: false`.
 * A runner older than `BRAIN_PROFILES_PROTOCOL` would run Codex with no
 * approvals and the network on: the turn fails with `runner_outdated` instead.
 */

/**
 * The effort a Codex turn asks for: the nearest its computer's Codex lists for the model, or for the default the
 * picker shows when nobody picked one. A model it lists none for (an older runner, a name typed by hand) stops at high.
 */
export function listedCodexEffort(
  effort: BrainEffort | undefined,
  model: string | null | undefined,
  listed: readonly { id: string; efforts?: string[] }[] = [],
): BrainEffort | undefined {
  const chosen = model ?? defaultBrainModel("codex");
  const levels = listed.find((m) => m.id === chosen)?.efforts;
  return effort && listedEffort(effort, levels?.length ? levels : ["low", "medium", "high"]);
}

/** `brain.turn` as the server sends it to the runner (the shared wire type, `machine-protocol.ts`). */
export type { BrainTurnRequest };

/** What the brain needs from the machine hub (the integrator wires it to `brain.turn` / `brain.event`). */
export interface ComputerBrainLink {
  status(machineId: string): Promise<{
    online: boolean;
    execAllowed: boolean;
    /** The runner's protocol (absent: not checked). */
    protocol?: number;
    /** The computer's system (`hello.os`: `windows`, `darwin`, `linux`…). */
    os?: string;
    executors: {
      /** `models`: what it lists, each with the efforts it takes. */
      codex?: { version: string; models?: { id: string; efforts?: string[] }[] };
      claude?: { version: string };
      cursor?: { version: string };
      opencode?: { version: string };
      grok?: { version: string };
      antigravity?: { version: string };
      devin?: { version: string };
      /** Every agent as its own user (`runnerUpdateWay`). */
      mode?: "system";
    };
    /** `managed`: the workspace's own computer, which updates by itself. */
    kind?: string;
    /** The owner paused the computer (protocol 9; absent: not checked). */
    paused?: { until: string | null; timezone: string | null } | null;
    name?: string;
    /** Who connected the computer; null: nobody (a server), absent: not known. */
    pairedByUserId?: string | null;
    /** What the machine allows (protocol 10): with it, Codex needs its own tool on, not commands. */
    access?: {
      tools: {
        claude: boolean;
        codex: boolean;
        cursor?: boolean;
        opencode?: boolean;
        grok?: boolean;
        antigravity?: boolean;
        devin?: boolean;
        commands: boolean;
      };
    } | null;
  } | null>;
  /**
   * Sends `brain.turn` and calls `onEvent` per `brain.event`; resolves on `brain.done`. `reattach`: the run's turn
   * already runs there and is taken over (`BrainTurn.reattach`), else `TurnGoneError`.
   */
  turn(
    machineId: string,
    request: BrainTurnRequest & { agent?: AgentScope },
    options: { signal: AbortSignal; onEvent: (event: BrainEvent) => void; reattach?: boolean },
  ): Promise<void>;
  /**
   * Protocol 15: messages for the turn of `runId` in progress (`brain.steer`).
   * A runner whose Codex turn can't take them (`codex exec`) answers
   * `unsupported`; without it, Codex turns read new messages at their end.
   */
  steer?(
    machineId: string,
    target: { runId: string; session: string; agent: AgentScope },
    messages: SteerMessage[],
  ): Promise<SteerReply>;
}

export interface CodexBrainDeps {
  link: ComputerBrainLink;
  /** A fresh MCP bridge token for this run (and the bridge URL when it is HTTP). */
  mcp(turn: BrainTurn): Promise<{ token: string; url?: string }>;
  /** The agent's folder scope on the machine (id + handle). */
  agent?(turn: BrainTurn): Promise<AgentScope | undefined>;
  /** Before a chat turn: the agent's checkouts updated, where it starts and the "# Your code" block (`prepareAgentCode`). */
  prepare?(turn: BrainTurn, signal: AbortSignal): Promise<CodeSetup | null>;
  /** The turn's permission profile (missions: their own; other runs: `work`, ADR 0109). */
  permissions?(turn: BrainTurn): Promise<BrainTurnRequest["permissions"] | undefined>;
  /** False for a background run: the runner keeps no Codex process for it after the turn. */
  keepAlive?: boolean;
}

/** Events pushed by a callback, read as an async iterable. */
function channel<T>() {
  const queue: T[] = [];
  let wake: (() => void) | null = null;
  let ended = false;
  return {
    push(v: T) {
      queue.push(v);
      wake?.();
    },
    end() {
      ended = true;
      wake?.();
    },
    async *read(): AsyncGenerator<T> {
      for (;;) {
        while (queue.length) yield queue.shift() as T;
        if (ended) return;
        await new Promise<void>((r) => {
          wake = r;
        });
        wake = null;
      }
    },
  };
}

/**
 * What tells one runner-driven CLI brain from another: Codex, or Cursor (ADR 0114: `agent -p` per turn on runner
 * protocol 36, no version gate, no live steering). Everything else, from the request to the events, is shared.
 */
interface CliBrainSpec {
  kind: "codex" | "cursor" | "opencode" | "grok" | "antigravity" | "devin";
  name: string;
  /** The runner protocol it needs. */
  protocol: number;
  /** The runner protocol it needs on Windows, where an older runner refuses its turns. */
  windowsProtocol?: number;
  /** The CLI is installed (`hello.executors`) and new enough; else why not. */
  check(executors: {
    codex?: { version: string };
    cursor?: { version: string };
    opencode?: { version: string };
    grok?: { version: string };
    antigravity?: { version: string };
    devin?: { version: string };
  }): BrainEvent | null;
}

const CODEX_CLI: CliBrainSpec = {
  kind: "codex",
  name: "Codex",
  protocol: BRAIN_PROTOCOL,
  windowsProtocol: CODEX_WINDOWS_PROTOCOL,
  check({ codex }) {
    if (!codex) {
      return {
        type: "error",
        code: "codex_missing",
        message: "Codex is not installed on the computer.",
        retryable: true,
      };
    }
    return null;
  },
};

const CURSOR_CLI: CliBrainSpec = {
  kind: "cursor",
  name: "Cursor",
  protocol: CURSOR_PROTOCOL,
  // Windows from the runner that keeps each account's sign-in in its folder there (ADR 0228 §6).
  windowsProtocol: CLI_COPIES_PROTOCOL,
  check: ({ cursor }) =>
    cursor
      ? null
      : {
          type: "error",
          code: "cursor_missing",
          message: "Cursor's CLI is not installed on the computer.",
          retryable: true,
        },
};

const OPENCODE_CLI: CliBrainSpec = {
  kind: "opencode",
  name: "OpenCode",
  protocol: OPENCODE_PROTOCOL,
  windowsProtocol: OPENCODE_ACP_PROTOCOL,
  check: ({ opencode }) =>
    opencode
      ? null
      : {
          type: "error",
          code: "opencode_missing",
          message: "OpenCode's CLI is not installed on the computer.",
          retryable: true,
        },
};

const GROK_CLI: CliBrainSpec = {
  kind: "grok",
  name: "Grok Build",
  protocol: GROK_PROTOCOL,
  windowsProtocol: GROK_WINDOWS_PROTOCOL,
  check: ({ grok }) =>
    grok
      ? null
      : {
          type: "error",
          code: "grok_missing",
          message: "Grok Build, xAI's CLI, is not installed on the computer.",
          retryable: true,
        },
};

const ANTIGRAVITY_CLI: CliBrainSpec = {
  kind: "antigravity",
  name: "Antigravity CLI",
  protocol: ANTIGRAVITY_PROTOCOL,
  windowsProtocol: ANTIGRAVITY_WINDOWS_PROTOCOL,
  check: ({ antigravity }) =>
    antigravity
      ? null
      : {
          type: "error",
          code: "antigravity_missing",
          message: "The Antigravity CLI, Google's, is not installed on the computer.",
          retryable: true,
        },
};

const DEVIN_CLI: CliBrainSpec = {
  kind: "devin",
  name: "Devin CLI",
  protocol: DEVIN_PROTOCOL,
  check: ({ devin }) =>
    devin
      ? null
      : {
          type: "error",
          code: "devin_missing",
          message: "The Devin CLI, Cognition's, is not installed on the computer.",
          retryable: true,
        },
};

/**
 * What a Windows runner from before #3440 answers when its check of Codex's sandbox gives none, whole and always the
 * same: it asks a Codex on the PATH only, never the copy it fetched itself. A later runner goes on with why, and that
 * one is shown as it is.
 */
const OLD_WINDOWS_CHECK_MESSAGE = "Couldn't check whether Windows can isolate Codex's commands on this computer.";

/** The CLI never started: Linux refused its command line for an argument of 128 KiB or more. */
const argumentTooLong = (event: BrainEvent) => event.type === "error" && /\bE2BIG\b/.test(event.message);

/** The turn's texts with the instructions cut to one argument, and their end ahead of the prompt a new thread reads. */
function fittingArgument(
  system: string,
  prompts: Pick<BrainTurnRequest, "prompt" | "promptFresh">,
): Pick<BrainTurnRequest, "system" | "prompt" | "promptFresh"> {
  const { head, rest } = splitInstructions(system);
  const { prompt, promptFresh } = prompts;
  return promptFresh === undefined
    ? { system: head, prompt: withRestOfInstructions(rest, prompt) }
    : { system: head, prompt, promptFresh: withRestOfInstructions(rest, promptFresh) };
}

export class CodexBrain implements Brain {
  readonly kind: "codex" | "cursor" | "opencode" | "grok" | "antigravity" | "devin";

  constructor(
    private readonly deps: CodexBrainDeps,
    private readonly cli: CliBrainSpec = CODEX_CLI,
  ) {
    this.kind = cli.kind;
  }

  /**
   * A model the sign-in refused lately is left out (the CLI's default instead), and a new refusal remembered.
   *
   * A Codex that couldn't start because its instructions were longer than Linux takes in one argument starts once more
   * with the end of them in the prompt (`splitInstructions`): a runner that puts them all on `codex exec`'s command line
   * would fail every message of that agent.
   */
  async *run(turn: BrainTurn, io: BrainIO): AsyncIterable<BrainEvent> {
    const asked = skipRefusedModel(this.kind, turn);
    let began = false;
    let fresh = false;
    let refused = false;
    for await (const event of this.attempt(asked, io)) {
      // Read to its end, so the computer is done with this turn before the next.
      if (this.kind === "codex" && !began && argumentTooLong(event)) refused = true;
      else {
        if (event.type === "session_fresh") fresh = true;
        else began = true;
        noteModelRefusal(this.kind, turn, event);
        yield event;
      }
    }
    if (!refused) return;
    // A new turn, also when the one that failed was taken over from another server.
    const { reattach: _, ...again } = asked;
    for await (const event of this.attempt(again, io, true)) {
      if (event.type === "session_fresh" && fresh) continue;
      noteModelRefusal(this.kind, turn, event);
      yield event;
    }
  }

  /** `split`: what doesn't fit in one argument of the instructions leads the prompt a new thread reads. */
  private async *attempt(turn: BrainTurn, io: BrainIO, split = false): AsyncIterable<BrainEvent> {
    const session = turn.session;
    const { name } = this.cli;
    if (!session) {
      yield { type: "error", code: "no_session", message: `The ${name} brain needs a session on a computer.` };
      return;
    }
    const status = await this.deps.link.status(session.machineId);
    // Dialing again after the server's own restart, a computer is waited for by the ask that takes its turn over.
    if (!status || (!status.online && !turn.reattach)) {
      yield { type: "error", code: "machine_offline", message: "The computer is offline.", retryable: true };
      return;
    }
    if (status.paused) {
      const message = pausedMessage(status.name ?? "", status.paused.until, status.paused.timezone);
      yield { type: "error", code: "machine_paused", message, retryable: true };
      return;
    }
    const tools = status.access?.tools;
    const toolOn = tools && (this.kind === "codex" ? tools.codex : (tools[this.kind] ?? tools.codex));
    // A turn that already runs there (`reattach`) is only taken over: nothing about starting one can refuse it.
    if (!turn.reattach && (tools ? toolOn !== true : !status.execAllowed)) {
      yield tools
        ? {
            type: "error",
            code: "tool_off",
            message: `${name} is turned off on the computer (its owner can turn it on in the agentes app).`,
            retryable: true,
          }
        : {
            type: "error",
            code: "exec_disabled",
            message: "Commands are turned off on the computer (agentes.chat there was started with --no-exec).",
            retryable: true,
          };
      return;
    }
    if (status.protocol !== undefined && status.protocol < this.cli.protocol) {
      yield {
        type: "error",
        code: "runner_outdated",
        message: `The agentes.chat program on the computer is too old for agents that think with ${name}. ${runnerUpdateWay(status)}`,
        retryable: true,
      };
      return;
    }
    // An older runner on Windows refuses every turn of this CLI there (an unknown protocol, too).
    const windowsProtocol = this.cli.windowsProtocol;
    if (status.os === "windows" && windowsProtocol !== undefined && (status.protocol ?? 0) < windowsProtocol) {
      yield {
        type: "error",
        code: "runner_outdated",
        message: `The agentes.chat program on the computer is too old for agents that think with ${name} on Windows. ${runnerUpdateWay(status)}`,
        retryable: true,
      };
      return;
    }
    // Its runner would refuse every turn there in its own words; refused here, it reads in the person's language.
    if (!brainRunsOn(this.kind, status.os)) {
      // The Devin CLI's pin has no Windows build (ADR 0253): there it can't keep each account's sign-in apart.
      const why =
        this.kind === "devin" && status.os === "windows" ? " There it can't keep each account's sign-in apart." : "";
      yield {
        type: "error",
        code: SYSTEM_REFUSED,
        message: `${name} doesn't run on this computer's system yet.${why}`,
      };
      return;
    }
    // Its runner fetches the pinned CLI itself (ADR 0228 §6): not there yet is no reason to refuse the turn.
    const missing = turn.reattach || fetchesCli(status, this.kind) ? null : this.cli.check(status.executors);
    if (missing) {
      yield missing;
      return;
    }
    // At a version agentes.chat holds back (`CLI_FLOORS`): it waits for an update there instead of failing there.
    const old = turn.reattach ? null : cliOutdated(status, this.kind, name);
    if (old) {
      yield { type: "error", code: old.code, message: old.message, retryable: true };
      return;
    }
    const account = turn.reattach ? null : accountUnavailable(status, turn.account, this.kind);
    if (account) {
      yield { type: "error", code: account.code, message: account.message, retryable: true };
      return;
    }
    // OpenCode with no account on a computer nobody connected: its free tier, never a key the computer holds.
    const freeTier = this.kind === "opencode" && !turn.account && status.pairedByUserId === null;
    if (freeTier && !turn.reattach && turn.model && !turn.model.startsWith("opencode/")) {
      yield {
        type: "error",
        code: "not_logged_in",
        message: `${name} isn't signed in on ${status.name ?? "the computer"}: only OpenCode's own models work there. Choose one, or connect an OpenCode account on the agent's page.`,
        retryable: true,
      };
      return;
    }
    // No brain here sends each call of its own tools to our prompt: one that always asks reads only.
    const permissions = askingPermissions(await this.deps.permissions?.(turn), false);
    // An older runner ignores the profile (no approvals, network on): never more power than asked for.
    if (permissions && status.protocol !== undefined && status.protocol < BRAIN_PROFILES_PROTOCOL) {
      yield {
        type: "error",
        code: "runner_outdated",
        message: `The agentes.chat program on the computer is too old to keep ${name} within this agent's permissions. ${runnerUpdateWay(status)}`,
        retryable: true,
      };
      return;
    }
    // The team's right hand (ADR 0137 §4): only a runner that locks the CLI down to our tools gets the turn, with no
    // checkout.
    const chat = permissions?.mode === "chat";
    if (chat && (status.protocol ?? 0) < LOCKED_BRAIN_PROTOCOL) {
      yield {
        type: "error",
        code: "runner_outdated",
        message: `The agentes.chat program on the computer is too old to keep ${name} to agentes.chat's tools alone. ${runnerUpdateWay(status)}`,
        retryable: true,
      };
      return;
    }

    // An older runner never finds the agent's checkouts from a Codex turn: it stays in the agent's folder, and in
    // its session, instead of being refused there.
    const checkouts = status.protocol === undefined || status.protocol >= CODEX_FOLDER_PROTOCOL;
    const prepared =
      checkouts && !chat && !turn.reattach
        ? (turn.code ?? this.deps.prepare?.(turn, io.signal))?.catch(() => null)
        : null;
    const [mcp, agent, code] = await Promise.all([
      this.deps.mcp(turn),
      this.deps.agent?.(turn),
      prepared ? inPhase(io, "code", prepared) : null,
    ]);
    // A kept-alive Codex lists our tools once, as its thread opens: the runner starts it again when a name is new.
    const toolNames = turn.tools.map((t) => t.name).sort();
    // An Antigravity model that takes no effort fails its turn when sent one (`antigravityTakesEffort`).
    const effort =
      this.kind === "codex"
        ? listedCodexEffort(turn.effort, turn.model, status.executors.codex?.models)
        : this.kind === "antigravity" && !antigravityTakesEffort(turn.model)
          ? undefined
          : turn.effort;
    const system = systemWithConversation(turn, code?.prompt);
    const prompts = promptFields(status.protocol, turn, code?.start);
    const request: BrainTurnRequest & { agent?: AgentScope } = {
      runId: turn.runId,
      kind: this.kind,
      session: { id: session.id, resume: session.resume },
      cwd: code?.cwd || session.cwd,
      ...(turn.model ? { model: turn.model } : {}),
      ...(split ? fittingArgument(system, prompts) : { system, ...prompts }),
      mcp: { ...mcp, tools: toolNames.join(" ") },
      ...(agent ? { agent } : {}),
      ...accountFields(status.protocol, { ...turn, effort }),
      ...contextFields(status.protocol, turn, this.kind),
      ...speedFields(status.protocol, turn),
      ...(permissions ? { permissions } : {}),
      ...(this.deps.keepAlive === false ? { keepAlive: false } : {}),
      ...(freeTier ? { freeTier } : {}),
      ...(turn.personWaiting ? { personWaiting: true } : {}),
      ...(turn.inCall ? { inCall: true } : {}),
      ...(turn.timeZone ? { timeZone: turn.timeZone } : {}),
      // Each answer the turn finishes before it goes on is its own message (ADR 0112).
      answers: "each",
    };

    const events = channel<BrainEvent>();
    let text = "";
    let ended = false;
    const state: { failure?: unknown } = {};
    const sent = this.deps.link
      .turn(session.machineId, request, {
        signal: io.signal,
        onEvent: (event) => events.push(event),
        ...(turn.reattach ? { reattach: true } : {}),
      })
      .catch((error: unknown) => {
        state.failure = error ?? new Error("agentes.chat on the computer failed");
      })
      .finally(() => events.end());

    // The turn is on its way: on a runner that runs Codex as an app-server, a person's messages reach it mid-turn.
    const steer = this.deps.link.steer?.bind(this.deps.link);
    let steering = false;
    if (io.steerable && steer && agent && (status.protocol ?? 0) >= STEER_PROTOCOL) {
      const target = { runId: turn.runId, session: session.id, agent };
      io.steerable((messages) => steer(session.machineId, target, messages));
      steering = true;
    }
    try {
      for await (const event of events.read()) {
        if (ended) continue;
        if (event.type === "text_delta") text += event.text;
        // What it streamed before an answer it finished is that answer, posted on its own: never the turn's again.
        if (event.type === "answer") text = "";
        if (event.type === "done") {
          ended = true;
          yield {
            type: "done",
            text: event.text,
            session: { id: session.id },
            ...(event.timings ? { timings: event.timings } : {}),
          };
          continue;
        }
        if (event.type === "error") {
          ended = true;
          // An update of that computer's program is the way out, not another try: the run says so and waits for it.
          if (event.code === "codex_failed" && event.message === OLD_WINDOWS_CHECK_MESSAGE) {
            yield {
              type: "error",
              code: "runner_outdated",
              message: `The agentes.chat program on the computer is too old to check whether Windows can isolate ${name}'s commands. Its new version fixes this. ${runnerUpdateWay(status)}`,
              retryable: true,
            };
            continue;
          }
        }
        yield event;
      }
    } finally {
      if (steering) io.steerable?.(null);
    }
    await sent;
    if (ended) return;
    if (state.failure instanceof TurnLeftError) {
      yield { type: "error", code: "turn_left", message: state.failure.message, retryable: true };
    } else if (io.signal.aborted) {
      yield { type: "error", code: "canceled", message: "The turn was canceled." };
    } else if (state.failure instanceof TurnGoneError) {
      yield { type: "error", code: "turn_gone", message: state.failure.message, retryable: false };
    } else if (state.failure instanceof MachineOfflineError) {
      // The computer dropped mid-turn: the engine waits for it and resumes the turn there.
      yield {
        type: "error",
        code: "machine_offline",
        message: state.failure.message,
        retryable: true,
        ...(state.failure instanceof MachineDroppedError && state.failure.serverStop ? { serverStop: true } : {}),
      };
    } else if (state.failure instanceof MachinePausedError) {
      yield { type: "error", code: "machine_paused", message: state.failure.message, retryable: true };
    } else if (state.failure !== undefined) {
      const message = state.failure instanceof Error ? state.failure.message : String(state.failure);
      yield busyRefusal(state.failure) ?? { type: "error", code: "runner_failed", message, retryable: true };
    } else {
      // The runner finished without saying how: what it streamed is the answer.
      yield { type: "done", text, session: { id: session.id } };
    }
  }
}

/**
 * The Cursor brain (ADR 0114): Cursor's CLI on the agent's computer with a person's Cursor plan, through the same
 * `brain.turn` as Codex (`kind: "cursor"`, runner protocol 36, `brain-cursor.ts` there). A person's messages wait for
 * the turn's end: the runner answers `brain.steer` with `unsupported`.
 */
export class CursorBrain extends CodexBrain {
  constructor(deps: CodexBrainDeps) {
    super(deps, CURSOR_CLI);
  }
}

/**
 * The OpenCode brain (ADR 0132): OpenCode's CLI on the agent's computer, on OpenCode's free tier or a person's OpenCode
 * key, through the same `brain.turn` as Codex (`kind: "opencode"`, runner protocol 39, `brain-opencode.ts` there; over
 * ACP and on Windows since protocol 64). OpenCode 2 takes a person's messages mid-turn (`brain.steer`); with 1.x they
 * wait for the turn's end (the runner answers `unsupported`).
 */
export class OpencodeBrain extends CodexBrain {
  constructor(deps: CodexBrainDeps) {
    super(deps, OPENCODE_CLI);
  }
}

/**
 * The Grok brain (ADR 0142): xAI's Grok Build CLI on the agent's computer with a person's SuperGrok or X Premium+
 * plan, through the same `brain.turn` as Codex (`kind: "grok"`, runner protocol 43, `brain-grok.ts` there). A person's
 * messages wait for the turn's end: the runner answers `brain.steer` with `unsupported`.
 */
export class GrokBrain extends CodexBrain {
  constructor(deps: CodexBrainDeps) {
    super(deps, GROK_CLI);
  }
}

/**
 * The Antigravity brain (ADR 0143): Google's Antigravity CLI (`agy`) on the agent's computer with a person's Google
 * AI Pro or Ultra plan or a Gemini Enterprise seat, through the same `brain.turn` as Codex (`kind: "antigravity"`,
 * runner protocol 44, `brain-antigravity.ts` there). A person's messages wait for the turn's end.
 */
export class AntigravityBrain extends CodexBrain {
  constructor(deps: CodexBrainDeps) {
    super(deps, ANTIGRAVITY_CLI);
  }
}

/**
 * The `ComputerBrainLink` over the machine hub: `brain.turn` goes to the
 * machine (whichever replica holds its socket), `brain.event` frames come
 * back on `brainTopic(runId)`; the request's result repeats the final event,
 * so the turn ends even if a published event is lost.
 */
export function hubBrainLink(deps: {
  hub: Pick<MachineCaller, "call" | "status" | "wake" | "savedTurn">;
  pubsub: PubSub;
  timeoutMs?: number;
  /** Tests: `HELD_TURN_WAIT_MS`. */
  heldTurnWaitMs?: number;
  /** After the request's result, how long to wait for the stream's last events (default 1.5 s). */
  finalGraceMs?: number;
}): ComputerBrainLink {
  return {
    status: (machineId) => deps.hub.status(machineId).catch(() => null),
    steer: (machineId, target, messages) => steerOnMachine(deps.hub, { machineId, ...target }, messages),
    async turn(machineId, request, options) {
      let streamEnded = false;
      let finalSeen = false;
      let wake: (() => void) | null = null;
      const earlier = earlierTurnsEnd(options.signal);
      const off = deps.pubsub.subscribe(brainTopic(request.runId), (e) => {
        if (e.machineId !== machineId) return;
        if (e.type === "brain.done") {
          if (earlier({ type: "brain.done" })) return;
          streamEnded = true;
          wake?.();
          return;
        }
        if (e.type !== "brain.event") return;
        const event = parseBrainEvent(e.event);
        if (!event || earlier({ type: "brain.event", event })) return;
        if (event.type === "done" || event.type === "error") finalSeen = true;
        options.onEvent(withFailureCause(event as BrainEvent));
      });
      try {
        const reply = await callTurnThroughDrops(deps.hub, machineId, request, {
          signal: options.signal,
          ...(deps.timeoutMs ? { timeoutMs: deps.timeoutMs } : {}),
          ...(deps.heldTurnWaitMs !== undefined ? { waitMs: deps.heldTurnWaitMs } : {}),
          ...(options.reattach ? { reattach: true } : {}),
        });
        if (!streamEnded) {
          await new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, deps.finalGraceMs ?? 1500);
            wake = () => {
              clearTimeout(timer);
              resolve();
            };
          });
        }
        // The stream lost its last event: the reply carries it.
        const final = parseBrainEvent(reply?.final);
        if (!finalSeen && final && (final.type === "done" || final.type === "error"))
          options.onEvent(withFailureCause(final as BrainEvent));
      } finally {
        off();
      }
    },
  };
}

/**
 * The Devin brain (ADR 0253): Cognition's Devin CLI (`devin acp`) on the agent's computer with a person's Devin plan,
 * through the same `brain.turn` as Codex (`kind: "devin"`, runner protocol 89, `brain-devin.ts` there). A person's
 * messages wait for the turn's end.
 */
export class DevinBrain extends CodexBrain {
  constructor(deps: CodexBrainDeps) {
    super(deps, DEVIN_CLI);
  }
}
