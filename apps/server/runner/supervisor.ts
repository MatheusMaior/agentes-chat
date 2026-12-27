import { execFile, spawn } from "node:child_process";
import type { EventEmitter } from "node:events";
import { chmodSync, chownSync, lstatSync, mkdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { Readable, Writable } from "node:stream";
import { AGENT_WORKER_HOMES } from "@agenteschat/adapters/command-policy";
import {
  type AccountKind,
  type AgentScope,
  grantedTo,
  HEARTBEAT_MS,
  inRange,
  isObject,
  MAX_FRAME_BYTES,
  type MachineErrorCode,
  type MachineReplies,
  type MachineRequest,
  parseRunnerFrame,
  parseToolNotice,
  parseTurnContext,
  type RunnerAccess,
  type RunnerFrame,
  type RunnerPause,
  type RunnerTask,
  type ServerFrame,
  type ToolNotice,
  type TurnContext,
  WORKER_ERROR_CHARS,
  WORKER_FAILURES_MAX,
  type WorkerFailure,
} from "@agenteschat/adapters/machine-protocol";
import { redactCommon, saysDiskFull } from "@agenteschat/adapters/redact";
import type { AccountGrant } from "./accounts";
import { type AgentUser, keepContainers, readAgentUsers, rootlessContainers, systemLauncher } from "./agent-users";
import type { IdleCli } from "./brain-route";
import { type BindPolicyOptions, ensureBrowserBindPolicy, PREPARE_DEADLINE_MS } from "./browser-bind-policy";
import type { BrowserViews } from "./browser-views";
import { backoffDelay } from "./connection";
import type { DelegatedBridge } from "./delegated-tools";
import { DESKTOP_USE_OPS } from "./desktop";
import { SHOW_MS } from "./desktop-browser";
import { freeMemoryNow, MIN_FREE_BYTES } from "./desktop-session";
import { NetworkChangingError, RunnerError, toMachineError } from "./errors";
import { localCloneSlot } from "./git";
import type { RequestScope } from "./handlers";
import { readJson, writeJson } from "./json-file";
import { readLines } from "./lines";
import { type NetworkConfig, networkConfig, networkKey } from "./network-state";
import { type ParkedCli, type ParkedClis, parseParked } from "./parked-clis";
import { PULL_TIMEOUT_MS } from "./pull";
import { type FetchLike, FOLDER_ZIP_BYTES, pushStep, UPLOAD_TIMEOUT_MS, uploadUrl } from "./push";
import type { ScopeKind } from "./scope-gate";
import { type ActivatedSecret, activatedSecret, handedSiteSecret, handleSecret, handOffSiteSecret } from "./secrets";
import { agentCategorySlice, agentSlice, scopeOomPolicy } from "./service";
import type { RelayCount } from "./streams";
import type { HostedExit } from "./tasks";

/**
 * System mode (`install.sh --system`): this root process keeps the server's
 * socket and runs no agent work. Each agent's work runs in its worker
 * (`worker.ts`), as the agent's own OS user, started through its launcher on
 * the agent's first request. The link to a worker carries the machine
 * protocol as JSON lines, this side playing the server, plus a few frames of
 * its own (`WorkerLinkFrame`).
 *
 * A worker runs as the uid the agent's own code runs as, so everything it
 * sends is taken as that agent's: results and output only for requests sent
 * to it, `brain.*` only for its turns, `task.*` only for its tasks, browser
 * frames only for its agent, and never the computer's own frames (pause,
 * access, accounts). Uploads go out from here, with the machine token no
 * worker ever holds, to the server's own request's upload on the server this
 * computer is paired with.
 *
 * Worker sessions follow the server's: when the socket drops, theirs end too
 * (what they ran is aborted, as in a single runner) and they say hello again,
 * to be welcomed once the server is back. A brain turn is the exception, and so is
 * a command sent with `hold`, as in a single runner (`HELD_TURN_PROTOCOL`,
 * `HELD_EXEC_PROTOCOL`): the worker keeps it running, and its next welcomed session
 * is asked to take it back, so the server's reattach finds it still going here.
 */

/**
 * `<supervisor home>/worker-tasks.json`: whose each background task is, until
 * the server acknowledges its end. Root's, so no worker can claim another
 * agent's task.
 */
export const WORKER_TASKS_FILE = "worker-tasks.json";
/** `<supervisor home>/recent-agents.json`: when each of the agents that last had a turn had it, the latest last. */
export const RECENT_AGENTS_FILE = "recent-agents.json";
/** How many of them get their worker as the runner starts, before anyone writes, and how recent their turn must be. */
const RECENT_AGENTS_MAX = 8;
const RECENT_AGENT_MS = 24 * 3600_000;
/**
 * Before each of those starts, and with nothing asked for an agent in the last while: a worker's bind check holds root's
 * event loop and its start takes a processor, so the turn someone waits for since before the restart goes first.
 */
const RECENT_AGENT_PAUSE_MS = 1000;
const RECENT_AGENT_QUIET_MS = 5000;
/** How long a worker may take to say hello once started. */
const WORKER_START_TIMEOUT_MS = 20_000;
/** How long a crashed worker's last stderr lines get to arrive after its exit. */
const CRASH_WORDS_WAIT_MS = 200;
/** A worker that ran this long before it stopped starts again without a wait. */
const WORKER_STABLE_MS = 60_000;
/** This many processes in a row that end before their hello: the agent's worker can't start. */
const SILENT_EXITS = 2;
/** An agent whose worker can't start is checked again after this long, then after twice as long each time, up to the cap. */
const RECHECK_MS = 60_000;
const RECHECK_CAP_MS = 15 * 60_000;
/** Pings keep each worker's session alive; well inside its watchdog (two heartbeats). */
const WORKER_PING_MS = 10_000;
/** A worker that leaves this much of what was sent to it unread is stopped. */
const WORKER_BACKLOG_MAX = 64 * 1024 * 1024;
/** A `push`'s or `pull`'s bytes cross the link in pieces of this size. */
export const UPLOAD_CHUNK_BYTES = 1024 * 1024;
/** A task the server never acknowledged is forgotten after this long. */
const TASK_OWNER_KEEP_MS = 8 * 24 * 3600_000;
/**
 * A worker's word that its agent's Chrome is in use on the agent's desktop holds this long; the worker renews
 * it three times as often while it is.
 */
export const BROWSER_LEASE_MS = 90_000;
/** What a request or a click still waiting on a worker hears once the runner stops. */
export const STOPPING = "The runner is stopping. Try again in a minute.";
/** A worker's `browser.traffic` larger than this (bytes, either way) isn't believed. */
const TRAFFIC_DELTA_MAX = 1e12;
/** How many of its processes a worker may have moved a minute (`scope.enter`). */
const SCOPE_ENTERS_PER_MINUTE = 30;
/** A moved process shows in its new slice within this, or the worker hears it didn't. */
const SCOPE_SHOW_MS = 2000;
const SCOPE_POLL_MS = 20;
const SECRET_INSTALL_MS = 20_000;
const NETWORK_SWITCH_MARGIN_S = 30;
const NETWORK_SWITCH_POLL_MS = 500;
/** How long root waits for a worker's word on a turn it hosts. */
const WORKER_ASK_MS = 20_000;
/** Clone slots one worker may hold or wait for at once. */
const MAX_WORKER_SLOTS = 64;
/** How long `reclaimBrains` waits for a worker's answer (a close waits up to `RECLAIM_EXIT_MS` for the CLI to exit). */
const RECLAIM_REPLY_MS = 3_000;
/** Once a worker said it has something to close, how long the others have to say theirs: one slow to answer held every turn. */
const RECLAIM_PEEK_GRACE_MS = 250;

/** The broker is a child of the root runner home, never of an agent-owned home. */
function secureSecretRoot(home: string, requireRoot = false): string {
  const owner = process.getuid?.();
  if (requireRoot && owner !== 0) throw new RunnerError("internal", "System secret broker requires root");
  const parent = lstatSync(home);
  if (!parent.isDirectory() || (owner !== undefined && parent.uid !== owner) || parent.mode & 0o022)
    throw new RunnerError("internal", "The runner home is not owned securely");
  const root = path.join(home, "secret-broker");
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const st = lstatSync(root);
  if (!st.isDirectory() || (owner !== undefined && st.uid !== owner) || st.mode & 0o077)
    throw new RunnerError("internal", "The secret broker is not owned securely");
  return root;
}

/** `busctl` and its answer, without holding the runner while systemd answers. */
const busctl = (args: string[]) =>
  new Promise<{ code: number; output: string }>((resolve) =>
    execFile("/usr/bin/busctl", args, { timeout: 10_000 }, (err, stdout, stderr) =>
      resolve({ code: err ? 1 : 0, output: `${stdout}${stderr}`.trim() }),
    ),
  );

/** What a worker must know about its computer, sent after each hello and when it changes. */
export interface WorkerState {
  privateNetwork?: boolean;
  /** ADR 0237: the computer's loopback proxy its agents use now (`setEgressProxy`); null or absent: none. */
  egressProxy?: { port: number; direct: string[]; only?: boolean } | null;
  /** The server's host: an agent's commit email without one in its checkout is `<handle>@agents.<host>`. */
  commitHost?: string;
  access: RunnerAccess;
  paused: RunnerPause;
  limits: {
    maxConcurrentTasks: number;
    taskMaxSeconds: number;
    brainIdleMinutes: number;
    brainMaxProcesses: number;
    /** Codex app-servers' own (`CODEX_DEFAULT_LIMITS`); absent: the brains'. */
    codexIdleMinutes?: number;
    codexMaxProcesses?: number;
    /** The owner's Push harder (`RunnerConfig.pushHarder`). */
    pushHarder?: boolean;
    /** Tasks start on the machine's room (`DaemonOptions.taskRoom`); absent: on the count. */
    onRoom?: boolean;
  };
  /** People watching or controlling its agent's desktop (root's): its Chrome there isn't idle meanwhile. */
  desktopViewers?: number;
  /** A live call shows that desktop (`DesktopSessions.inCall`): its Chrome there hides its tabs. */
  desktopInCall?: boolean;
  /** Its agent holds its browser (`keep_running`, ADR 0176): it isn't closed as idle meanwhile. */
  browserKept?: boolean;
  /** The account its agent thinks with now (null: none): its processes on any other close (`keepAccount`). */
  account?: string | null;
  /** The other accounts it thinks with (the right hand on people's own plans): kept too. */
  accounts?: string[];
  /** The language of its agent's person (`MachineAgent.locale`), for the pages people see in its browser. */
  locale?: string;
}

/** The agent's desktop as its worker uses it (desktop use, its Chrome): where it runs, never its VNC passwords. */
export type WorkerDesktop = MachineReplies["desktop.session.start"] & { xauthority: string; home: string };

/** What a worker asks for its agent's desktop for: desktop use, or its Chrome there (ADR 0058 §7). */
export type WorkerDesktopUse = "desktop" | "browser";

/** Browser requests that may start the agent's Chrome, whose answers say what they waited on (protocol 27). */
const BROWSER_SETUP_OPS: ReadonlySet<string> = new Set(["browser.act", "browser.batch", "browser.warm"]);

/** The account a request's CLI signs in with: a turn's, route's or warm start's, or a Claude Code or Codex task's (protocol 31). */
export function accountOf(req: MachineRequest): { kind: AccountKind; account: string } | null {
  const cli =
    req.op === "brain.turn" || req.op === "brain.route" || req.op === "brain.warm"
      ? req.kind
      : req.op === "task.start" && (req.executor === "claude" || req.executor === "codex")
        ? req.executor
        : null;
  if (cli === null || !("account" in req) || typeof req.account !== "string" || !req.account) return null;
  return {
    kind:
      cli === "codex" ||
      cli === "cursor" ||
      cli === "opencode" ||
      cli === "grok" ||
      cli === "antigravity" ||
      cli === "devin"
        ? cli
        : "claude_code",
    account: req.account,
  };
}

/** What a request the server sent may use its agent's desktop for; null when it may not. */
function desktopUseOf(req: MachineRequest): WorkerDesktopUse | null {
  if (DESKTOP_USE_OPS.has(req.op)) return "desktop";
  return BROWSER_SETUP_OPS.has(req.op) && "desktop" in req && req.desktop === true ? "browser" : null;
}

/** Which worker's idle CLI closes first: a Claude Code, then a Codex app-server, the waiting session's own last. */
const reclaimRank = (idle: IdleCli) => (idle.spare ? 2 : idle.codex ? 1 : 0);

/** The link's own frames, besides the machine protocol's. */
/** A worker's answer to `brain.reclaim`. */
export interface BrainReclaimed {
  closed: boolean;
  idle?: IdleCli;
  /** A peek: `spare` has an open CLI. */
  warm?: boolean;
  /** A browser peek: when the agent's browser `BrowserManager.reclaimIdle` would close was last used. */
  browserIdle?: number;
}

export type WorkerLinkFrame =
  /** To the worker. */
  | ({ type: "worker.state" } & WorkerState)
  /** To the worker: its session ends (the server's did); it dials again and says hello. */
  | { type: "worker.close" }
  /** To the worker: a person takes control of its agent's desktop, which root sees and the worker's input doesn't. */
  | { type: "desktop.taken" }
  /** To the worker: how its upload went (the server's status and body), or why it didn't go. */
  | { type: "upload.reply"; uploadId: string; status?: number; body?: string; error?: string }
  /** From the worker: a piece of a `push`'s bytes (base64). */
  | { type: "upload.chunk"; uploadId: string; data: string }
  /** From the worker: every piece was sent; upload them. */
  | { type: "upload.end"; uploadId: string; contentType: string; name: string; sha256: string; step?: string }
  /** From the worker: fetch the file of its `pull` request of this id, whose URL root takes from the request itself. */
  | { type: "pull.start"; pullId: string }
  /** To the worker: the server's status for its `pull`; the body's pieces follow. */
  | { type: "pull.head"; pullId: string; status: number }
  /** To the worker: a piece of a `pull`'s bytes (base64). */
  | { type: "pull.chunk"; pullId: string; data: string }
  /** To the worker: nothing more comes, and why when it was cut short. */
  | { type: "pull.end"; pullId: string; error?: string }
  /** From the worker: its agent's desktop, started when it isn't running (root's, ADR 0058 §10). */
  | { type: "desktop.ensure"; ensureId: string; use: WorkerDesktopUse }
  /** To the worker: where its agent's desktop runs, or why it can't. */
  | {
      type: "desktop.ensured";
      ensureId: string;
      desktop?: WorkerDesktop;
      error?: { code: MachineErrorCode; message: string };
    }
  /** From the worker: its agent's Chrome is in use on the agent's desktop (`BROWSER_LEASE_MS`). */
  | { type: "browser.desktop" }
  /**
   * To the worker: close its least recently used idle brain CLI, else its idle Codex app-server, `spare`'s last
   * (`reclaimIdleCli`), or with `browser` its agent's idle browser (`BrowserManager.reclaimIdle`); with `peek`, only
   * say which it would.
   */
  | { type: "brain.reclaim"; reclaimId: string; spare?: string; peek?: boolean; browser?: boolean }
  /** From the worker: whether it closed one, or (`peek`) when the one it would close was last used. */
  | ({ type: "brain.reclaimed"; reclaimId: string } & BrainReclaimed)
  /**
   * To the worker: its agent's live view has room for the browser's next frame, or (`view: false`) there is no view
   * and frames needn't wait for this (ADR 0040 §7.1, `BrowserManager.room`).
   */
  | { type: "browser.room"; agentId: string; view: boolean }
  /** To the worker: Browser was clicked on its agent's desktop (`BrowserManager.show`). */
  | { type: "browser.show"; showId: string; agent: AgentScope }
  /** From the worker: `agent-browser` downloads first. */
  | { type: "browser.showing"; showId: string }
  /** From the worker: the agent's Chrome is on its desktop, or why not. */
  | { type: "browser.shown"; showId: string; error?: { code: MachineErrorCode; message: string } }
  /** From the worker: what its agent's Chrome sent and received since it last said (protocol 23). */
  | { type: "browser.traffic"; up: number; down: number }
  /** From the worker: a turn's plan usage (`rate_limit_event`, Codex's rate limits), for the account it thinks with. */
  | { type: "usage"; kind: AccountKind; account: string; info: unknown }
  /** From the worker: its Codex refreshed the ChatGPT sign-in root keeps for all agents (`watchCodexAuth`). */
  | { type: "codex.auth"; account: string; auth: string }
  /** From the worker: its Grok Build refreshed the sign-in root keeps for all agents (`watchGrokAuth`). */
  | { type: "grok.auth"; account: string; auth: string }
  /** To the worker: a delegated CLI's bridge, again for each turn; a null `token` closes it (`delegated-tools.ts`). */
  | ({ type: "bridge.token" } & DelegatedBridge)
  /** From the worker: that bridge is open and the CLI's relay may dial, or why not. */
  | { type: "bridge.ready"; process: string; error?: string }
  /** To the worker: where a turn root hosts runs (`cwd` absent: the agent's folder), and with `text` what it says. */
  | { type: "turn.prepare"; prepareId: string; agent: AgentScope; cwd?: string; text?: boolean }
  /** From the worker: that, read as the agent, or why not. */
  | ({
      type: "turn.context";
      prepareId: string;
      error?: { code: MachineErrorCode; message: string };
    } & Partial<TurnContext>)
  /** To the worker: the calls in progress in a delegated session end, their process groups with them. */
  | { type: "turn.cancel"; session: string }
  /** To the worker: a line of the CLI of a task root hosts, for that task's logs. */
  | { type: "task.out"; taskId: string; stream: "stdout" | "stderr"; line: string }
  /** To the worker: how that CLI ended. */
  | ({ type: "task.exit"; taskId: string; session: string } & HostedExit)
  /** From the worker: that CLI stops. */
  | { type: "task.stop"; taskId: string }
  /** To the worker: the commands in progress in a delegated session answer now and go on in the background. */
  | { type: "turn.detach"; session: string }
  /** From the worker: a delegated session's background shell started or ended. */
  | ({ type: "tool.notice" } & ToolNotice)
  /** From the worker: its process `pid`, held until the answer, into the agent's slice for `kind` (`scope-gate.ts`). */
  | { type: "scope.enter"; enterId: string; pid: number; kind: ScopeKind }
  /** From the worker: its AI CLIs that only wait for their next turn (`ParkedClis`), all of them, on each change. */
  | { type: "brain.parked"; clis: ParkedCli[] }
  /** To the worker: it is there, or why not (it starts where it is either way). */
  | { type: "scope.entered"; enterId: string; error?: string }
  /** From the worker: one of the computer's clone slots (ADR 0116), until it sends `clone.release`. */
  | { type: "clone.slot"; slotId: string }
  /** To the worker: it waits for another download (`waiting`), then it has the slot. */
  | { type: "clone.slotted"; slotId: string; waiting?: boolean }
  | { type: "clone.release"; slotId: string }
  /** From the worker: fill root's shared cache with its agent's GitHub token (`systemGitCache`). */
  | { type: "cache.fill"; fillId: string; connection: string; repo: string; github: string }
  /** To the worker: the cached repository its agent may borrow from, when there is one. */
  | { type: "cache.filled"; fillId: string; dir?: string }
  | { type: "secret.install"; installId: string; agent: AgentScope; secret: ActivatedSecret }
  | {
      type: "secret.installed";
      installId: string;
      size?: number;
      superseded?: boolean;
      error?: { code: MachineErrorCode; message: string };
    };

/** A started worker (a process; tests: in-memory pipes). */
export interface WorkerProcess {
  /** Root-owned launch wrapper identity; real Linux processes only. */
  pid?: number;
  stdin: Writable;
  stdout: Readable;
  stderr?: Readable;
  /** Settles once it has exited, or failed to start. */
  exited: Promise<unknown>;
  kill(): void;
}

export type StartWorker = (user: AgentUser) => WorkerProcess;

export interface SupervisorOptions {
  /** The supervisor's own home (`agents.json`, `worker-tasks.json`). */
  home: string;
  /** Real system installation: refuse to start the broker without root. Tests use in-memory workers. */
  requireRootBroker?: boolean;
  /** Root runtime configuration also applies to workers restored from the persisted user list. */
  network?: Pick<AgentUser, "networkLauncher" | "networkMark" | "networkRevision">;
  /** Root scopes can pin this UID to its old network until the desktop and terminals close. */
  resolveNetwork?: (user: AgentUser) => NetworkConfig;
  networkBusy?: (agentId: string) => boolean;
  /** The agent's OS user, made on its first request (`AgentUsers.ensure`). */
  user: (agent: AgentScope) => AgentUser;
  /** Starts an agent's worker (`launchWorker`). */
  start: StartWorker;
  /** The machine token, for uploads. */
  token: string;
  /** The server this computer is paired with: the only place uploads go (`uploadUrl`). */
  server: string;
  /** A frame for the server; false while it is offline. */
  send: (frame: RunnerFrame) => boolean;
  /** Protocol 49: the agents' browsers' live views, where a viewed agent's frames go instead (ADR 0040 §7.1). */
  views?: Pick<BrowserViews, "push" | "end" | "room" | "has">;
  state: () => WorkerState;
  log: (line: string) => void;
  fetch?: FetchLike;
  /** System mode: the loopback firewall (root), started with the supervisor. Absent in single-user and in tests. */
  guard?: { start(): void; stop(): void };
  /**
   * System mode: apply socket bind policy to every persisted UID before restoring or serving workers
   * (`prepareAgents`: an agent whose check fails is left out, never the whole boot). One that answers each agent's
   * wait (`prepareAgentsInBackground`) leaves the boot at once: only that agent's work waits for its own.
   */
  prepareExisting?: (
    users: AgentUser[],
    signal: AbortSignal,
    onFailed: (agentId: string, err: unknown) => void,
  ) => ((agentId: string) => Promise<void>) | undefined;
  /**
   * System mode: one agent's check again, without holding root's event loop, before its worker is tried again
   * (`recheck`). Absent: the start checks it.
   */
  prepareAgain?: (user: AgentUser, signal: AbortSignal) => Promise<void>;
  /** Tests: how long until the agents whose worker can't start are first checked again. */
  recheckMs?: number;
  /** Tests: `WORKER_START_TIMEOUT_MS`. */
  startMs?: number;
  /** A brain turn's account folder becomes its agent's user's before the turn reaches the worker (`AccountManager.lendTo`). */
  lend?: (kind: AccountKind, accountId: string, uid: number) => Promise<unknown>;
  /**
   * Protocol 29: what a brain turn or route on an account root keeps gets with it (`AccountManager.grant`); null for
   * one whose folder is lent instead.
   */
  grant?: (kind: AccountKind, accountId: string) => Promise<AccountGrant | null>;
  /** What root launched for this agent on a sign-in with its own user: no stop by uid reaches it. */
  stopAccountScopes?: (uid: number) => void;
  /** Its containers service (ADR 0169), which outlives its worker but not a network it is leaving. */
  stopContainers?: (uid: number) => void;
  /** A turn's plan usage, for its account (`AccountManager.noteRateLimit`, `noteCodexRateLimits`). */
  usage?: (kind: AccountKind, accountId: string, info: unknown) => void;
  /** A refreshed ChatGPT sign-in root keeps for all agents (`AccountManager.keepCodexAuth`). */
  codexAuth?: (accountId: string, auth: unknown) => void;
  /** A refreshed Grok Build sign-in root keeps for all agents (`AccountManager.keepGrokAuth`). */
  grokAuth?: (accountId: string, auth: unknown) => void;
  /** A background shell of a session root hosts (`AccountBrains.toolNotice`). */
  toolNotice?: (agentId: string, notice: ToolNotice) => void;
  /** The worker asked to stop the CLI of its task root hosts (`AccountBrains.stopTask`). */
  taskStop?: (agentId: string, taskId: string) => void;
  /** The agent's desktop for its worker (`DesktopSessions`), behind the switches `use` needs; without it a worker gets none. */
  desktop?: (agent: AgentScope, use: WorkerDesktopUse) => Promise<WorkerDesktop>;
  /** How many people watch or control the agent's desktop (`DesktopSessions.status`). */
  desktopViewers?: (agentId: string) => number;
  /** A live call shows the agent's desktop (`DesktopSessions.inCall`). */
  desktopInCall?: (agentId: string) => boolean;
  /** The agent holds its browser (`keep_running`, ADR 0176): its worker keeps it open meanwhile. */
  browserKept?: (agentId: string) => boolean;
  /** The account an agent thinks with now, still on this computer (the agents frame); null: none. */
  account?: (agentId: string) => string | null;
  /** The other accounts it thinks with now (`MachineAgent.accounts`). */
  accounts?: (agentId: string) => string[];
  /** The language of the agent's person (`MachineAgent.locale`). */
  locale?: (agentId: string) => string | undefined;
  /** Is the agent on this computer now? `agents.json` keeps the users of the deleted, archived and moved ones. */
  here?: (agentId: string) => boolean;
  /** Root's shared git cache (`systemGitCache`); without it a worker's clones get none. */
  gitCache?: (input: { connection: string; repo: string; github: string; uid: number }) => Promise<string | null>;
  /** Tests: the memory available now (`freeMemoryNow`). */
  memAvailable?: () => number | null;
  /** Tests: `RECENT_AGENT_QUIET_MS`. */
  quietMs?: number;
  /** Tests: the clock of the browser's lease. */
  now?: () => number;
  /** Tests: how long a click on Browser waits for its worker (`SHOW_MS`). */
  showMs?: number;
  /** Tests: `RECLAIM_REPLY_MS`. */
  reclaimMs?: number;
  /** What root relayed, `relayed.json` (the live view of the agents' browsers is counted here). */
  relayed?: RelayCount;
  /** System mode under systemd: `parked-clis.json`. */
  parked?: Pick<ParkedClis, "set">;
  /** Tests: where processes are read (`/proc`), and how systemd is asked to move one. */
  proc?: string;
  busctl?: (args: string[]) => Promise<{ code: number; output: string }>;
  /** Tests: whether systemd takes `OOMPolicy=` on scopes (`scopeOomPolicy`). */
  scopeOomPolicy?: () => boolean;
}

type Outcome = { ok: true; data: unknown } | { ok: false; error: RunnerError };
type Push = Extract<MachineRequest, { op: "push" }>;
type Pull = Extract<MachineRequest, { op: "pull" }>;
type ByCall = Extract<ServerFrame, { type: "mcp.result" | "mcp.tools" }>;
type Handoff = Extract<ServerFrame, { type: "browser.handoff" }>;

interface Inflight {
  req: MachineRequest;
  scope: RequestScope;
  settle(outcome: Outcome): void;
  /** `push`: the bytes the worker sent for it; uploaded once. */
  upload?: { parts: Buffer[]; size: number; sent: boolean };
  /** `pull`: the file was asked for; fetched once. */
  pulling?: boolean;
  /**
   * A brain turn or a command whose worker session ended under it: the worker holds it, so it waits for that worker's
   * next welcomed session (`waiting`), which is asked to take it back (`asked`).
   */
  held?: "waiting" | "asked";
}

interface Worker {
  user: AgentUser;
  proc: WorkerProcess | null;
  /** Its current session said hello: frames and requests can go to it. */
  ready: boolean;
  networkRetiring: boolean;
  browserStreaming: boolean;
  /** This session was told its agent's frames wait for `browser.room` (its live view is open). */
  browserPaced: boolean;
  networkStopTimer: ReturnType<typeof setTimeout> | null;
  /** The `worker.state` line this session last got. */
  state: string;
  startedAt: number;
  /** When its process started, until its first hello (what the log says it took). */
  spawnedAt: number | null;
  /** Stops in a row soon after starting (the backoff). */
  attempt: number;
  notBefore: number;
  timer: ReturnType<typeof setTimeout> | null;
  waiters: Set<{ resolve(): void; reject(err: RunnerError): void }>;
  /** Requests sent to it, by the id this side gave them. */
  inflight: Map<string, Inflight>;
  installs: Map<string, { settle(value: MachineReplies["secret"] | RunnerError): void }>;
  /** Clicks on Browser on its agent's desktop it is answering, by the id this side gave them. */
  shows: Map<string, Show>;
  /** When it last said its agent's Chrome is in use on the agent's desktop. */
  browserLeaseAt: number;
  /** The ChatGPT sign-ins root handed it (`codex_auth` grants): only theirs may come back refreshed. */
  codexAuths: Set<string>;
  /** The Grok Build sign-ins root handed it (`grok_auth` grants): only theirs may come back refreshed. */
  grokAuths: Set<string>;
  /** When it asked for its processes to be moved, in the last minute (`scope.enter`). */
  enters: number[];
  /** What it last said of its parked CLIs (`brain.parked`). */
  parked: ParkedCli[];
  /** Its clone slots, by its id (`release` once it has one): a worker that stops gives them back. */
  slots: Map<string, { release?: () => void }>;
  /** `brain.reclaim`s it hasn't answered, by this side's id. */
  reclaims: Map<string, (reply: BrainReclaimed) => void>;
  /**
   * Turns root hosts for its agent: its network waits for them. Only the worker's own end fails them: the server's link
   * may drop under one, which its connection holds for the next (`HELD_TURN_PROTOCOL`).
   */
  hosted: Set<(err: RunnerError) => void>;
  /** Tasks root hosts for it: only the worker's own end fails them, as its session's end leaves any other task running. */
  hostedTasks: Set<(err: RunnerError) => void>;
  /** What root asked it for such a turn, in order, by what the answer names. */
  asks: Map<string, Ask[]>;
  /** Its process said its disk is full (`saysDiskFull`): its stop says so, so the run ends on that cause. */
  diskFull: boolean;
  /** This process said hello, whatever its sessions did since. */
  greeted: boolean;
  /** Processes in a row that ended without a hello, and the last one's last words. */
  silent: number;
  /** Started only to see whether it can (`tryAgain`): it ends after its hello. */
  trying: boolean;
  lastWords: string;
}

interface Ask {
  answer(frame: Record<string, unknown>): void;
  fail(err: RunnerError): void;
}

interface Show {
  agent: AgentScope;
  installing(): void;
  settle(error?: RunnerError): void;
}

export class Supervisor {
  private readonly workers = new Map<string, Worker>();
  private network: NetworkConfig;
  private readonly owners = new Map<string, { agentId: string; startedAt: string }>();
  /** `RECENT_AGENTS_FILE`. */
  private readonly recent = new Map<string, number>();
  /** When something was last asked for an agent; this runner's start, before that. */
  private askedAt = Date.now();
  /** `mcp.call` / `mcp.list` in flight → the worker that asked. */
  private readonly calls = new Map<string, Worker>();
  /** Open `browser.handoff`s, for a worker that says hello later. */
  private readonly handoffs = new Map<string, Handoff>();
  private online = false;
  /** The server runs each `mcp.call` once per `callId` (its `welcome`): the workers' welcome says so too. */
  private mcpOnce = false;
  private closed = false;
  private seq = 0;
  private readonly secretRoot: string;
  private pinger: ReturnType<typeof setInterval> | null = null;
  /** Each listed agent's wait for its check at the runner's start (`prepareExisting`), when it runs in the background. */
  private prepared: ((agentId: string) => Promise<void>) | undefined;
  /** Ends the checks still running in the background when the session ends, so the next session's don't add up. */
  private readonly preparing = new AbortController();
  /** What the workers said their agents' Chromes sent and received, not taken yet (protocol 23). */
  private traffic = { up: 0, down: 0 };
  /** The agents whose worker can't start here, until it does: the computer's page says so (ADR 0096). */
  private readonly failing = new Map<string, WorkerFailure>();
  /** The next look at them (`recheck`), and how many looks in a row left one failing (the backoff). */
  private recheckTimer: ReturnType<typeof setTimeout> | null = null;
  private rechecks = 0;
  private rechecking = false;

  /** The connection's MCP side: answers go back to the worker that asked. */
  readonly mcp = {
    attach: (_send: unknown, server: { mcpOnce?: boolean } = {}) => {
      this.mcpOnce = server.mcpOnce === true;
    },
    detach: () => {},
    result: (frame: Extract<ServerFrame, { type: "mcp.result" }>) => this.toCaller(frame),
    tools: (frame: Extract<ServerFrame, { type: "mcp.tools" }>) => this.toCaller(frame),
  };

  constructor(private readonly opts: SupervisorOptions) {
    this.network = networkConfig(opts.network ?? {});
    this.secretRoot = secureSecretRoot(opts.home, opts.requireRootBroker);
    const saved = readJson<Record<string, { agentId?: unknown; startedAt?: unknown } | null>>(this.ownersFile);
    const cutoff = Date.now() - TASK_OWNER_KEEP_MS;
    for (const [taskId, o] of Object.entries(saved ?? {})) {
      if (typeof o?.agentId !== "string" || typeof o.startedAt !== "string") continue;
      if (Date.parse(o.startedAt) > cutoff) this.owners.set(taskId, { agentId: o.agentId, startedAt: o.startedAt });
    }
    for (const [agentId, at] of Object.entries(readJson<Record<string, unknown>>(this.recentFile) ?? {}))
      if (typeof at === "number") this.recent.set(agentId, at);
  }

  private get ownersFile() {
    return path.join(this.opts.home, WORKER_TASKS_FILE);
  }

  private get recentFile() {
    return path.join(this.opts.home, RECENT_AGENTS_FILE);
  }

  /** The agent has a turn now: the next runner starts its worker ahead (`startRecent`). */
  private noteRecent(agentId: string) {
    this.recent.delete(agentId);
    this.recent.set(agentId, Date.now());
    for (const oldest of [...this.recent.keys()].slice(0, -RECENT_AGENTS_MAX)) this.recent.delete(oldest);
    try {
      writeJson(this.recentFile, Object.fromEntries(this.recent));
    } catch (err) {
      this.opts.log(`${RECENT_AGENTS_FILE}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /**
   * The workers of the agents that last had a turn, the latest first, one after another: their next turn finds its
   * worker up instead of waiting for its checks and its start. None while something is asked for an agent
   * (`RECENT_AGENT_QUIET_MS`), nor while the computer is short of memory.
   */
  private async startRecent(users: AgentUser[]) {
    const { signal } = this.preparing;
    const since = Date.now() - RECENT_AGENT_MS;
    const here = this.opts.here ?? (() => true);
    const quietIn = () => this.askedAt + (this.opts.quietMs ?? RECENT_AGENT_QUIET_MS) - Date.now();
    for (const [agentId, at] of [...this.recent].reverse()) {
      const user = users.find((u) => u.id === agentId);
      if (!user || at < since || !here(agentId)) continue;
      await this.prepared?.(agentId);
      do await new Promise((r) => setTimeout(r, Math.max(RECENT_AGENT_PAUSE_MS, quietIn())));
      while (!this.closed && quietIn() > 0);
      if (this.closed || ((this.opts.memAvailable ?? freeMemoryNow)() ?? 0) < MIN_FREE_BYTES) return;
      // The server's list of the agents here may have come meanwhile.
      if (!here(agentId)) continue;
      // One that can't start is in the log; its next request tries again.
      await this.ready(this.entry(user, false), signal).catch(() => {});
    }
  }

  /** Starts the workers whose tasks need watching, then the recent agents', and the pings. */
  boot() {
    // Browser ports are guarded for the entire UID range before any worker can bind.
    this.opts.guard?.start();
    const users = readAgentUsers(this.opts.home);
    this.prepared = this.opts.prepareExisting?.(users, this.preparing.signal, (agentId, err) =>
      this.cantStart(agentId, err instanceof Error ? err.message : String(err)),
    );
    for (const agentId of new Set([...this.owners.values()].map((o) => o.agentId))) {
      const user = users.find((u) => u.id === agentId);
      if (!user) continue;
      // A restored owner must not keep the machine offline while its old network drains. launch() owns
      // resolution failures and retry/backoff; normal new requests still resolve eagerly in entry().
      const restore = () => !this.closed && this.launch(this.entry(user, false));
      if (this.prepared) void this.prepared(agentId).then(restore);
      else restore();
    }
    void this.startRecent(users);
    this.pinger = setInterval(() => {
      for (const w of this.workers.values()) this.send(w, { type: "ping", at: Date.now() });
    }, WORKER_PING_MS);
    this.pinger.unref?.();
  }

  /**
   * An `agent` op (`OP_ROUTES`), run in the worker of the request's agent. A browser request that waited for that
   * worker to start (its user made first, for a new agent) says how long in its answer's `setup.worker`.
   */
  async run(sent: MachineRequest, scope: RequestScope): Promise<unknown> {
    // A grant is root's alone to give: never one the server put in the request.
    const { grant: _forged, ...clean } = sent as MachineRequest & { grant?: unknown };
    let req = clean as MachineRequest;
    if (!req.agent) throw new RunnerError("bad_request", "This request belongs to an agent");
    if (this.closed) throw new RunnerError("dropped", STOPPING);
    this.askedAt = Date.now();
    if (req.op === "brain.turn") this.noteRecent(String(req.agent.id));
    const now = this.opts.now ?? Date.now;
    const since = now();
    const cold = BROWSER_SETUP_OPS.has(req.op) && this.workers.get(String(req.agent.id))?.ready !== true;
    // Only with a wait: without one, the worker starts within this call.
    if (this.prepared) {
      await this.prepared(String(req.agent.id));
      if (this.closed) throw new RunnerError("dropped", STOPPING);
    }
    let w = this.entryNow(req.agent);
    if (!w) {
      const started = Date.now();
      w = await this.entryAfterNetworkSwitch(req.agent, "dropped", scope.signal);
      // The server's deadline for these is their own timeout plus a fixed slack, so the wait comes out of the
      // command's time rather than getting it cancelled partway through.
      if (req.op === "exec" || req.op === "git.sync") {
        const left = Math.floor(Math.max(1, req.timeoutSeconds) - (Date.now() - started) / 1000);
        if (left < 1) throw new NetworkChangingError(0);
        req = { ...req, timeoutSeconds: left };
      }
    }
    let grant: AccountGrant | null = null;
    // Its turn, route or Claude Code/Codex task gets the account root keeps with it, or reads the account's folder
    // as the agent's user; a folder it can't have is `account_missing` there.
    const signIn = accountOf(req);
    if (signIn) {
      const { kind, account } = signIn;
      const failed = (err: unknown) =>
        this.opts.log(
          `[${w.user.user}] couldn't hand it its account: ${err instanceof Error ? err.message : String(err)}`,
        );
      grant = (await this.opts.grant?.(kind, account).catch(failed)) ?? null;
      if (grant?.kind === "codex_auth") w.codexAuths.add(account);
      if (grant?.kind === "grok_auth") w.grokAuths.add(account);
      if (!grant) await this.opts.lend?.(kind, account, w.user.uid).catch(failed);
    }
    await this.ready(w, scope.signal);
    if (!w.ready) throw new RunnerError("internal", "The agent's worker isn't connected right now. Try again.");
    if (req.op === "task.start") this.own(req.taskId, w);
    const worker = cold ? Math.round(now() - since) : 0;
    const id = String(++this.seq);
    return new Promise((resolve, reject) => {
      const onAbort = () => this.send(w, { type: "cancel", id });
      const entry: Inflight = {
        req,
        scope,
        settle: (outcome) => {
          if (w.inflight.get(id) !== entry) return;
          w.inflight.delete(id);
          if (req.op === "brain.turn") this.noteParked(w);
          scope.signal.removeEventListener("abort", onAbort);
          if (!outcome.ok) reject(outcome.error);
          else if (worker < 10 || !isObject(outcome.data)) resolve(outcome.data);
          else {
            const setup = isObject(outcome.data.setup) ? outcome.data.setup : {};
            resolve({ ...outcome.data, setup: { ...setup, worker } });
          }
        },
      };
      w.inflight.set(id, entry);
      if (req.op === "brain.turn") this.noteParked(w);
      scope.signal.addEventListener("abort", onAbort, { once: true });
      this.send(w, { ...req, type: "request", id, ...(grant ? { grant } : {}) } as ServerFrame);
    });
  }

  /** Its OS user with the network it has now, its worker up (`AgentWorkers`). */
  async agentReady(agent: AgentScope, signal: AbortSignal): Promise<AgentUser> {
    if (this.closed) throw new RunnerError("dropped", STOPPING);
    this.askedAt = Date.now();
    this.noteRecent(agent.id);
    const w = await this.workerFor(agent, "dropped", signal);
    await this.ready(w, signal);
    if (!w.ready) throw new RunnerError("internal", "The agent's worker isn't connected right now. Try again.");
    return w.user;
  }

  /** Where a turn root hosts runs, read by the agent's worker as the agent. */
  async turnContext(agent: AgentScope, ask: { cwd?: string; text?: boolean }, signal: AbortSignal) {
    const prepareId = String(++this.seq);
    const f = await this.ask(agent.id, prepareId, { type: "turn.prepare", prepareId, agent, ...ask }, signal);
    const error = f.error as { code?: unknown; message?: unknown } | undefined;
    if (error) {
      const code = typeof error.code === "string" ? (error.code as MachineErrorCode) : "internal";
      throw new RunnerError(code, typeof error.message === "string" ? error.message.slice(0, 500) : "Refused");
    }
    const context = parseTurnContext(f);
    if (!context) throw new RunnerError("internal", "The agent's worker said nothing usable about this turn");
    return context;
  }

  /** Opens or updates a delegated CLI's bridge; resolves once the worker has it. A null `token` closes it. */
  async bridge(bridge: DelegatedBridge) {
    const frame = { type: "bridge.token" as const, ...bridge };
    if (bridge.token === null) return this.tell(bridge.agent.id, frame);
    const f = await this.ask(bridge.agent.id, `bridge:${bridge.process}`, frame);
    if (typeof f.error === "string") throw new RunnerError("internal", f.error.slice(0, 500));
  }

  /** Between two of its sessions too: what a hosted task prints and how it ends can't wait for the server. */
  tell(agentId: string, frame: WorkerLinkFrame) {
    const w = this.workers.get(agentId);
    if (w) this.write(w, frame);
  }

  /** While the returned call isn't made, a turn root hosts for this agent runs (`Worker.hosted`, `task`: `hostedTasks`). */
  hold(agentId: string, dropped: (err: RunnerError) => void, task = false): () => void {
    const w = this.workers.get(agentId);
    const held = task ? w?.hostedTasks : w?.hosted;
    held?.add(dropped);
    return () => held?.delete(dropped);
  }

  private ask(
    agentId: string,
    key: string,
    frame: WorkerLinkFrame,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    const w = this.workers.get(agentId);
    if (!w?.ready) return Promise.reject(new RunnerError("dropped", "The agent's worker isn't connected right now."));
    return new Promise((resolve, reject) => {
      const done = () => {
        clearTimeout(late);
        signal?.removeEventListener("abort", abort);
        const left = w.asks.get(key)?.filter((a) => a !== ask) ?? [];
        if (left.length) w.asks.set(key, left);
        else w.asks.delete(key);
      };
      const ask: Ask = {
        answer: (f) => {
          done();
          resolve(f);
        },
        fail: (err) => {
          done();
          reject(err);
        },
      };
      const abort = () => ask.fail(new RunnerError("internal", "Canceled"));
      const late = setTimeout(
        () => ask.fail(new RunnerError("internal", "The agent's worker didn't answer in time")),
        WORKER_ASK_MS,
      );
      signal?.addEventListener("abort", abort, { once: true });
      w.asks.set(key, [...(w.asks.get(key) ?? []), ask]);
      this.send(w, frame);
    });
  }

  /** The root-owned pre-commit store; the worker receives a value only after activation. */
  async secret(req: Extract<MachineRequest, { op: "secret" }>, scope: RequestScope): Promise<MachineReplies["secret"]> {
    if (!req.agent) throw new RunnerError("bad_request", "Secrets belong to an agent");
    if (this.closed) throw new RunnerError("internal", STOPPING);
    const w = await this.workerFor(req.agent, "internal", scope.signal);
    if (req.action === "discard" || req.action === "keypair")
      return handleSecret(this.secretRoot, req.agent, this.opts.home, req, { storageOnly: true });
    if (req.action === "remove") {
      if (!req.throughOrder && !req.requestIds?.length)
        throw new RunnerError("bad_request", "Secret removal needs a delivery generation cutoff");
      await this.ready(w, scope.signal);
      // The server does not mark a removal committed unless the live worker cleared it.
      await this.run(req, scope);
      return handleSecret(this.secretRoot, req.agent, this.opts.home, req, { storageOnly: true });
    }
    const result = await handleSecret(this.secretRoot, req.agent, this.opts.home, req, { storageOnly: true });
    if (req.action !== "activate" || result.superseded) return result;
    await this.ready(w, scope.signal);
    const secret = await activatedSecret(this.secretRoot, req.agent, req.requestId);
    if (!secret) {
      // A site's password root already handed to the worker (ADR 0144): only the worker's memory keeps it.
      if (handedSiteSecret(this.secretRoot, req.agent, req.requestId)) return result;
      throw new RunnerError("not_found", "This request has no activated secret");
    }
    // The file read can overlap an idle network transition: acquire the current worker again.
    await this.ready(w, scope.signal);
    const installed = await this.install(w, req.agent, secret, scope.signal);
    // Root keeps a site's password only until the worker has it (ADR 0144).
    if (secret.target.kind === "site") handOffSiteSecret(this.secretRoot, req.agent, req.requestId);
    return installed;
  }

  private install(
    w: Worker,
    agent: AgentScope,
    secret: ActivatedSecret,
    signal: AbortSignal,
  ): Promise<MachineReplies["secret"]> {
    const installId = String(++this.seq);
    return new Promise((resolve, reject) => {
      let done = false;
      const finish = (value: MachineReplies["secret"] | RunnerError) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        signal.removeEventListener("abort", abort);
        w.installs.delete(installId);
        if (value instanceof RunnerError) reject(value);
        else resolve(value);
      };
      const abort = () => finish(new RunnerError("internal", "Canceled"));
      const timer = setTimeout(
        () => finish(new RunnerError("internal", "The agent's worker did not install the secret in time")),
        SECRET_INSTALL_MS,
      );
      w.installs.set(installId, { settle: finish });
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) return abort();
      this.write(w, { type: "secret.install", installId, agent, secret });
    });
  }

  /**
   * `hello.tasks`: every task a worker started that the server hasn't seen
   * end, whether its worker runs or not. All as `running`: the server keeps
   * them, and learns how each ended from its `task.done`, which its worker
   * sends again until acknowledged.
   */
  list(): RunnerTask[] {
    return [...this.owners].map(([taskId, o]) => ({
      taskId,
      agentId: o.agentId,
      status: "running" as const,
      startedAt: o.startedAt,
    }));
  }

  /** The server welcomed this computer: so are the workers' sessions. */
  attach() {
    this.online = true;
    for (const w of this.workers.values()) if (w.ready) this.welcome(w);
  }

  /** The server's socket is gone: the workers' sessions end too. */
  detach() {
    this.online = false;
    this.handoffs.clear();
    for (const w of this.workers.values()) {
      if (!w.ready) continue;
      this.send(w, { type: "worker.close" });
      w.ready = false;
      this.endSession(w, "The computer lost its connection to agentes.chat");
    }
  }

  /** `task.ack`: to the task's worker, or kept until it can be told (its worker sends `task.done` again). */
  ack(taskId: string) {
    const owner = this.owners.get(taskId);
    const w = owner ? this.workers.get(owner.agentId) : undefined;
    if (!w?.ready) return;
    this.send(w, { type: "task.ack", taskId });
    this.disown(taskId);
  }

  /** `browser.handoff`: to the agent's worker, and kept for a session that says hello later. */
  handoff(frame: Handoff) {
    if (frame.handoff) this.handoffs.set(frame.agentId, frame);
    else this.handoffs.delete(frame.agentId);
    const w = this.workers.get(frame.agentId);
    if (w && this.online) this.send(w, frame);
  }

  /**
   * Its agent's live view has room for the next frame, or it has no view (`BrowserViews.onRoom`): the worker's stream
   * sends it (`browser.room`). Said for each frame while the view is open; once when it is gone, and the worker sends
   * its frames without waiting until a view takes one again.
   */
  browserRoom(agentId: string) {
    const w = this.workers.get(agentId);
    if (!w?.ready) return;
    const view = this.opts.views?.has(agentId) === true;
    if (!view && !w.browserPaced) return;
    w.browserPaced = view;
    this.send(w, { type: "browser.room", agentId, view });
  }

  /** A person takes control of the agent's desktop: its worker stops what the agent's pointer and keys are doing. */
  desktopTaken(agentId: string) {
    const w = this.workers.get(agentId);
    if (w) this.send(w, { type: "desktop.taken" });
  }

  /**
   * A brain turn found no room on the computer: idle CLIs close, `count` at once at most and one of each worker's (true
   * once those did, if any), the least recently used across the workers
   * (never one mid-turn or holding its agent's work; Claude Code's before Codex app-servers, `spare`, the waiting
   * turn's own session, last: `reclaimRank`). Every worker
   * says which it would close, then they are asked in that order until one did. A worker that doesn't answer in
   * time (`peekWorkers`) counts as none.
   */
  async reclaimBrains(spare?: string, count = 1): Promise<boolean> {
    const order = (await this.peekWorkers({ spare, peek: true }, (r) => r.idle)).sort(
      (a, b) => reclaimRank(a.idle) - reclaimRank(b.idle) || a.idle.since - b.idle.since,
    );
    const closeNext = async () => {
      for (let next = order.shift(); next; next = order.shift())
        if ((await this.askBrains(next.w, { spare }))?.closed) return true;
      return false;
    };
    // Beside another that closes, the waiting turn's own session stays open: it may be enough without it.
    const others = order.filter((o) => !o.idle.spare).length;
    const closed = await Promise.all(Array.from({ length: Math.max(1, Math.min(count, others)) }, closeNext));
    return closed.includes(true);
  }

  /** No idle CLI was left to close: the least recently used idle agent's browser across the workers closes instead. */
  async reclaimBrowsers(): Promise<boolean> {
    const order = await this.peekWorkers({ peek: true, browser: true }, (r) => r.browserIdle);
    order.sort((a, b) => a.idle - b.idle);
    for (const { w } of order) if ((await this.askBrains(w, { browser: true }))?.closed) return true;
    return false;
  }

  /** The workers with something idle to close: all that answer in time, or by `RECLAIM_PEEK_GRACE_MS` after the first. */
  private async peekWorkers<T>(
    ask: { spare?: string; peek: true; browser?: boolean },
    idleOf: (reply: BrainReclaimed) => T | undefined,
  ): Promise<{ w: Worker; idle: T }[]> {
    const found: { w: Worker; idle: T }[] = [];
    let grace: ReturnType<typeof setTimeout> | undefined;
    await new Promise<void>((resolve) => {
      const workers = [...this.workers.values()].filter((w) => w.ready);
      const asks = workers.map(async (w) => {
        const reply = await this.askBrains(w, ask);
        const idle = reply ? idleOf(reply) : undefined;
        if (idle === undefined) return;
        found.push({ w, idle });
        grace ??= setTimeout(resolve, RECLAIM_PEEK_GRACE_MS);
      });
      void Promise.all(asks).then(() => resolve());
    });
    clearTimeout(grace);
    return [...found];
  }

  /** Whether the session `key` (`brainKey`) has an open CLI in its agent's worker. */
  async warmBrain(key: string): Promise<boolean> {
    const w = this.workers.get(key.split(":")[0] ?? "");
    if (!w?.ready) return false;
    return (await this.askBrains(w, { spare: key, peek: true }))?.warm === true;
  }

  private askBrains(
    w: Worker,
    ask: { spare?: string; peek?: boolean; browser?: boolean },
  ): Promise<BrainReclaimed | null> {
    const reclaimId = String(++this.seq);
    return new Promise((resolve) => {
      const late = setTimeout(() => {
        w.reclaims.delete(reclaimId);
        resolve(null);
      }, this.opts.reclaimMs ?? RECLAIM_REPLY_MS);
      w.reclaims.set(reclaimId, (reply) => {
        clearTimeout(late);
        w.reclaims.delete(reclaimId);
        resolve(reply);
      });
      this.send(w, {
        type: "brain.reclaim",
        reclaimId,
        ...(ask.spare ? { spare: ask.spare } : {}),
        ...(ask.peek ? { peek: true } : {}),
        ...(ask.browser ? { browser: true } : {}),
      });
    });
  }

  /** New launches take the new network; occupied workers finish their work before retiring. */
  setNetwork(value: NetworkConfig) {
    this.network = networkConfig(value);
    this.drainNetwork();
  }

  runningPid(agentId: string): number | undefined {
    return this.workers.get(agentId)?.proc?.pid;
  }

  runningNetwork(agentId: string): NetworkConfig | null {
    const w = this.workers.get(agentId);
    return w?.proc ? networkConfig(w.user) : null;
  }

  private withNetwork(user: AgentUser): AgentUser {
    const { networkLauncher: _launcher, networkMark: _mark, networkRevision: _revision, ...identity } = user;
    return { ...identity, ...(this.opts.resolveNetwork?.(user) ?? this.network) };
  }

  /** Safe to call on a short timer: no active requests, tasks, handoffs or desktop viewers are interrupted. */
  drainNetwork(): number[] {
    const pending: number[] = [];
    for (const w of this.workers.values()) {
      if (networkKey(w.user) === networkKey(this.network)) continue;
      if (!w.proc) {
        try {
          w.user = this.withNetwork(w.user);
        } catch {
          // No process of this worker holds the old network (a held uid is reported by its pins), and its next
          // start resolves the network again and fails that work with the reason. Waiting here would hold every
          // agent's new work behind a launch that can't succeed.
        }
        continue;
      }
      pending.push(w.user.uid);
      if (this.busy(w)) continue;
      this.retireIdle(w, w.proc, "applying network settings after its work finished");
    }
    return [...new Set(pending)].sort((a, b) => a - b);
  }

  /** Whether something runs in the worker, waits for it or needs it there. */
  private busy(w: Worker): boolean {
    return (
      w.networkRetiring ||
      w.inflight.size > 0 ||
      w.installs.size > 0 ||
      w.shows.size > 0 ||
      w.waiters.size > 0 ||
      w.hosted.size > 0 ||
      this.handoffs.has(w.user.id) ||
      this.opts.networkBusy?.(w.user.id) === true ||
      this.onDesktopInUse(w.user.id) ||
      w.browserStreaming ||
      (this.opts.desktopViewers?.(w.user.id) ?? 0) > 0 ||
      [...this.owners.values()].some((o) => o.agentId === w.user.id) ||
      [...this.calls.values()].includes(w)
    );
  }

  /** Ends a worker that isn't `busy`; work that comes meanwhile waits for its next start. */
  private retireIdle(w: Worker, proc: WorkerProcess, why: string) {
    w.networkRetiring = true;
    w.ready = false;
    this.opts.log(`[${w.user.user}] ${why}`);
    proc.stdin.end();
    w.networkStopTimer = setTimeout(() => {
      if (w.proc === proc && w.networkRetiring) proc.kill();
    }, 5000);
    w.networkStopTimer.unref?.();
  }

  /** A root-configured drain deadline elapsed: end only this runner-owned worker and tell its callers why. */
  retireNetworkAgent(agentId: string, why: string) {
    const w = this.workers.get(agentId);
    if (!w?.proc || w.networkRetiring) return;
    const proc = w.proc;
    w.networkRetiring = true;
    w.ready = false;
    this.opts.stopAccountScopes?.(w.user.uid);
    this.opts.stopContainers?.(w.user.uid);
    this.endSession(w, why, true);
    this.endShows(w, why);
    for (const waiter of [...w.waiters]) waiter.reject(new RunnerError("dropped", why));
    proc.stdin.end();
    w.networkStopTimer = setTimeout(() => {
      if (w.proc === proc) proc.kill();
    }, 5000);
    w.networkStopTimer.unref?.();
  }

  /** The computer's pause, access or limits, or who watches an agent's desktop, may have changed. */
  stateChanged() {
    for (const w of this.workers.values()) this.sendState(w);
  }

  /**
   * Whether the agent's Chrome is in use on its desktop, as its worker last said: the desktop doesn't stop as
   * idle under it. The agent's own code could say so too, which keeps only its own desktop, inside its slice.
   */
  onDesktopInUse(agentId: string): boolean {
    const w = this.workers.get(agentId);
    return !!w?.proc && (this.opts.now ?? Date.now)() - w.browserLeaseAt < BROWSER_LEASE_MS;
  }

  /**
   * Browser clicked on the agent's desktop (`desktop-browser.ts`): its worker, started when it isn't running,
   * brings the agent's Chrome there, and gets the desktop from root meanwhile (`desktop.ensure`).
   */
  async showBrowser(agent: AgentScope, installing: () => void): Promise<void> {
    if (this.closed) throw new RunnerError("internal", STOPPING);
    const w = await this.workerFor(agent, "internal");
    await this.ready(w, new AbortController().signal);
    if (!w.ready) throw new RunnerError("internal", "The agent's worker isn't connected right now. Try again.");
    const showId = String(++this.seq);
    await new Promise<void>((resolve, reject) => {
      // The agent's own code can stop its worker (same user): past the launcher's own wait the click is over, and
      // root lends it the desktop no longer.
      const late = setTimeout(
        () => w.shows.get(showId)?.settle(new RunnerError("internal", "The agent's worker didn't answer in time")),
        this.opts.showMs ?? SHOW_MS,
      );
      w.shows.set(showId, {
        agent,
        installing,
        settle: (error) => {
          if (!w.shows.delete(showId)) return;
          clearTimeout(late);
          if (error) reject(error);
          else resolve();
        },
      });
      this.send(w, { type: "browser.show", showId, agent });
    });
  }

  /** What the agents' Chromes sent and received since the last call, as their workers said (protocol 23). */
  takeTraffic(): { up: number; down: number } {
    const total = this.traffic;
    this.traffic = { up: 0, down: 0 };
    return total;
  }

  /** The session is over: workers' stdin closes (they finish and exit), and the ones still there after `graceMs` are killed. */
  async close(graceMs = 5000) {
    this.closed = true;
    this.preparing.abort();
    if (this.pinger) clearInterval(this.pinger);
    if (this.recheckTimer) clearTimeout(this.recheckTimer);
    this.recheckTimer = null;
    this.opts.guard?.stop();
    const exits: Promise<unknown>[] = [];
    for (const w of this.workers.values()) {
      if (w.timer) clearTimeout(w.timer);
      if (w.networkStopTimer) clearTimeout(w.networkStopTimer);
      w.networkStopTimer = null;
      w.timer = null;
      for (const waiter of [...w.waiters]) waiter.reject(new RunnerError("dropped", STOPPING));
      w.ready = false;
      this.endSession(w, STOPPING, true);
      this.endShows(w, STOPPING);
      if (!w.proc) continue;
      w.proc.stdin.end();
      exits.push(w.proc.exited);
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([Promise.all(exits), new Promise((r) => (timer = setTimeout(r, graceMs)))]);
    clearTimeout(timer);
    for (const w of this.workers.values()) w.proc?.kill();
  }

  // ── Workers ────────────────────────────────────────────────────────────────

  /** Resolves once the agent's check at the runner's start is done, for what root itself starts as the agent. */
  async agentPrepared(agentId: string): Promise<void> {
    await this.prepared?.(agentId);
  }

  /** The agent's worker once its check at the runner's start is done (`prepareExisting`) and its network settled. */
  private async workerFor(agent: AgentScope, closedCode: "dropped" | "internal", signal?: AbortSignal) {
    if (this.prepared) {
      await this.prepared(String(agent.id));
      if (this.closed) throw new RunnerError(closedCode, STOPPING);
    }
    return this.entryNow(agent) ?? (await this.entryAfterNetworkSwitch(agent, closedCode, signal));
  }

  /** The agent's worker, or null while its network is switching (`entryAfterNetworkSwitch`). */
  private entryNow(agent: AgentScope): Worker | null {
    try {
      return this.entry(this.opts.user(agent));
    } catch (error) {
      if (error instanceof NetworkChangingError) return null;
      throw error;
    }
  }

  /**
   * The switch completes once the agent's old sessions retire (idle, or forced at the drain deadline), so new work
   * waits for it instead of failing; past the deadline plus a margin it fails with the switch's own message.
   */
  private async entryAfterNetworkSwitch(
    agent: AgentScope,
    closedCode: "dropped" | "internal",
    signal?: AbortSignal,
  ): Promise<Worker> {
    let until: number | undefined;
    for (;;) {
      await new Promise((r) => setTimeout(r, NETWORK_SWITCH_POLL_MS));
      // A closing supervisor's workers no longer count as running, so the check alone would hand back a worker
      // that never starts again.
      if (this.closed) throw new RunnerError(closedCode, STOPPING);
      try {
        return this.entry(this.opts.user(agent));
      } catch (error) {
        if (!(error instanceof NetworkChangingError)) throw error;
        until ??= Date.now() + (error.drainSeconds + NETWORK_SWITCH_MARGIN_S) * 1000;
        if (signal?.aborted || Date.now() >= until) throw error;
      }
    }
  }

  private entry(user: AgentUser, resolveNetwork = true): Worker {
    let w = this.workers.get(user.id);
    if (!w) {
      w = {
        user: resolveNetwork ? this.withNetwork(user) : user,
        proc: null,
        ready: false,
        networkRetiring: false,
        browserStreaming: false,
        browserPaced: false,
        networkStopTimer: null,
        state: "",
        startedAt: 0,
        spawnedAt: null,
        attempt: 0,
        notBefore: 0,
        timer: null,
        waiters: new Set(),
        inflight: new Map(),
        installs: new Map(),
        shows: new Map(),
        browserLeaseAt: 0,
        codexAuths: new Set(),
        grokAuths: new Set(),
        enters: [],
        parked: [],
        slots: new Map(),
        reclaims: new Map(),
        hosted: new Set(),
        hostedTasks: new Set(),
        asks: new Map(),
        diskFull: false,
        greeted: false,
        silent: 0,
        trying: false,
        lastWords: "",
      };
      this.workers.set(user.id, w);
    }
    return w;
  }

  /** Waits for the worker's session, starting the worker when it isn't running. */
  private ready(w: Worker, signal: AbortSignal): Promise<void> {
    if (w.ready) return Promise.resolve();
    if (signal.aborted) return Promise.reject(new RunnerError("internal", "Canceled"));
    return new Promise((resolve, reject) => {
      const waiter = {
        resolve: () => {
          done();
          resolve();
        },
        reject: (err: RunnerError) => {
          done();
          reject(err);
        },
      };
      const late = () =>
        waiter.reject(new RunnerError("internal", "The agent's worker didn't start on this computer in time"));
      const timer = setTimeout(late, this.startMs);
      const abort = () => waiter.reject(new RunnerError("internal", "Canceled"));
      const done = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", abort);
        w.waiters.delete(waiter);
      };
      w.waiters.add(waiter);
      signal.addEventListener("abort", abort, { once: true });
      // After it waits: a start that fails at once tells it why.
      this.launch(w);
    });
  }

  private get startMs(): number {
    return this.opts.startMs ?? WORKER_START_TIMEOUT_MS;
  }

  /** Starts the worker now, or once its backoff ends; nothing when it runs or a start is set. */
  private launch(w: Worker) {
    if (this.closed || w.proc || w.timer) return;
    const wait = w.notBefore - Date.now();
    if (wait > 0) {
      w.timer = setTimeout(() => {
        w.timer = null;
        this.launch(w);
      }, wait);
      return;
    }
    w.startedAt = Date.now();
    let proc: WorkerProcess;
    try {
      w.user = this.withNetwork(w.user);
      proc = this.opts.start(w.user);
    } catch (err) {
      const why = err instanceof Error ? err.message : String(err);
      this.opts.log(`couldn't start the worker of ${w.user.user}: ${why}`);
      // What waits for it learns why now, not from the start's timeout.
      const failed = new RunnerError("internal", `The agent's worker couldn't start on this computer: ${why}`);
      for (const waiter of [...w.waiters]) waiter.reject(failed);
      // A network that is changing over is a wait, not a computer where nothing runs.
      if (!(err instanceof NetworkChangingError)) this.cantStart(w.user.id, why);
      this.stopped(w, null);
      return;
    }
    w.proc = proc;
    w.spawnedAt = Date.now();
    w.diskFull = false;
    w.greeted = false;
    w.lastWords = "";
    const tag = `[${w.user.user}]`;
    // A broken pipe ends in the worker's exit, handled below.
    proc.stdin.on("error", () => {});
    proc.stdout.on("error", () => {});
    proc.stderr?.on("error", () => {});
    readLines(
      proc.stdout,
      MAX_FRAME_BYTES + 1024,
      (line) => this.fromWorker(w, proc, line),
      () => {
        this.opts.log(`${tag} sent a line longer than a frame; stopping it`);
        proc.kill();
      },
    );
    if (proc.stderr) {
      readLines(
        proc.stderr,
        16 * 1024,
        (line) => {
          if (saysDiskFull(line)) w.diskFull = true;
          if (line.trim()) w.lastWords = line.trim();
          this.opts.log(`${tag} ${line}`);
        },
        () => this.opts.log(`${tag} (a log line too long was left out)`),
      );
    }
    const slow = setTimeout(() => {
      if (w.proc !== proc || w.ready) return;
      this.opts.log(`${tag} didn't say hello in time; stopping it`);
      proc.kill();
    }, this.startMs);
    slow.unref?.();
    void proc.exited.then(async (code) => {
      clearTimeout(slow);
      // A crash's last words (a full disk) may still be in the pipe after its exit: read before saying why it stopped.
      const stderr = proc.stderr;
      if (stderr && !stderr.readableEnded && typeof code === "number" && code !== 0) {
        await new Promise<void>((resolve) => {
          stderr.once("end", resolve);
          setTimeout(resolve, CRASH_WORDS_WAIT_MS).unref?.();
        });
      }
      this.stopped(w, proc, code);
    });
  }

  /** The worker exited: what it ran fails, and it starts again after a backoff when it has tasks or requests waiting. */
  private stopped(w: Worker, proc: WorkerProcess | null, code?: unknown) {
    if (proc && w.proc !== proc) return;
    const retired = w.networkRetiring;
    if (w.networkStopTimer) clearTimeout(w.networkStopTimer);
    w.networkStopTimer = null;
    w.networkRetiring = false;
    w.proc = null;
    w.ready = false;
    w.browserLeaseAt = 0;
    w.browserStreaming = false;
    this.opts.stopAccountScopes?.(w.user.uid);
    w.browserPaced = false;
    this.endSession(
      w,
      w.diskFull
        ? "The agent's worker on this computer stopped because the disk is full (no space left on device)."
        : "The agent's worker on this computer stopped while this ran: it may have stopped partway or finished. Check before running it again.",
      true,
    );
    this.endShows(w, "The agent's worker stopped on this computer. Try again.");
    w.parked = [];
    this.noteParked(w);
    for (const slot of w.slots.values()) slot.release?.();
    w.slots.clear();
    w.attempt = retired || Date.now() - w.startedAt >= WORKER_STABLE_MS ? 0 : w.attempt + 1;
    w.notBefore = w.attempt > 0 ? Date.now() + backoffDelay(w.attempt - 1) : 0;
    if (this.closed) return;
    this.opts.log(`[${w.user.user}] stopped${typeof code === "number" ? ` (exit ${code})` : ""}`);
    // One that ends before its hello may be a passing failure: the next start tells.
    if (proc && !w.greeted && !retired && ++w.silent >= SILENT_EXITS) {
      const exit = `It stopped before it was ready${typeof code === "number" ? ` (exit ${code})` : ""}`;
      this.cantStart(w.user.id, w.lastWords ? `${exit}: ${w.lastWords}` : exit);
    }
    // The live view of its agent's browser went with it: the server would otherwise keep a stream nothing sends.
    this.opts.views?.end(w.user.id);
    if (this.online) this.opts.send({ type: "browser.stream.ended", agentId: w.user.id, reason: "closed" });
    if (w.waiters.size > 0 || [...this.owners.values()].some((o) => o.agentId === w.user.id)) this.launch(w);
    else w.trying = false;
  }

  /** The agents whose worker can't start here now (`hello.workersFailed`). */
  workersFailed(): WorkerFailure[] {
    return [...this.failing.values()].slice(0, WORKER_FAILURES_MAX);
  }

  private cantStart(agentId: string, why: string) {
    if (this.closed) return;
    const error = redactCommon(why).slice(0, WORKER_ERROR_CHARS);
    const before = this.failing.get(agentId);
    this.recheckLater();
    if (before?.error === error) return;
    this.failing.set(agentId, { agentId, since: before?.since ?? new Date().toISOString(), error });
    this.sayFailing();
  }

  /** The agent's worker can start here again (or the agent is gone). */
  private canStart(agentId: string) {
    if (!this.failing.delete(agentId)) return;
    this.sayFailing();
    if (this.failing.size > 0) return;
    this.rechecks = 0;
    if (this.recheckTimer) clearTimeout(this.recheckTimer);
    this.recheckTimer = null;
  }

  private recheckLater() {
    if (this.closed || this.recheckTimer || this.rechecking) return;
    const wait = Math.min(RECHECK_CAP_MS, (this.opts.recheckMs ?? RECHECK_MS) * 2 ** Math.min(this.rechecks, 10));
    this.recheckTimer = setTimeout(() => {
      this.recheckTimer = null;
      void this.recheck();
    }, wait);
    this.recheckTimer.unref?.();
  }

  /**
   * Tries the agents in `failing` again, one after the other: what stopped them may be fixed on the computer (its
   * IPv6 loopback back on) while nobody asks anything of them, and their word would stay until someone did or the
   * runner restarted. A worker started only for this ends once it said hello.
   */
  private async recheck() {
    this.rechecking = true;
    try {
      const users = readAgentUsers(this.opts.home);
      // An empty list is one that couldn't be read: it says nothing about who is gone.
      for (const agentId of users.length > 0 ? [...this.failing.keys()] : []) {
        if (this.closed) return;
        const user = users.find((u) => u.id === agentId);
        if (user) await this.tryAgain(user);
        else this.canStart(agentId);
      }
    } catch (err) {
      this.opts.log(`couldn't check the agents that can't start again: ${err instanceof Error ? err.message : err}`);
    } finally {
      this.rechecking = false;
    }
    if (this.failing.size === 0) return;
    this.rechecks++;
    this.recheckLater();
  }

  private async tryAgain(user: AgentUser) {
    const signal = this.preparing.signal;
    await this.prepared?.(user.id);
    if (this.opts.prepareAgain) {
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(PREPARE_DEADLINE_MS)]);
      const gaveUp = new Promise<void>((r) => deadline.addEventListener("abort", () => r(), { once: true }));
      try {
        await Promise.race([this.opts.prepareAgain(user, deadline), gaveUp]);
      } catch (err) {
        // A check that didn't end in time, or a network changing over, said nothing about the agent.
        if (!deadline.aborted && !(err instanceof NetworkChangingError))
          this.cantStart(user.id, err instanceof Error ? err.message : String(err));
        return;
      }
      if (deadline.aborted) return;
    }
    // Work that came meanwhile may have started it already.
    if (this.closed || !this.failing.has(user.id)) return;
    const w = this.entry(user, false);
    if (!w.proc && !w.timer && w.waiters.size === 0) w.trying = true;
    // `launch` and `stopped` say why it can't. It may still say hello after this wait: `hello` ends it then too.
    await this.ready(w, signal).catch(() => undefined);
  }

  /** A worker started only to see whether it can (`tryAgain`) ends after its hello, when nothing wants it. */
  private endTried(w: Worker) {
    const proc = w.proc;
    w.trying = false;
    // What else waited for that hello goes to the worker first.
    setImmediate(() => {
      if (!this.closed && proc && w.proc === proc && w.ready && !this.busy(w))
        this.retireIdle(w, proc, "can start again");
    });
  }

  /** Offline, the next `hello` says it. */
  private sayFailing() {
    if (this.online) this.opts.send({ type: "workers.changed", failed: this.workersFailed() });
  }

  /**
   * Whatever the worker's last session ran is gone: its requests fail, its calls go nowhere. `dropped`: the
   * server waits for the computer and resumes an agent's turn instead of failing it. A brain turn, and a command sent
   * with `hold`, waits instead, held by the worker for its next session (`welcome`), but for an answer in a call, over
   * with its link. `workerGone`: the worker itself goes, with what its hosted tasks and turns stand on.
   */
  private endSession(w: Worker, message: string, workerGone = false) {
    for (const e of [...w.inflight.values()]) {
      const holds = e.req.op === "brain.turn" ? !e.req.voice : e.req.op === "exec" && e.req.hold !== undefined;
      if (!workerGone && holds) e.held = "waiting";
      else e.settle({ ok: false, error: new RunnerError("dropped", message) });
    }
    for (const install of [...w.installs.values()]) install.settle(new RunnerError("internal", message));
    for (const [callId, caller] of this.calls) if (caller === w) this.calls.delete(callId);
    const gone = new RunnerError("dropped", message);
    for (const ask of [...w.asks.values()].flat()) ask.fail(gone);
    for (const dropped of workerGone ? [...w.hosted, ...w.hostedTasks] : []) dropped(gone);
  }

  /** The worker is gone: the clicks it was answering fail. Not with its session, which follows the server's. */
  private endShows(w: Worker, message: string) {
    for (const s of [...w.shows.values()]) s.settle(new RunnerError("internal", message));
  }

  private send(w: Worker, frame: ServerFrame | WorkerLinkFrame, flushed?: () => void) {
    if (w.ready) this.write(w, frame, flushed);
  }

  /** To the worker's process, also between two of its sessions. */
  private write(w: Worker, frame: ServerFrame | WorkerLinkFrame, flushed?: () => void) {
    if (!w.proc) return;
    if (w.proc.stdin.writableLength > WORKER_BACKLOG_MAX) {
      this.opts.log(`[${w.user.user}] isn't reading what it is sent; stopping it`);
      w.proc.kill();
      return;
    }
    const line = `${JSON.stringify(frame)}\n`;
    if (frame.type === "request" && frame.op === "browser.input" && this.opts.relayed) {
      this.opts.relayed.browserView.down += Buffer.byteLength(line);
    }
    w.proc.stdin.write(line, flushed);
  }

  private welcome(w: Worker) {
    this.send(w, {
      type: "welcome",
      machineId: w.user.id,
      name: w.user.user,
      heartbeatMs: HEARTBEAT_MS,
      ...(this.mcpOnce ? { mcpOnce: true } : {}),
    });
    const handoff = this.handoffs.get(w.user.id);
    if (handoff) this.send(w, handoff);
    for (const [id, e] of w.inflight) {
      if (e.held !== "waiting") continue;
      e.held = "asked";
      // Its run was canceled meanwhile: taken back only to stop it.
      const reattach = e.scope.signal.aborted ? "stop" : true;
      this.send(w, { ...e.req, type: "request", id, reattach } as ServerFrame);
    }
  }

  /** The worker sees only its own agent's folders, who watches its own agent's desktop and its account. */
  private sendState(w: Worker) {
    if (!w.ready) return;
    const s = this.opts.state();
    const folders = s.access.folders.filter((f) => grantedTo(f, w.user.id));
    const viewers = this.opts.desktopViewers?.(w.user.id) ?? 0;
    const frame: WorkerLinkFrame = {
      type: "worker.state",
      ...s,
      privateNetwork:
        w.user.networkLauncher || w.user.networkMark ? true : s.privateNetwork === undefined ? undefined : false,
      access: { ...s.access, folders },
      ...(viewers > 0 ? { desktopViewers: viewers } : {}),
      ...(this.opts.desktopInCall?.(w.user.id) ? { desktopInCall: true } : {}),
      ...(this.opts.browserKept?.(w.user.id) ? { browserKept: true } : {}),
      ...(this.opts.account ? { account: this.opts.account(w.user.id) } : {}),
      ...(this.opts.accounts?.(w.user.id).length ? { accounts: this.opts.accounts(w.user.id) } : {}),
      ...(this.opts.locale?.(w.user.id) ? { locale: this.opts.locale(w.user.id) } : {}),
    };
    const line = JSON.stringify(frame);
    if (line === w.state) return;
    w.state = line;
    this.send(w, frame);
  }

  // ── Frames from workers ────────────────────────────────────────────────────

  private fromWorker(w: Worker, proc: WorkerProcess, line: string) {
    if (w.proc !== proc) return;
    try {
      const frame = parseRunnerFrame(line);
      if (frame) this.frame(w, frame, line);
      else this.linkFrame(w, line);
    } catch (err) {
      this.opts.log(`[${w.user.user}] a frame failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private frame(w: Worker, f: RunnerFrame, line: string) {
    if (w.networkRetiring) return;
    if (f.type === "hello") return this.hello(w);
    if (!w.ready) return;
    switch (f.type) {
      case "result": {
        const e = w.inflight.get(f.id);
        if (!e) return;
        // The worker no longer holds that turn or command (its hold ran out, or it restarted): cut, for the server to
        // resume (a turn) or say (a command).
        if (!f.ok && e.held === "asked" && f.error.code === "not_found")
          return e.settle({ ok: false, error: new RunnerError("dropped", f.error.message) });
        // Refused by the worker: that task never started.
        if (!f.ok && e.req.op === "task.start") this.disown(e.req.taskId);
        if (f.ok && e.req.op === "browser.stream.start") w.browserStreaming = true;
        if (f.ok && e.req.op === "browser.stream.stop") w.browserStreaming = false;
        e.settle(
          f.ok ? { ok: true, data: f.data } : { ok: false, error: new RunnerError(f.error.code, f.error.message) },
        );
        return;
      }
      case "output":
        w.inflight.get(f.id)?.scope.output(f.stream, f.chunk);
        return;
      case "brain.event":
      case "brain.done":
        for (const e of w.inflight.values()) {
          if (e.req.op === "brain.turn" && e.req.runId === f.runId) return e.scope.emit?.(f);
        }
        return;
      case "task.event":
      case "task.done":
        if (this.owners.get(f.taskId)?.agentId === w.user.id) this.opts.send(f);
        return;
      case "mcp.call":
      case "mcp.list": {
        // Without the run's token the server takes the frame's task id as proof of whose call it is; here only
        // the token can be, since a worker speaks for its own agent and task ids on a shared computer aren't secret.
        if (f.type === "mcp.call" && !f.token) {
          this.send(w, {
            type: "mcp.result",
            callId: f.callId,
            ok: false,
            error: { code: "not_allowed", message: "This computer runs agentes tools only with the server's token" },
          });
          return;
        }
        const caller = this.calls.get(f.callId);
        if (caller && caller !== w) return;
        if (this.opts.send(f)) this.calls.set(f.callId, w);
        return;
      }
      case "browser.pointer":
      case "desktop.pointer":
        // Its own agent's pointer only.
        if (f.agentId === w.user.id) this.opts.send(f);
        return;
      case "browser.frame":
      case "browser.stream.ended": {
        if (f.agentId !== w.user.id) return;
        w.browserStreaming = f.type === "browser.frame";
        // Its live view's socket counts what it sends (`DataSockets`, as `browserView`); the worker's stream sends the
        // next frame once the view has room for it.
        const views = this.opts.views;
        if (f.type === "browser.frame" && views?.push(f)) {
          if (views.room(f.agentId)) this.browserRoom(f.agentId);
          return;
        }
        if (f.type === "browser.stream.ended") views?.end(f.agentId);
        // No view (any more): its frames needn't wait (said once).
        if (f.type === "browser.frame" && w.browserPaced) this.browserRoom(f.agentId);
        if (this.opts.send(f) && f.type === "browser.frame" && this.opts.relayed) {
          this.opts.relayed.browserView.up += Buffer.byteLength(line);
        }
        return;
      }
      default:
        // `pong`, and the computer's own frames (pause, access, accounts): never a worker's.
        return;
    }
  }

  /** A new session of the worker: whatever the last one ran is gone (the worker aborted it). */
  private hello(w: Worker) {
    this.endSession(w, "The agent's worker started over. Try again.");
    w.ready = true;
    if (w.spawnedAt !== null) this.opts.log(`[${w.user.user}] worker up in ${Date.now() - w.spawnedAt}ms`);
    w.spawnedAt = null;
    w.greeted = true;
    w.silent = 0;
    this.canStart(w.user.id);
    // A new session's stream starts unpaced: its view, if any, says otherwise with its first frame.
    w.browserPaced = false;
    w.state = "";
    this.sendState(w);
    if (this.online) this.welcome(w);
    for (const waiter of [...w.waiters]) waiter.resolve();
    if (w.trying) this.endTried(w);
  }

  private toCaller(frame: ByCall) {
    const w = this.calls.get(frame.callId);
    this.calls.delete(frame.callId);
    if (w) this.send(w, frame);
  }

  // ── Tasks ──────────────────────────────────────────────────────────────────

  /** Marks the task as the agent's before it starts (its first frames may come before its result). */
  private own(taskId: unknown, w: Worker) {
    if (typeof taskId !== "string") return; // the worker refuses it
    const known = this.owners.get(taskId);
    if (known?.agentId === w.user.id) return;
    if (known) throw new RunnerError("bad_request", "Duplicate task id");
    this.owners.set(taskId, { agentId: w.user.id, startedAt: new Date().toISOString() });
    this.saveOwners();
  }

  private disown(taskId: unknown) {
    if (typeof taskId === "string" && this.owners.delete(taskId)) this.saveOwners();
  }

  private saveOwners() {
    try {
      writeJson(this.ownersFile, Object.fromEntries(this.owners));
    } catch (err) {
      this.opts.log(`${WORKER_TASKS_FILE}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // ── Uploads ────────────────────────────────────────────────────────────────

  private linkFrame(w: Worker, line: string) {
    let f: Record<string, unknown> | null;
    try {
      f = JSON.parse(line) as Record<string, unknown> | null;
    } catch {
      return;
    }
    // A click's answer may come between two of the worker's sessions (they follow the server's): its id is this
    // side's own, so no other click's answer can pass for it.
    if (f?.type === "browser.showing" || f?.type === "browser.shown") {
      const show = w.shows.get(typeof f.showId === "string" ? f.showId : "");
      if (!show) return;
      if (f.type === "browser.showing") return show.installing();
      const error = f.error as { code?: unknown; message?: unknown } | undefined;
      return show.settle(
        error
          ? new RunnerError(
              typeof error.code === "string" ? (error.code as MachineErrorCode) : "internal",
              typeof error.message === "string" ? error.message.slice(0, 500) : "The browser didn't open",
            )
          : undefined,
      );
    }
    // So may the desktop its Chrome asks for: unanswered, the click would hang, and the agent's browser commands
    // behind it.
    if (f?.type === "desktop.ensure") {
      const use = f.use === "browser" ? "browser" : "desktop";
      return this.ensureDesktop(w, typeof f.ensureId === "string" ? f.ensureId : "", use);
    }
    // Its processes start held until this is answered, between its sessions too.
    if (f?.type === "scope.enter") {
      const enterId = typeof f.enterId === "string" ? f.enterId.slice(0, 64) : "";
      void this.enterScope(w, f.pid, f.kind).then((error) =>
        this.write(w, { type: "scope.entered", enterId, ...(error ? { error } : {}) }),
      );
      return;
    }
    // Its CLIs outlive its session too.
    if (f?.type === "brain.parked") {
      w.parked = parseParked(f.clis);
      this.noteParked(w);
      return;
    }
    // A clone outlives the worker's session (ADR 0116): its slot and its cache too.
    if (f?.type === "clone.slot") return this.cloneSlot(w, typeof f.slotId === "string" ? f.slotId.slice(0, 64) : "");
    if (f?.type === "clone.release") {
      const id = typeof f.slotId === "string" ? f.slotId : "";
      const slot = w.slots.get(id);
      w.slots.delete(id);
      slot?.release?.();
      return;
    }
    if (f?.type === "cache.fill") {
      void this.cacheFill(w, f);
      return;
    }
    // Counted whenever it comes: the worker's Chrome ran between its sessions too.
    if (f?.type === "browser.traffic") {
      if (inRange(f.up, [0, TRAFFIC_DELTA_MAX]) && inRange(f.down, [0, TRAFFIC_DELTA_MAX])) {
        this.traffic.up += f.up;
        this.traffic.down += f.down;
      }
      return;
    }
    if (f?.type === "brain.reclaimed") {
      const idle = f.idle as Partial<NonNullable<BrainReclaimed["idle"]>> | undefined;
      const valid = typeof idle?.since === "number" && Number.isFinite(idle.since) && typeof idle.spare === "boolean";
      w.reclaims.get(typeof f.reclaimId === "string" ? f.reclaimId : "")?.({
        closed: f.closed === true,
        ...(valid
          ? {
              idle: {
                since: idle.since as number,
                spare: idle.spare as boolean,
                ...(idle.codex === true ? { codex: true } : {}),
              },
            }
          : {}),
        ...(f.warm === true ? { warm: true } : {}),
        ...(typeof f.browserIdle === "number" && Number.isFinite(f.browserIdle) ? { browserIdle: f.browserIdle } : {}),
      });
      return;
    }
    if (f?.type === "secret.installed") {
      const id = typeof f.installId === "string" ? f.installId : "";
      const install = w.installs.get(id);
      if (!install) return;
      const error = f.error as { code?: unknown; message?: unknown } | undefined;
      if (error)
        install.settle(
          new RunnerError(
            typeof error.code === "string" ? (error.code as MachineErrorCode) : "internal",
            typeof error.message === "string" ? error.message.slice(0, 500) : "Secret installation failed",
          ),
        );
      else
        install.settle({
          ...(typeof f.size === "number" ? { size: f.size } : {}),
          ...(f.superseded === true ? { superseded: true } : {}),
        });
      return;
    }
    if (!w.ready) return;
    if (f?.type === "browser.desktop") {
      w.browserLeaseAt = (this.opts.now ?? Date.now)();
      return;
    }
    // Only for the account a turn this worker runs now thinks with.
    if (f?.type === "usage") {
      const kind = f.kind === "codex" ? "codex" : "claude_code";
      const account = typeof f.account === "string" ? f.account : "";
      const ours = [...w.inflight.values()].some(
        (e) =>
          e.req.op === "brain.turn" && e.req.account === account && (e.req.kind === "codex") === (kind === "codex"),
      );
      if (account && ours) this.opts.usage?.(kind, account, f.info);
      return;
    }
    if (f?.type === "codex.auth") {
      const account = typeof f.account === "string" ? f.account : "";
      if (w.codexAuths.has(account)) this.opts.codexAuth?.(account, f.auth);
      return;
    }
    if (f?.type === "grok.auth") {
      const account = typeof f.account === "string" ? f.account : "";
      if (w.grokAuths.has(account)) this.opts.grokAuth?.(account, f.auth);
      return;
    }
    if (f?.type === "turn.context" || f?.type === "bridge.ready") {
      const key = f.type === "turn.context" ? String(f.prepareId) : `bridge:${String(f.process)}`;
      w.asks.get(key)?.[0]?.answer(f);
      return;
    }
    if (f?.type === "tool.notice") {
      const notice = parseToolNotice(f);
      if (notice) this.opts.toolNotice?.(w.user.id, notice);
      return;
    }
    if (f?.type === "task.stop") {
      if (typeof f.taskId === "string") this.opts.taskStop?.(w.user.id, f.taskId);
      return;
    }
    if (f?.type === "pull.start") {
      void this.pull(w, typeof f.pullId === "string" ? f.pullId : "");
      return;
    }
    if (f?.type !== "upload.chunk" && f?.type !== "upload.end") return;
    const uploadId = typeof f.uploadId === "string" ? f.uploadId : "";
    const e = [...w.inflight.values()].find((x) => x.req.op === "push" && x.req.uploadId === uploadId);
    if (!e) {
      if (f.type === "upload.end") {
        this.send(w, { type: "upload.reply", uploadId, error: "No upload is waiting for these bytes" });
      }
      return;
    }
    const req = e.req as Push;
    e.upload ??= { parts: [], size: 0, sent: false };
    const u = e.upload;
    if (u.sent) return;
    // One request's body: a whole small file, a folder's .zip or one part. Root holds it, so no worker makes it larger.
    const max = Math.min(FOLDER_ZIP_BYTES, Math.max(0, Math.floor(Number(req.maxBytes) || 0)));
    if (f.type === "upload.chunk") {
      const bytes = typeof f.data === "string" ? Buffer.from(f.data, "base64") : Buffer.alloc(0);
      u.size += bytes.length;
      // Past the limit nothing more is kept: the upload is refused at its end.
      if (u.size <= max) u.parts.push(bytes);
      else u.parts = [];
      return;
    }
    u.sent = true;
    const body = Buffer.concat(u.parts);
    u.parts = [];
    const reply =
      u.size > max
        ? Promise.resolve({
            status: 413,
            body: JSON.stringify({ error: { message: `The file is larger than ${max} bytes` } }),
          })
        : this.upload(req, body, f, e.scope.signal);
    void reply.then((r) => {
      // A step of an upload in parts: the next one's bytes come after its answer.
      if (typeof f.step === "string") e.upload = undefined;
      this.send(w, { type: "upload.reply", uploadId, ...r });
    });
  }

  /** While a turn runs in the worker none of its CLIs is parked: root knows before the worker does. */
  private noteParked(w: Worker) {
    const turn = [...w.inflight.values()].some((e) => e.req.op === "brain.turn");
    this.opts.parked?.set(w.user.id, turn ? [] : w.parked, w.user.uid);
  }

  /**
   * A clone slot of the computer's (`localCloneSlot`: root's process holds them all), so the cap is per computer,
   * whichever agents clone. One the worker no longer waits for (it stopped, or let go) goes to the next.
   */
  private cloneSlot(w: Worker, slotId: string) {
    if (!slotId || w.slots.has(slotId) || w.slots.size >= MAX_WORKER_SLOTS) return;
    const slot: { release?: () => void } = {};
    w.slots.set(slotId, slot);
    void localCloneSlot(() => this.write(w, { type: "clone.slotted", slotId, waiting: true })).then((release) => {
      if (w.slots.get(slotId) !== slot) return release();
      slot.release = release;
      this.write(w, { type: "clone.slotted", slotId });
    });
  }

  /** Root's shared cache, for the worker's own agent (its uid, never one the frame names). */
  private async cacheFill(w: Worker, f: Record<string, unknown>) {
    const fillId = typeof f.fillId === "string" ? f.fillId.slice(0, 64) : "";
    const str = (v: unknown) => (typeof v === "string" ? v : "");
    const dir = this.opts.gitCache
      ? await this.opts
          .gitCache({ connection: str(f.connection), repo: str(f.repo), github: str(f.github), uid: w.user.uid })
          .catch((err: unknown) => {
            this.opts.log(`[${w.user.user}] the git cache failed: ${err instanceof Error ? err.message : String(err)}`);
            return null;
          })
      : null;
    this.write(w, { type: "cache.filled", fillId, ...(dir ? { dir } : {}) });
  }

  /**
   * The worker's agent's desktop, only while it serves a request the server sent it that uses the desktop that
   * way (desktop use, or a browser command the server put on the desktop), or, for its Chrome, a click on Browser
   * on that desktop (`showBrowser`): the agent's own code runs as the worker's user and could ask at any other time.
   * Between two of the worker's sessions only a click is answered: what the last session ran is over.
   */
  private ensureDesktop(w: Worker, ensureId: string, use: WorkerDesktopUse) {
    const reply = (r: { desktop: WorkerDesktop } | { error: { code: MachineErrorCode; message: string } }) =>
      this.write(w, { type: "desktop.ensured", ensureId, ...r });
    const agent =
      [...w.inflight.values()].find((e) => desktopUseOf(e.req) === use)?.req.agent ??
      (use === "browser" ? [...w.shows.values()][0]?.agent : undefined);
    if (!agent || !this.opts.desktop) {
      const message =
        use === "desktop"
          ? "No desktop use request of this agent is running"
          : "No browser command of this agent on its desktop is running";
      reply({ error: { code: "not_allowed", message } });
      return;
    }
    this.opts.desktop(agent, use).then(
      (desktop) => reply({ desktop }),
      (err: unknown) => reply({ error: toMachineError(err) }),
    );
  }

  /**
   * `scope.enter`: a process of the worker's agent, already in that agent's slice, goes into the agent's
   * slice for its kind (`agentCategorySlice`), named from the worker's uid and never from the frame, where the
   * Cloud's guard counts its traffic apart. The worst a worker can do here is mislabel its own agent's bytes.
   * Answered once the process shows there; otherwise with why not.
   */
  private async enterScope(w: Worker, pid: unknown, kind: unknown): Promise<string | undefined> {
    if (kind !== "browser" && kind !== "cli") return "The kind is browser or cli";
    if (!inRange(pid, [2, 2 ** 22])) return "That isn't a process id";
    const now = (this.opts.now ?? Date.now)();
    w.enters = w.enters.filter((at) => at > now - 60_000);
    if (w.enters.length >= SCOPE_ENTERS_PER_MINUTE) return "Too many processes moved this minute";
    w.enters.push(now);
    const { uid } = w.user;
    const read = (file: string) =>
      readFile(path.join(this.opts.proc ?? "/proc", String(pid), file), "utf8").catch(() => "");
    const ids = /^Uid:\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s*$/m.exec(await read("status"));
    if (!ids || ids.slice(1).some((id) => Number(id) !== uid)) return "That isn't this agent's process";
    const agentDir = `/agents.slice/${agentSlice(uid)}/`;
    const cgroup = async () => /^0::(\/.*)$/m.exec(await read("cgroup"))?.[1] ?? "";
    if (!(await cgroup()).startsWith(agentDir)) return "That process isn't in this agent's slice";
    const slice = agentCategorySlice(uid, kind);
    // As the launcher's scopes (`systemLauncher`): a tab or a tool's command stopped for memory takes only itself.
    const oom = (this.opts.scopeOomPolicy ?? scopeOomPolicy)() ? ["OOMPolicy", "s", "continue"] : [];
    const asked = await (this.opts.busctl ?? busctl)([
      "call",
      "--timeout=5",
      "org.freedesktop.systemd1",
      "/org/freedesktop/systemd1",
      "org.freedesktop.systemd1.Manager",
      "StartTransientUnit",
      "ssa(sv)a(sa(sv))",
      `agentes-${kind}-${uid}-${pid}.scope`,
      "fail",
      String(oom.length > 0 ? 4 : 3),
      ...oom,
      "PIDs",
      "au",
      "1",
      String(pid),
      "Slice",
      "s",
      slice,
      "CollectMode",
      "s",
      "inactive-or-failed",
      "0",
    ]);
    if (asked.code !== 0) {
      this.opts.log(`[${w.user.user}] couldn't move a process into ${slice}: ${asked.output.slice(0, 300)}`);
      return "systemd didn't move it";
    }
    for (let waited = 0; waited <= SCOPE_SHOW_MS; waited += SCOPE_POLL_MS) {
      if ((await cgroup()).startsWith(`${agentDir}${slice}/`)) return undefined;
      await new Promise((r) => setTimeout(r, SCOPE_POLL_MS));
    }
    return "It didn't show in its slice in time";
  }

  /**
   * To the worker's `pull`, the file from the server this computer is paired with, with the machine token. As root,
   * this request takes the host's own route: an agent's goes through whatever its workspace routes agents through.
   * Each piece waits for the one before it to leave for the worker's pipe: under Bun a child's stdin always reports a
   * `writableLength` of 0, and only a write's callback tells, so the file never piles up here.
   */
  private async pull(w: Worker, pullId: string) {
    const e = [...w.inflight.values()].find((x) => x.req.op === "pull" && x.req.pullId === pullId);
    if (!e || e.pulling) {
      this.send(w, { type: "pull.end", pullId, error: "No pull is waiting for this file" });
      return;
    }
    e.pulling = true;
    const req = e.req as Pull;
    const target = uploadUrl(this.opts.server, req.url);
    if (!target) {
      this.send(w, { type: "pull.end", pullId, error: "The file URL must be http(s)" });
      return;
    }
    const doFetch: FetchLike = this.opts.fetch ?? ((url, init) => fetch(url, init));
    const live = () => [...w.inflight.values()].includes(e);
    try {
      const res = await doFetch(target, {
        method: "GET",
        headers: { authorization: `Bearer ${this.opts.token}` },
        signal: AbortSignal.any([AbortSignal.timeout(PULL_TIMEOUT_MS), e.scope.signal]),
      });
      this.send(w, { type: "pull.head", pullId, status: res.status });
      if (res.body) {
        for await (const piece of res.body) {
          for (let at = 0; at < piece.byteLength; at += UPLOAD_CHUNK_BYTES) {
            const data = Buffer.from(piece.subarray(at, at + UPLOAD_CHUNK_BYTES)).toString("base64");
            let flushed = false;
            this.send(w, { type: "pull.chunk", pullId, data }, () => {
              flushed = true;
            });
            while (!flushed && live() && w.ready) await Bun.sleep(5);
            // It stopped first (the disk filled, the bytes went past the size): leaving the loop closes the fetch.
            if (!live()) return;
          }
        }
      }
      this.send(w, { type: "pull.end", pullId });
    } catch (err) {
      this.send(w, { type: "pull.end", pullId, error: err instanceof Error ? err.message : String(err) });
    }
  }

  /** To the request's upload on the server this computer is paired with, with the machine token; from the worker only the file's name, type and hash. */
  private async upload(req: Push, body: Buffer, end: Record<string, unknown>, signal: AbortSignal) {
    const base = uploadUrl(this.opts.server, req.url);
    if (!base) return { error: "The upload URL must be http(s)" };
    // Only the steps an upload has: from the worker comes which one, never an address.
    const step = typeof end.step === "string" ? pushStep(end.step) : { method: "PUT", path: "" };
    if (!step) return { error: "Unknown upload step" };
    const target = `${base}${step.path}`;
    const doFetch: FetchLike = this.opts.fetch ?? ((url, init) => fetch(url, init));
    const sha256 = typeof end.sha256 === "string" && /^[0-9a-f]{64}$/.test(end.sha256) ? end.sha256 : "";
    try {
      const res = await doFetch(target, {
        method: step.method,
        body: body as unknown as RequestInit["body"],
        headers: {
          authorization: `Bearer ${this.opts.token}`,
          "content-type":
            typeof end.contentType === "string" && end.contentType ? end.contentType : "application/octet-stream",
          "x-agentes-file-name": typeof end.name === "string" ? end.name : "",
          "x-agentes-sha256": sha256,
          "x-agentes-upload-id": req.uploadId,
        },
        signal: AbortSignal.any([AbortSignal.timeout(UPLOAD_TIMEOUT_MS), signal]),
      });
      return { status: res.status, body: (await res.text().catch(() => "")).slice(0, 4000) };
    } catch (err) {
      return { error: err instanceof Error ? err.message : String(err) };
    }
  }
}

// ── Launching ──────────────────────────────────────────────────────────────

/**
 * The worker's home `<base>/<user>`: the agent's own (0700), in a folder only
 * root writes to (0755), so no agent can plant a link where root makes or opens
 * it. Listable, not 0711: Grok Build's sandbox binds every folder above its
 * `GROK_HOME` and its turn's folder, which a shared sign-in and a chat turn keep
 * in this home, and bubblewrap can't bind under a folder its user can't list.
 * The names it lists are the agents' users, which `/etc/passwd` lists anyway.
 */
export function workerHome(base: string, user: AgentUser): string {
  mkdirSync(base, { recursive: true, mode: 0o755 });
  chmodSync(base, 0o755);
  const dir = path.join(base, user.user);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const st = lstatSync(dir);
  if (!st.isDirectory()) throw new RunnerError("internal", `${dir} is not a folder`);
  if (st.uid !== user.uid) chownSync(dir, user.uid, st.gid);
  if ((st.mode & 0o777) !== 0o700) chmodSync(dir, 0o700);
  return dir;
}

/** `agentes-runner worker` for one agent through its launcher (its user, its slice, only its environment). */
export function workerCommand(
  user: AgentUser,
  runner: string[],
  home: string,
  systemd?: boolean,
  oomPolicy?: boolean,
  containers?: boolean,
) {
  const l = systemLauncher(user, systemd, oomPolicy, containers);
  return {
    argv: [...l.prefix, ...runner, "worker", "--agent", user.id, "--dir", l.home, "--home", home],
    cwd: l.home,
    env: l.env,
  };
}

/**
 * Starts each agent's worker as a process (`runner`: how this runner starts itself), its bind check passed first and
 * its containers service as the agents frame says (`containers`, ADR 0169), where there are rootless containers;
 * without it, only its containers don't work.
 */
export function launchWorker(
  runner: string[],
  policy: BindPolicyOptions,
  base = AGENT_WORKER_HOMES,
  log?: (line: string) => void,
  containers: (agentId: string) => boolean = () => false,
): StartWorker {
  return (user) => {
    const checkedFrom = Date.now();
    ensureBrowserBindPolicy(user, runner, policy);
    log?.(`[${user.user}] isolation checked in ${Date.now() - checkedFrom}ms`);
    const problem = rootlessContainers() ? keepContainers(user, containers(user.id)) : null;
    if (problem) log?.(`[${user.user}] containers unavailable: ${problem}`);
    const home = workerHome(base, user);
    const { argv, cwd, env } = workerCommand(user, runner, home);
    const [file = "", ...args] = argv;
    const child = spawn(file, args, { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
    const events = child as unknown as EventEmitter;
    const exited = new Promise<unknown>((resolve) => {
      events.once("exit", (code: number | null) => resolve(code));
      events.once("error", (err: Error) => resolve(err));
    });
    return {
      pid: child.pid,
      stdin: child.stdin,
      stdout: child.stdout,
      stderr: child.stderr,
      exited,
      // Every step of the launcher execs the next one, so this is the worker itself.
      kill: () => {
        child.stdin.destroy();
        child.kill("SIGTERM");
      },
    };
  };
}
