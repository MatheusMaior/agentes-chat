import { setTimeout as sleep } from "node:timers/promises";
import {
  ACCOUNTS_PROTOCOL,
  BROWSER_PROTOCOL,
  type BrowserHandoffInfo,
  brainTopic,
  CLAUDE_SHARED_PROTOCOL,
  CLI_COPIES_PROTOCOL,
  CLI_RELEASES_PROTOCOL,
  CO_AUTHOR_CASE_PROTOCOL,
  CUSTOM_PROXY_PROTOCOL,
  EGRESS_ONLY_PROTOCOL,
  EGRESS_PROXY_PROTOCOL,
  EGRESS_SHARE_PROTOCOL,
  type ErrorReporter,
  type ExecAnswers,
  HEARTBEAT_MS,
  HELD_EXEC_PROTOCOL,
  HELD_TURN_PROTOCOL,
  HELLO_TIMEOUT_MS,
  IPHONE_WIFI_PROTOCOL,
  KEEP_RUNNING_PROTOCOL,
  type KeyWrapper,
  listenResumedTopic,
  MACHINE_CLOSE,
  MAESTRI_PROTOCOL,
  MAX_FRAME_BYTES,
  MAX_NOTIFY_BYTES,
  type MachineErrorCode,
  type MachineOp,
  type MachineReplies,
  type MachineRequest,
  MCP_IMAGES_PROTOCOL,
  type McpToolInfo,
  MIN_RUNNER_PROTOCOL,
  machineRpcReplyTopic,
  machineRpcTopic,
  maestriStartsWork,
  PAUSE_PROTOCOL,
  PHONE_PAIRING_PROTOCOL,
  PHONES_PROTOCOL,
  type PubSub,
  parseRunnerFrame,
  RIGHT_HAND_FOLDER_PROTOCOL,
  type RunnerAccess,
  type RunnerFrame,
  type RunnerPause,
  type RunnerPhone,
  type ServerFrame,
  TASKS_PROTOCOL,
  type Unsubscribe,
} from "@agenteschat/adapters";
import { toolCallTimeoutMs } from "@agenteschat/adapters/call-time";
import { and, type Database, desc, eq, gt, inArray, isNotNull, lt, or, schema, sql } from "@agenteschat/db";
import type { ToolImage } from "@agenteschat/providers";
import type { CliPins } from "@agenteschat/providers/cli-pins";
import { proxyForMachine } from "./agent-proxies";
import { getAgentCached } from "./agents";
import { UUID } from "./authority";
import { noteCaptchaSent } from "./browser/captcha-jobs";
import { TtlCache } from "./cache";
import { isShutdown, withCallSignal } from "./cancel";
import { CLI_OF_KIND, storeCliFetch } from "./cli-fetch";
import {
  CLI_RELEASES_EVENT,
  type CliReleaseSettings,
  cliReleaseRows,
  effectivePins,
  FETCH_STAGE,
  fleetPins,
  reportCliFailure,
} from "./cli-releases";
import { noticeComputerBack, queueDownChecks } from "./computer-down";
import { openSecret, type SealedSecret, sealSecret, sha256 } from "./crypto";
import { internetSharedGroup, type MachinePhoneRow, publishDevicesChanged, syncMachinePhones } from "./devices";
import { queueDiskFullEmail } from "./email";
import { cutText, pgSafeJson } from "./format";
import { codeCommitAuthor } from "./git/person-account";
import { agentCoAuthorLine, oldCoAuthorCase } from "./git/signature";
import {
  applyAccessDecided,
  stampSignOuts,
  storedExecutors,
  storeMachineAccess,
  storeMachineBrowser,
  storeMachineExecutors,
  storeMachinePermissions,
  storeMachineToolchains,
  storeMachineWorkers,
} from "./machine-access";
import {
  accountsToRemove,
  forgetRemovedAccount,
  type MachineAccountRef,
  ownNearLimit,
  ownUsageSwitched,
  storeOwnUsage,
  syncMachineAccounts,
} from "./machine-accounts";
import { holdEndedOnComputer, reconcileHolds } from "./machine-holds";
import { onManagedMachineHello, type ReadyEmailDeps } from "./machine-provisioning";
import {
  applyTaskDone,
  applyTaskEvent,
  getTask,
  type LocalTaskStarter,
  reconcileMachineTasks,
  settleInterruptedTask,
  startMachineTask,
  TASK_OFFLINE_GRACE_MS,
  type TaskCall,
} from "./machine-tasks";
import { type WakeWhy, wantMachine } from "./machine-wake";
import {
  assertNotPaused,
  authenticateMachine,
  borrowsInternet,
  cleanMachineName,
  deletedAgentIds,
  getMachineById,
  inStandby,
  lendsOffAtHello,
  MACHINE_CONTROL_TOPIC,
  MachineDroppedError,
  MachineOfflineError,
  type MachineRow,
  machineAgents,
  machineOnline,
  machineOwnerTimezone,
  machinePause,
  memberPause,
  pauseForApps,
  publishMachineAgentsChanged,
  publishMachineStatus,
  publishMachineUpdated,
  reconnectEnds,
  SERVER_HANDOVER_CLOSE,
  SERVER_STOP_CLOSE,
  type ShownMaintenance,
  shownMaintenance,
  shownMoving,
  shownReconnecting,
  shownStandby,
  usesOnlyLent,
  withDevice,
  withTaskLimit,
} from "./machines";
import { DISK_LAST_USE, diskWarnLevel, notifyComputerDiskFull, notifyComputerNoChrome } from "./notification-producers";
import { resolveNotifications } from "./notifications";
import { recordDesktopStarted } from "./operator-events";
import { enqueue } from "./outbox";
import { isRightHand } from "./right-hand";
import { RUN_TOOL_TOKEN_TTL_MS } from "./run-tool-tokens";
import { assertCanWork, operatorRefusal, standingRefusal } from "./standing";
import type { LeftCommand } from "./tools/types";
import { within } from "./within";

const { agentRuns, agentRunSteps, machines, machineRpc, machineMcpCalls } = schema;

/**
 * The live side of connected computers (ADR 0025): one WebSocket per machine,
 * held by whichever replica the runner reached. Socket-agnostic (the server
 * adapts Bun's WebSocket to `MachineSocket`; tests use an in-memory one).
 *
 * - `hello` → token checked → `welcome`; the row gets `online`, this
 *   replica's id and the runner's info. A second socket for the same machine
 *   replaces the first (`refused: replaced`).
 * - `ping` every heartbeat; `last_seen_at` is written at most every
 *   40 s on `pong`, so a row is never stale while its socket lives.
 * - `call` sends a `request` and resolves on its `result`, forwarding
 *   `output`; aborting sends `cancel`. A machine held by another replica is
 *   reached through a `machine_rpc` row plus a pub/sub signal both ways.
 * - Brain turns (protocol 8, ADR 0032): `brain.turn` is a request like any
 *   other; its `brain.event` / `brain.done` frames are published on
 *   `brainTopic(runId)` (with the machine id) for the replica running the turn.
 * - A turn's tools (`mcp.call`, `mcp.list` with its token) are worked out by the
 *   replica running the turn; this one only passes the frame and the answer on
 *   (`handOver`). What that replica doesn't take in time is served here.
 * - Background tasks (protocol 4, `machine-tasks.ts`): this replica persists
 *   the `task.event` and `task.done` frames of the sockets it holds and acks
 *   each `task.done`; `hello` reconciles the runner's journal; a socket that
 *   closes schedules `machine.tasks_offline` after a grace.
 * - Desktop app (protocols 9 and 10, ADR 0036): the pause (`hello.paused`,
 *   `runner.state`) and the access report (`hello.access`, `access.changed`)
 *   are stored on the row and told to the org; a paused machine gets no new
 *   work (`call` refuses with `MachinePausedError`); every request's `agent`
 *   carries the agent's name; the `agents` frame goes out after `welcome`
 *   and again on `machine.agents` (any replica); `access.decided` wakes the
 *   agent that asked (`machine-access.ts`).
 */
export interface MachineSocket {
  send(text: string): void;
  close(code?: number, reason?: string): void;
}

export { MACHINE_CLOSE };

/** How many closed sockets a computer's row keeps (`machines.disconnects`). */
export const MACHINE_DISCONNECTS_KEPT = 10;

/** How a socket closed: its code and reason, as the close event or this side said. */
export interface MachineClose {
  code: number;
  reason: string;
}

/** The runner answered a request with an error (`not_found`, `exec_disabled`…). */
export class MachineRequestError extends Error {
  constructor(
    readonly code: MachineErrorCode | "timeout" | "canceled",
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "MachineRequestError";
  }
}

/**
 * This server is stopping (`SHUTDOWN_REASON`) and stopped waiting for a turn its computer goes on with
 * (`HELD_TURN_PROTOCOL`): nothing was canceled there, and the next server takes the turn over (`reattach`).
 */
export class TurnLeftError extends MachineRequestError {
  constructor() {
    super("canceled", "The server is restarting: the turn goes on on the computer.");
    this.name = "TurnLeftError";
  }
}

export interface MachineCallOptions {
  signal?: AbortSignal;
  /** Live output of an `exec` with `stream: true`; from another replica, up to `RPC_OUTPUT_CHARS` of it. */
  onOutput?: (stream: "stdout" | "stderr", chunk: string) => void;
  timeoutMs?: number;
  /**
   * The bridge call an `exec` is the whole answer of: kept with the request, so the process holding the socket answers
   * the call when this one is gone before the command ends (`leftCommand`).
   */
  answers?: ExecAnswers;
  /** As `GatewayCall.whilePaused`, for a `brain.turn`. */
  whilePaused?: boolean;
}

/**
 * New work on a computer. An admin's pause of all agents stops only what thinks there: the rest is the people's too
 * (a terminal, an agent's browser or screen they opened), and a paused agent's own calls are refused before this.
 */
export async function assertMayStart(
  db: Database,
  orgId: string,
  request: MachineRequest,
  { whilePaused }: Pick<MachineCallOptions, "whilePaused"> = {},
) {
  if (request.op === "brain.turn" || request.op === "task.start")
    return assertCanWork(db, orgId, request.agent?.id, whilePaused);
  const refusal = await operatorRefusal(db, orgId, request.agent?.id);
  if (refusal) throw refusal;
}

export interface MachineStatus {
  id: string;
  orgId: string;
  name: string;
  /** `managed`: the workspace's own computer (ADR 0056 §10), always on. */
  kind?: string;
  /** Who connected it; null: nobody did (the workspace's own computer). */
  pairedByUserId?: string | null;
  online: boolean;
  /** ISO: its last sign of life (null: never seen). */
  lastSeenAt?: string | null;
  execAllowed: boolean;
  os: string;
  /** The runner's protocol (from its last hello). */
  protocol: number;
  /** Coding CLIs found at its last hello (protocol 7; empty for older runners). */
  executors: schema.MachineExecutors;
  /** The owner paused it (protocol 9): `until` null = until resumed; `timezone` is the owner's, for messages. */
  paused?: { until: string | null; timezone: string | null } | null;
  /** Folders and tools the machine allows (protocol 10); null when it doesn't report them. */
  access?: RunnerAccess | null;
  /** The operator put the workspace's own computer in standby (ADR 0161): asleep, it is woken when wanted. */
  standby?: boolean;
  /** The workspace's own computer is away for what we do to it (`shownMoving`): `maintenance` says what. */
  moving?: boolean;
  maintenance?: ShownMaintenance;
  /** `system`: each agent works as its own OS user there (ADR 0058 §10); absent, all as the runner's user. */
  mode?: "system";
}

/** What the machine provider needs from the hub. */
export interface MachineCaller {
  call<Op extends MachineOp>(
    machineId: string,
    request: Extract<MachineRequest, { op: Op }>,
    options?: MachineCallOptions,
  ): Promise<MachineReplies[Op]>;
  status(machineId: string): Promise<MachineStatus | null>;
  /** Something wants the computer now (`wantMachine`): one in standby is asked to wake. */
  wake?(machineId: string, why: WakeWhy): Promise<void>;
  /**
   * How the run's last turn there ended, when the process that asked for it was gone by then and nobody used it: the
   * process holding the socket kept the answer in its row. `waitMs`: how long to wait for one just being written.
   */
  savedTurn?(machineId: string, runId: string, waitMs?: number): Promise<MachineReplies["brain.turn"] | null>;
  /** Who a workspace's computers serve changed (a new seat of the right hand): they are told before this resolves. */
  agentsChanged?(orgId: string): Promise<void>;
  /**
   * This process is stopping: a command cut by a drop isn't waited for here, unless another process can end its call
   * (`MachineCallOptions.answers`).
   */
  stopping?(): boolean;
  /**
   * The command answering this call waits here for its computer, to be asked for again. `over`: this process ends and
   * told the next one to take the command over (`drain`), so it is never asked for again from here.
   */
  waitsFor?(callId: string): { readonly over: boolean; end(): void };
  /** The coding CLIs' pins every computer is sent, no canary's (ADR 0327), from the hub's cached releases. */
  fleetPins?(): Promise<CliPins>;
}

/** How long a run waits, still working, for a computer just gone: a runner dialing again is back within seconds. */
export const COMPUTER_BLIP_WAIT_MS = 30_000;
/** How long a run waits, still working, for a computer in standby it asked to wake. */
export const COMPUTER_WAKE_WAIT_MS = 60_000;

/**
 * How often a run looks again at a computer it woke, for the first `WAKING_FAST_MS` of the wake: a once-a-second look
 * added half a second on average between its runner's hello and the run going on. Past that it looks once a second
 * again, so runs waiting on computers that don't come back (their host down) don't query five times as often.
 */
export const WAKING_LOOK_MS = 200;
export const WAKING_FAST_MS = 15_000;

/**
 * Waits for a computer to come back: one still reconnecting (`reconnectEnds`: its runner dialing again, our own
 * restart) up to `waitMs`, unless `justGone` is false; one in standby, asked to wake, up to `wakeWaitMs`
 * however long it has slept. The run stays `running` meanwhile (its heartbeat and its job's lease go on) and nothing is
 * posted or stored. True: it is back. Null: `canceled` said so.
 */
export async function computerBackSoon(
  machines: Pick<MachineCaller, "status" | "wake"> | undefined,
  machineId: string,
  options: {
    waitMs?: number;
    wakeWaitMs?: number;
    justGone?: boolean;
    signal?: AbortSignal;
    canceled?: () => boolean | Promise<boolean>;
    why?: WakeWhy;
  } = {},
): Promise<boolean | null> {
  let until = Date.now() + (options.waitMs ?? COMPUTER_BLIP_WAIT_MS);
  let waking = false;
  let wokeAt = 0;
  for (;;) {
    // Undefined: a read that failed (the database restarting) says nothing of the computer, so it is looked at again.
    const status = machines ? await machines.status(machineId).catch(() => undefined) : null;
    if (status?.online) return true;
    if (status?.standby && !waking) {
      waking = true;
      wokeAt = Date.now();
      until = Date.now() + (options.wakeWaitMs ?? COMPUTER_WAKE_WAIT_MS);
      void machines?.wake?.(machineId, options.why ?? "run").catch(() => {});
    }
    const justGone = status === undefined || (status !== null && Date.now() < reconnectEnds(status));
    if (!waking && (options.justGone === false || !justGone)) return false;
    if (Date.now() >= until) return false;
    const every = waking && Date.now() - wokeAt < WAKING_FAST_MS ? WAKING_LOOK_MS : 1_000;
    await sleep(Math.min(every, until - Date.now()), undefined, { signal: options.signal }).catch(() => {});
    if (await options.canceled?.()) return null;
  }
}

/**
 * `send`, and once more when it found the computer just gone or asleep (`computerBackSoon`): that request never left.
 * One cut midway (`MachineDroppedError`) may have run, so it is never sent again.
 */
export async function callWhenBack<T>(
  machines: Pick<MachineCaller, "status" | "wake">,
  machineId: string,
  send: () => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  try {
    return await send();
  } catch (error) {
    if (!(error instanceof MachineOfflineError) || error instanceof MachineDroppedError) throw error;
    const back = await computerBackSoon(machines, machineId, { signal, canceled: () => signal?.aborted === true });
    if (!back) throw error;
    return send();
  }
}

/**
 * How long a turn, or a command, whose computer dropped waits for it, still running, before the drop stands. Under the
 * runner's `HELD_TURN_MS`, so it is still held there when the computer is back in time.
 */
export const HELD_TURN_WAIT_MS = 90_000;
/**
 * Drops one turn, or one command, rides through: a computer that keeps dropping is left to the caller's own wait. Our
 * own server's stops and hand-overs (`serverStop`) aren't its drops.
 */
export const HELD_TURN_DROPS = 3;

/**
 * `exec` through short drops (`HELD_EXEC_PROTOCOL`), as `callTurnThroughDrops` does a turn: the runner keeps the command
 * running when the link drops, so it is waited for (`computerBackSoon`) and taken over (`reattach`), never sent again.
 * Not there any more, or its computer not back in time: the first drop stands. Given up on, it is stopped once its
 * computer is back (`stopHeld`), so whoever runs it again has no copy beside it. A re-ask keeps `answers`, so the newest
 * row of the call is always the ask being served (`leftCommand`). A request with `reattach` is a command left by a
 * process that is gone: it is only ever taken over, its computer away at the first ask waited for as after a drop.
 */
export async function callCommandThroughDrops(
  hub: Pick<MachineCaller, "call" | "status" | "wake" | "stopping" | "waitsFor">,
  machineId: string,
  request: Extract<MachineRequest, { op: "exec" }>,
  options: MachineCallOptions & { waitMs?: number } = {},
): Promise<MachineReplies["exec"]> {
  const { waitMs = HELD_TURN_WAIT_MS, ...call } = options;
  const asked = request.reattach ? request : { ...request, hold: crypto.randomUUID() };
  // The box was opened when the command started, with a key that opens once.
  const { vault: _, ...again } = asked;
  const canceled = () => call.signal?.aborted === true;
  const leaving = () => !call.answers && hub.stopping?.() === true;
  let dropped: MachineOfflineError | null = null;
  let until = 0;
  for (let drops = 0; ; ) {
    try {
      return await hub.call<"exec">(machineId, dropped ? { ...again, reattach: true } : asked, call);
    } catch (error) {
      const cut = error instanceof MachineDroppedError;
      if (cut && !error.serverStop) drops++;
      if (cut || (asked.reattach && !dropped && error instanceof MachineOfflineError)) {
        dropped ??= error;
        until = Date.now() + waitMs;
      }
      if (!dropped) throw error;
      // Not known now (its read failed): waited for all the same, since an older runner is never sent a `reattach`.
      const status = await hub.status(machineId).catch(() => undefined);
      if (status !== undefined && (status?.protocol ?? 0) < HELD_EXEC_PROTOCOL) throw dropped;
      if (!canceled()) {
        if (!(error instanceof MachineOfflineError)) {
          // Any other answer is the command's own.
          throw error instanceof MachineRequestError && error.code !== "not_found" ? error : dropped;
        }
        if (drops <= HELD_TURN_DROPS && !leaving() && Date.now() < until) {
          const waits = call.answers && hub.waitsFor?.(call.answers.callId);
          // It never left: the status that said the computer was back is up to `STATUS_ROW_MS` old.
          if (!cut) await sleep(1_000, undefined, { signal: call.signal }).catch(() => {});
          const back = await computerBackSoon(hub, machineId, {
            waitMs: until - Date.now(),
            signal: call.signal,
            canceled: () => canceled() || leaving() || waits?.over === true,
          });
          // The next process's from now on: an end said here would be a second one, and this process is ending.
          if (waits?.over && !canceled()) return await new Promise<never>(() => {});
          waits?.end();
          if (back) continue;
        }
      }
      void stopHeld(hub, machineId, again, waitMs);
      // The drop as its cause: unlike a cancel before it was sent, this command started.
      throw canceled() ? new MachineRequestError("canceled", "canceled", { cause: dropped }) : dropped;
    }
  }
}

/**
 * Once the computer is back within `waitMs`, it ends the turn, or command, it may still hold and nobody waits for any
 * more (`reattach: "stop"`). Never wakes it: a computer that sleeps holds none.
 */
export async function stopHeld(
  hub: Pick<MachineCaller, "call" | "status">,
  machineId: string,
  request: Extract<MachineRequest, { op: "brain.turn" | "exec" }>,
  waitMs: number,
) {
  const needs = request.op === "exec" ? HELD_EXEC_PROTOCOL : HELD_TURN_PROTOCOL;
  for (const until = Date.now() + waitMs; ; await Bun.sleep(1_000)) {
    const status = await hub.status(machineId).catch(() => null);
    if (status?.online) {
      if ((status.protocol ?? 0) < needs) return;
      // Not heard there: the status was up to `STATUS_ROW_MS` old, or the link dropped again.
      const unheard = await hub.call(machineId, { ...request, reattach: "stop" }, { timeoutMs: 30_000 }).then(
        () => false,
        (error) =>
          error instanceof MachineOfflineError || (error instanceof MachineRequestError && error.code === "timeout"),
      );
      if (!unheard) return;
    }
    if (Date.now() >= until) return;
  }
}

/**
 * How long a person's request waits for a computer in standby to wake: well under the server's 120 s idle timeout
 * (`start.ts`), leaving room for the request itself.
 */
export const PERSON_WAKE_WAIT_MS = 45_000;

/**
 * How long a person's request waits for a computer away for our own work (a restart, an update, a move) or just gone
 * (its runner dialing again): under Cloudflare's 100 s for an origin's answer, leaving room for the request itself.
 */
export const PERSON_BACK_WAIT_MS = 60_000;

/** Away for what we do to it, or just gone (`shownReconnecting`): it comes back by itself. */
const comingBack = (status: Pick<MachineStatus, "online" | "lastSeenAt" | "maintenance">) =>
  !status.online && (status.maintenance?.away === true || Date.now() < reconnectEnds(status));

/**
 * Whether a person's request may go to the computer now: online; in standby and woken for it within
 * `PERSON_WAKE_WAIT_MS` (people never see it sleep, ADR 0161); or back within `PERSON_BACK_WAIT_MS` from our own
 * restart or update or a blip, which people see as "Reconnecting", never offline. Once per request; jobs never wait.
 */
export async function awakeForPerson(
  machines: Pick<MachineCaller, "status" | "wake">,
  status: Pick<MachineStatus, "id" | "online" | "standby" | "lastSeenAt" | "maintenance"> | null | undefined,
): Promise<boolean> {
  if (!status) return false;
  if (status.online) return true;
  if (status.standby) {
    const back = await computerBackSoon(machines, status.id, {
      justGone: false,
      wakeWaitMs: PERSON_WAKE_WAIT_MS,
      why: "call",
    });
    return back === true;
  }
  const until = Date.now() + PERSON_BACK_WAIT_MS;
  let now: typeof status | null = status;
  while (now && comingBack(now) && Date.now() < until) {
    await sleep(Math.min(1_000, until - Date.now()));
    now = await machines.status(status.id).catch(() => null);
    if (now?.online) return true;
  }
  return false;
}

/**
 * The computer as `awakeForPerson` leaves it for a person's request, or `MachineOfflineError` saying why it is away
 * (what we do to it) or that it is off.
 */
export async function requireAwakeForPerson(
  machines: Pick<MachineCaller, "status" | "wake">,
  machine: { id: string; name: string; kind?: string | null },
): Promise<MachineStatus> {
  const status = await machines.status(machine.id);
  if (!status || !(await awakeForPerson(machines, status))) {
    throw new MachineOfflineError(machine.name, machine.kind, status?.maintenance);
  }
  return status.online ? status : ((await machines.status(machine.id)) ?? status);
}

interface Pending {
  /** A command of this process's own that outlives its link and nobody else could answer for: `stop` ends it. */
  held?: true;
  /** One that answers a call: its row once the link is gone, for the next process to take it over (`leftCommand`). */
  left?: typeof machineRpc.$inferInsert;
  /** It goes on through a dropped link (`outlivesLink`): a hand-over waits for any other. */
  outlives?: boolean;
  onOutput?: MachineCallOptions["onOutput"];
  /**
   * A `brain.turn`: its run and bridge token, so its frames (events, tool calls) prove it is alive, and its brain, so a
   * fetch of that brain's CLI there (`cli.fetch`, ADR 0228 §6) keeps it alive too. `asker`: the other process running
   * the turn, when it takes the turn's tool frames.
   */
  brain?: { runId: string; token: string; kind?: string; asker?: string };
  /** Restarts the request's inactivity timer (brain turns). */
  touch?(): void;
  settle(frame: Extract<RunnerFrame, { type: "result" }>): void;
  fail(error: Error): void;
}

export interface MachineConnection {
  readonly connectionId: string;
  readonly socket: MachineSocket;
  machineId: string | null;
  orgId: string | null;
  name: string;
  /** The machine's kind (from its hello): an offline error words the workspace's own computer differently. */
  kind: string | null;
  authing: boolean;
  closed: boolean;
  pending: Map<string, Pending>;
  /** When its last frame came (a pong or any other). */
  lastPong: number;
  lastSeenWrite: number;
  openedAt: number;
  helloTimer: ReturnType<typeof setTimeout> | null;
  pingTimer: ReturnType<typeof setInterval> | null;
  /** The runner's protocol (from its hello). */
  protocol: number;
  /** The pause the runner last reported (protocol 9); null = not paused. `by`: who paused it from the apps. */
  pause: { until: string | null; by?: string | null } | null;
}

export interface MachineHubDeps {
  db: Database;
  pubsub: PubSub;
  /** This process (default: random): rows record which replica holds a socket. */
  replicaId?: string;
  heartbeatMs?: number;
  helloTimeoutMs?: number;
  /**
   * Hellos this process works on at once (`MACHINE_HELLOS_AT_ONCE`); the next ones wait in line, holding a socket and no
   * database connection, so a restart's reconnecting computers don't take the whole pool. 0: no cap.
   */
  maxHellos?: number;
  /** How long one waits in line before it is turned away with a spread `retry-after=` (default `HELLO_WAIT_MS`). */
  helloWaitMs?: number;
  /** Another process takes new links (`SHUTDOWN_HANDOVER_MS`): computers' links are handed over, and asked for (`bringHere`). */
  handsOver?: boolean;
  /**
   * Cross-replica callers read the `machine_rpc` row this often for a minute after the pub/sub missed events, and a
   * repeated `mcp.call` reads its first run's row this often. Its signal usually comes first. Tests set it.
   */
  rpcPollMs?: number;
  /** A machine offline this long has its running tasks interrupted (default `TASK_OFFLINE_GRACE_MS`). */
  taskOfflineGraceMs?: number;
  /** A repeated `mcp.call` whose first run is in another process waits this long for its answer (default 30 s). */
  mcpRepeatWaitMs?: number;
  /** How long the process running a turn has to say it took a frame handed to it (default `MCP_TAKE_MS`). */
  mcpTakeMs?: number;
  /** A brain turn with no frame of its own (event, tool call) for this long fails (default `BRAIN_IDLE_TIMEOUT_MS`). */
  brainIdleMs?: number;
  /** A cross-replica caller checks this often that the replica it asked still holds the socket (default 5 s). */
  rpcLivenessMs?: number;
  /** The server sends email: the workspace's own computer, ready after a long wait, is emailed to its owners. */
  readyEmail?: Omit<ReadyEmailDeps, "machines"> | null;
  /** This server's public address: `welcome.publicHost`. */
  publicUrl?: string;
  /** Error reports (ADR 0104): a Cloud computer without Google Chrome goes there. */
  errors?: ErrorReporter;
  /** Opens the proxy a workspace chose for its agents (ADR 0262), sent in `welcome`; none: no proxy is sent. */
  keyWrappers?: KeyWrapper[];
  /** The coding CLIs follow their vendors' releases (`CLI_RELEASES`, ADR 0327); absent: the code's pins only. */
  cliReleases?: CliReleaseSettings;
  log?: { warn(message: string, data?: Record<string, unknown>): void };
}

/**
 * A brain turn that sends nothing of its own for this long has stopped (a hung
 * CLI behind a live socket): it fails instead of keeping the run "working".
 * Every `brain.event`, and every bridge call with the turn's token (a
 * permission prompt polls every few seconds while it waits for a person),
 * restarts it; a long legit turn keeps talking, and one waiting on a tool of
 * ours is alive for as long as that call may take (`toolCallTimeoutMs`). A
 * dropped socket is caught much sooner: its pending requests fail when it
 * closes, is replaced or stops answering pings.
 */
export const BRAIN_IDLE_TIMEOUT_MS = 15 * 60_000;

/** How long a computer may take to send a file in parts. */
export const PUSH_PARTS_TIMEOUT_MS = 14 * 60_000;

/**
 * Default time a request may take: a command's own timeout plus slack; an upload 5.5 minutes, 14 in parts (under the
 * 15 a quiet brain turn has, `BRAIN_IDLE_TIMEOUT_MS`); a pull 10.5 (the
 * runner's own limit is 10, and says why); a brain turn as long as its tool token lives; the rest 2 minutes.
 */
export function requestTimeoutMs(request: MachineRequest) {
  if (request.op === "exec") return (request.timeoutSeconds + 30) * 1000;
  if (request.op === "push") return request.partSize ? PUSH_PARTS_TIMEOUT_MS : 330_000;
  if (request.op === "pull") return 630_000;
  // A clone of a big repository on a slow link: its own deadline plus slack.
  if (request.op === "git.sync") return (Math.max(1, request.timeoutSeconds) + 30) * 1000;
  // A brain turn goes on for as long as it works: what ends a stuck one is its silence (`BRAIN_IDLE_TIMEOUT_MS`).
  // Past its token's life its tools would be refused, so it ends there.
  if (request.op === "brain.turn") return RUN_TOOL_TOKEN_TTL_MS;
  // A Maestro flow (with its recording) runs to its own deadline, at most 10 minutes; a recording to its length; an
  // install pushes a big build over USB.
  if (request.op === "phone.flow") return (Math.min(Math.max(1, request.timeoutSeconds), 600) + 120) * 1000;
  if (request.op === "phone.record") return (Math.min(Math.max(1, request.seconds), 170) + 90) * 1000;
  if (request.op === "phone.install") return 300_000;
  // A simulator's first boot after an Xcode update migrates its data.
  if (request.op === "phone.power") return 180_000;
  if (request.op.startsWith("phone.")) return 60_000;
  return 120_000;
}

/** What a `machine_rpc` reply's error says when its computer's link went, and not the command. */
const RPC_DROPPED: ReadonlySet<string> = new Set(["dropped", "server_stop", "offline"]);
/** How long after a drop `leftCommand` looks for the ask that takes the command over: past a status's age and a look. */
const REASK_WAIT_MS = 5_000;

type RpcReply = { ok: true; data: unknown } | { ok: false; error: { code: string; message: string } };
/** An `exec` as its `machine_rpc` row keeps it for `leftCommand`. */
type ExecAsk = Extract<MachineRequest, { op: "exec" }> & { answers: ExecAnswers };
const pairsMaestri = (request: MachineRequest) => request.op === "maestri" && request.action.kind === "pair";

/** What a tool of the right hand reads when its request would go out under its own id: nothing was sent. */
export const RIGHT_HAND_OWN_ID_MESSAGE =
  "Not done: on a computer you work only in a person's own place, in their private conversation with you, and this can't be done there yet. Say so plainly, or hand it to an agent that has a computer (ask_agent, tell_agent, or create_issue assigned to it). Never ask the person to try again.";

/** The right hand's locked chat turn and what follows it (ADR 0137 §4): all that goes out under its own id. */
export const isLockedTurn = (request: MachineRequest) =>
  request.op === "brain.steer" ||
  request.op === "brain.route" ||
  (request.op === "brain.turn" && request.permissions?.mode === "chat") ||
  (request.op === "brain.warm" && request.voice !== undefined);

/**
 * Requests that start something new on the machine: refused while it is
 * paused (ADR 0036 §6), its workspace isn't active or the agent is held
 * (`standing.ts`).
 * Following running work (a task's output, canceling it), cleaning up and
 * reducing access still go through.
 */
export function isNewWork(request: MachineRequest) {
  switch (request.op) {
    case "maestri":
      return maestriStartsWork(request.action);
    case "task.status":
    case "task.cancel":
    case "task.output":
    case "access.reduce":
    // Its owner turning a tool on from the apps changes the computer, not the agents' work on it.
    case "access.allow":
    // A person's message for a turn already running (live steering).
    case "brain.steer":
    // The owner managing the brains' accounts (ADR 0041) isn't agent work.
    case "account":
    // Ending an agent's desktop, or asking about it (ADR 0058).
    case "desktop.session.stop":
    case "desktop.session.status":
    // Screening a person still in control after a hold or a pause began (ADR 0076).
    case "desktop.text":
    // Letting a phone go (a run ended, its owner pressed Stop).
    case "phone.release":
    // A person pairing a phone with the computer isn't agent work.
    case "phone.pair.start":
    case "phone.pair.code":
    case "phone.pair.status":
    case "phone.pair.cancel":
    // Pausing or resuming the computer itself: a resume must reach a paused one.
    case "pause.set":
    case "limits.set":
    // A person's guide asking the computer to look for a phone, or its owner picking an iPhone on its Wi-Fi.
    case "phone.look":
    case "phone.wifi":
    // Letting go of what an agent kept running (its end, a person's Stop) must reach a paused computer too.
    case "keep.end":
    // A code session's terminals, listed or one closed (ADR 0215 §4): ending a shell reaches a paused computer too.
    case "terminal.list":
    case "terminal.end":
    // Its owner fixing the Mac's Xcode for an iPhone's setup, or opening it there.
    case "xcode.fix":
    case "xcode.open":
    // Repairing an iPhone's test helper (its owner from the apps; an agent's call is refused paused before it's sent).
    case "phone.repair":
    // Starting or shutting down a simulator (a person from the apps; an agent's call is refused paused before it's sent).
    case "phone.power":
    // Its owner looking for, or installing, a coding CLI there.
    case "clis.check":
    case "cli.install":
    // A problem report reads the computer, paused or not.
    case "report.collect":
      return false;
    // A command taken over already runs there.
    case "exec":
      return request.reattach === undefined;
    case "secret":
      return request.action !== "discard" && request.action !== "remove" && request.action !== "activate";
    // Watching a desktop isn't (the runner starts one that isn't running, and it stays on); taking control of it
    // or a terminal is work on it.
    case "stream.open":
      return request.kind === "terminal" || request.mode === "control";
    default:
      return true;
  }
}

/** What the operator says is done to a computer that its next hello ends: a move or a conversion ends by its word. */
const ENDS_AT_HELLO: ReadonlySet<string> = new Set(["restarting", "updating", "host_maintenance"]);

/** A computer whose app predates phones gets no `phone.*` op: it would answer an unknown op. */
const phonesTooOld = (name: string) =>
  new MachineRequestError("unsupported", `The computer ${name} needs an update before agents can use its phones.`);

/** The pause in force (a past `until` is over). */
const pauseActive = (pause: { until: string | null } | null, now = Date.now()) =>
  Boolean(pause && (!pause.until || Date.parse(pause.until) > now));

const pauseOf = (p: RunnerPause | undefined): { until: string | null; by: string | null } | null =>
  p?.paused ? { until: p.until ?? null, by: p.by ?? null } : null;

/**
 * `machine_rpc` rows older than this are deleted (opportunistically), except a brain turn's and a command's that answers
 * a call (`ExecAnswers`), kept this long past their answer.
 */
export const MACHINE_RPC_KEEP_MS = 60 * 60_000;
/** What another process waits to read is written this many times, 2 s apart, before it is given up: about a database restart. */
const RPC_REPLY_TRIES = 60;
/**
 * Replies that are a picture of someone's screen: read once, then blanked, not kept (and backed up) for the hour. What
 * is said in a call (`BrainTurnRequest.voice`) and a pairing code go from their request too.
 */
const SCREEN_PICTURE_OPS: ReadonlySet<MachineOp> = new Set(["browser.picture", "desktop.capture", "browser.capture"]);

/**
 * An `mcp.call`'s answer is kept this long by its `callId` (`machine_mcp_calls`), from when it was given: the runner
 * sends a call cut by a reconnect again within its own timeout (`toolCallTimeoutMs`), and the copy gets the first
 * answer. A call not answered yet keeps its row for as long as its turn's tools work (`RUN_TOOL_TOKEN_TTL_MS`): its
 * command may run for an hour, and without the row a copy would run it again.
 */
export const MCP_CALL_KEEP_MS = 10 * 60_000;

/**
 * A repeated call whose first run is in another process waits this long for its answer: a replica that stops
 * writes it before it closes (`drain`), one that crashed never does. Well inside the bridge's own 6 minutes.
 */
const MCP_REPEAT_WAIT_MS = 30_000;

/**
 * How long the process running a turn has to answer a frame handed to it, or say it works on it: past it, the frame
 * is served where the socket is. It says so every two thirds of this; three times this in silence means it is gone.
 */
const MCP_TAKE_MS = 3_000;
/** For how long a process that took nothing in time is handed nothing more: its frames don't wait for it one by one. */
const MCP_PASS_OVER_MS = 15_000;
/** The most of a frame that goes inside its NOTIFY; the rest of `MAX_NOTIFY_BYTES` is the topic and the ids. */
const MCP_INLINE_BYTES = MAX_NOTIFY_BYTES - 700;

/** Live output of a command another replica asked for: sent this often, this much of it in all, in pieces that fit. */
const RPC_OUTPUT_EVERY_MS = 250;
/** One past what a call shows (`LIVE_OUTPUT_CHARS` in sandbox-tools.ts): the asker sees there was more, and says so. */
const RPC_OUTPUT_CHARS = 64 * 1024 + 1;
/** Fits `MAX_NOTIFY_BYTES` even when every character is one JSON writes in six bytes (an escape, a NUL). */
const RPC_OUTPUT_PIECE = 1_200;

/** How many asks for one run's turns `savedTurn` looks back through: a turn is taken over at most `MAX_TAKEOVERS` times. */
const SAVED_TURN_ROWS = 50;

const MCP_CUT_OFF =
  "This call was cut off before it finished (the server restarted or lost the connection): it may have run in part. Check before doing it again.";

const CUT_OFF = { ok: false as const, error: { code: "bridge.cut_off", message: MCP_CUT_OFF } };

type McpCall = Extract<RunnerFrame, { type: "mcp.call" }>;
type McpList = Extract<RunnerFrame, { type: "mcp.list" }>;

/** A tool frame handed to the process running its turn: the frame itself, or the `machine_rpc` row that holds it. */
interface McpAsk {
  askId: string;
  from: string;
  orgId: string;
  machineId: string;
  frame?: McpCall | McpList;
  frameId?: string;
}

/** What that process says of it: still at it, or `over` (a call's answer is stored). */
interface McpTold {
  over?: boolean;
  /** `mcp.list`: the hash its tools are stored under. */
  tools?: string;
  error?: { code: string; message: string };
}

/**
 * The most of a bridge answer's text that is kept and sent, well inside a frame. The gateway already cut the tool's own
 * result (`MAX_RESULT_CHARS`); what people wrote meanwhile rides after it (`readAtToolBoundary`) and counts as read
 * once handed over, so this never falls on it: it holds several messages of the longest kind.
 */
const MCP_TEXT_CHARS = 1_000_000;

type McpOutcome =
  | { ok: true; text: string; images?: ToolImage[] }
  | { ok: false; error: { code: string; message: string } };

/** What an agent reads where its computer's app is too old to hand it a picture or a PDF the tool returned. */
export const MCP_IMAGES_TOO_OLD =
  "[The picture or PDF this tool returned can't reach you: the agentes.chat app on this computer is too old to pass it on. Tell the person exactly that: updating the app on that computer lets it through.]";
const MCP_IMAGES_TOO_BIG =
  "[The pictures or PDF this tool returned are too big together to pass to this computer at once. Open them one at a time.]";

/** A bridge answer as a runner at `protocol` takes it: pictures and PDFs only from `MCP_IMAGES_PROTOCOL` on. */
export function mcpResultFrame(callId: string, out: McpOutcome, protocol: number) {
  if (!out.ok) return { type: "mcp.result" as const, callId, ok: false as const, error: out.error };
  const images = out.images?.length ? out.images : null;
  const note =
    images && protocol < MCP_IMAGES_PROTOCOL
      ? MCP_IMAGES_TOO_OLD
      : // A frame past the runner's limit is dropped there unread: the call would only time out.
        images && images.reduce((n, i) => n + i.data.length, Buffer.byteLength(out.text)) > MAX_FRAME_BYTES - 64 * 1024
        ? MCP_IMAGES_TOO_BIG
        : null;
  if (note) return { type: "mcp.result" as const, callId, ok: true as const, text: `${out.text}\n${note}` };
  return {
    type: "mcp.result" as const,
    callId,
    ok: true as const,
    text: out.text,
    ...(images
      ? { images: images.map(({ mediaType, data, name }) => ({ mediaType, data, ...(name ? { name } : {}) })) }
      : {}),
  };
}

/** After our own server stops, a computer still away this long has its running tasks interrupted. */
export const SERVER_STOP_TASK_GRACE_MS = 10 * 60_000;

/** What missions plug into the hub (ADR 0029): the `agentes` MCP calls of their tasks, and a machine coming back. */
export interface MachineMissionHooks {
  mcp?(machineId: string, frame: Extract<RunnerFrame, { type: "mcp.call" }>): Promise<McpOutcome>;
  /**
   * The answer of a call whose process is gone, from the command it left running (`leftCommand`). Null: it can't be
   * finished from that alone.
   */
  mcpLeft?(
    machineId: string,
    frame: Extract<RunnerFrame, { type: "mcp.call" }>,
    left: LeftCommand,
  ): Promise<McpOutcome | null>;
  /** `mcp.list` (protocol 8, ADR 0032): the tools of the token's run or task. */
  mcpList?(
    machineId: string,
    frame: Extract<RunnerFrame, { type: "mcp.list" }>,
  ): Promise<{ ok: true; tools: McpToolInfo[] } | { ok: false; error: { code: string; message: string } }>;
  /**
   * The workspace's tools need the process that holds the computers' sockets (what they start comes back to that
   * process's memory): its turns' calls aren't handed to the process running the turn.
   */
  callsStayHere?(orgId: string): Promise<boolean>;
  online?(machineId: string): Promise<void>;
  /** The phones a computer reports changed (one came, went, got ready or was let go): its phones as stored now. */
  phonesChanged?(machine: { id: string; orgId: string }, phones: MachinePhoneRow[]): Promise<void>;
  /** Starts what may start in the machine's queue of mission tasks (ADR 0044; a resumed item waits there). */
  queue?(machineId: string): Promise<unknown>;
  /** `room.freed`: the run first in this computer's line for room asks again now. */
  roomFreed?(machineId: string): Promise<void>;
}

/**
 * What the agent browser's live view plugs into the hub (ADR 0040 §7): the
 * runner's frames of the sockets held here, never stored, and a socket
 * closing (its viewers retry).
 */
export interface MachineBrowserHooks {
  frame?(machineId: string, frame: Extract<RunnerFrame, { type: "browser.frame" }>): void;
  streamEnded?(machineId: string, frame: Extract<RunnerFrame, { type: "browser.stream.ended" }>): void;
  /** Where the agent's pointer goes on the page (ADR 0040 §7.2): to whoever watches; the newest kept in memory. */
  pointer?(machineId: string, frame: Extract<RunnerFrame, { type: "browser.pointer" }>): void;
  /** The same on its desktop (ADR 0062): to whoever has that screen open. */
  desktopPointer?(machineId: string, frame: Extract<RunnerFrame, { type: "desktop.pointer" }>): void;
  /** The computer starts the desktop for one of its streams first (`stream.starting`). */
  streamStarting?(machineId: string, streamId: string): void;
  /** This socket's computer is asked to end a desktop (`desktop.session.stop`), named by its screen's id. */
  desktopStopped?(machineId: string, screenId: string): void;
  closed?(machineId: string): void;
  /** Whether someone here has a live view of this computer open (a browser, a desktop, a terminal, a phone). */
  watched?(machineId: string): boolean;
  /** A runner on protocol 12+ said hello here: what it should know again (open handoffs). */
  connected?(machineId: string): void;
}

/**
 * Default `maxHellos`: a hello's dozen sequential queries hold one database connection at a time, so 16 leaves room
 * in a pool of 20 (`DATABASE_POOL_MAX`'s default) for the rest of the process.
 */
export const MAX_HELLOS_AT_ONCE = 16;
/**
 * How long a hello waits in line for a slot, and how many wait at most: a computer turned away stays offline for tens of
 * seconds, one in line for the moment those before it take. Well under the runner's own wait for a `welcome` (60 s).
 */
export const HELLO_WAIT_MS = 20_000;
const HELLOS_WAITING_MAX = 2_000;

/** 2 to 10 seconds: computers turned away together don't all come back in the same second. */
export const helloRetryAfterSeconds = (random = Math.random) => 2 + Math.floor(random() * 9);

/** How often a cross-replica caller reads its request's row while the pub/sub delivers (its signal wakes it first). */
export const RPC_QUIET_POLL_MS = 5_000;
/** For how long after the pub/sub missed events (`listenResumedTopic`) callers read it every `rpcPollMs` instead. */
const RPC_TROUBLED_MS = 60_000;
/** A link is handed over at someone's asking only once it was up this long: a computer moves at most once in it. */
export const HANDOVER_EVERY_MS = 60_000;
/** How long a live view waits for its computer's link to come here (`bringHere`). */
export const BRING_WAIT_MS = 5_000;
/** Of that, how long the process holding the link waits for a request that would be cut: the rest is for the dial. */
const BRING_BUSY_MS = 3_000;
/** How often a hand-over looks again at the computers whose requests it waits for. */
const HANDOVER_LOOK_MS = 50;
/** `status` reads a computer's row at most this often. */
const STATUS_ROW_MS = 2_000;

/** Whether its runner goes on with a request when the link drops, for whoever asked to take over on the next one. */
const outlivesLink = (request: MachineRequest, protocol: number) =>
  request.op === "exec"
    ? "hold" in request && protocol >= HELD_EXEC_PROTOCOL
    : request.op === "brain.turn" && protocol >= HELD_TURN_PROTOCOL;

/** The next link to hand over: of the workspace with most left, and not of `last` while there is another. */
function nextToGo(conns: MachineConnection[], last: string | null) {
  const left = new Map<string | null, number>();
  for (const { orgId } of conns) left.set(orgId, (left.get(orgId) ?? 0) + 1);
  const size = (c: MachineConnection) => (c.orgId === last ? 0 : (left.get(c.orgId) ?? 0));
  return conns.reduce<MachineConnection | null>((best, c) => (best && size(best) >= size(c) ? best : c), null);
}

export function createMachineHub(deps: MachineHubDeps) {
  const { db, pubsub } = deps;
  const replicaId = deps.replicaId ?? crypto.randomUUID();
  const heartbeatMs = deps.heartbeatMs ?? HEARTBEAT_MS;
  const helloTimeoutMs = deps.helloTimeoutMs ?? HELLO_TIMEOUT_MS;
  const maxHellos = deps.maxHellos ?? MAX_HELLOS_AT_ONCE;
  /** Hellos holding a slot, by computer: one at a time each, so one token looping hellos can't hold them all. */
  const helloing = new Map<string, MachineConnection>();
  /** Hellos in line for a slot, the first to come first. `go`: it has one now, or never will. */
  const inLine = new Map<string, { conn: MachineConnection; go: (slot: boolean) => void }>();
  const nextInLine = () => {
    for (const [id, { conn, go }] of inLine) {
      if (helloing.size >= maxHellos) return;
      inLine.delete(id);
      if (!conn.closed) helloing.set(id, conn);
      go(!conn.closed);
    }
  };
  const endHello = (conn: MachineConnection) => {
    for (const [id, c] of helloing) if (c === conn) helloing.delete(id);
    nextInLine();
  };
  /** A slot for this computer's hello, now or in its turn; false: it already has one, or waited too long. */
  const helloSlot = (machineId: string, conn: MachineConnection): boolean | Promise<boolean> => {
    // It may have hung up while its token was read.
    if (conn.closed || helloing.has(machineId) || inLine.has(machineId)) return false;
    if (helloing.size < maxHellos) {
      helloing.set(machineId, conn);
      return true;
    }
    if (inLine.size >= HELLOS_WAITING_MAX) return false;
    return new Promise((resolve) => {
      const late = setTimeout(() => {
        inLine.delete(machineId);
        resolve(false);
      }, deps.helloWaitMs ?? HELLO_WAIT_MS);
      const go = (slot: boolean) => {
        clearTimeout(late);
        resolve(slot);
      };
      inLine.set(machineId, { conn, go });
    });
  };
  /** This process takes no more computers: the ones in line go to the next one at once. */
  const clearLine = () => {
    for (const [id, { go }] of inLine) {
      inLine.delete(id);
      go(false);
    }
  };
  /** Hellos turned away busy since the last `takeBusyHellos`: admission throttling, told apart from computers down. */
  let busyHellos = 0;
  const rpcPollMs = deps.rpcPollMs ?? 500;
  // While the pub/sub delivers, the reply's signal wakes a cross-replica caller: its own read of the row only backs a
  // lost NOTIFY up, so it can wait. Once the pub/sub says events were missed, every caller reads at once, then often.
  const rpcQuietPollMs = deps.rpcPollMs ?? RPC_QUIET_POLL_MS;
  const rpcReplyRetryMs = deps.rpcPollMs ?? 2_000;
  let rpcTroubledUntil = 0;
  // ponytail: per process; another replica's change to a computer shows here within STATUS_ROW_MS.
  const statusRows = new TtlCache<MachineRow | null>(STATUS_ROW_MS);
  const rpcWaiting = new Set<() => void>();
  pubsub.subscribe(listenResumedTopic, () => {
    rpcTroubledUntil = Date.now() + RPC_TROUBLED_MS;
    for (const wake of rpcWaiting) wake();
  });
  const taskOfflineGraceMs = deps.taskOfflineGraceMs ?? TASK_OFFLINE_GRACE_MS;
  const mcpRepeatWaitMs = deps.mcpRepeatWaitMs ?? MCP_REPEAT_WAIT_MS;
  const brainIdleMs = deps.brainIdleMs ?? BRAIN_IDLE_TIMEOUT_MS;
  const rpcLivenessMs = deps.rpcLivenessMs ?? 5000;
  // The holder closes a silent socket by four heartbeats; its last write may be a heartbeat and a write's gap older.
  const holderSilentMs = 5 * heartbeatMs + Math.min(40_000, heartbeatMs * 1.6);
  /** Sockets on this replica, by machine id. */
  const local = new Map<string, MachineConnection>();
  /** Cross-replica requests this replica is running, to cancel them. */
  const running = new Map<string, AbortController>();
  /** `mcp.call`s this process answers, by machine and `callId`: a copy sent here waits on the same answer. */
  const mcpCalls = new Map<string, Promise<McpOutcome>>();
  /** The same for the `mcp.call`s handed to the process running their turn. */
  const mcpElsewhere = new Map<string, Promise<McpOutcome>>();
  /** Commands waiting here for their computer, to be asked for again (`callCommandThroughDrops`). */
  const waiting = new Set<{ callId: string; over: boolean }>();
  /** Frames handed over and not over yet: who hears what the other process says of each. */
  const handed = new Map<string, (told: McpTold) => void>();
  const passedOver = new TtlCache<true>(MCP_PASS_OVER_MS);
  /** Tool lists by their hash, as JSON: a run asks for its own again and again, and it seldom changes. */
  const toolLists = new TtlCache<string>(5 * 60_000, 300);
  const mcpTakeMs = deps.mcpTakeMs ?? MCP_TAKE_MS;
  let lastCleanup = 0;
  /** `stop()` ran: every socket closing from now on is our own stop, not the computer's drop. */
  let stopping = false;
  /** `handOverLinks()` ran: the computers belong on another process from now on. */
  let leaving = false;
  /**
   * New links go to another process: this one is about to stop, or a link asked over (`bringHere`) didn't come. None is
   * asked over until a computer dials here again, or each would only drop and dial back to where it was.
   */
  let dialsElsewhere = false;
  /** Links on their way here (`bringHere`), until they are here or refused. */
  const bringing = new Map<string, ReturnType<typeof Promise.withResolvers<boolean>>>();
  /** When a ping timer last fired late: this process's event loop was busy, so pongs may be sitting unread. */
  let loopLateAt = 0;
  const subscriptions: Unsubscribe[] = [];
  let hooks: MachineMissionHooks = {};
  let browserHooks: MachineBrowserHooks = {};
  const releases = cliReleaseRows(db);
  /** The pin list its runner fetches the coding CLIs by (ADR 0228 §6, ADR 0327): a new pin needs no new runner. */
  const sendPins = async (conn: MachineConnection) => {
    if (conn.protocol < CLI_COPIES_PROTOCOL) return;
    // An older runner would take a lower pin it is sent later: it gets the code's pins alone, as it always did.
    const follows = deps.cliReleases?.on && conn.protocol >= CLI_RELEASES_PROTOCOL;
    // Unread, nothing is sent: the runner keeps the list it was sent last.
    const rows = follows ? await releases.rows().catch(() => null) : [];
    if (!rows) return;
    const { pins, released } = effectivePins(rows, deps.cliReleases);
    send(conn, { type: "clis.pins", pins: pins as unknown as Record<string, unknown>, released });
  };

  const sendText = (conn: MachineConnection, text: string) => {
    if (conn.closed) return;
    try {
      conn.socket.send(text);
    } catch {
      // A socket that broke is cleaned up by its close.
    }
  };
  const send = (conn: MachineConnection, frame: ServerFrame) => {
    if (!conn.closed) sendText(conn, JSON.stringify(frame));
  };

  const refuse = (
    conn: MachineConnection,
    reason: Extract<ServerFrame, { type: "refused" }>["reason"],
    message: string,
    code: number,
  ) => {
    send(conn, { type: "refused", reason, message });
    try {
      conn.socket.close(code, reason);
    } catch {}
  };

  const markOffline = async (conn: MachineConnection, serverStop: boolean, close: MachineClose) => {
    const machineId = conn.machineId as string;
    const disconnect: schema.MachineDisconnect = {
      connectedAt: new Date(conn.openedAt).toISOString(),
      at: new Date().toISOString(),
      code: close.code,
      reason: close.reason.slice(0, 120),
    };
    const [row] = await db
      .update(machines)
      .set({
        online: false,
        connectedReplica: null,
        // Its last sign of life is its last pong (`last_seen_at` is written at most every 40 s while it is up).
        lastSeenAt: new Date(conn.lastPong),
        disconnects: sql`jsonb_path_query_array(${JSON.stringify([disconnect])}::jsonb || ${machines.disconnects}, ${`$[0 to ${MACHINE_DISCONNECTS_KEPT - 1}]`}::jsonpath)`,
        updatedAt: new Date(),
      })
      .where(and(eq(machines.id, machineId), eq(machines.connectedReplica, replicaId)))
      .returning({ orgId: machines.orgId });
    if (!row) return false;
    // Handed over, it is back in about a second: the apps hear it only if it isn't (`statusOnly` below).
    if (close !== SERVER_HANDOVER_CLOSE) {
      await publishMachineStatus(pubsub, row.orgId ?? conn.orgId, machineId, false);
    }
    // Its running tasks become interrupted if it isn't back after the grace (any replica's worker runs it).
    // Our own stop: the runner dials the next server by itself and its tasks run on meanwhile, so only one
    // still away after a long backstop has them interrupted; it shows as an outage after the usual grace.
    // One check per machine per grace window, however often it flaps: due at the end of the window after the
    // one it closed in, so every close still gets at least a full grace (at most two).
    const later = (ms: number, statusOnly: boolean) => {
      const runAt = ms > 0 ? (Math.floor(Date.now() / ms) + 2) * ms : Date.now();
      return enqueue(db, {
        orgId: row.orgId,
        kind: "machine.tasks_offline",
        payload: statusOnly ? { machineId, statusOnly } : { machineId },
        dedupeKey: `machine.tasks_offline:${machineId}:${statusOnly ? "status:" : ""}${runAt}`,
        runAt: new Date(runAt),
      }).catch(() => undefined);
    };
    if (serverStop) await later(taskOfflineGraceMs, true);
    await later(serverStop ? SERVER_STOP_TASK_GRACE_MS : taskOfflineGraceMs, false);
    // Still away a while later: who configures the workspace hears it (`computer_down`).
    await queueDownChecks(db, row.orgId, machineId, new Date(disconnect.at)).catch(() => undefined);
    return true;
  };

  /** Starts a task through this socket (resuming one after an interruption); not in a paused workspace or for a held agent. */
  const localStarter =
    (conn: MachineConnection): LocalTaskStarter =>
    (input) => {
      const call: TaskCall = async (_machineId, request) => {
        if (conn.orgId) await assertCanWork(db, conn.orgId, input.agent.id);
        return callLocal(conn, await outgoing(conn.orgId, request, conn.protocol, conn.machineId));
      };
      return startMachineTask({ db, pubsub, call }, input);
    };

  /** `task.done`: persisted (and the conversation woken), then acknowledged so the runner stops re-sending it. */
  async function taskDone(conn: MachineConnection, frame: Extract<RunnerFrame, { type: "task.done" }>) {
    const machineId = conn.machineId as string;
    if (frame.interrupted) {
      const row = await getTask(db, frame.taskId);
      if (row && row.machineId === machineId) {
        // A mission item's resume waits in the mission's queue (ADR 0044): walked in the background (like
        // `hooks.online`), so the ack never waits for other tasks to start.
        const queue = hooks.queue;
        const startQueued = queue
          ? async (id: string) => {
              void queue(id).catch(() => undefined);
            }
          : undefined;
        await settleInterruptedTask({ db, pubsub, start: localStarter(conn), startQueued }, row, frame);
      }
    } else {
      await applyTaskDone({ db, pubsub }, machineId, frame);
    }
    send(conn, { type: "task.ack", taskId: frame.taskId });
  }

  /**
   * A hello that fails on our side (the database away a moment) closes the socket without a refusal: a
   * `refused` frame would stop the runner for good, a plain close makes it dial again.
   */
  async function hello(conn: MachineConnection, frame: Extract<RunnerFrame, { type: "hello" }>) {
    try {
      await accept(conn, frame);
    } catch (error) {
      deps.log?.warn("runner hello failed", { machineId: conn.machineId, error: String(error) });
      try {
        conn.socket.close(1011, "server error");
      } catch {}
      await closeConn(conn, { code: 1011, reason: "server error" }).catch(() => undefined);
    } finally {
      endHello(conn);
    }
  }

  /**
   * ADR 0133: the computer's runner drives its own Google Chrome now and found none (one that updated itself, say),
   * nor could fetch Chrome for Testing instead (protocol 101), so its agents' browsers fail until someone installs it. The Cloud's computers are ours to fix: an error report.
   * Elsewhere, with the browser on, the person who can install it hears it once. The agent also says so when it
   * tries.
   */
  async function chromeWentMissing(
    machine: Pick<MachineRow, "id" | "orgId" | "name" | "kind" | "pairedByUserId" | "os">,
    browserOn: boolean,
  ) {
    if (machine.kind === "managed") {
      deps.errors?.capture(new Error("Google Chrome failed an agent's browser (missing)"), {
        org_id: machine.orgId,
        machine_id: machine.id,
        os: machine.os,
        browser_failure: "missing",
        reason: "agentes.chat found no Google Chrome on this computer.",
      });
      return;
    }
    if (!browserOn) return;
    await notifyComputerNoChrome({ db, pubsub }, machine, new Date());
  }

  async function accept(conn: MachineConnection, frame: Extract<RunnerFrame, { type: "hello" }>) {
    if (conn.machineId || conn.authing) return;
    conn.authing = true;
    /** Its proxy still sends here. No `retry-after=`: the runner's own backoff takes it elsewhere, slower each time. */
    const leaves = () => {
      if (!leaving && !stopping) return false;
      const { code, reason } = leaving ? SERVER_HANDOVER_CLOSE : SERVER_STOP_CLOSE;
      try {
        conn.socket.close(code, reason);
      } catch {}
      return true;
    };
    const heardAt = new Date();
    if (frame.protocol < MIN_RUNNER_PROTOCOL) {
      return refuse(
        conn,
        "outdated",
        "This version of agentes.chat is too old. Install the latest one.",
        MACHINE_CLOSE.outdated,
      );
    }
    const badToken = () =>
      refuse(
        conn,
        "invalid_token",
        "This computer's token isn't valid. It may have been removed. Pair it again.",
        MACHINE_CLOSE.invalidToken,
      );
    let machine = await authenticateMachine(db, frame.token);
    if (!machine) return badToken();
    // The slot is taken past the token's one indexed read, so a bad token never holds one.
    const slot = maxHellos === 0 || helloSlot(machine.id, conn);
    if (slot !== true && (await slot)) {
      // Read again: it may have changed, or been removed, while this one stood in line.
      machine = await authenticateMachine(db, frame.token);
      if (!machine) return badToken();
    } else if (slot !== true) {
      if (conn.closed || leaves()) return;
      busyHellos++;
      // Parsed by `retryAfterFromReason` (`@agenteschat/client` lib/backoff.ts): the runner waits it out, spread further.
      try {
        conn.socket.close(MACHINE_CLOSE.busy, `busy; retry-after=${helloRetryAfterSeconds()}`);
      } catch {}
      return;
    }
    // Protocol 9: a runner that says nothing about the pause isn't paused.
    const reported =
      frame.protocol >= PAUSE_PROTOCOL ? await memberPause(db, machine.orgId, pauseOf(frame.paused)) : null;
    if (conn.closed || leaves()) return;
    if (conn.helloTimer) clearTimeout(conn.helloTimer);
    conn.helloTimer = null;
    conn.machineId = machine.id;
    conn.orgId = machine.orgId;
    conn.name = machine.name;
    conn.kind = machine.kind;
    conn.protocol = frame.protocol;
    conn.pause = reported;
    dialsElsewhere = false;
    const old = local.get(machine.id);
    local.set(machine.id, conn);
    if (old && old !== conn) {
      refuse(old, "replaced", "Another copy of agentes.chat connected for this computer.", MACHINE_CLOSE.replaced);
      // Its requests end now, not when (if ever) the dead socket's close arrives: a runner that restarted
      // mid-request lost them all (its requests die with its session).
      await closeConn(old, { code: MACHINE_CLOSE.replaced, reason: "replaced" });
    }
    const now = new Date();
    // Protocol 19: the own sign-ins' usage it knows, over the last known (a runner that just started knows none).
    const ownUsage = {
      ...(machine.executors?.ownUsage ?? {}),
      ...ownUsageSwitched(frame.ownUsage ?? {}, machine.ownCreditsOn),
    };
    // In single-user mode the agents' own code runs as the runner's user and can send any hello: system mode
    // is believed only from a computer's first hello, and from one that has said so ever since.
    const system = frame.mode === "system" && (machine.lastSeenAt === null || machine.executors?.mode === "system");
    // A runner whose self-check hasn't finished (it just started) lists neither `cli_login` nor a reason: the last
    // reason stands until a check passes, so a restart doesn't report the same failure again.
    const loginBlocked =
      frame.claudeLoginBlocked ??
      (frame.claudeLoginMethods?.includes("cli_login") ? undefined : machine.executors?.claudeLoginBlocked);
    // Back from an outage its people were told of: they hear it, with what waited, before those runs go on.
    await noticeComputerBack({ db, pubsub }, machine).catch((error) =>
      deps.log?.warn("computer back notice failed", { machineId: machine.id, error: String(error) }),
    );
    const nextHostName =
      machine.kind === "host" &&
      frame.hostname &&
      (!machine.name || (machine.hostname !== "" && machine.name === cleanMachineName(machine.hostname)))
        ? cleanMachineName(frame.hostname)
        : "";
    // What it says now decides whether it lends (ADR 0237): a server box borrows unless its owner turned lending on.
    const said = {
      ...machine,
      os: frame.os,
      protocol: frame.protocol,
      executors: frame.app ? { app: true as const } : {},
    };
    const lendOff = lendsOffAtHello(said);
    await db
      .update(machines)
      .set({
        online: true,
        ...(lendOff ? { egressShare: false } : {}),
        egress: null,
        connectedReplica: replicaId,
        lastSeenAt: now,
        // Awake: whatever put it in standby is over (ADR 0161).
        standbyAt: null,
        wakeWantedAt: null,
        // A lender back (its app restarted, its network changed) is tried afresh: runs waiting on its stall resume as
        // it reconnects (`online`), and a stale mark would hold them again.
        egressStalledAt: null,
        // Back from a restart, an update or its server's trouble: it is over, whatever the operator says next (ADR 0257).
        ...(machine.maintenance && ENDS_AT_HELLO.has(machine.maintenance.kind)
          ? { movingAt: null, maintenance: null }
          : {}),
        ...(nextHostName && nextHostName !== machine.name ? { name: nextHostName } : {}),
        hostname: frame.hostname,
        os: frame.os,
        arch: frame.arch,
        runnerVersion: frame.version,
        protocol: frame.protocol,
        workspace: frame.workspace,
        execAllowed: frame.exec,
        // Protocol 7: which coding CLIs it has (an older runner says nothing: kept as unknown).
        // Protocol 12: whether it can run the agent browser (ADR 0040), kept with what it found; protocol 18:
        // the same for the agents' desktops and the terminal, and whether each agent is its own OS user (ADR 0058);
        // protocol 21: whether agents can use their desktops (ADR 0062); protocol 50: which Claude sign-ins for all
        // agents it can make (an older runner says nothing: `claudeLoginMethodsOf` reads that); protocol 80: a Windows
        // computer's build.
        ...(frame.executors ||
        frame.browser ||
        frame.desktop ||
        frame.terminal ||
        frame.desktopUse ||
        frame.apps ||
        frame.claudeLoginMethods ||
        frame.toolchains ||
        frame.clis ||
        frame.windowsBuild ||
        frame.app ||
        frame.permissions ||
        frame.workersFailed
          ? {
              executors: {
                // A runner that hasn't looked yet leaves the CLIs out: the last ones stored stand.
                ...(frame.executors
                  ? { ...stampSignOuts(machine.executors, frame.executors, now), detectedAt: now.toISOString() }
                  : storedExecutors(machine.executors)),
                ...(frame.browser ? { browser: frame.browser } : {}),
                ...(frame.desktop ? { desktop: frame.desktop } : {}),
                ...(frame.terminal ? { terminal: frame.terminal } : {}),
                ...(frame.desktopUse ? { desktopUse: frame.desktopUse } : {}),
                // ADR 0258: whether agents can use the person's apps there.
                ...(frame.apps ? { apps: frame.apps } : {}),
                // ADR 0228 §6: what its runner fetches by itself, and where each fetch stands since it started.
                ...(frame.clis ? { copies: frame.clis } : {}),
                ...(system ? { mode: "system" as const } : {}),
                ...(frame.windowsBuild ? { windowsBuild: frame.windowsBuild } : {}),
                ...(frame.claudeLoginMethods ? { claudeLoginMethods: frame.claudeLoginMethods } : {}),
                ...(loginBlocked ? { claudeLoginBlocked: loginBlocked } : {}),
                ...(frame.authEgressGroup ? { authEgressGroup: true as const } : {}),
                ...(frame.app ? { app: true as const } : {}),
                // The OS permissions its agents' work waits on: kept in memory there, so a hello says them all.
                ...(frame.permissions ? { permissions: frame.permissions } : {}),
                ...(frame.workersFailed ? { workersFailed: frame.workersFailed } : {}),
                ...(Object.keys(ownUsage).length > 0 ? { ownUsage } : {}),
                // A runner whose probe hasn't finished says none: the last ones stored stand.
                ...((frame.toolchains ?? machine.executors?.toolchains)
                  ? { toolchains: { ...(frame.toolchains ?? machine.executors?.toolchains) } }
                  : {}),
              },
            }
          : {}),
        paused: conn.pause !== null,
        pausedUntil: conn.pause?.until ? new Date(conn.pause.until) : null,
        pausedByUserId: conn.pause?.by ?? null,
        // Protocol 10: what the machine allows (an older runner reports nothing: unknown).
        access: frame.access ?? null,
        // Protocol 22: its size (an older runner says nothing: kept, unknown if it never did). Its model and kind of
        // box are read in the background there, so a hello sent before they land keeps the last ones said.
        ...(frame.size
          ? { size: { model: machine.size?.model, formFactor: machine.size?.formFactor, ...frame.size } }
          : {}),
        updatedAt: now,
      })
      .where(eq(machines.id, machine.id));
    if (nextHostName) conn.name = nextHostName;
    // An older socket for this machine on another replica (the runner came back elsewhere) is dropped there.
    await pubsub
      .publish(MACHINE_CONTROL_TOPIC, {
        type: "machine.connected",
        machineId: machine.id,
        replicaId,
        connectionId: conn.connectionId,
      })
      .catch(() => undefined);
    // ADR 0237 amendment 2026-11-27 c: a borrowing computer hears whether its workspace uses only lent internet.
    const relays = machine.kind === "managed" && frame.protocol >= EGRESS_SHARE_PROTOCOL;
    const proxies =
      machine.kind !== "managed" &&
      frame.protocol >= EGRESS_PROXY_PROTOCOL &&
      borrowsInternet({ ...said, egressShare: machine.egressShare && !lendOff });
    const egressOnly =
      (relays || proxies) && frame.protocol >= EGRESS_ONLY_PROTOCOL
        ? usesOnlyLent(db, machine.orgId).catch(() => false)
        : false;
    // Protocol 13 (ADR 0041): the accounts of the computer brains on it (an older runner says nothing: kept).
    // Stored before `welcome`: what the runner found since `hello` comes once it is welcomed (`accounts.changed`)
    // and must land after this older list, never under it.
    const removed =
      frame.protocol >= ACCOUNTS_PROTOCOL && frame.accounts
        ? await syncMachineAccounts({ db, pubsub }, machine.orgId, machine.id, frame.accounts, { hello: true }).catch(
            (error) => {
              deps.log?.warn("account sync failed", { machineId: machine.id, error: String(error) });
              return [];
            },
          )
        : [];
    conn.lastSeenWrite = Date.now();
    conn.lastPong = Date.now();
    // The workspace's (or this computer's own) proxy for its agents (ADR 0262): before a lent internet.
    const proxy =
      frame.protocol >= CUSTOM_PROXY_PROTOCOL && deps.keyWrappers
        ? await proxyForMachine({ db, keyWrappers: deps.keyWrappers }, machine).catch(() => null)
        : null;
    send(conn, {
      type: "welcome",
      machineId: machine.id,
      name: nextHostName || machine.name,
      heartbeatMs,
      mcpOnce: true,
      observeEgress: machine.kind === "managed",
      ...(relays ? { egressRelay: true } : {}),
      // Without the Cloud's guard (ADR 0237, self-hosted servers): its agents' programs use its loopback proxy.
      ...(proxies ? { egressProxy: true } : {}),
      ...((await egressOnly) ? { egressOnly: true } : {}),
      ...(deps.publicUrl ? { publicHost: new URL(deps.publicUrl).hostname } : {}),
      ...(proxy ? { proxy } : {}),
    });
    bringing.get(machine.id)?.resolve(true);
    if (lendOff) {
      await resolveNotifications({ db, pubsub }, machine.orgId, { groupKey: internetSharedGroup(machine.id) }).catch(
        (error) => deps.log?.warn("lending notice resolve failed", { machineId: machine.id, error: String(error) }),
      );
    }
    // Pings start with `welcome` (the runner's watchdog starts there), not after the slower work below.
    startPings(conn);
    await sendPins(conn);
    // The workspace's own computer (ADR 0056 §10): ready on its first hello, with its agents, before they are listed.
    const readyEmail = deps.readyEmail ? { ...deps.readyEmail, machines: hub } : null;
    await onManagedMachineHello({ db, pubsub, readyEmail }, machine).catch((error) =>
      deps.log?.warn("managed machine hello failed", { machineId: machine.id, error: String(error) }),
    );
    await ownNearLimit({ db, pubsub }, machine, machine.executors?.ownUsage ?? {}, ownUsage);
    if (frame.browser?.chromeMissing && !machine.executors?.browser?.chromeMissing) {
      await chromeWentMissing({ ...machine, os: frame.os }, frame.access?.tools.browser === true).catch((error) =>
        deps.log?.warn("missing Chrome notice failed", { machineId: machine.id, error: String(error) }),
      );
    }
    // Claude's own login for all agents runs on whatever Claude CLI is installed: a self-check that starts failing
    // (or fails for a new reason) is how a CLI that changed shows up. Once per reason, however often it reconnects.
    if (frame.claudeLoginBlocked && frame.claudeLoginBlocked !== machine.executors?.claudeLoginBlocked) {
      deps.errors?.capture(
        new Error(`Claude's login for all agents failed the computer's self-check: ${frame.claudeLoginBlocked}`),
        {
          org_id: machine.orgId,
          machine_id: machine.id,
          machine_kind: machine.kind,
          runner_version: frame.version,
          runner_protocol: frame.protocol,
        },
      );
    }
    // Protocol 9: the agents that use this computer, for the desktop app.
    if (frame.protocol >= PAUSE_PROTOCOL) await sendAgents(conn);
    if (frame.protocol >= BROWSER_PROTOCOL) browserHooks.connected?.(machine.id);
    await publishMachineStatus(pubsub, machine.orgId, machine.id, true);
    if (frame.protocol >= PAUSE_PROTOCOL) {
      await publishMachineUpdated(pubsub, machine.orgId, machine.id, {
        paused: await pauseForApps(db, machine.orgId, conn.pause),
        access: true,
      });
    }
    removeAccounts(conn, removed);
    // The slot ends with this server's own work: what follows may wait on the runner's answer.
    endHello(conn);
    if (frame.protocol >= TASKS_PROTOCOL) {
      await reconcileMachineTasks({ db, pubsub, start: localStarter(conn) }, machine.id, frame.tasks ?? []).catch(
        (error) => deps.log?.warn("task reconcile failed", { machineId: machine.id, error: String(error) }),
      );
    }
    if (frame.protocol >= PHONES_PROTOCOL && frame.phones) await phonesReported(machine, frame.phones);
    // ADR 0176: what it holds now, against what people see (not in this frame's path: it may call the computer).
    const holdCall = (<Op extends "keep.start" | "keep.end">(_: string, request: Extract<MachineRequest, { op: Op }>) =>
      callLocal(conn, request)) as Parameters<typeof reconcileHolds>[0]["call"];
    queueMicrotask(
      () =>
        void reconcileHolds(
          { db, pubsub, call: frame.protocol >= KEEP_RUNNING_PROTOCOL ? holdCall : null },
          machine.id,
          frame.holds,
          heardAt,
        ).catch((error) => deps.log?.warn("hold reconcile failed", { machineId: machine.id, error: String(error) })),
    );
    // Missions on this machine: queued messages and `.agentes/` files go out now (not in this frame's path).
    if (hooks.online) {
      const online = hooks.online;
      queueMicrotask(
        () =>
          void online(machine.id).catch((error) =>
            deps.log?.warn("mission reconnect failed", { machineId: machine.id, error: String(error) }),
          ),
      );
    }
  }

  /** `hello.phones` and `phones.changed`: stored, told to the org, and to whatever waits for a phone there. */
  async function phonesReported(machine: Pick<MachineRow, "id" | "orgId" | "pairedByUserId">, reported: RunnerPhone[]) {
    const phones = await syncMachinePhones(db, machine, reported).catch((error) => {
      deps.log?.warn("phone sync failed", { machineId: machine.id, error: String(error) });
      return null;
    });
    if (!phones) return;
    await publishDevicesChanged(pubsub, machine.orgId);
    const changed = hooks.phonesChanged;
    if (!changed) return;
    queueMicrotask(
      () =>
        void changed({ id: machine.id, orgId: machine.orgId }, phones).catch((error) =>
          deps.log?.warn("phones hook failed", { machineId: machine.id, error: String(error) }),
        ),
    );
  }

  /**
   * Accounts whose row is a tombstone (removed while the computer was off, or
   * their person left) that the runner still has: signed out and deleted
   * there now, then the row goes. A failure leaves it for the next hello.
   */
  function removeAccounts(conn: MachineConnection, refs: MachineAccountRef[]) {
    const { machineId, orgId } = conn;
    if (!machineId || !orgId) return;
    for (const ref of refs) {
      void callLocal(conn, { op: "account", action: "remove", kind: ref.kind, accountId: ref.id })
        .then(() => forgetRemovedAccount(db, orgId, ref.id))
        .catch((error) => deps.log?.warn("account removal failed", { machineId, error: String(error) }));
    }
  }

  /** The `agents` frame (protocol 9): the org's agents pointed at this machine. */
  async function sendAgents(conn: MachineConnection) {
    if (!conn.machineId || !conn.orgId || conn.protocol < PAUSE_PROTOCOL) return;
    const agents = await machineAgents(db, conn.orgId, conn.machineId).catch(() => null);
    if (!agents) return;
    const deleted =
      conn.protocol >= CLAUDE_SHARED_PROTOCOL ? await deletedAgentIds(db, conn.orgId).catch(() => []) : [];
    send(conn, { type: "agents", agents, ...(deleted.length ? { deleted } : {}) });
  }

  /**
   * `runner.state` (protocol 9): paused, resumed or a new `until`; stored and told to the org. `TASK_LIMIT_PROTOCOL`:
   * or its task limit changed (kept with its size, as `hello` said it), or its model was read after `hello`.
   */
  async function runnerState(conn: MachineConnection, frame: Extract<RunnerFrame, { type: "runner.state" }>) {
    const machineId = conn.machineId as string;
    const wasPaused = pauseActive(conn.pause);
    const said = pauseOf(frame.paused);
    const limit = frame.maxTasks ? withTaskLimit(frame.maxTasks, frame.room) : undefined;
    const size = frame.device ? withDevice(frame.device, limit) : limit;
    conn.pause = conn.orgId ? await memberPause(db, conn.orgId, said) : said && { ...said, by: null };
    const [row] = await db
      .update(machines)
      .set({
        paused: conn.pause !== null,
        pausedUntil: conn.pause?.until ? new Date(conn.pause.until) : null,
        pausedByUserId: conn.pause?.by ?? null,
        ...(size ? { size } : {}),
        updatedAt: new Date(),
      })
      .where(eq(machines.id, machineId))
      .returning({ orgId: machines.orgId });
    if (!row) return;
    if (size) await publishDevicesChanged(pubsub, row.orgId);
    await publishMachineUpdated(pubsub, row.orgId, machineId, {
      paused: await pauseForApps(db, row.orgId, conn.pause),
    });
    // Resumed: what waited for this computer goes on (runs waiting for its brain, missions' queued work).
    if (wasPaused && !pauseActive(conn.pause) && hooks.online) {
      const online = hooks.online;
      queueMicrotask(
        () =>
          void online(machineId).catch((error) =>
            deps.log?.warn("resume after pause failed", { machineId, error: String(error) }),
          ),
      );
    }
  }

  /**
   * Every request goes out through here. The right hand's own id passes only for its locked chat turn (ADR 0175): on
   * a computer each person has a seat with its own id, so anything else under the agent's id would put every member
   * in one home, and is refused. Also fills `agent.name` (protocol 9, for the machine's activity log) when a caller
   * left it out, and on what runs the agent's programs the agent's own line its commits end with (`coAuthors`,
   * ADR 0156), unless the workspace turned it off. A seat of the right hand gets the folder it works in there
   * (`seatFolder`, protocol 105).
   */
  async function outgoing<R extends MachineRequest>(
    orgId: string | null,
    request: R,
    protocol: number,
    machineId: string | null,
  ): Promise<R> {
    if (request.op === "maestri" && protocol < MAESTRI_PROTOCOL)
      throw new MachineRequestError("unsupported", "Update the computer before connecting Maestri.");
    const scope = request.agent;
    if (!scope || !orgId) return request;
    // A read that fails sends nothing: who the id is must be known before it goes out. An id that is no row's
    // (a seat, a shared browser profile's key) is nobody's to look up.
    const agent = UUID.test(scope.id) ? await getAgentCached(db, orgId, scope.id) : null;
    if (isRightHand(agent) && !isLockedTurn(request)) {
      throw new MachineRequestError("not_allowed", RIGHT_HAND_OWN_ID_MESSAGE);
    }
    if (!agent) {
      if (!machineId || protocol < RIGHT_HAND_FOLDER_PROTOCOL) return request;
      const folder = await (await import("./right-hand-seats")).seatFolder(db, orgId, machineId, scope.id);
      return folder ? { ...request, agent: { ...scope, ...folder } } : request;
    }
    // A warm start carries what its turn will: the runner starts a new process for a turn whose agent differs.
    const brain = request.op === "brain.turn" || request.op === "brain.warm";
    const runs = brain || request.op === "exec" || request.op === "task.start";
    const line = runs ? await agentCoAuthorLine(db, orgId, agent).catch(() => null) : null;
    // A code session's turn is authored as the person who asked, by the GitHub account they connected as their own
    // (ADR 0215 §13); its commands carry theirs already (`withMachineSandbox`).
    const author =
      scope.author ??
      (brain && request.runId ? await codeCommitAuthor(db, orgId, request.runId).catch(() => null) : null);
    if (scope.name && !line && !author) return request;
    return {
      ...request,
      agent: {
        ...scope,
        name: scope.name || agent.name,
        ...(line ? { coAuthors: [protocol < CO_AUTHOR_CASE_PROTOCOL ? oldCoAuthorCase(line) : line] } : {}),
        ...(author ? { author } : {}),
      },
    };
  }

  /** Bridge calls of work already on the machine stop with its workspace (`standing.ts`). */
  async function refused(orgId: string) {
    const refusal = await standingRefusal(db, orgId);
    return refusal ? { ok: false as const, error: { code: refusal.code, message: refusal.message } } : null;
  }

  const bridgeFailed = (error: unknown) => ({
    ok: false as const,
    error: { code: "internal", message: error instanceof Error ? error.message : String(error) },
  });

  /**
   * `mcp.call` (protocol 5): run by the missions hook, in the process running its turn (`turnProcess`) or here;
   * answered with `mcp.result`; never blocks other frames.
   */
  function mcpCall(conn: MachineConnection, frame: McpCall) {
    const orgId = conn.orgId as string;
    const machineId = conn.machineId as string;
    const id = `${machineId}:${frame.callId}`;
    const to = mcpCalls.has(id) ? null : turnProcess(conn, frame);
    const answer =
      mcpElsewhere.get(id) ??
      (to
        ? once(mcpElsewhere, id, () => callElsewhere(orgId, machineId, to, frame))
        : once(mcpCalls, id, () => answerOnce(orgId, machineId, frame)));
    const waited = keepAwaited(conn, frame);
    void answer.catch(bridgeFailed).then((out) => {
      waited();
      send(conn, mcpResultFrame(frame.callId, out, conn.protocol));
    });
  }

  /** A turn waiting on a tool of ours says nothing until it answers: no silence of its own, for as long as it may take. */
  function keepAwaited(conn: MachineConnection, frame: McpCall) {
    const until = Date.now() + toolCallTimeoutMs(frame.tool, frame.args);
    const timer = setInterval(() => {
      if (conn.closed || Date.now() > until) return clearInterval(timer);
      touchBrain(conn, (b) => ofTurn(b, frame));
    }, brainIdleMs / 3);
    timer.unref?.();
    return () => clearInterval(timer);
  }

  /** A copy of a call this process is answering waits on the same answer. */
  function once(calls: Map<string, Promise<McpOutcome>>, id: string, answer: () => Promise<McpOutcome>) {
    const here = calls.get(id);
    if (here) return here;
    const out = answer().finally(() => calls.delete(id));
    calls.set(id, out);
    return out;
  }

  /**
   * One run per `callId` (`machine_mcp_calls`): the runner sends a call cut by a reconnect again under the
   * same id, and that copy gets the first run's answer. Run here: the copy waits on it (`once`). Run by another
   * process: the copy waits a short while for its answer to land, then for its command where that still runs, taken
   * over after the drop that made the copy (`callCommandThroughDrops`), else hears it was cut off.
   */
  async function answerOnce(orgId: string, machineId: string, frame: McpCall, readThere = false) {
    if (await claimCall(orgId, machineId, frame.callId)) return runClaimed(orgId, machineId, frame, readThere);
    const out =
      (await storedAnswer(machineId, frame.callId, mcpRepeatWaitMs, () => givenUp(orgId, frame.callId))) ?? CUT_OFF;
    // Canceled, the call was answered at once: its command may run on, the process that would have stopped it gone.
    if (readThere || (out !== CUT_OFF && !(await runCanceled(frame.taskId)))) return out;
    return (await leftCommand(orgId, machineId, frame, () => false)) ?? out;
  }

  const runCanceled = async (runId: string) => {
    if (!UUID.test(runId)) return false;
    const read = db.select({ status: agentRuns.status }).from(agentRuns).where(eq(agentRuns.id, runId));
    return (await read.catch(() => []))[0]?.status === "canceled";
  };

  const callKey = (machineId: string, callId: string) =>
    and(eq(machineMcpCalls.machineId, machineId), eq(machineMcpCalls.callId, callId));

  /** The row's insert is what lets a process run a call: only one ever gets it. */
  async function claimCall(orgId: string, machineId: string, callId: string) {
    void pruneRows();
    const [first] = await db
      .insert(machineMcpCalls)
      .values({ orgId, machineId, callId })
      .onConflictDoNothing()
      .returning({ callId: machineMcpCalls.callId });
    return Boolean(first);
  }

  /** `readThere`: the process that asked reads the answer from its row, the only way it gets there. */
  function runClaimed(orgId: string, machineId: string, frame: McpCall, readThere = false): Promise<McpOutcome> {
    return stored(
      machineId,
      frame,
      async () =>
        (await refused(orgId)) ??
        (hooks.mcp
          ? hooks.mcp(machineId, frame)
          : {
              ok: false as const,
              error: { code: "mission.unavailable", message: "Missions are not available on this server." },
            }),
      readThere,
    );
  }

  async function stored(machineId: string, frame: McpCall, run: () => Promise<McpOutcome>, readThere = false) {
    const out: McpOutcome = await run().catch(bridgeFailed);
    const kept: McpOutcome = out.ok ? { ...out, text: cutText(out.text, MCP_TEXT_CHARS) } : out;
    const write = async (result: McpOutcome) => {
      await db.update(machineMcpCalls).set({ result, createdAt: new Date() }).where(callKey(machineId, frame.callId));
    };
    // Text Postgres refuses (a NUL in a command's output) must not lose the answer to a process that reads it there.
    const store = () => write(kept).catch(() => write(pgSafeJson(kept)));
    await (readThere ? untilWritten(store) : store()).catch(() => undefined);
    return kept;
  }

  /**
   * The answer stored by the process that ran a call, waiting up to `waitMs` for it; none: the call was cut off. A read
   * that fails (the database restarting) is tried again: thrown, it would pass for a call that never ran.
   */
  function storedAnswer(machineId: string, callId: string, waitMs: number): Promise<McpOutcome>;
  /** Null as soon as `stop` says so: that process was heard of again. */
  function storedAnswer(
    machineId: string,
    callId: string,
    waitMs: number,
    stop: () => boolean | Promise<boolean>,
  ): Promise<McpOutcome | null>;
  async function storedAnswer(
    machineId: string,
    callId: string,
    waitMs: number,
    stop?: () => boolean | Promise<boolean>,
  ) {
    for (const since = Date.now(); ; ) {
      const rows = await db
        .select({ result: machineMcpCalls.result })
        .from(machineMcpCalls)
        .where(callKey(machineId, callId))
        .catch(() => null);
      if (rows?.[0]?.result) return rows[0].result as McpOutcome;
      if ((rows && !rows[0]) || Date.now() - since >= (rows ? waitMs : mcpRepeatWaitMs)) {
        return CUT_OFF;
      }
      await Bun.sleep(rpcPollMs);
      if (await stop?.()) return null;
    }
  }

  /** The process that asked for the call's command stopped, and said that it leaves it (`drain`). */
  async function givenUp(orgId: string, callId: string) {
    const [last] = await db
      .select({ status: machineRpc.status, reply: machineRpc.reply })
      .from(machineRpc)
      .where(
        and(
          eq(machineRpc.orgId, orgId),
          gt(machineRpc.createdAt, new Date(Date.now() - RUN_TOOL_TOKEN_TTL_MS)),
          sql`${machineRpc.request}->'answers'->>'callId' = ${callId}`,
        ),
      )
      .orderBy(desc(machineRpc.createdAt))
      .limit(1)
      .catch(() => []);
    return last?.status === "failed" && last.reply?.gone === true;
  }

  /**
   * A call whose process went away (stopped or killed) while the computer still ran its command: the command goes on
   * there, asked for from the process holding the socket, and its answer lands in its `machine_rpc` row. Waited for
   * here, it ends the call as that process would have (`hooks.mcpLeft`), so the turn reads the result instead of a
   * cut-off and never runs the command again beside itself. One cut by a drop that nobody took over since is taken over
   * here. A person's stop of the run ends it: no other process is there to. Null: no such command, no result of it, or
   * its process was `heard` again.
   */
  function leftCommand(orgId: string, machineId: string, frame: McpCall, heard: () => boolean) {
    return withCallSignal(frame.taskId, (stopped) => endOfLeft(orgId, machineId, frame, heard, stopped));
  }

  async function endOfLeft(
    orgId: string,
    machineId: string,
    frame: McpCall,
    heard: () => boolean,
    stopped: AbortSignal,
  ): Promise<McpOutcome | null> {
    const finish = hooks.mcpLeft;
    if (!finish) return null;
    const newest = () =>
      db
        .select({
          id: machineRpc.id,
          on: machineRpc.machineId,
          request: machineRpc.request,
          at: machineRpc.createdAt,
          // Taken over after a drop, the command began with the first ask.
          began: sql<Date>`min(${machineRpc.createdAt}) over ()`.mapWith(machineRpc.createdAt),
        })
        .from(machineRpc)
        .where(
          and(
            eq(machineRpc.orgId, orgId),
            gt(machineRpc.createdAt, new Date(Date.now() - RUN_TOOL_TOKEN_TTL_MS)),
            sql`${machineRpc.request}->'answers'->>'callId' = ${frame.callId}`,
          ),
        )
        .orderBy(desc(machineRpc.createdAt))
        .limit(1)
        .then((found) => found[0])
        .catch(() => undefined);
    const last = await newest();
    if (!last) return null;
    let asked = last;
    const { answers, vault: _, ...request } = asked.request as unknown as ExecAsk;
    const ended = (reply: MachineReplies["exec"], at: Date) => {
      const seconds = Math.round((at.getTime() - asked.began.getTime()) / 1000);
      const left: LeftCommand = {
        machineId: asked.on,
        answers,
        reply,
        seconds,
        timeoutSeconds: request.timeoutSeconds,
      };
      return stored(
        machineId,
        frame,
        async () => (await refused(orgId)) ?? (await finish(machineId, frame, left)) ?? CUT_OFF,
      );
    };
    // Stopped before anyone here listened for it.
    const canceled = await runCanceled(frame.taskId);
    let cutAt = 0;
    let backAt = 0;
    for (let over = 0; !heard() && !stopping; await Bun.sleep(rpcPollMs)) {
      if (stopped.aborted || canceled) {
        const here = running.get(asked.id);
        if (here) here.abort();
        else void stopHeld(hub, asked.on, request, HELD_TURN_WAIT_MS);
        return null;
      }
      const served = running.has(asked.id);
      const rows = await db
        .select({
          status: machineRpc.status,
          reply: machineRpc.reply,
          repliedAt: machineRpc.repliedAt,
          result: machineMcpCalls.result,
        })
        .from(machineRpc)
        .leftJoin(machineMcpCalls, callKey(machineId, frame.callId))
        .where(eq(machineRpc.id, asked.id))
        .catch(() => null);
      const row = rows?.[0];
      if (row?.result) return row.result as McpOutcome;
      if (rows && !row) return null;
      if (row?.status === "failed") {
        // Cut by another drop: the process that asked takes the command over again, in a newer row.
        const { error } = (row.reply ?? {}) as { error?: { code: string } };
        if (error && !RPC_DROPPED.has(error.code)) return null;
        cutAt ||= Date.now();
        // The command's computer may not be the one the call came from: whoever asked asks again once that one is back.
        const back = (await hub.status(asked.on).catch(() => null))?.online === true;
        backAt = back ? backAt || Date.now() : 0;
        if (!back && Date.now() - cutAt > HELD_TURN_WAIT_MS) {
          void stopHeld(hub, asked.on, request, HELD_TURN_WAIT_MS);
          return null;
        }
        const next = await newest();
        if (next && next.id !== asked.id) {
          asked = next;
          cutAt = backAt = 0;
          continue;
        }
        if (back && (row.reply?.gone === true || Date.now() - backAt > REASK_WAIT_MS)) {
          // Its process is gone: it said so, or it would have asked again by now.
          const reply = await callCommandThroughDrops(
            hub,
            asked.on,
            { ...request, reattach: true },
            { answers, signal: stopped },
          ).catch(() => null);
          return reply && !stopped.aborted ? ended(reply, new Date()) : null;
        }
        continue;
      }
      // Its computer's socket is here and nothing here serves it: the process that did died before it said so.
      // Asked before the read and after it: the row is marked just after `running` holds it, and gone from there last.
      if (row?.status === "running" && !served && !running.has(asked.id) && local.has(asked.on)) return null;
      if (row?.status !== "done") {
        if (Date.now() > asked.at.getTime() + requestTimeoutMs(request) + 10_000) return null;
        continue;
      }
      // Its process may be out of hearing only: it gets the time to answer the call itself.
      over ||= Date.now();
      if (Date.now() - over < mcpTakeMs) continue;
      const reply = row.reply as RpcReply | null;
      if (!reply?.ok) return null;
      return ended(reply.data as MachineReplies["exec"], row.repliedAt ?? new Date());
    }
    return null;
  }

  /** `mcp.list` (protocol 8): answered with `mcp.tools`; never blocks other frames. */
  async function mcpList(conn: MachineConnection, frame: McpList) {
    const orgId = conn.orgId as string;
    const machineId = conn.machineId as string;
    const { callId } = frame;
    const to = turnProcess(conn, frame);
    const elsewhere = to ? await listElsewhere(orgId, machineId, to, frame).catch(() => null) : null;
    if (conn.closed) return;
    const out = elsewhere ?? (await listTools(orgId, machineId, frame));
    if (!out.ok) return send(conn, { type: "mcp.tools", callId, ok: false, error: out.error });
    if ("tools" in out) return send(conn, { type: "mcp.tools", callId, ok: true, tools: out.tools });
    sendText(conn, `{"type":"mcp.tools","callId":${JSON.stringify(callId)},"ok":true,"tools":${out.json}}`);
  }

  async function listTools(orgId: string, machineId: string, frame: McpList) {
    try {
      return (
        (await refused(orgId)) ??
        (hooks.mcpList
          ? await hooks.mcpList(machineId, frame)
          : {
              ok: false as const,
              error: { code: "bridge.unavailable", message: "Tools are not available on this server." },
            })
      );
    } catch (error) {
      return bridgeFailed(error);
    }
  }

  /**
   * The other process running the turn a frame's token is of (it asked for the `brain.turn` this socket carries): it
   * works the turn's tools out, so the one process holding every computer's socket only passes frames on. Null: serve
   * the frame here (this process's own turn, a task's token, a process that takes nothing now).
   */
  function turnProcess(conn: MachineConnection, frame: McpCall | McpList) {
    let asker: string | undefined;
    // The last that asked for it: a turn taken over from a worker that is gone is the new one's.
    if (frame.token)
      for (const p of conn.pending.values()) if (p.brain && ofTurn(p.brain, frame)) asker = p.brain.asker;
    return asker && !passedOver.get(asker) ? asker : null;
  }

  /**
   * Hands a frame to the process running its turn; throws only when nothing went out. `wait`: what it said at the
   * end, or null once it says nothing for `ms` (from its first word on, for three times `mcpTakeMs`). `words`: how many
   * times it was heard; once is enough to know it has the frame.
   */
  async function handOver(orgId: string, machineId: string, to: string, frame: McpCall | McpList) {
    const ask: McpAsk = { askId: crypto.randomUUID(), from: replicaId, orgId, machineId };
    const text = JSON.stringify(frame);
    if (Buffer.byteLength(text) <= MCP_INLINE_BYTES) ask.frame = frame;
    else {
      // As text: jsonb would reorder the arguments' keys, and refuses some characters they may hold.
      const [row] = await db
        .insert(machineRpc)
        .values({ orgId, machineId, request: { type: frame.type, frame: text } })
        .returning({ id: machineRpc.id });
      ask.frameId = row?.id;
    }
    let words = 0;
    const { promise: over, resolve: end } = Promise.withResolvers<McpTold>();
    handed.set(ask.askId, (told) => {
      words++;
      if (told.over) end(told);
    });
    const done = () => {
      handed.delete(ask.askId);
      // Never read there: the arguments and the token don't stay in the table until its rows are pruned.
      if (ask.frameId && words === 0) {
        void db
          .delete(machineRpc)
          .where(eq(machineRpc.id, ask.frameId))
          .catch(() => undefined);
      }
    };
    try {
      await pubsub.publish(machineRpcTopic(to), { type: "mcp.ask", ...ask });
    } catch (error) {
      done();
      throw error;
    }
    return {
      words: () => words,
      async wait(ms: number) {
        for (let limit = ms; ; limit = 3 * mcpTakeMs) {
          const before = words;
          const at = Date.now();
          const told = await within(over, limit);
          // A timer this late is this process's own loop catching up: the other's word may be waiting to be read.
          if (told || (words === before && Date.now() - at < 1.5 * limit)) return told;
        }
      },
      done,
    };
  }

  async function callElsewhere(orgId: string, machineId: string, to: string, frame: McpCall): Promise<McpOutcome> {
    const { callId } = frame;
    const here = (answer: () => Promise<McpOutcome>) => once(mcpCalls, `${machineId}:${callId}`, answer);
    const stays = await hooks.callsStayHere?.(orgId).catch(() => true);
    const ask = stays ? null : await handOver(orgId, machineId, to, frame).catch(() => null);
    if (!ask) return here(() => answerOnce(orgId, machineId, frame));
    const asked = Date.now();
    try {
      for (let limit = mcpTakeMs; ; limit = 3 * mcpTakeMs) {
        const told = await ask.wait(limit);
        const words = ask.words();
        // Silent: only this claim says it didn't start there, and once won, a late taker finds the call taken. Not
        // long after the call came, when a missing row may be one already pruned.
        const claims = !told && !stopping && Date.now() - asked < MCP_CALL_KEEP_MS / 2;
        if (claims && (await claimCall(orgId, machineId, callId).catch(() => false))) {
          passedOver.set(to, true);
          return await here(() => runClaimed(orgId, machineId, frame));
        }
        // It may have lost only its last word, be stopping and about to store the answer, or be out of hearing for a
        // moment: heard again, it is waited for as before.
        const heard = () => ask.words() > words;
        const out = await storedAnswer(machineId, callId, told ? 0 : mcpRepeatWaitMs, heard);
        if (!out) continue;
        if (out.ok || out.error.code !== CUT_OFF.error.code) return out;
        // Its process is gone, but not the command it left running from here.
        const left = await leftCommand(orgId, machineId, frame, heard);
        if (left) return left;
        if (!heard()) return out;
      }
    } finally {
      ask.done();
    }
  }

  /** The tools as the process running the turn listed them, as JSON; null: list them here. */
  async function listElsewhere(orgId: string, machineId: string, to: string, frame: McpList) {
    const ask = await handOver(orgId, machineId, to, frame);
    try {
      const told = await ask.wait(mcpTakeMs);
      if (!told && ask.words() === 0) passedOver.set(to, true);
      if (told?.error) return { ok: false as const, error: told.error };
      if (!told?.tools) return null;
      const kept = toolLists.get(told.tools);
      if (kept !== undefined) return { ok: true as const, json: kept };
      const [row] = await db
        .select({ result: machineMcpCalls.result })
        .from(machineMcpCalls)
        .where(callKey(machineId, `tools:${told.tools}`));
      const json = row?.result?.tools;
      if (typeof json !== "string") return null;
      toolLists.set(told.tools, json);
      return { ok: true as const, json };
    } finally {
      ask.done();
    }
  }

  /** A frame of a turn this process runs, handed over by the one holding its computer's socket. */
  async function takeFrame({ askId, from, orgId, machineId, ...given }: McpAsk) {
    const tell = (told: McpTold) =>
      pubsub.publish(machineRpcTopic(from), { type: "mcp.told", askId, ...told }).catch(() => undefined);
    let frame = given.frame;
    if (!frame && given.frameId) {
      const [row] = await db
        .delete(machineRpc)
        .where(eq(machineRpc.id, given.frameId))
        .returning({ request: machineRpc.request });
      if (row) frame = JSON.parse(String(row.request.frame)) as McpCall | McpList;
    }
    if (!frame) return;
    const working = setInterval(() => void tell({}), (mcpTakeMs * 2) / 3);
    try {
      if (frame.type === "mcp.call") {
        const call = frame;
        await once(mcpCalls, `${machineId}:${call.callId}`, () => answerOnce(orgId, machineId, call, true));
        await tell({ over: true });
      } else {
        const out = await listTools(orgId, machineId, frame);
        await tell(
          out.ok
            ? { over: true, tools: await keepTools(orgId, machineId, out.tools) }
            : { over: true, error: { ...out.error, message: cutText(out.error.message, 1000) } },
        );
      }
    } finally {
      clearInterval(working);
    }
  }

  /**
   * Keeps a tool list where the process holding the socket reads it, once per computer and content; its hash. As text:
   * jsonb reorders keys, and a list whose bytes change has the CLI read it, and its whole prompt, anew.
   */
  async function keepTools(orgId: string, machineId: string, tools: McpToolInfo[]) {
    const json = JSON.stringify(tools);
    const hash = sha256(json);
    const callId = `tools:${hash}`;
    const [kept] = await db
      .update(machineMcpCalls)
      .set({ createdAt: new Date() })
      .where(callKey(machineId, callId))
      .returning({ callId: machineMcpCalls.callId });
    if (!kept) {
      await db
        .insert(machineMcpCalls)
        .values({ orgId, machineId, callId, result: { tools: json } })
        .onConflictDoNothing();
    }
    return hash;
  }

  /**
   * A `pong`: `last_seen_at` at most every 40 s, and the day's load (protocol 22) or its agents' browsers'
   * traffic (protocol 23) whenever the runner has a new one.
   */
  async function touch(
    conn: MachineConnection,
    { load, browserTraffic, egress, networkTransition }: Extract<RunnerFrame, { type: "pong" }>,
  ) {
    if (!conn.machineId) return;
    // The authenticated database kind is authoritative, including for an older or modified personal runner.
    if (conn.kind !== "managed") {
      egress = undefined;
      networkTransition = undefined;
    }
    if (
      !load &&
      !browserTraffic &&
      !egress &&
      networkTransition === undefined &&
      Date.now() - conn.lastSeenWrite < Math.min(40_000, heartbeatMs * 1.6)
    )
      return;
    conn.lastSeenWrite = Date.now();
    const now = new Date();
    const at = now.toISOString();
    const machineId = conn.machineId;
    const stored = load
      ? await db
          .select({
            load: machines.load,
            orgId: machines.orgId,
            name: machines.name,
            kind: machines.kind,
            pairedByUserId: machines.pairedByUserId,
          })
          .from(machines)
          .where(eq(machines.id, machineId))
          .then(([m]) => m ?? null)
          .catch(() => null)
      : null;
    const prev = stored?.load;
    // ADR 0115: a report without the disk's figures (a runner that just started) keeps the last ones.
    const next =
      load && load.diskUse === undefined && prev?.diskUse !== undefined
        ? {
            ...load,
            diskUse: prev.diskUse,
            ...(prev.diskFreeGb === undefined ? {} : { diskFreeGb: prev.diskFreeGb }),
            ...(prev.sharedGb === undefined ? {} : { sharedGb: prev.sharedGb }),
            ...(prev.diskGb === undefined ? {} : { diskGb: prev.diskGb }),
            ...(prev.diskParts === undefined ? {} : { diskParts: prev.diskParts }),
            ...(prev.diskAgents === undefined ? {} : { diskAgents: prev.diskAgents }),
          }
        : load;
    const wasWarned = diskWarnLevel(prev?.diskWarned, undefined);
    const use = next?.diskUse;
    const diskWarned = diskWarnLevel(prev?.diskWarned, use);
    const changed = await db
      .update(machines)
      .set({
        lastSeenAt: now,
        online: true,
        ...(networkTransition !== undefined ? { networkTransition } : {}),
        ...(next ? { load: { ...next, ...(diskWarned ? { diskWarned } : {}), at } } : {}),
        ...(browserTraffic ? { browserTraffic: { ...browserTraffic, at } } : {}),
        ...(conn.kind !== "managed" ? { egress: null } : egress ? { egress: { ...egress, at } } : {}),
      })
      .where(and(eq(machines.id, machineId), eq(machines.connectedReplica, replicaId)))
      .returning({ id: machines.id })
      .catch(() => []);
    if (networkTransition !== undefined && changed.length && conn.orgId) {
      await publishMachineUpdated(pubsub, conn.orgId, machineId, { networkTransition });
    }
    if (egress && changed.length && conn.orgId) {
      await publishMachineUpdated(pubsub, conn.orgId, machineId, { egress: egress.ip ? { ...egress, at } : null });
    }
    if (stored && diskWarned > wasWarned && use !== undefined) {
      const machine = {
        id: machineId,
        orgId: stored.orgId,
        name: stored.name,
        kind: stored.kind,
        pairedByUserId: stored.pairedByUserId,
      };
      const disk = {
        diskUse: use,
        ...(next?.diskFreeGb === undefined ? {} : { diskFreeGb: next.diskFreeGb }),
        ...(next?.diskGb === undefined ? {} : { diskGb: next.diskGb }),
      };
      const publicUrl = deps.readyEmail?.publicUrl;
      await notifyComputerDiskFull({ db, pubsub }, machine, disk, now)
        .then((userIds) =>
          publicUrl
            ? queueDiskFullEmail(db, publicUrl, {
                machine,
                userIds,
                level: diskWarned >= DISK_LAST_USE ? "last" : "warning",
                ...disk,
              })
            : undefined,
        )
        .catch((error) => deps.log?.warn("disk warning failed", { machineId, error: String(error) }));
    }
  }

  function callLocal<Op extends MachineOp>(
    conn: MachineConnection,
    request: Extract<MachineRequest, { op: Op }>,
    options: MachineCallOptions = {},
    /** Another process asked for it (`serveRpc`); `from`: the one that takes its turn's tool frames. */
    other?: { from?: string },
  ): Promise<MachineReplies[Op]> {
    return new Promise((resolve, reject) => {
      const { signal } = options;
      if (signal?.aborted) return reject(new MachineRequestError("canceled", "canceled"));
      // Such a runner reads no `reattach`: it would run the command again.
      if (request.op === "exec" && "reattach" in request && conn.protocol < HELD_EXEC_PROTOCOL)
        return reject(new MachineRequestError("not_found", "This computer holds no commands"));
      // Its socket closed while the caller awaited (`hub.call`'s checks): `closeConn` already failed what it had,
      // and this would never be sent or answered. Never sent, so offline: `callWhenBack` may send it again.
      if (conn.closed) return reject(new MachineOfflineError(conn.name, conn.kind));
      if (request.op === "desktop.session.stop" && request.agent && conn.machineId) {
        browserHooks.desktopStopped?.(conn.machineId, request.agent.id);
      }
      const id = crypto.randomUUID();
      const timeoutMs = options.timeoutMs ?? requestTimeoutMs(request);
      const turn = request.op === "brain.turn" ? (request as Extract<MachineRequest, { op: "brain.turn" }>) : null;
      const brain = turn
        ? { runId: turn.runId, token: turn.mcp.token, kind: turn.kind, asker: other?.from }
        : undefined;
      let idle: ReturnType<typeof setTimeout> | undefined;
      const cleanup = () => {
        clearTimeout(timer);
        clearTimeout(idle);
        signal?.removeEventListener("abort", onAbort);
        conn.pending.delete(id);
      };
      /** A brain turn that went quiet: canceled on the machine, failed here. */
      const touch = () => {
        if (!brain) return;
        clearTimeout(idle);
        idle = setTimeout(() => {
          cleanup();
          send(conn, { type: "cancel", id });
          reject(
            new MachineRequestError(
              "timeout",
              `no news from the computer ${conn.name} for ${Math.round(brainIdleMs / 60_000)} min`,
            ),
          );
        }, brainIdleMs);
      };
      const timer = setTimeout(() => {
        cleanup();
        send(conn, { type: "cancel", id });
        reject(
          new MachineRequestError(
            "timeout",
            `the computer ${conn.name} did not answer within ${Math.round(timeoutMs / 1000)} s`,
          ),
        );
      }, timeoutMs);
      function onAbort() {
        if (turn && conn.protocol >= HELD_TURN_PROTOCOL && isShutdown(signal?.reason)) {
          cleanup();
          return reject(new TurnLeftError());
        }
        send(conn, { type: "cancel", id });
        // A command reports how it ended (`canceled`); anything else just stops waiting.
        if (request.op !== "exec") {
          cleanup();
          reject(new MachineRequestError("canceled", "canceled"));
        }
      }
      signal?.addEventListener("abort", onAbort, { once: true });
      touch();
      const outlives = outlivesLink(request, conn.protocol);
      const own = request.op === "exec" && "hold" in request && !other;
      const { answers } = options;
      const { orgId, machineId } = conn;
      const left = own && outlives && answers && orgId && machineId;
      conn.pending.set(id, {
        onOutput: options.onOutput,
        ...(brain ? { brain, touch } : {}),
        ...(left
          ? { left: { orgId, machineId, request: { ...request, vault: undefined, answers }, createdAt: new Date() } }
          : own
            ? { held: true }
            : {}),
        outlives,
        settle(frame) {
          cleanup();
          if (frame.ok) resolve(frame.data as MachineReplies[Op]);
          // The agent's process there went away mid-request (its worker stopped, the runner is stopping).
          else if (frame.error.code === "dropped") {
            reject(new MachineDroppedError(conn.name, { message: frame.error.message }));
          } else reject(new MachineRequestError(frame.error.code, frame.error.message));
        },
        fail(error) {
          cleanup();
          reject(error);
        },
      });
      send(conn, { type: "request", id, ...request } as ServerFrame);
    });
  }

  /**
   * Whether a tool frame is of this turn: by its token, or by its run (`taskId`), since a turn taken over goes on with
   * the token it began with, not the one of the `brain.turn` that took it over. Never proof of who calls: the token is
   * checked where the call runs.
   */
  function ofTurn(b: NonNullable<Pending["brain"]>, frame: McpCall | McpList) {
    return b.token === frame.token || b.runId === frame.taskId;
  }

  /** A brain turn's own frame arrived: it is alive (restarts its inactivity timer). */
  function touchBrain(conn: MachineConnection, match: (b: NonNullable<Pending["brain"]>) => boolean) {
    for (const p of conn.pending.values()) if (p.brain && match(p.brain)) p.touch?.();
  }

  async function pruneRows() {
    if (Date.now() - lastCleanup < 10 * 60_000) return;
    lastCleanup = Date.now();
    await db
      .delete(machineRpc)
      .where(
        and(
          lt(machineRpc.createdAt, new Date(Date.now() - MACHINE_RPC_KEEP_MS)),
          // The process that asked reads the turn's answer from its row, however long the turn took; another reads a
          // command's there when the one that asked is gone (`leftCommand`).
          or(
            sql`${machineRpc.request}->>'op' is distinct from 'brain.turn' and ${machineRpc.request}->'answers' is null`,
            lt(machineRpc.repliedAt, new Date(Date.now() - MACHINE_RPC_KEEP_MS)),
            lt(machineRpc.createdAt, new Date(Date.now() - RUN_TOOL_TOKEN_TTL_MS - MACHINE_RPC_KEEP_MS)),
          ),
        ),
      )
      .catch(() => undefined);
    await db
      .delete(machineMcpCalls)
      .where(
        and(
          lt(machineMcpCalls.createdAt, new Date(Date.now() - MCP_CALL_KEEP_MS)),
          or(
            isNotNull(machineMcpCalls.result),
            lt(machineMcpCalls.createdAt, new Date(Date.now() - RUN_TOOL_TOKEN_TTL_MS)),
          ),
        ),
      )
      .catch(() => undefined);
  }

  /**
   * Whether the replica that held a machine's socket has let it go, as the caller of a `machine_rpc` reads the row.
   * The holder writes `last_seen_at` only every 40 s and keeps a socket that stays silent up to four heartbeats
   * (`startPings`), so a row a little past `machineOnline`'s window is a computer that was slow for a moment (a disk
   * that makes its writes wait); only one stale for far longer than the holder would keep it says that replica died.
   */
  const holderGone = (row: MachineRow, replica: string) =>
    Boolean(row.deletedAt) ||
    !row.online ||
    row.connectedReplica !== replica ||
    !row.lastSeenAt ||
    Date.now() - row.lastSeenAt.getTime() > holderSilentMs;

  async function callRemote<Op extends MachineOp>(
    machine: {
      id: string;
      orgId: string;
      name: string;
      kind?: string;
      connectedReplica: string;
      protocol?: number | null;
    },
    request: Extract<MachineRequest, { op: Op }>,
    options: MachineCallOptions = {},
  ): Promise<MachineReplies[Op]> {
    void pruneRows();
    // The short-lived Wire code can authorize a new device. Seal it for the replica holding the socket.
    let stored = request as unknown as Record<string, unknown>;
    if (pairsMaestri(request)) {
      const wrapper = deps.keyWrappers?.[0];
      if (!wrapper) throw new MachineRequestError("unsupported", "This server cannot protect a pairing code.");
      stored = {
        op: "maestri",
        pairing: await sealSecret(wrapper, JSON.stringify(request), `maestri|${machine.orgId}|${machine.id}`),
      };
    }
    if (options.answers) stored = { ...stored, answers: options.answers };
    const [rpc] = await db
      .insert(machineRpc)
      .values({ orgId: machine.orgId, machineId: machine.id, request: stored })
      .returning({ id: machineRpc.id });
    if (!rpc) throw new Error("machine_rpc insert returned nothing");
    if (options.signal?.aborted) {
      await db
        .delete(machineRpc)
        .where(eq(machineRpc.id, rpc.id))
        .catch(() => undefined);
      throw new MachineRequestError("canceled", "canceled");
    }
    let wake: (() => void) | null = null;
    const off = pubsub.subscribe(machineRpcReplyTopic(rpc.id), (event) => {
      if (event.type !== "machine.rpc.output") return wake?.();
      options.onOutput?.(event.stream === "stderr" ? "stderr" : "stdout", String(event.chunk));
    });
    let left = false;
    const onAbort = () => {
      // This process stops, the one with the socket goes on: so does the turn, for the next to take over.
      if (
        request.op === "brain.turn" &&
        (machine.protocol ?? 0) >= HELD_TURN_PROTOCOL &&
        isShutdown(options.signal?.reason)
      ) {
        left = true;
        return wake?.();
      }
      void pubsub
        .publish(machineRpcTopic(machine.connectedReplica), { type: "machine.rpc.cancel", rpcId: rpc.id })
        .catch(() => undefined);
    };
    options.signal?.addEventListener("abort", onAbort, { once: true });
    const deadline = Date.now() + (options.timeoutMs ?? requestTimeoutMs(request)) + 10_000;
    // The holder takes a request the moment it hears of it: a turn nobody took by then was never heard of.
    const takenBy = request.op === "brain.turn" ? Date.now() + BRAIN_IDLE_TIMEOUT_MS : deadline;
    let checkedAt = Date.now();
    try {
      await pubsub.publish(machineRpcTopic(machine.connectedReplica), {
        type: "machine.rpc",
        rpcId: rpc.id,
        // Only a process that takes its turn's tool frames says who it is: one of an older version is handed none.
        ...(request.op === "brain.turn" && hooks.mcp && hooks.mcpList ? { from: replicaId } : {}),
        ...(options.onOutput ? { output: true } : {}),
      });
      for (;;) {
        // A read that fails (the database restarting under a long turn) is no answer: the holder still serves the
        // request, so it is read again until the deadline, never thrown into the turn as the computer's error.
        const [row] = await db
          .select({ status: machineRpc.status, reply: machineRpc.reply })
          .from(machineRpc)
          .where(eq(machineRpc.id, rpc.id))
          .catch(() => []);
        if (row && (row.status === "done" || row.status === "failed")) {
          const reply = row.reply as RpcReply | null;
          if (reply?.ok) return reply.data as MachineReplies[Op];
          const error = reply && !reply.ok ? reply.error : { code: "internal", message: "no reply" };
          if (error.code === "offline") throw new MachineOfflineError(machine.name, machine.kind);
          if (error.code === "dropped" || error.code === "server_stop") {
            throw new MachineDroppedError(machine.name, {
              serverStop: error.code === "server_stop",
              message: error.message,
            });
          }
          throw new MachineRequestError(error.code as MachineErrorCode, error.message);
        }
        if (left) throw new TurnLeftError();
        // The replica asked no longer holds the socket (the runner came back elsewhere, or that replica
        // died): its answer will never come, so the request ends now as offline.
        if (Date.now() - checkedAt >= rpcLivenessMs) {
          checkedAt = Date.now();
          const now = await getMachineById(db, machine.id).catch(() => undefined);
          if (now !== undefined && (!now || holderGone(now, machine.connectedReplica))) {
            const [gone] = await db
              .update(machineRpc)
              .set({ status: "failed", repliedAt: new Date() })
              .where(and(eq(machineRpc.id, rpc.id), inArray(machineRpc.status, ["pending", "running"])))
              .returning({ id: machineRpc.id });
            // No row: the answer landed meanwhile (read on the next pass).
            if (gone) {
              // A runner that holds its turns and commands through a drop keeps this one for the reattach that follows
              // (`callTurnThroughDrops`, `callCommandThroughDrops`): a cancel would end what it is about to take back.
              if (!outlivesLink(request, now?.protocol ?? 0)) onAbort();
              // Already being served there when that replica went: it may have run.
              throw row?.status === "running"
                ? new MachineDroppedError(machine.name)
                : new MachineOfflineError(machine.name, machine.kind);
            }
            continue;
          }
        }
        if (Date.now() >= deadline || (row?.status === "pending" && Date.now() >= takenBy)) {
          const [untaken] = await db
            .update(machineRpc)
            .set({ status: "failed", repliedAt: new Date() })
            .where(and(eq(machineRpc.id, rpc.id), eq(machineRpc.status, "pending")))
            .returning({ id: machineRpc.id });
          // Taken since it was read: it is being answered.
          if (!untaken && Date.now() < deadline) continue;
          throw new MachineRequestError("timeout", `the computer ${machine.name} did not answer in time`);
        }
        await new Promise<void>((resolve) => {
          const pollMs = Date.now() < rpcTroubledUntil ? rpcPollMs : rpcQuietPollMs;
          const timer = setTimeout(done, Math.min(pollMs, rpcLivenessMs, Math.max(0, deadline - Date.now())));
          function done() {
            clearTimeout(timer);
            wake = null;
            rpcWaiting.delete(done);
            resolve();
          }
          wake = done;
          rpcWaiting.add(done);
        });
      }
    } finally {
      off();
      options.signal?.removeEventListener("abort", onAbort);
      const secret = request.op === "maestri" || ("voice" in request && request.voice);
      if (secret || SCREEN_PICTURE_OPS.has(request.op)) {
        await db
          .update(machineRpc)
          .set({
            reply: null,
            // Given up on while it still runs there: ended here, so its late reply is not written (`serveClaimed`).
            status: sql`case when ${machineRpc.status} in ('pending', 'running') then 'failed' else ${machineRpc.status} end`,
            ...(secret ? { request: { op: request.op } } : {}),
          })
          .where(eq(machineRpc.id, rpc.id))
          .catch(() => undefined);
      }
    }
  }

  async function savedTurn(machineId: string, runId: string, waitMs = 0) {
    for (const until = Date.now() + waitMs; ; await Bun.sleep(rpcPollMs)) {
      const rows = await db
        .select({
          status: machineRpc.status,
          reply: machineRpc.reply,
          reattach: sql<string | null>`${machineRpc.request}->>'reattach'`,
          at: machineRpc.createdAt,
        })
        .from(machineRpc)
        .where(
          and(
            eq(machineRpc.machineId, machineId),
            sql`${machineRpc.request}->>'op' = 'brain.turn'`,
            sql`${machineRpc.request}->>'runId' = ${runId}`,
          ),
        )
        .orderBy(desc(machineRpc.createdAt))
        .limit(SAVED_TURN_ROWS);
      // The ask that started the last turn, and those that took it over since: an earlier turn's answer is not this one's.
      const first = rows.findIndex((r) => r.reattach === null);
      if (first === -1) return null;
      const last = rows.slice(0, first + 1).filter((r) => r.reattach !== "stop");
      const reply = last
        .map((r) => (r.status === "done" ? (r.reply as RpcReply | null) : null))
        .flatMap((r) => (r?.ok ? [r.data as MachineReplies["brain.turn"]] : []))
        .find((data) => (data?.final as { type?: string } | undefined)?.type === "done");
      if (reply) {
        const [used] = await db
          .select({ id: agentRunSteps.id })
          .from(agentRunSteps)
          .where(
            and(
              eq(agentRunSteps.runId, runId),
              eq(agentRunSteps.kind, "model_call"),
              gt(agentRunSteps.createdAt, rows[first]?.at as Date),
            ),
          )
          .limit(1);
        return used ? null : reply;
      }
      if (Date.now() >= until || !last.some((r) => r.status === "running")) return null;
    }
  }

  /** A command's live output for the replica that asked: what came in the last moment goes together, up to a cap. */
  function outputTo(topic: string) {
    const waiting = { stdout: "", stderr: "" };
    let room = RPC_OUTPUT_CHARS;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const flush = () => {
      clearTimeout(timer);
      timer = undefined;
      for (const stream of ["stderr", "stdout"] as const) {
        const text = waiting[stream];
        waiting[stream] = "";
        for (let at = 0; at < text.length; at += RPC_OUTPUT_PIECE) {
          const chunk = text.slice(at, at + RPC_OUTPUT_PIECE);
          void pubsub.publish(topic, { type: "machine.rpc.output", stream, chunk }).catch(() => undefined);
        }
      }
    };
    const add = (stream: "stdout" | "stderr", chunk: string) => {
      const text = chunk.slice(0, room);
      if (!text) return;
      room -= text.length;
      waiting[stream] += text;
      timer ??= setTimeout(flush, RPC_OUTPUT_EVERY_MS);
    };
    return { add, flush };
  }

  /** A write another process waits to read, tried again: a database restart must not lose it to that process. */
  async function untilWritten(write: () => PromiseLike<unknown>) {
    for (let tries = 1; ; tries++) {
      try {
        return void (await write());
      } catch (error) {
        if (tries >= RPC_REPLY_TRIES) throw error;
        await Bun.sleep(rpcReplyRetryMs);
      }
    }
  }

  /**
   * Runs a request another replica wrote for a machine whose socket is here. `from`: that replica, when it takes the
   * tool frames of the turn it asks for; `output`: it wants the command's live output.
   */
  async function serveRpc(rpcId: string, asked: { from?: string; output?: boolean }) {
    if (running.has(rpcId)) return;
    // Known before its row is read: a cancel may come right behind it.
    const controller = new AbortController();
    running.set(rpcId, controller);
    try {
      await serveClaimed(rpcId, asked, controller.signal);
    } finally {
      running.delete(rpcId);
    }
  }

  async function serveClaimed(rpcId: string, asked: { from?: string; output?: boolean }, signal: AbortSignal) {
    const [row] = await db
      .update(machineRpc)
      .set({ status: "running" })
      .where(and(eq(machineRpc.id, rpcId), eq(machineRpc.status, "pending")))
      .returning();
    if (!row) return;
    const conn = local.get(row.machineId);
    let reply: RpcReply;
    if (!conn) reply = { ok: false, error: { code: "offline", message: "offline" } };
    else {
      try {
        // `answers` is for this side alone (`leftCommand`).
        const { answers: _, ...asks } = row.request;
        let request = asks as unknown as MachineRequest;
        if (request.op === "maestri") {
          if (conn.protocol < MAESTRI_PROTOCOL) throw new MachineRequestError("unsupported", "Update the computer.");
          if (row.request.pairing) {
            const raw = await openSecret(
              deps.keyWrappers ?? [],
              row.request.pairing as SealedSecret,
              `maestri|${row.orgId}|${row.machineId}`,
            );
            request = JSON.parse(raw) as MachineRequest;
          }
        }
        const output = asked.output ? outputTo(machineRpcReplyTopic(rpcId)) : null;
        const data = await callLocal(
          conn,
          request,
          { signal, ...(output ? { onOutput: output.add } : {}) },
          { from: asked.from },
        ).finally(() => output?.flush());
        reply = { ok: true, data };
      } catch (error) {
        const code =
          error instanceof MachineDroppedError
            ? error.serverStop
              ? "server_stop"
              : "dropped"
            : error instanceof MachineOfflineError
              ? "offline"
              : error instanceof MachineRequestError
                ? error.code
                : "internal";
        reply = { ok: false, error: { code, message: error instanceof Error ? error.message : String(error) } };
      }
    }
    // The only record of a turn that may have run for an hour. A row its caller ended takes none: nobody reads it, and
    // what a call said or a screen showed would stay there.
    await untilWritten(() =>
      db
        .update(machineRpc)
        .set({
          status: reply.ok ? "done" : "failed",
          reply: reply as unknown as Record<string, unknown>,
          repliedAt: new Date(),
        })
        .where(and(eq(machineRpc.id, rpcId), eq(machineRpc.status, "running"))),
    );
    await pubsub.publish(machineRpcReplyTopic(rpcId), { type: "machine.rpc.reply", rpcId }).catch(() => undefined);
  }

  function startPings(conn: MachineConnection) {
    if (conn.closed || conn.pingTimer) return;
    let lastTick = Date.now();
    conn.pingTimer = setInterval(() => {
      const now = Date.now();
      if (now - lastTick - heartbeatMs > Math.min(1000, heartbeatMs / 2)) loopLateAt = now;
      lastTick = now;
      // The runner redials after two heartbeats without a ping. Checked once a heartbeat, nothing heard for one
      // and a half heartbeats means the ping sent a heartbeat ago went unanswered: both ends give up on the
      // link at about the same time, so this side stops sending work into it. Unless this process's loop ran
      // late meanwhile: the ping went out late or its pong is still unread, and closing would only make every
      // runner dial again into a busier server. Past four heartbeats it closes anyway.
      const silent = now - conn.lastPong;
      if (silent > 1.5 * heartbeatMs && (now - loopLateAt > 1.5 * heartbeatMs || silent > 4 * heartbeatMs)) {
        try {
          conn.socket.close(MACHINE_CLOSE.timeout, "no pong");
        } catch {}
        // A half-open socket may never report its close: its requests fail and the machine goes offline now.
        void closeConn(conn, { code: MACHINE_CLOSE.timeout, reason: "no pong" });
        return;
      }
      send(conn, { type: "ping", at: now });
    }, heartbeatMs);
  }

  /**
   * A computer whose internet the workspace's agents use only (ADR 0237) was removed, which ends that, or came back,
   * which holds it again: the borrowing computers on this replica hear which (one asleep or offline hears it in its
   * next `welcome`), and the runs that waited for a removed one go on. Every way of removing a computer, and its
   * coming back, publishes the `machine.revoke` that brings it here.
   */
  async function onlyLenderRevoked(machineId: string) {
    const [lender] = await db
      .select({ orgId: machines.orgId, deletedAt: machines.deletedAt })
      .from(machines)
      .where(and(eq(machines.id, machineId), eq(machines.egressShare, true), eq(machines.egressOnly, true)));
    if (!lender) return;
    const { tellBorrowersOnly } = await import("./egress-share");
    // `hub.call` would wake one asleep for nothing.
    const here: Pick<MachineCaller, "call"> = {
      call: (id, request, options) =>
        local.has(id) ? hub.call(id, request, options) : Promise.reject(new Error("not on this replica")),
    };
    await tellBorrowersOnly({ db, hub: here }, lender.orgId);
    if (!lender.deletedAt) return;
    const { resumeRunsWaitingForMachine } = await import("./run-resume");
    await resumeRunsWaitingForMachine(db, machineId, { pubsub });
  }

  /** `close`: how it closed (the first caller's word stands); none known: 1005, as a close without a code reads. */
  async function closeConn(conn: MachineConnection, close?: MachineClose) {
    if (conn.closed) return;
    conn.closed = true;
    if (conn.helloTimer) clearTimeout(conn.helloTimer);
    if (conn.pingTimer) clearInterval(conn.pingTimer);
    // Its place in line goes with it: the computer dials again before that turn came.
    for (const [id, waiting] of inLine)
      if (waiting.conn === conn) {
        inLine.delete(id);
        waiting.go(false);
      }
    // Sent and not answered: the runner aborts what still runs, but it may already have had effects.
    // `serverStop`: this server is stopping (a restart) or hands the link over, not the computer or its network.
    const serverStop = stopping || close === SERVER_HANDOVER_CLOSE;
    const lost = [...conn.pending.values()];
    for (const p of lost) p.fail(new MachineDroppedError(conn.name || "computer", { serverStop }));
    conn.pending.clear();
    const cut = {
      status: "failed",
      reply: { ok: false, error: { code: serverStop ? "server_stop" : "dropped", message: "" } },
      repliedAt: new Date(),
    };
    const left = lost.flatMap((p) => (p.left ? [{ ...p.left, request: pgSafeJson(p.left.request), ...cut }] : []));
    const kept =
      left.length > 0
        ? db
            .insert(machineRpc)
            .values(left)
            .catch((error) =>
              // The cause alone: the error itself quotes the rows, commands and all.
              deps.log?.warn("commands left running weren't kept", {
                machineId: conn.machineId,
                error: String(error?.cause ?? "insert failed"),
              }),
            )
        : null;
    if (conn.machineId && local.get(conn.machineId) === conn) {
      local.delete(conn.machineId);
      // Its kept row says this replica holds it: a runner back on another replica a moment later reads as offline.
      statusRows.delete(conn.machineId);
      browserHooks.closed?.(conn.machineId);
      const how = stopping ? SERVER_STOP_CLOSE : (close ?? { code: 1005, reason: "" });
      await markOffline(conn, serverStop, how).catch(() => undefined);
    }
    if (kept) await kept;
  }

  /** Closes a computer's link from this side, its row and jobs written before this resolves. */
  function letGo(conn: MachineConnection, close: MachineClose) {
    // Before the socket's own close can run it.
    const closed = closeConn(conn, close);
    try {
      conn.socket.close(close.code, close.reason);
    } catch {}
    return closed;
  }

  /** In the middle of a request that a closed link would cut. */
  const busy = (conn: MachineConnection) => [...conn.pending.values()].some((p) => !p.outlives);

  /**
   * Another process wants a computer's link, for a live view opened there (`bringHere`). Refused where it would cut
   * someone: a view of that computer open here, a request that doesn't end in time.
   */
  async function handOverAsked(machineId: string, from: string) {
    const conn = local.get(machineId);
    const may = () =>
      conn &&
      !conn.closed &&
      deps.handsOver &&
      Date.now() - conn.openedAt >= HANDOVER_EVERY_MS &&
      !browserHooks.watched?.(machineId);
    for (const until = Date.now() + BRING_BUSY_MS; may() && Date.now() < until; await Bun.sleep(HANDOVER_LOOK_MS)) {
      if (conn && !busy(conn)) return letGo(conn, SERVER_HANDOVER_CLOSE);
    }
    await pubsub.publish(machineRpcTopic(from), { type: "machine.handover_refused", machineId });
  }

  subscriptions.push(
    pubsub.subscribe(machineRpcTopic(replicaId), (event) => {
      if (event.type === "machine.handover") {
        void handOverAsked(String(event.machineId), String(event.from)).catch(() => undefined);
        return;
      }
      if (event.type === "machine.handover_refused") return bringing.get(String(event.machineId))?.resolve(false);
      if (event.type === "mcp.told") return handed.get(String(event.askId))?.(event as McpTold);
      if (event.type === "mcp.ask") {
        void takeFrame(event as unknown as McpAsk).catch((error) =>
          deps.log?.warn("tool frame handed over failed", { machineId: event.machineId, error: String(error) }),
        );
        return;
      }
      const rpcId = typeof event.rpcId === "string" ? event.rpcId : "";
      if (!rpcId) return;
      if (event.type === "machine.rpc") {
        void serveRpc(rpcId, event as { from?: string; output?: boolean }).catch((error) =>
          deps.log?.warn("machine rpc failed", { rpcId, error: String(error) }),
        );
      } else if (event.type === "machine.rpc.cancel") running.get(rpcId)?.abort();
    }),
    pubsub.subscribe(MACHINE_CONTROL_TOPIC, (event) => {
      if (event.type === "machine.connected" && typeof event.machineId === "string") {
        statusRows.delete(event.machineId);
        if (event.replicaId === replicaId) return;
        const conn = local.get(event.machineId);
        if (!conn || conn.connectionId === event.connectionId) return;
        // The runner came back on another replica: this socket is a stale one (outside the publisher's call stack).
        queueMicrotask(() => {
          refuse(conn, "replaced", "Another copy of agentes.chat connected for this computer.", MACHINE_CLOSE.replaced);
          void closeConn(conn, { code: MACHINE_CLOSE.replaced, reason: "replaced" });
        });
        return;
      }
      if (event.type === "machine.accounts" && typeof event.machineId === "string") {
        // New tombstones (a person left): the runner here removes them now (outside the publisher's call stack).
        const conn = local.get(event.machineId);
        const { machineId, orgId } = conn ?? {};
        if (!conn || !machineId || !orgId || conn.protocol < ACCOUNTS_PROTOCOL) return;
        queueMicrotask(
          () =>
            void accountsToRemove(db, orgId, machineId)
              .then((refs) => removeAccounts(conn, refs))
              .catch(() => undefined),
        );
        return;
      }
      if (event.type === CLI_RELEASES_EVENT) {
        releases.forget();
        for (const conn of local.values()) queueMicrotask(() => void sendPins(conn).catch(() => undefined));
        return;
      }
      if (event.type === "machine.agents" && typeof event.orgId === "string") {
        // The org's agents changed: its machines here list them again (outside the publisher's call stack).
        for (const conn of local.values()) {
          if (conn.orgId === event.orgId) queueMicrotask(() => void sendAgents(conn).catch(() => undefined));
        }
        return;
      }
      if (event.type !== "machine.revoke" || typeof event.machineId !== "string") return;
      const { machineId } = event;
      queueMicrotask(
        () =>
          void onlyLenderRevoked(machineId).catch((error) =>
            deps.log?.warn("lent-only change failed", { machineId, error: String(error) }),
          ),
      );
      const conn = local.get(machineId);
      if (!conn) return;
      // Outside the publisher's call stack (in-memory pub/sub delivers synchronously).
      queueMicrotask(() =>
        refuse(conn, "revoked", "This computer was removed from the organization.", MACHINE_CLOSE.revoked),
      );
    }),
  );

  const hub = {
    replicaId,

    /** The pins every computer is sent, no canary's, from the rows cached for the hellos (ADR 0327). */
    async fleetPins() {
      return fleetPins(deps.cliReleases?.on ? await releases.rows() : [], deps.cliReleases);
    },

    /** Hellos turned away busy (`maxHellos`) since the last call, for the process's vitals. */
    takeBusyHellos() {
      const n = busyHellos;
      busyHellos = 0;
      return n;
    },

    /** A socket opened on `/api/machines/connect`: it has `HELLO_TIMEOUT_MS` to say `hello`. */
    open(socket: MachineSocket): MachineConnection {
      const conn: MachineConnection = {
        connectionId: crypto.randomUUID(),
        socket,
        machineId: null,
        orgId: null,
        name: "",
        kind: null,
        authing: false,
        closed: false,
        pending: new Map(),
        lastPong: Date.now(),
        lastSeenWrite: 0,
        openedAt: Date.now(),
        helloTimer: null,
        pingTimer: null,
        protocol: 0,
        pause: null,
      };
      conn.helloTimer = setTimeout(() => {
        // Not a refusal: a runner that just woke up (the Mac slept) may be slow to say hello, and the token is
        // fine. A `refused` frame would make it stop for good; a plain close makes it dial again. A hello still
        // being checked waits on this server, not the runner: closing it would only queue the same hello again.
        if (conn.machineId || conn.authing) return;
        try {
          conn.socket.close(MACHINE_CLOSE.timeout, "no hello");
        } catch {}
      }, helloTimeoutMs);
      return conn;
    },

    async message(conn: MachineConnection, raw: string | Buffer | Uint8Array) {
      // Any frame is a sign of life, not only a pong (which may queue behind a busy runner's output).
      conn.lastPong = Date.now();
      const text = typeof raw === "string" ? raw : new TextDecoder().decode(raw);
      const frame = parseRunnerFrame(text);
      if (!frame) {
        if (!conn.machineId) refuse(conn, "invalid_token", "Send hello first.", MACHINE_CLOSE.badFrame);
        return;
      }
      if (frame.type === "hello") return hello(conn, frame);
      if (!conn.machineId) {
        if (!conn.authing) refuse(conn, "invalid_token", "Send hello first.", MACHINE_CLOSE.badFrame);
        return;
      }
      if (frame.type === "output") conn.pending.get(frame.id)?.onOutput?.(frame.stream, frame.chunk);
      else if (frame.type === "result") conn.pending.get(frame.id)?.settle(frame);
      // The agent browser's live view (ADR 0040): straight to the viewers in memory.
      else if (frame.type === "browser.frame") browserHooks.frame?.(conn.machineId, frame);
      else if (frame.type === "browser.stream.ended") browserHooks.streamEnded?.(conn.machineId, frame);
      else if (frame.type === "browser.pointer") browserHooks.pointer?.(conn.machineId, frame);
      else if (frame.type === "desktop.pointer") browserHooks.desktopPointer?.(conn.machineId, frame);
      else if (frame.type === "stream.starting") browserHooks.streamStarting?.(conn.machineId, frame.streamId);
      else if (frame.type === "browser.captcha.sent") {
        if (conn.orgId && UUID.test(frame.attemptId)) {
          const at = { orgId: conn.orgId, machineId: conn.machineId, attemptId: frame.attemptId };
          await noteCaptchaSent({ db, pubsub }, at).catch(() => undefined);
        }
      } else if (frame.type === "desktop.started") {
        const { type: _, ...start } = frame;
        await recordDesktopStarted(db, { orgId: conn.orgId, machineId: conn.machineId, ...start }).catch(
          () => undefined,
        );
      } else if (frame.type === "pong") await touch(conn, frame);
      else if (frame.type === "task.event") {
        await applyTaskEvent({ db, pubsub }, conn.machineId, frame).catch(() => undefined);
      } else if (frame.type === "mcp.call") {
        if (frame.token) touchBrain(conn, (b) => ofTurn(b, frame));
        mcpCall(conn, frame);
      } else if (frame.type === "mcp.list") {
        touchBrain(conn, (b) => ofTurn(b, frame));
        void mcpList(conn, frame);
      } else if (frame.type === "brain.event" || frame.type === "brain.done") {
        touchBrain(conn, (b) => b.runId === frame.runId);
        // Brain turns (protocol 8, ADR 0032): to whichever replica runs the turn; it checks the machine.
        await pubsub
          .publish(brainTopic(frame.runId), {
            type: frame.type,
            machineId: conn.machineId,
            ...(frame.type === "brain.event" ? { event: frame.event } : {}),
          })
          .catch(() => undefined);
      } else if (frame.type === "task.done") {
        // Not acknowledged on failure: the runner sends it again after its next reconnect.
        await taskDone(conn, frame).catch((error) =>
          deps.log?.warn("task.done failed", { taskId: frame.taskId, error: String(error) }),
        );
      } else if (frame.type === "runner.state") {
        await runnerState(conn, frame).catch((error) =>
          deps.log?.warn("runner.state failed", { machineId: conn.machineId, error: String(error) }),
        );
      } else if (frame.type === "accounts.changed") {
        if (conn.machineId && conn.orgId) {
          const machineId = conn.machineId;
          const orgId = conn.orgId;
          const remove = await syncMachineAccounts({ db, pubsub }, orgId, machineId, frame.accounts).catch((error) => {
            deps.log?.warn("account sync failed", { machineId, error: String(error) });
            return [];
          });
          removeAccounts(conn, remove);
          if (frame.ownUsage) {
            await storeOwnUsage({ db, pubsub }, orgId, machineId, frame.ownUsage).catch((error) =>
              deps.log?.warn("own usage failed", { machineId, error: String(error) }),
            );
          }
        }
      } else if (frame.type === "access.changed" || frame.type === "executors.changed") {
        const machineId = conn.machineId;
        await (frame.type === "access.changed"
          ? storeMachineAccess({ db, pubsub }, machineId, frame.access)
          : storeMachineExecutors({ db, pubsub }, machineId, frame.executors)
        ).catch((error) => deps.log?.warn(`${frame.type} failed`, { machineId, error: String(error) }));
        // A tool turned on or a CLI found (Claude Code, Codex, commands): what waited for this computer goes on.
        if (hooks.online) {
          const online = hooks.online;
          queueMicrotask(
            () =>
              void online(machineId).catch((error) =>
                deps.log?.warn("resume after access change failed", { machineId, error: String(error) }),
              ),
          );
        }
      } else if (frame.type === "cli.fetch") {
        // The turns waiting for this CLI there are alive while it comes (their runner holds them until it is ready).
        // Git for Windows is Claude Code's shell there: its fetch holds Claude Code's turns (ADR 0228 §6).
        const runIds: string[] = [];
        for (const p of conn.pending.values()) {
          const brain = p.brain;
          const waits = brain?.kind ? CLI_OF_KIND[brain.kind] : undefined;
          if (brain && waits && (waits === frame.cli || (frame.cli === "git" && waits === "claude"))) {
            p.touch?.();
            runIds.push(brain.runId);
          }
        }
        if (frame.fetch.state === "failed") {
          const { reason, version } = frame.fetch;
          // Each computer's own report (its id in the message), so a release that fails on many shows how many.
          const message = `${frame.cli} ${version}: ${reason} on computer ${conn.machineId}`;
          // Offline and no build here are the computer's, not the release's: warnings.
          reportCliFailure(deps.errors, FETCH_STAGE[reason], frame.cli, version, message, {
            level: reason === "offline" || reason === "no_build" ? "warning" : "error",
            tags: { reason, machine_id: conn.machineId ?? undefined, org_id: conn.orgId ?? undefined },
          });
        }
        await storeCliFetch({ db, pubsub }, conn.machineId as string, frame.cli, frame.fetch, runIds).catch((error) =>
          deps.log?.warn("cli.fetch failed", { machineId: conn.machineId, cli: frame.cli, error: String(error) }),
        );
      } else if (frame.type === "toolchains.changed") {
        await storeMachineToolchains({ db, pubsub }, conn.machineId, frame.toolchains).catch((error) =>
          deps.log?.warn("toolchains.changed failed", { machineId: conn.machineId, error: String(error) }),
        );
      } else if (frame.type === "browser.changed") {
        const machineId = conn.machineId;
        try {
          const before = await storeMachineBrowser({ db, pubsub }, machineId, frame.browser);
          if (frame.browser.chromeMissing && !before?.chromeMissing) {
            const row = await getMachineById(db, machineId);
            if (row && !row.deletedAt) await chromeWentMissing(row, row.access?.tools.browser === true);
          }
        } catch (error) {
          deps.log?.warn("browser.changed failed", { machineId, error: String(error) });
        }
      } else if (frame.type === "permissions.changed") {
        await storeMachinePermissions({ db, pubsub }, conn.machineId, frame.permissions, frame.allowed).catch((error) =>
          deps.log?.warn("permissions.changed failed", { machineId: conn.machineId, error: String(error) }),
        );
      } else if (frame.type === "workers.changed") {
        await storeMachineWorkers({ db, pubsub }, conn.machineId, frame.failed).catch((error) =>
          deps.log?.warn("workers.changed failed", { machineId: conn.machineId, error: String(error) }),
        );
      } else if (frame.type === "phones.changed") {
        if (conn.protocol >= PHONES_PROTOCOL && conn.orgId) {
          const row = await getMachineById(db, conn.machineId).catch(() => null);
          if (row && !row.deletedAt) await phonesReported(row, frame.phones);
        }
      } else if (frame.type === "room.freed") {
        await hooks
          .roomFreed?.(conn.machineId)
          .catch((error) => deps.log?.warn("room.freed failed", { machineId: conn.machineId, error: String(error) }));
      } else if (frame.type === "keep.ended") {
        await holdEndedOnComputer({ db, pubsub }, conn.machineId, frame).catch((error) =>
          deps.log?.warn("keep.ended failed", { holdId: frame.holdId, error: String(error) }),
        );
      } else if (frame.type === "access.decided") {
        await applyAccessDecided({ db, pubsub }, conn.machineId, frame).catch((error) =>
          deps.log?.warn("access.decided failed", { requestId: frame.requestId, error: String(error) }),
        );
      }
    },

    /** The socket closed (either side): pending requests fail, and the machine goes offline unless replaced. */
    close: closeConn,

    savedTurn,

    // Once the links were handed over another process has them: what the hand-over cut goes on there.
    stopping: () => stopping && !leaving,

    waitsFor(callId: string) {
      const wait = { callId, over: false, end: () => void waiting.delete(wait) };
      waiting.add(wait);
      return wait;
    },

    /** Sends a request to a machine, wherever its socket is. Offline: `MachineOfflineError`. */
    async call<Op extends MachineOp>(
      machineId: string,
      request: Extract<MachineRequest, { op: Op }>,
      options: MachineCallOptions = {},
    ): Promise<MachineReplies[Op]> {
      const conn = local.get(machineId);
      const phoneOp = request.op.startsWith("phone.");
      const phonesNeed = request.op.startsWith("phone.pair.")
        ? PHONE_PAIRING_PROTOCOL
        : request.op === "phone.wifi"
          ? IPHONE_WIFI_PROTOCOL
          : PHONES_PROTOCOL;
      if (conn) {
        if (phoneOp && conn.protocol < phonesNeed) throw phonesTooOld(conn.name);
        if (isNewWork(request)) {
          // A workspace on hold or suspended, or a held agent, starts nothing (`standing.ts`).
          if (conn.orgId) await assertMayStart(db, conn.orgId, request, options);
          // Paused (ADR 0036 §6): nothing new starts; the row says until when, in whose time zone.
          if (pauseActive(conn.pause)) {
            const row = await getMachineById(db, machineId);
            if (row) await assertNotPaused(db, row);
          }
        }
        return callLocal(conn, await outgoing(conn.orgId, request, conn.protocol, conn.machineId), options);
      }
      const row = await getMachineById(db, machineId);
      if (!row || row.deletedAt) throw new MachineOfflineError(row?.name ?? "computer", row?.kind);
      if (!machineOnline(row) || !row.connectedReplica || row.connectedReplica === replicaId) {
        // Asleep by design: whatever asks for it wakes it. Who waits for that does it once, outside: a run's tool
        // (`callWhenBack`), a person's request (`awakeForPerson`); a job fails now.
        if (inStandby(row)) void wantMachine(db, machineId, "call").catch(() => {});
        throw new MachineOfflineError(row.name, row.kind, shownMaintenance(row));
      }
      if (phoneOp && row.protocol < phonesNeed) throw phonesTooOld(row.name);
      if (isNewWork(request)) {
        await assertMayStart(db, row.orgId, request, options);
        await assertNotPaused(db, row);
      }
      const named = await outgoing(row.orgId, request, row.protocol, row.id);
      return callRemote({ ...row, connectedReplica: row.connectedReplica }, named, options);
    },

    /**
     * The machine as tools see it: online here, or online (and recently seen) on another replica. Its row is read at
     * most every `STATUS_ROW_MS` per computer (`statusRows`): every computer tool asks, and a run's burst asks in a row.
     */
    async status(machineId: string): Promise<MachineStatus | null> {
      const row = await statusRows.getOrLoad(machineId, () => getMachineById(db, machineId));
      if (!row || row.deletedAt) return null;
      const online = local.has(machineId) || (machineOnline(row) && row.connectedReplica !== replicaId);
      const pause = machinePause(row);
      const maintenance = shownMaintenance(row);
      return {
        id: row.id,
        orgId: row.orgId,
        name: row.name,
        kind: row.kind,
        pairedByUserId: row.pairedByUserId,
        online,
        lastSeenAt: row.lastSeenAt?.toISOString() ?? null,
        execAllowed: row.execAllowed,
        os: row.os,
        protocol: row.protocol,
        executors: row.executors ?? {},
        paused: pause ? { until: pause.until, timezone: await machineOwnerTimezone(db, row).catch(() => null) } : null,
        access: row.access ?? null,
        // Still starting after its standby ended counts too: what waits for it waits on (`shownStandby`).
        standby: inStandby(row) || shownStandby(row),
        ...(maintenance ? { maintenance, ...(shownMoving(row) ? { moving: true } : {}) } : {}),
        ...(row.executors?.mode === "system" ? { mode: "system" as const } : {}),
      };
    },

    async agentsChanged(orgId: string) {
      await Promise.all(
        [...local.values()].filter((c) => c.orgId === orgId).map((c) => sendAgents(c).catch(() => undefined)),
      );
      await publishMachineAgentsChanged(pubsub, orgId);
    },

    /** Something wants the computer now: the workspace's own one keeps when, and asks to wake from standby. */
    wake: (machineId: string, why: WakeWhy) => wantMachine(db, machineId, why),

    /** Missions plug in their MCP tools and their reconnect follow-up (set once the engine is built). */
    setMissionHooks(next: MachineMissionHooks) {
      hooks = next;
    },

    /** The agent browser's live view plugs in (set once the engine is built). */
    setBrowserHooks(next: MachineBrowserHooks) {
      browserHooks = next;
    },

    /** Whether this replica holds the machine's socket. */
    isLocal: (machineId: string) => local.has(machineId),

    /** This process is about to stop (`handOverLinks` follows): it asks for no more links. */
    askNoMoreLinks() {
      dialsElsewhere = true;
    },

    /**
     * Whether the computer's link is here, once asked of the process holding it (`handsOver`): a live view only works
     * where the link is, and the runner dials the process its proxy sends new sockets to, as whoever opened the view.
     * One between two links (`shownReconnecting`) is waited for as long.
     */
    async bringHere(machineId: string): Promise<boolean> {
      if (local.has(machineId)) return true;
      if (!deps.handsOver || leaving || stopping) return false;
      const asked = bringing.get(machineId);
      if (asked) return asked.promise;
      const asking = Promise.withResolvers<boolean>();
      bringing.set(machineId, asking);
      let sent = false;
      const timer = setTimeout(() => {
        if (sent) dialsElsewhere = true;
        asking.resolve(false);
      }, BRING_WAIT_MS);
      try {
        const row = await getMachineById(db, machineId);
        const holder = row && machineOnline(row) ? row.connectedReplica : null;
        if (holder ? holder === replicaId || dialsElsewhere : !row || !shownReconnecting(row)) asking.resolve(false);
        else if (holder) {
          sent = true;
          await pubsub.publish(machineRpcTopic(holder), { type: "machine.handover", machineId, from: replicaId });
        }
        return await asking.promise;
      } catch {
        return false;
      } finally {
        clearTimeout(timer);
        bringing.delete(machineId);
        asking.resolve(false);
      }
    },

    /** The protocol of a computer whose socket is here; null when it isn't here. */
    localProtocol(machineId: string): number | null {
      return local.get(machineId)?.protocol ?? null;
    },

    /**
     * `browser.handoff` to a computer whose socket is here (protocol 12+), for
     * its desktop app; false when it isn't here or too old (nothing to do).
     */
    sendBrowserHandoff(machineId: string, agentId: string, handoff: BrowserHandoffInfo | null): boolean {
      const conn = local.get(machineId);
      if (!conn || conn.protocol < BROWSER_PROTOCOL) return false;
      send(conn, { type: "browser.handoff", agentId, handoff });
      return true;
    },

    /**
     * Before `stop()`, where another process takes new sockets: closes every computer's link over `ms`, one by one, so
     * each dials again at once and lands there. One in the middle of a request that would be cut goes once that ended,
     * or at the end. Those with a live view open here go last, together: whoever watches moves only when the apps'
     * sockets close, right after this.
     */
    async handOverLinks(ms: number) {
      leaving = true;
      clearLine();
      const until = Date.now() + ms;
      const closing: Promise<void>[] = [];
      let last: string | null = null;
      while (local.size > 0) {
        const left = until - Date.now();
        const here = [...local.values()];
        const free = here.filter((conn) => !busy(conn));
        const unwatched = here.filter((conn) => !browserHooks.watched?.(conn.machineId as string));
        if (left <= 0 || (unwatched.length === 0 && free.length === here.length)) {
          closing.push(...here.map((conn) => letGo(conn, SERVER_HANDOVER_CLOSE)));
          break;
        }
        const next = nextToGo(
          unwatched.filter((conn) => free.includes(conn)),
          last,
        );
        if (next) {
          last = next.orgId;
          closing.push(letGo(next, SERVER_HANDOVER_CLOSE));
        }
        if (local.size > 0) await Bun.sleep(next ? left / here.length : Math.min(left, HANDOVER_LOOK_MS));
      }
      await Promise.all(closing);
    },

    /** Stops listening and closes every socket (shutdown, tests): drops of our own, not the computers'. */
    async stop() {
      stopping = true;
      clearLine();
      for (const off of subscriptions) off();
      subscriptions.length = 0;
      for (const conn of [...local.values()]) {
        // Nobody could answer for these once this process is gone: they are told as dropped now.
        for (const [id, p] of conn.pending) if (p.held) send(conn, { type: "cancel", id });
        await letGo(conn, SERVER_STOP_CLOSE);
      }
      // Nothing more is heard of these, and their sockets are gone: the runner sends them again to the next server.
      for (const hear of handed.values()) hear({ over: true });
    },

    /**
     * After `stop()`: waits (at most `ms`) for the `mcp.call`s still running here, so their answers are stored
     * before the database closes and the runner's copy on the next server gets them instead of a cut-off. A command
     * still waiting for its computer by then is left to the next server: its row says so (`gone`), and it is taken over
     * there at once, not after the time a process that may be alive gets.
     */
    async drain(ms: number) {
      if (mcpCalls.size > 0) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([
          Promise.allSettled([...mcpCalls.values()]),
          new Promise<void>((resolve) => {
            timer = setTimeout(resolve, ms);
          }),
        ]);
        clearTimeout(timer);
      }
      const left = [...waiting];
      if (left.length === 0) return;
      // Here first, then in the rows: never two processes asking for one command.
      for (const wait of left) wait.over = true;
      await db
        .update(machineRpc)
        .set({ reply: sql`jsonb_set(${machineRpc.reply}, '{gone}', 'true')` })
        .where(
          and(
            gt(machineRpc.createdAt, new Date(Date.now() - RUN_TOOL_TOKEN_TTL_MS)),
            eq(machineRpc.status, "failed"),
            inArray(
              sql`${machineRpc.request}->'answers'->>'callId'`,
              left.map((wait) => wait.callId),
            ),
          ),
        )
        // Not said: the next server waits as for a process that died.
        .catch(() => undefined);
    },
  };
  return hub;
}

export type MachineHub = ReturnType<typeof createMachineHub>;
