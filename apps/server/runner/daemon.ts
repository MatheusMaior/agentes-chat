import { spawn } from "node:child_process";
import type { EventEmitter } from "node:events";
import { mkdirSync, realpathSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { GROK_ACCOUNT_HOMES } from "@agenteschat/adapters/command-policy";
import { type KnownLabel, scrubLogLine } from "@agenteschat/adapters/error-scrub";
import {
  cgroupCounters,
  cpuAndSystem,
  diskFigures,
  diskSpace,
  LoadWindow,
  machineSize,
  sampleLoad,
  TrafficWindow,
} from "@agenteschat/adapters/host-stats";
import {
  type AccountKind,
  type AgentScope,
  ALL_AGENTS,
  DISK_PARTS_MS,
  isAccountId,
  isAccountKind,
  isOsPermission,
  LOAD_SAMPLE_MS,
  MACHINE_PROTOCOL_VERSION,
  type MachineAgent,
  type MachineOs,
  type MachineReplies,
  type MachineRequest,
  type MachineSize,
  OWN_USAGE_ID,
  REPORT_LOG_LINES,
  type RunnerAccess,
  type RunnerFrame,
  type RunnerInfo,
  type RunnerPause,
  type RunnerReportParts,
  type RunnerToolchains,
  type RunnerTools,
  SHARED_LOGIN_SETTLE_MS,
  TASK_LIMIT_BOUNDS,
  type TaskRoomReport,
} from "@agenteschat/adapters/machine-protocol";
import { type ProxyAddress, parseProxyUrl } from "@agenteschat/adapters/proxy-dial";
import { redactCommon } from "@agenteschat/adapters/redact";
import {
  type ActivityEntry,
  type ActivitySaid,
  CONTROL_PROTOCOL_VERSION,
  type ControlAccessRequest,
  type ControlConfig,
  type ControlConfigPatch,
  type ControlEvent,
  type ControlJob,
  type ControlReplies,
  type ControlStatus,
} from "@agenteschat/adapters/runner-control";
import type { PinCli } from "@agenteschat/providers/cli-pins";
import {
  AccessRequests,
  addFolder,
  allowedFor,
  ControlError,
  checkFolder,
  parseAgents,
  readAgents,
  realFoldersFor,
  reduceAccess,
  removeFolder,
  setFolderAgents,
  setTool,
  TOOL_NAMES,
  writeAgents,
} from "./access";
import { AccountBrains } from "./account-brains";
import {
  accountSelfCheck,
  SELF_CHECK_DEFERRED,
  SELF_CHECK_EVERY_MS,
  SELF_CHECK_RETRY_MS,
  SELF_CHECK_SETTLE_RETRY_MS,
} from "./account-check";
import { AccountManager, grokSandboxFails, lchownTree, SYSTEM_ACCOUNTS_ROOT } from "./accounts";
import { ActivityLog } from "./activity";
import { agentsCopy, agentsReach, type RunAs } from "./agent-reach";
import {
  AccountUsers,
  type AgentUser,
  AgentUsers,
  agentGid,
  agentTmpMemoryBytes,
  authEgressPrefix,
  denySchedulers,
  ensureGitCacheUser,
  GIT_CACHE_DIR,
  grantGitCache,
  idleTmpLines,
  keepContainers,
  readAgentUsers,
  rootlessContainers,
  stopContainers,
  systemLauncher,
  trustedNetworkLauncher,
} from "./agent-users";
import { AppControl } from "./apps";
import { BrainManager, readyRoom } from "./brain";
import { CodexAppServers } from "./brain-codex-app";
import { reclaimIdleCli } from "./brain-route";
import { VoiceBrains } from "./brain-voice";
import { BrowserManager } from "./browser";
import {
  ensureBrowserBindPolicy,
  ensureBrowserBindPolicyAsync,
  prepareAgentsInBackground,
} from "./browser-bind-policy";
import { BrowserViews } from "./browser-views";
import { CallPriority } from "./call-priority";
import {
  CLI_COMMAND,
  CLI_OF_BRAIN,
  CliCopies,
  type CliCopiesOptions,
  holdCliSelfUpdates,
  isPinCli,
  pinJitterMs,
  systemCopy,
} from "./cli-copies";
import { CliInstaller, type CliInstallerOptions, gitBashPath } from "./cli-install";
import { readCodexAccount } from "./codex-account";
import { codexSandboxReport } from "./codex-windows";
import {
  accessToStore,
  configPath,
  connectUrl,
  DEFAULT_AGENT_UID_RANGE,
  effectiveAccess,
  expandHome,
  normalizeServerUrl,
  normalizeStored,
  pairedConfig,
  pauseOf,
  type RunnerConfig,
  readStoredConfig,
  type StoredConfig,
  watchConfig,
  writeConfig,
} from "./config";
import { type ConnectionOutcome, type Dial, RunnerConnection } from "./connection";
import { DesktopManager } from "./desktop";
import { DesktopSessions, type DesktopUser, runnerUser, systemDesktopUser } from "./desktop-session";
import { agentsDisk, type DiskMeasure, diskLayout, keepDiskParts, keptDiskParts, measureDiskParts } from "./disk-parts";
import { EgressObservation, probeEgress } from "./egress";
import {
  EGRESS_RELAY_SOCKET,
  egressProxyState,
  hasOwnProxy,
  setEgressProxy,
  startEgressProxy,
  startEgressRelay,
  writeEgressPolicy,
} from "./egress-relay";
import { EgressShare } from "./egress-share";
import { NetworkChangingError, RUNNER_VERSION, RunnerError } from "./errors";
import { agentsGoLast, spawnBehind } from "./exec";
import { cachedExecutors, EXECUTORS_TTL_MS, type ExecutorRun, inHomeDirs, setCodexForAgents } from "./executors";
import type { AskFolder } from "./folder-ask";
import { systemGitCache } from "./git";
import {
  closeIdleUnderPressure,
  type HandlerContext,
  NEW_WORK_OPS,
  type RequestObserver,
  type RequestOutcome,
} from "./handlers";
import { Holds } from "./holds";
import { SYSTEM_LAUNCHER, SYSTEM_RUNNER_DIR } from "./install-script";
import { IphoneSetup, type IphoneSetupOptions } from "./iphone-setup";
import { currentProcess, isCompiled, selfCommand } from "./launch";
import { LocalToolsSeen } from "./local-mcp";
import { tailLines } from "./logfile";
import { addUsualDirs, adoptLoginPath } from "./login-path";
import { LoopbackGuard, loopbackEndpoints, runnerEndpoints } from "./loopback-guard";
import { removeMaestriPairings } from "./maestri";
import { McpBridge, type McpTaskInfo, mcpSocketPath } from "./mcp";
import { type MachineDevice, machineDevice, machineModel } from "./model";
import {
  AgentNetworks,
  desktopUsesHostNetwork,
  type NetworkConfig,
  NetworkDrain,
  networkConfig,
  networkKey,
  PassProcesses,
  readNetworkPins,
  readNetworkProcesses,
  readNetworkTransitions,
  uidHasOtherProcesses,
  writeNetworkState,
} from "./network-state";
import { type CachedLogo, logoDataUrl, readCachedLogo, removeCachedLogo, syncOrgLogo } from "./org-logo";
import { fullDiskAccess, PERMISSION_NEEDS_FILE, PermissionNeeds, screenAllowed, screenShimDir } from "./os-permissions";
import { type DeviceGrant, devicePair, type FetchFn, LINK_CODE, PairingError, uniqueWorkspace } from "./pairing";
import { ackPark, takePark } from "./park";
import { ParkedClis, parkedClis } from "./parked-clis";
import { agentWorkspace } from "./paths";
import { iphonesWifiFileOf, PhoneManager, type PhoneManagerOptions } from "./phones";
import { agentSecrets, secretValue } from "./secrets";
import { AGENTS_CGROUP, systemdBooted } from "./service";
import {
  ensureSingleShared,
  ensureSystemShared,
  orgShared,
  SHARED_FIX_MS,
  SHARED_SIZE_MS,
  type SharedSpec,
  shareAgentFiles,
  sharedSizeGb,
  systemShared,
  withShared,
} from "./shared-folder";
import { ackStandby, readStandby, refusesStandby, STANDBY_POLL_MS, standbyOn, watchStandby } from "./standby";
import { prepareSystemStartPage, type StartPageData } from "./start-page";
import { DataSockets, RELAYED_FILE, RelayCount } from "./streams";
import {
  launchWorker,
  Supervisor,
  type SupervisorOptions,
  type WorkerDesktop,
  type WorkerDesktopUse,
  type WorkerState,
} from "./supervisor";
import { roomNews, type SettledTask, TaskManager, type TaskRoomReading } from "./tasks";
import { runnerTerminalUser, systemTerminalUser, Terminals, type TerminalUser } from "./terminal";
import { cachedToolchains, quickToolchains, TOOLCHAINS_FILE, xcodeBlocked } from "./toolchains";
import { sweepCertificates } from "./vault";
import { XcodeFixer, type XcodeFixOptions } from "./xcode-fix";

/**
 * The runner's long-lived core, shared by `agentes-runner start` (terminal,
 * OS service) and `agentes-runner app` (the desktop app's child, ADR 0036):
 *
 * - `config.json` is the single source of settings. It is watched; a change
 *   from the app, a terminal command or an editor is applied at once (pause,
 *   access, limits), and a new pairing reconnects.
 * - One session per pairing: the task journal, brain processes, the local
 *   MCP endpoint and the connection to the server. Background tasks outlive
 *   sessions and the runner (ADR 0029).
 * - Pause (protocol 9) and access (protocol 10) live in the config; changes
 *   go to the server (`runner.state`, `access.changed`) and to the app.
 * - Every request becomes a job for the app's "now" and a line in the local
 *   activity log (secrets masked).
 */

/**
 * Where the runner reads free memory (Linux), an idle Claude Code closes when memory runs short (a turn that needs its
 * room, `reclaim`, or `closeIdleUnderPressure`), so keeping it warm costs no admission: follow-ups skip a cold start
 * and keep the prompt cache. The idle limit there is only a backstop, as long as a session is picked up again
 * (`SESSION_IDLE_MS` on the server). Elsewhere a count of turns decides room and one process per agent stays open,
 * for half an hour: `closeIdleUnderPressure` reads macOS's and Windows's memory too.
 */
const MEMORY_READ = process.platform === "linux";
/** How often the tasks' room is read for the server (sent only when it changed). */
const TASK_ROOM_REPORT_MS = 15_000;
/** How often the agents' public address is looked up (a curl through an agent's whole launch). */
const EGRESS_SAMPLE_MS = 30_000;
/**
 * With no turn running and the address steady, looks passed over between two lookups. Few, since a lending computer
 * that goes offline or comes back is noticed by the lookup alone. A lookup is also what shows a lent connection in use
 * on an idle computer, so they stay well under `EGRESS_VIA_SHOWN_MS` (`machines.ts`) apart.
 */
const EGRESS_IDLE_SKIPS = 1;
const IDLE_TMP_SWEEP_MS = 60 * 60_000;
/** How often the desktops' packages are looked at again: a person who just installed them waits on the app. */
const SCREENS_LOOK_MS = 60_000;

/**
 * Background tasks at once, sized to the computer's memory: one per 1.5 GiB left after 4 GiB for the system and the
 * person's own apps (a task is a coding CLI with its tools, 0.5 to 1 GB), at least 3 (the fixed default before: it
 * fits a small laptop) and at most the bound. CPUs don't count: a task mostly waits on its model. A container's or
 * slice's limit counts, not the host's.
 */
export function sizedTaskLimit(size: Pick<MachineSize, "memoryGb" | "limit">): number {
  const { memoryGb } = size.limit ?? size;
  // memoryGb is in halves, so (memoryGb - 4) * 2 is whole and the division by 3 floors exactly.
  return Math.min(TASK_LIMIT_BOUNDS[1], Math.max(3, Math.floor(((memoryGb - 4) * 2) / 3)));
}

/** Claude Code's keep-warm limits by platform (the desktop app's Preferences show the same, `defaultLimits`). */
export const brainLimitsFor = (platform: NodeJS.Platform) =>
  platform === "linux"
    ? { brainIdleMinutes: 60, brainMaxProcesses: 8 }
    : { brainIdleMinutes: 30, brainMaxProcesses: 1 };

export const DEFAULT_LIMITS = {
  maxConcurrentTasks: sizedTaskLimit(machineSize(os.homedir())),
  taskMaxSeconds: 4 * 3600,
  ...brainLimitsFor(process.platform),
} as const;

/**
 * Codex app-servers close for memory only after every idle Claude Code (`CodexAppServers.reclaimIdle` is the fallback),
 * so they keep the shorter limits.
 */
const CODEX_DEFAULT_LIMITS = {
  brainIdleMinutes: MEMORY_READ ? 20 : 3,
  brainMaxProcesses: MEMORY_READ ? 2 : 1,
} as const;

const codexLimits = (c: Pick<StoredConfig, "brainIdleMinutes" | "brainMaxProcesses"> | null | undefined) => ({
  idleMs: (c?.brainIdleMinutes ?? CODEX_DEFAULT_LIMITS.brainIdleMinutes) * 60_000,
  maxProcesses: c?.brainMaxProcesses ?? CODEX_DEFAULT_LIMITS.brainMaxProcesses,
});

/** Bounds for `config.set` (the app's Preferences). */
const LIMIT_BOUNDS: Record<keyof typeof DEFAULT_LIMITS, [number, number]> = {
  maxConcurrentTasks: [...TASK_LIMIT_BOUNDS],
  taskMaxSeconds: [60, 24 * 3600],
  brainIdleMinutes: [1, 24 * 60],
  brainMaxProcesses: [1, 10],
};

/** Error codes that mean "refused here" in the activity log (not "it broke"). */
const REFUSED = new Set(["paused", "not_allowed", "exec_disabled", "outside_workspace"]);

/** Between two steps of an agent whose model runs elsewhere nothing goes on here: its work is over after this long. */
const STEP_GAP_MS = 2 * 60_000;

/** How often the agents' browsers are looked at again for the app (one left idle stops counting as open). */
const BROWSER_STATE_POLL_MS = 5000;

export function machineOs(): MachineOs {
  switch (process.platform) {
    case "linux":
      return "linux";
    case "darwin":
      return "darwin";
    case "win32":
      return "windows";
    default:
      return "other";
  }
}

/** The workspace folder, created, as a real path. */
export function prepareWorkspace(dir: string): string {
  mkdirSync(dir, { recursive: true });
  return realpathSync(dir);
}

/**
 * The config after a device-code pairing. Limits of an earlier pairing of
 * this home stay; access starts from `tools` with no folders, except when
 * the server gave back the same machine (a reconnect, or a workspace's computer
 * moved to new hardware with its files): its folders, tools, allowed services
 * and pause stay.
 * The mode always stays: a system home paired again must never become a
 * root runner that does agents' work itself.
 */
export function configFromGrant(
  prev: StoredConfig | null,
  input: { server: string; grant: DeviceGrant; workspace: string; name?: string; tools: RunnerTools; desktop: boolean },
): StoredConfig {
  const { grant, tools } = input;
  const same = prev?.machineId === grant.machineId && prev?.server === input.server;
  return {
    ...(prev?.mode ? { mode: prev.mode } : {}),
    ...(prev?.agentUidRange ? { agentUidRange: prev.agentUidRange } : {}),
    ...(prev?.networkLauncher ? { networkLauncher: prev.networkLauncher } : {}),
    ...(prev?.networkMark ? { networkMark: prev.networkMark } : {}),
    ...(prev?.networkDrainSeconds ? { networkDrainSeconds: prev.networkDrainSeconds } : {}),
    ...(prev?.networkRevision !== undefined ? { networkRevision: prev.networkRevision } : {}),
    ...(prev?.networkAuthRoute ? { networkAuthRoute: prev.networkAuthRoute } : {}),
    ...(prev?.claudeSharedLogin ? { claudeSharedLogin: prev.claudeSharedLogin } : {}),
    ...(prev?.agentTmpOnDisk ? { agentTmpOnDisk: prev.agentTmpOnDisk } : {}),
    ...(prev?.maxConcurrentTasks ? { maxConcurrentTasks: prev.maxConcurrentTasks } : {}),
    ...(prev?.taskMaxSeconds ? { taskMaxSeconds: prev.taskMaxSeconds } : {}),
    ...(prev?.brainIdleMinutes ? { brainIdleMinutes: prev.brainIdleMinutes } : {}),
    ...(prev?.brainMaxProcesses ? { brainMaxProcesses: prev.brainMaxProcesses } : {}),
    ...(input.desktop || prev?.managedBy === "desktop" ? { managedBy: "desktop" as const } : {}),
    server: input.server,
    machineId: grant.machineId,
    name: grant.name || input.name || os.hostname(),
    token: grant.token,
    workspace: input.workspace,
    exec: tools.commands,
    ...(grant.org.id ? { orgId: grant.org.id } : {}),
    ...(grant.org.name ? { orgName: grant.org.name } : {}),
    // A desktop turned off before pairing (the installer's `--no-pair --no-desktop`) stays off.
    access:
      same && prev?.access
        ? prev.access
        : { folders: [], tools: prev?.access?.tools.desktop === false ? { ...tools, desktop: false } : tools },
    ...(same && prev?.services?.length ? { services: prev.services } : {}),
    ...(same && prev?.paused ? { paused: prev.paused } : {}),
  };
}

/**
 * The machine this home was on `server`, to reconnect it instead of making a
 * new one (the id stays in the config after a refusal and after "leave"),
 * with the token it had there: the server reconnects a machine only for a
 * computer that proves it held that machine's token (ADR 0036 §5).
 * Undefined for another server, a home never paired, or no token kept.
 */
export function previousMachineFor(
  prev: StoredConfig | null,
  server: string,
): { machineId: string; token: string } | undefined {
  const token = prev?.token ?? prev?.previousToken;
  return prev?.machineId && prev.server === server && token ? { machineId: prev.machineId, token } : undefined;
}

/** What `POST /api/machines/device` is told about this computer; `model` (`machineModel`) names it there. */
export function deviceInfo(name?: string, previous?: { machineId: string; token: string }, model?: string) {
  return {
    ...(name ? { name } : {}),
    os: machineOs(),
    arch: os.arch(),
    hostname: os.hostname(),
    ...(model ? { model } : {}),
    version: RUNNER_VERSION,
    ...(previous ? { previousMachineId: previous.machineId, previousToken: previous.token } : {}),
  };
}

/** `16:24`, or `Oct 18 16:24` when not today (local time; the person's own computer). */
export function shortTime(iso: string, now = Date.now()) {
  const d = new Date(iso);
  const hm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  const today = new Date(now);
  if (d.toDateString() === today.toDateString()) return hm;
  return `${d.toLocaleString("en", { month: "short" })} ${d.getDate()} ${hm}`;
}

/** Who agents' commands run as on this computer (`os.userInfo` throws for a uid with no passwd entry). */
const OS_USER = (() => {
  try {
    return os.userInfo().username;
  } catch {
    return "";
  }
})();

const firstLine = (s: string, max = 120) => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max)}…` : t;
};

interface Session {
  config: RunnerConfig;
  network: NetworkConfig;
  changeNetwork(value: NetworkConfig): boolean;
  workspaceReal: string;
  tasks: TaskManager;
  brains: BrainManager;
  /** The agents speaking in live calls. */
  voice: VoiceBrains;
  /** System mode: the CLIs of Claude sign-ins several agents share, run by root. */
  accountBrains: AccountBrains | null;
  codexApp: CodexAppServers;
  mcp: McpBridge;
  browser: BrowserManager;
  /** Desktop and terminal streams (ADR 0058): they end with the session. */
  streams: DataSockets;
  /** The agents' use of their desktops (ADR 0062): its helpers end with the session, the desktops don't. */
  desktopUse: DesktopManager;
  /** The person's apps (ADR 0258); never in system mode. */
  apps: AppControl;
  connection: RunnerConnection;
  /** System mode: the agents' workers, where all their work runs. */
  supervisor: Supervisor | null;
  /** System mode: each agent's OS user, made on its first request. */
  agentUser: ((agent: AgentScope) => AgentUser) | null;
}

export interface DaemonOptions {
  home: string;
  mode: "start" | "app";
  log: (line: string) => void;
  /** App mode: events for the desktop app. */
  onEvent?: (event: ControlEvent) => void;
  /** Terminal mode: lines for the person (a folder request and the command that allows it). */
  print?: (line: string) => void;
  /** Terminal mode on a Mac with no agentes.chat app: asks the person there for a folder an agent wants. */
  askFolder?: AskFolder;
  /** App mode: the runner's log file (diagnostics read its end). */
  logFile?: string;
  /** Where new app-mode workspaces go (default `~/agentes`). */
  workspaceBase?: string;
  /** How this runner starts itself (default: this process; compiled or runtime + script). */
  self?: { command: string[]; compiled: boolean };
  /** Tests. */
  appCommand?: string[];
  dial?: Dial;
  fetch?: FetchFn;
  /** Tests: an address observation without network or a real agent process. */
  probeEgress?: typeof probeEgress;
  executors?: () => RunnerInfo["executors"];
  /** App mode: takes the login shell's PATH again before "Check again" looks for the coding CLIs. */
  refreshPath?: () => void;
  /** Tests: this computer's model and kind of box, and when they land. */
  device?: () => Promise<MachineDevice>;
  /** Tests: how the coding CLIs' looks run (the background cache stays real). */
  executorRun?: ExecutorRun;
  /** Tests (system mode): how a CLI's `--version` runs as the agents (`agentsReach`). */
  agentsRun?: RunAs;
  /** How the accounts' CLIs start (default `claude` / `codex`). */
  accountCommands?: Partial<Record<AccountKind, string[]>>;
  now?: () => number;
  watch?: boolean;
  caffeinate?: boolean;
  pairSleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /**
   * Tests (system mode): how agents' users are found and their workers started, and, when given, each agent's check:
   * at the runner's start (`prepareAgentsInBackground`) and as its worker starts unless that one passed (none otherwise).
   */
  workers?: Pick<SupervisorOptions, "user" | "start"> & {
    check?: { background: (user: AgentUser, signal: AbortSignal) => Promise<void>; now: (user: AgentUser) => void };
  };
  /**
   * Tests (system mode): where the account folders are (Grok Build's under `root` too unless `grokRoot`), how one is
   * handed to an agent's user, and what goes before root's Claude CLIs (none when left out).
   */
  systemAccounts?: {
    root: string;
    grokRoot?: string;
    chown: (file: string, uid: number, gid: number) => Promise<void>;
    authEgress?: () => string[] | null;
  };
  /** Tests (system mode): the sign-ins' users, and the self-check that opens Claude's own login for all agents. */
  accountUsers?: Pick<
    AccountUsers,
    "sweep" | "stopScopes" | "sweepAgent" | "launcher" | "remove" | "ensure" | "room" | "bridge" | "carry" | "setAside"
  >;
  selfCheck?: () => Promise<string | null>;
  /** Tests: how soon a failed self-check runs again (`SELF_CHECK_RETRY_MS`). */
  selfCheckRetryMs?: number;
  /** Tests: how often the desktops' packages are looked at again (`SCREENS_LOOK_MS`). */
  screensLookMs?: number;
  /** Tests: what `hello.toolchains` says instead of a look at the computer's tools. */
  toolchains?: () => RunnerToolchains | undefined;
  /** Tests: whether macOS's Screen Recording is on for the app (`screenAllowed`), and how often a wait is read again. */
  screenAllowed?: () => Promise<boolean | null>;
  permissionReadEveryMs?: number;
  /** Tests: the system whose refusals a failed command's output is read for (`permissionOfOutput`). */
  platform?: string;
  /** Tests: the phones' tools and folders, or `false` for none (a single-user runner looks for phones). */
  phones?: Partial<PhoneManagerOptions> | false;
  /** Tests: the iPhone setup's tools and folders. */
  iphone?: Partial<IphoneSetupOptions>;
  /** Tests: the Xcode fix's tools and timings. */
  xcodeFix?: Partial<XcodeFixOptions>;
  /** Tests: how `cli.install` installs. */
  cliInstall?: Partial<CliInstallerOptions>;
  /**
   * Tests: this computer as a Windows one (`CODEX_UNELEVATED_PROTOCOL`): its build for `hello`, and how what holds
   * Codex's commands there is chosen (default `windowsCodexSandbox`). Default: this computer's on Windows, else none.
   */
  windows?: { build: string; chooseCodexSandbox?: (version: string) => Promise<unknown> } | null;
  /**
   * The runner fetches its own copy of a coding CLI where the person's is older than the pinned one or missing
   * (`CliCopies`, ADR 0228 §6): on for the runner people run (`main.ts`), off in tests unless they ask.
   */
  cliCopies?: boolean | Partial<CliCopiesOptions>;
  /**
   * The service's runner: the desktop switch comes on by itself (`desktopsOutOfBox`), and where this answers true the
   * runner installs the desktops' missing packages itself.
   */
  installDesktops?: () => boolean;
  /**
   * Where tasks read their room (`TaskManagerOptions.room`; system mode tells its workers to read it too): the machine's
   * own for the runner people run (`main.ts`), none in tests unless they ask, so a busy test machine decides nothing.
   */
  taskRoom?: () => TaskRoomReading;
}

/** What a task is in its activity words: a shell task's command, or the CLI that works it (the app names it). */
const taskWhat = (job: Pick<ControlJob, "summary" | "said">): Record<string, string> =>
  job.said?.executor ? { executor: job.said.executor } : { what: job.summary };

export class RunnerDaemon implements RequestObserver {
  private stored: StoredConfig | null = null;
  private config: RunnerConfig | null = null;
  /** The config text last read or written (the watcher skips our own writes). */
  private lastText: string | null = null;
  private session: Session | null = null;
  private reconciling: Promise<void> = Promise.resolve();
  /** A session that ended on its own, still closing (its MCP socket must be gone before the next listens). */
  private closing: Promise<void> = Promise.resolve();
  private connState: ControlStatus["connection"] = "unpaired";
  private refused: { token: string; reason: ConnectionOutcome["reason"] } | null = null;
  private agents: MachineAgent[] = [];
  private egress = new EgressObservation();
  /** The start pages couldn't be written: the next look at the network tries again. */
  private startPagesFailed = false;
  private probingEgress = false;
  /** The agent and network last looked through, and the regular looks passed over since (`EGRESS_IDLE_SKIPS`). */
  private egressLook = { through: "", skipped: 0 };
  private observeEgress = false;
  /** ADR 0237: what this computer lends (a person's), and the socket the workspace's own computer offers its guard. */
  private egressShare: EgressShare | undefined;
  private egressRelay: { close(): void } | null = null;
  /**
   * ADR 0237 on a self-hosted server: the loopback proxy of a computer that borrows a person's internet. Once up it
   * stays up (processes started while it lent keep its address); `egressLent` says whether it asks the server.
   */
  private egressProxy: Promise<{ port: number; close(): void }> | null = null;
  private egressPort: number | null = null;
  private egressLent = false;
  /** The server says this computer borrows a person's internet (ADR 0237). */
  private borrowsLent = false;
  /** `welcome.publicHost`: what its agents' git remotes and links name the server by. */
  private publicHost: string | null = null;
  /** The proxy the workspace chose for its agents (ADR 0262): user and password in memory only. */
  private customProxy: ProxyAddress | null = null;
  /** ADR 0237 (amendment 2026-11-27 c): the workspace uses only the lending computer's internet. */
  private egressOnly = false;
  private refusedNetworkKey: string | null = null;
  private networkWriteFailed = false;
  private egressGeneration = 0;
  private readonly uidNetworks: AgentNetworks;
  private readonly networkUsers = new Map<number, AgentUser>();
  private writtenNetworkPins = "";
  private readonly networkDrain: NetworkDrain;
  private sentNetworkTransition = "";
  private readonly retiredNetworkAgents = new Set<string>();
  private readonly networkRetirementWarnings = new Set<string>();
  private readonly networkProcesses = new PassProcesses();
  private readonly jobs = new Map<string, ControlJob>();
  /** The agents' requests being answered now, jobs or not, and when the last one ended (`live`). */
  private readonly working = new Set<string>();
  private workedAt = 0;
  readonly activity: ActivityLog;
  private readonly requests: AccessRequests;
  /** Folder requests not shown in a window yet, and the one on screen (`askNextFolder`). */
  private readonly toAsk = new Set<string>();
  private asking: { requestId: string; window: AbortController } | null = null;
  private pairing: AbortController | null = null;
  private stopWatch: (() => void) | null = null;
  private stopStandbyWatch: (() => void) | null = null;
  private readonly timers: ReturnType<typeof setInterval>[] = [];
  /** The tasks' room last told to the server (`reportRoom`). */
  private roomSaid: { room: TaskRoomReport; at: number } | null = null;
  /** Protocol 22: how busy this computer got over the last day (rides on `pong`). */
  private readonly load = new LoadWindow();
  /** The agents' browsers' last day of traffic (protocol 23). */
  private readonly traffic = new TrafficWindow();
  /** The computer's shared folder (ADR 0115) once the session made it, and its last measured size. */
  private shared: string | null = null;
  private sharedGb: number | undefined;
  /** What takes the workspace disk by kind and by agent (`disk-parts.ts`), once measured or kept from before a restart. */
  private diskParts: DiskMeasure | null = null;
  private measuringDisk = false;
  /** System mode's folder (real path) and group, for `shareFiles`; null elsewhere. */
  private sharedGroup: Required<SharedSpec> | null = null;
  private sharing = false;
  private sharingProblem = "";
  /** System mode: what this process relayed to the server, per stream (`relayed.json`). */
  private readonly relayed = new RelayCount();
  private resumeTimer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;
  private stopping = false;
  private booted = false;
  private firstSession = true;
  private startWaiter: ((o: ConnectionOutcome) => void) | null = null;
  /** Job and activity events, in order (redaction is async). */
  private chain: Promise<void> = Promise.resolve();
  private statusQueued = false;
  /** Stamps every status (events and replies) so the app can tell the newest (`ControlStatus.seq`). */
  private statusSeq = 0;
  private lastExecutors = "";
  /** The browsers last reported to the app (JSON), so a status goes out only when they change. */
  private lastBrowsers = "[]";
  /** The organization's logo cached in `<home>/org-logo.json` (app mode, refreshed on each `welcome`). */
  private logo: CachedLogo | null = null;
  private logoSync: Promise<void> | null = null;
  private readonly self: { command: string[]; compiled: boolean };
  private readonly executors: () => NonNullable<RunnerInfo["executors"]>;
  /** The tools each of the owner's MCP servers was last seen with (`OWN_MCP_TOOLS_PROTOCOL`). */
  private readonly localTools: LocalToolsSeen;
  /** False until the first look on a new install: `hello` then leaves the CLIs out, so the server keeps "unknown". */
  private readonly executorsKnown: () => boolean;
  private readonly executorsFresh: () => Promise<unknown>;
  private readonly now: () => number;
  /** The computer brains' accounts (ADR 0041): machine-wide, kept across pairings and sessions. */
  readonly accounts: AccountManager;
  /** System mode: each Claude login for all agents has its own OS user. */
  private readonly accountUsers: NonNullable<DaemonOptions["accountUsers"]> | null;
  /**
   * The self-check's last answer: null passed, `SELF_CHECK_DEFERRED` waiting for an agent's user, a string why not.
   * Undefined until it ran; only with the switch on.
   */
  private sharedLoginBlocked: string | null | undefined;
  private sharedLoginRetry: ReturnType<typeof setTimeout> | null = null;
  /** The check asked again for a turn that made the first agent's user (`recheckSharedLogin`). */
  private sharedLoginRecheck: Promise<void> | null = null;
  /** The latest check asked: a turn that came before its first answer waits for it (`recheckSharedLogin`). */
  private sharedLoginChecking: Promise<void> | null = null;
  /** When this runner or the login's switch started: until `SHARED_LOGIN_SETTLE_MS` after, a check not passed settles. */
  private sharedLoginSince = 0;
  /** Deleted agents cleared from the sign-ins by this process: each frame lists them all again. */
  private readonly swept = new Set<string>();
  /** The agents' desktops (ADR 0058): they outlive sessions and this process. */
  readonly desktops: DesktopSessions;
  /** Terminals people open as an agent (ADR 0058 §6). */
  readonly terminals: Terminals;
  /** The refs each agent's desktop use gave out, across sessions: a number never comes back for another element. */
  private readonly desktopRefsGiven = new Map<string, { last: number }>();
  /** The phones this computer reaches (single-user runners): their locks outlive a reconnect. */
  private phones: PhoneManager | null = null;
  /** The phones the last `hello` carried (JSON). */
  private toldPhones = "[]";
  /** The desktops' and desktop use's availability the last `hello` carried (JSON). */
  private toldScreens = "";
  /** What this computer builds with, cached (`hello.toolchains`); looked at from the first session on. */
  private toolchains: { get(): RunnerToolchains | undefined; stop(): void; lookQuick?(): Promise<void> } | null = null;
  /** The Mac's side of an iPhone's setup (the desktop app asks), made on its first request. */
  private iphone: IphoneSetup | null = null;
  /** The OS permissions agents' work waits on here: the app asks the person, the server shows the wait. */
  private readonly permissionNeeds: PermissionNeeds;
  /** System mode under systemd: the agents' holds (ADR 0176), which outlive sessions and this process. */
  private holds: Holds | null = null;
  private callPriority: CallPriority | null = null;
  /** System mode under systemd: `parked-clis.json`. */
  private parkedClis: ParkedClis | null = null;
  /** An operator's standby is in force (ADR 0176): no link to the server, everything else runs. */
  private standby = false;
  /** The last standby ask answered (`standby-ack.json`). */
  private standbyAsk: string | null = null;
  /** The last standby ask turned down for a running turn: it never applies, even once the turn ends. */
  private standbyRefused: string | null = null;
  /** A park (`park.ts`) under way: the next ask waits for it. */
  private parking = false;
  /** A fix of the Mac's own Xcode (`xcode.fix`, the desktop app's iPhone window), made on its first request. */
  private fixer: XcodeFixer | null = null;
  /** An install of a coding CLI (`cli.install`), made on its first request. */
  private installer: CliInstaller | null = null;
  /** The coding CLIs the runner fetches itself (ADR 0228 §6), outside system mode; null there. */
  private readonly copies: CliCopies | null;
  /**
   * The PATH read again (app mode's `refreshPath`). On Windows before every look too: an app keeps the PATH it started
   * with, so a CLI installed since is found only through the registry.
   */
  private readonly refreshPath: (() => void) | undefined;
  /** `hello.windowsBuild` (`CODEX_UNELEVATED_PROTOCOL`): a Windows computer's build; null elsewhere. */
  private readonly windowsBuild: string | null;
  /** `hello.size.cpuModel`, `cores` and `system`, read once: macOS asks `sw_vers` and `sysctl`. */
  private readonly specs = cpuAndSystem();
  /**
   * `hello.size.model` and `formFactor`, read once in the background (Windows' answer takes seconds): a hello sent
   * before it lands says neither, the server keeps what an earlier one said, and `sayDevice` tells it after.
   */
  private device: MachineDevice | null = null;
  /** `device` as this session's server last heard it. */
  private toldDevice = "{}";

  constructor(private readonly opts: DaemonOptions) {
    this.uidNetworks = new AgentNetworks({}, readNetworkPins(opts.home));
    this.networkDrain = new NetworkDrain(readNetworkTransitions(opts.home));
    this.activity = new ActivityLog(opts.home);
    this.now = opts.now ?? Date.now;
    this.requests = new AccessRequests(opts.home, this.now);
    // Still waiting from before this start (an update, a login): asked again once connected.
    for (const r of this.requests.list()) this.toAsk.add(r.requestId);
    this.permissionNeeds = new PermissionNeeds(
      (permissions, allowed) => {
        const sent = this.send({ type: "permissions.changed", permissions, ...(allowed.length ? { allowed } : {}) });
        this.queueStatus();
        return sent;
      },
      {
        now: this.now,
        file: path.join(opts.home, PERMISSION_NEEDS_FILE),
        isOn: (p) => (p === "screen" ? this.screenOn() : p === "disk" ? fullDiskAccess() : null),
        ...(opts.permissionReadEveryMs ? { readEveryMs: opts.permissionReadEveryMs } : {}),
      },
    );
    const proc = currentProcess();
    this.self = opts.self ?? { command: selfCommand(proc), compiled: isCompiled(proc) };
    this.refreshPath = opts.refreshPath ?? (process.platform === "win32" ? () => adoptLoginPath() : undefined);
    // System mode is set at install and kept through pairings: account folders are lent to agents' users.
    let system = false;
    try {
      system = readStoredConfig(opts.home)?.mode === "system";
    } catch {
      // an unreadable config starts unpaired
    }
    setCodexForAgents(system);
    const exec =
      opts.executors ??
      cachedExecutors({
        file: path.join(opts.home, "executors.json"),
        // A fake run (tests) never starts a real Codex app-server.
        ...(opts.executorRun
          ? { run: opts.executorRun }
          : { codexSignIn: (bin: string, version: string) => readCodexAccount({ bin, version }) }),
        onChange: () => this.executorsChanged(),
        ...(process.platform === "win32"
          ? { before: () => this.refreshPath?.(), gitMissing: () => gitBashPath() === null }
          : system
            ? {
                homeOnly: (bin: string) => inHomeDirs(bin) !== null,
                // A fake look (tests) is checked as the agents only with a fake of that too.
                ...(opts.executorRun && !opts.agentsRun
                  ? {}
                  : {
                      reach: (found: NonNullable<RunnerInfo["executors"]>) =>
                        agentsReach(found, opts.home, opts.agentsRun),
                    }),
              }
            : { before: () => addUsualDirs() }),
      });
    const windows =
      opts.windows !== undefined ? opts.windows : process.platform === "win32" ? { build: os.release() } : null;
    this.windowsBuild = windows?.build ?? null;
    const codexSandbox =
      windows &&
      codexSandboxReport({
        runnerHome: opts.home,
        onChange: () => this.executorsChanged(),
        ...(windows.chooseCodexSandbox ? { choose: windows.chooseCodexSandbox } : {}),
      });
    // Grok Build's, Antigravity's, Cursor's and Devin's models as the accounts signed in here list them: the
    // computer's own `grok models`, `agy models` and `agent models` are signed out, and the computer's own Devin
    // thinks for no agent.
    this.localTools = new LocalToolsSeen(path.join(opts.home, "local-mcp-tools.json"));
    this.executors = () => {
      const found: NonNullable<RunnerInfo["executors"]> = { ...exec() };
      const servers = found.claude?.mcpServers;
      if (found.claude && servers) found.claude = { ...found.claude, mcpServers: this.localTools.add(servers) };
      for (const kind of ["grok", "antigravity", "cursor"] as const) {
        const models = this.accounts?.listedModels(kind);
        const entry = found[kind];
        if (entry && models) found[kind] = { ...entry, models };
      }
      // Each family's variants stay here: the turns pick one (`devinTurnModel`).
      const devin = this.accounts?.listedModels("devin")?.map(({ variants: _v, ...m }) => m);
      if (found.devin && devin) found.devin = { ...found.devin, models: devin };
      if (found.codex && codexSandbox) found.codex = codexSandbox(found.codex, this.access().tools.codex);
      return found;
    };
    this.executorsKnown = () => !("known" in exec) || exec.known === true;
    this.executorsFresh = (exec as { fresh?: () => Promise<unknown> }).fresh ?? (async () => this.executors());
    const lent = system
      ? (opts.systemAccounts ?? {
          root: SYSTEM_ACCOUNTS_ROOT,
          grokRoot: GROK_ACCOUNT_HOMES,
          chown: lchownTree,
          authEgress: () => authEgressPrefix(),
        })
      : null;
    // Every CLI the runner starts, the person's own or its copy, stays the version it was checked at (ADR 0228 §6).
    holdCliSelfUpdates();
    // In system mode the computer's setup installs the agents' copies (the Cloud's image), root's, so they stay at the
    // image's version. The runner fetches where the agents reach no copy at all, and past an
    // older one only for a vendor release the server moved to (`clis.pins` `released`, ADR 0327): never below the
    // image's own version, and nothing more until the server moves one.
    this.copies = opts.cliCopies
      ? new CliCopies({
          home: system ? SYSTEM_RUNNER_DIR : opts.home,
          ...(system
            ? {
                shared: { bin: path.dirname(SYSTEM_LAUNCHER) },
                own: async (cli: PinCli, pinned: string, released: boolean) =>
                  systemCopy(
                    await agentsCopy(CLI_COMMAND[cli], opts.home, opts.agentsRun),
                    CLI_COMMAND[cli],
                    pinned,
                    released,
                  ),
              }
            : {}),
          jitterMs: () => pinJitterMs(this.config?.machineId),
          log: opts.log,
          // Git for Windows is wanted where Claude Code is, on Windows: its bash is Claude Code's shell there.
          inUse: (cli) =>
            this.accounts.snapshot()?.some((a) => CLI_OF_BRAIN[a.kind] === (cli === "git" ? "claude" : cli)) ?? false,
          onChange: () => {
            void this.clisLook().then(() => this.accounts.refresh(true).catch(() => undefined));
          },
          onFetch: (cli, fetch) => this.send({ type: "cli.fetch", cli, fetch }),
          ...(typeof opts.cliCopies === "object" ? opts.cliCopies : {}),
        })
      : null;
    const accountUsers = system ? (opts.accountUsers ?? new AccountUsers({ home: opts.home, log: opts.log })) : null;
    this.accountUsers = accountUsers;
    this.accounts = new AccountManager({
      root: lent?.root ?? path.join(opts.home, "accounts"),
      // A sign-in on a computer with no copy of its CLI new enough: the runner fetches its own first.
      prepare: async (kind) => this.cliReady(kind),
      ...(lent ? { lending: { chown: lent.chown } } : {}),
      ...(lent?.grokRoot ? { grokRoot: lent.grokRoot } : {}),
      ...(lent && !opts.systemAccounts && process.platform === "linux"
        ? { grokSandbox: (dir: string) => grokSandboxFails(dir) }
        : {}),
      ...(lent?.authEgress ? { authEgress: lent.authEgress } : {}),
      ...(accountUsers
        ? {
            sharedLogin: {
              ready: () => this.sharedLoginReady,
              turnsReady: () => this.sharedLoginTurnsReady,
              settling: () => this.sharedLoginSettling,
              launcher: (id: string) => accountUsers.launcher(id),
              remove: (id: string) => accountUsers.remove(id),
            },
          }
        : {}),
      orgId: () => this.config?.orgId,
      log: opts.log,
      ...(opts.accountCommands ? { commands: opts.accountCommands } : {}),
      onChange: () => {
        this.queueStatus();
        // The server learns at once (a sign-in or removal from the desktop app, a status or usage that changed).
        const accounts = this.accounts.snapshot();
        if (accounts) this.send({ type: "accounts.changed", accounts, ...this.ownUsage() });
        // Grok Build's models come from its accounts' looks.
        this.executorsChanged();
        // One removed: its agents' workers close what still runs with it.
        this.session?.supervisor?.stateChanged();
      },
    });
    const daemon = this;
    this.desktops = new DesktopSessions({
      home: opts.home,
      log: opts.log,
      user: (agent) => this.desktopUser(agent),
      // System mode: the agents' Chromes are their workers'.
      inUse: (agentId) => (this.session?.supervisor ?? this.session?.browser)?.onDesktopInUse(agentId) ?? false,
      onViewers: (agentId) => {
        this.session?.supervisor?.stateChanged();
        this.session?.browser?.hideTabs(agentId);
      },
      onStarted: (agent, start) => void this.send({ type: "desktop.started", agentId: agent.id, ...start }),
      openBrowser: (agent, installing) => this.openBrowser(agent, installing),
      runner: this.self.command,
      shared: () => this.shared,
      get agentUsers() {
        return daemon.session?.agentUser != null;
      },
    });
    this.terminals = new Terminals({
      log: opts.log,
      user: (agent, cwd) => this.terminalUser(agent, cwd),
      get agentUsers() {
        return daemon.session?.agentUser != null;
      },
    });
  }

  /** As whom the agent's desktop runs: the runner's own user, or in system mode the agent's own (its launcher). */
  private async desktopUser(agent: AgentScope): Promise<DesktopUser> {
    const agentUser = this.session?.agentUser;
    if (!agentUser) return runnerUser(this.opts.home, await this.agentFolder(agent), agent);
    await this.session?.supervisor?.agentPrepared(String(agent.id));
    const u = agentUser(agent);
    this.startContainers(u);
    return systemDesktopUser(systemLauncher(u), { uid: u.uid, gid: agentGid(u.user) });
  }

  /** Its containers service (ADR 0169), as before its worker: a desktop's or a terminal's docker finds it. */
  private startContainers(u: AgentUser) {
    if (this.opts.workers || !rootlessContainers()) return;
    const problem = keepContainers(u, this.containersAllowed(u.id));
    if (problem) this.opts.log(`[${u.user}] containers unavailable: ${problem}`);
  }

  /** The agents frame lets it have a containers service (`MachineAgent.containers`). */
  private containersAllowed(agentId: string) {
    return this.agents.find((a) => a.id === agentId)?.containers === true;
  }

  /**
   * Its switch is on, and the last check made under that switch passed, or held all it could try with no agent here:
   * a sign-in may begin. A computer whose first step is that sign-in has no agent's user yet.
   */
  private get sharedLoginReady() {
    const v = this.sharedLoginBlocked;
    return (v === null || v === SELF_CHECK_DEFERRED) && this.stored?.claudeSharedLogin !== undefined;
  }

  /** The last check also tried the agents' network: turns may run on such a sign-in. */
  private get sharedLoginTurnsReady() {
    return this.sharedLoginBlocked === null && this.stored?.claudeSharedLogin !== undefined;
  }

  /**
   * Its switch is on and the check hasn't passed since this runner or the switch started a short while ago (an update's
   * restart, a busy boot): a turn is told to come back, never that the login is off.
   */
  private get sharedLoginSettling() {
    return (
      this.stored?.claudeSharedLogin !== undefined &&
      this.sharedLoginBlocked !== null &&
      this.now() - this.sharedLoginSince < SHARED_LOGIN_SETTLE_MS
    );
  }

  /** What `hello` says of Claude's own login for all agents. Waiting for an agent's user is no failure. */
  private loginHello() {
    const blocked = this.sharedLoginBlocked;
    return {
      claudeLoginMethods: this.accounts.claudeLoginMethods(),
      ...(blocked && blocked !== SELF_CHECK_DEFERRED && this.stored?.claudeSharedLogin
        ? { claudeLoginBlocked: blocked }
        : {}),
    };
  }

  /**
   * A turn made the first agent's user while the check waited for one: the check again now, once however many turns
   * ask meanwhile, so that turn waits seconds rather than for the next run.
   */
  private recheckSharedLogin(): Promise<void> {
    if (this.sharedLoginBlocked === undefined) return this.sharedLoginChecking ?? Promise.resolve();
    if (this.sharedLoginBlocked === SELF_CHECK_DEFERRED) {
      this.sharedLoginRecheck ??= this.checkSharedLogin().finally(() => {
        this.sharedLoginRecheck = null;
      });
    }
    return this.sharedLoginRecheck ?? Promise.resolve();
  }

  /** Who stays on which sign-in: nobody while that login may not run, so no idle CLI is left on its store. */
  private keepHosted(agents: readonly MachineAgent[]) {
    const ready = this.sharedLoginTurnsReady;
    const hosted = this.session?.accountBrains;
    for (const a of agents) hosted?.keepAccount(ready ? (a.account ?? null) : null, ready ? a.accounts : [], a.id);
  }

  /**
   * Claude's own login for all agents is offered only while this says so. `hello` carries the answer, so a new one
   * reaches the server with a new connection; with the switch on it changes rarely, and turns resume from there.
   */
  private checkSharedLogin(): Promise<void> {
    this.sharedLoginChecking = this.runSharedLoginCheck();
    return this.sharedLoginChecking;
  }

  private async runSharedLoginCheck() {
    const users = this.accountUsers;
    const config = this.stored;
    if (!users || !config?.claudeSharedLogin) return;
    const verdict = await (
      this.opts.selfCheck?.() ?? accountSelfCheck({ config, users, home: this.opts.home, relay: this.self.command })
    ).catch((err: unknown) => (err instanceof Error ? err.message : String(err)));
    // A pass holds for what it checked; the config that replaced this one asked again (`applyStored`).
    if (JSON.stringify(this.stored?.claudeSharedLogin) !== JSON.stringify(config.claudeSharedLogin)) return;
    const before = this.sharedLoginBlocked;
    const said = JSON.stringify(this.loginHello());
    this.sharedLoginBlocked = verdict;
    if (this.sharedLoginRetry) clearTimeout(this.sharedLoginRetry);
    this.sharedLoginRetry = null;
    // A failure can be the machine's own moment (a busy boot, a relay starting): waiting for the next 6-hourly run
    // would withhold the method that long. Waiting for an agent is asked again by the turn that makes one.
    // While it settles, sign-ins and refusals' checks wait for it (`SHARED_LOGIN_WAIT_MS`): sooner then.
    if (verdict && verdict !== SELF_CHECK_DEFERRED && !this.stopped) {
      this.sharedLoginRetry = setTimeout(
        () => void this.checkSharedLogin(),
        this.opts.selfCheckRetryMs ?? (this.sharedLoginSettling ? SELF_CHECK_SETTLE_RETRY_MS : SELF_CHECK_RETRY_MS),
      );
      this.sharedLoginRetry.unref?.();
    }
    if (verdict) this.opts.log(`Claude's own login for all agents: ${verdict}`);
    this.keepHosted(this.agents);
    if (this.sharedLoginReady) void this.accounts.recheckSignedOut().catch(() => undefined);
    if (verdict !== before) {
      // A look taken before this answer couldn't ask the sign-ins' CLIs (status unknown) and would stand for the
      // list's whole TTL.
      this.accounts.invalidate();
      // Only for a new `hello`: a pass after waiting for an agent changes nothing there, and that agent's turn waits.
      if (JSON.stringify(this.loginHello()) !== said) this.session?.connection.reconnect();
    }
  }

  /**
   * System mode: the agent's desktop for its worker, which asks only while serving a request that uses it,
   * behind the same switches the worker checks: desktop use needs the commands switch, its Chrome there the
   * browser's.
   */
  private async workerDesktop(agent: AgentScope, use: WorkerDesktopUse): Promise<WorkerDesktop> {
    const { tools } = this.access();
    if (tools.desktop !== true || tools[use === "desktop" ? "commands" : "browser"] !== true) {
      throw new RunnerError(
        "not_allowed",
        use === "desktop"
          ? "Desktop use needs this computer's desktop and commands switches on"
          : "The browser on the agent's desktop needs this computer's desktop and browser switches on",
      );
    }
    const started = await this.desktops.ensure(agent, { chrome: use === "browser" });
    const s = this.desktops.session(agent.id);
    if (!s) throw new RunnerError("desktop_unavailable", "The agent's desktop stopped. Try again.");
    return { ...started, xauthority: s.xauthority, home: s.home };
  }

  /**
   * Browser on the agent's desktop (`desktop-browser.ts`): its own Chrome there, behind the switches that put it
   * there (ADR 0058 §7), on a computer that isn't paused; in system mode its worker's (`Supervisor.showBrowser`).
   */
  async openBrowser(agent: AgentScope, installing: () => void): Promise<void> {
    const session = this.session;
    if (!session) {
      throw new RunnerError(
        "internal",
        "This computer isn't connected to agentes.chat right now. Try again in a minute.",
      );
    }
    const { tools } = this.access();
    if (tools.browser !== true || tools.desktop !== true) {
      throw new RunnerError("not_allowed", "The browser is turned off on this computer");
    }
    if (this.pauseState().paused) {
      throw new RunnerError("paused", "This computer is paused. Open the browser again once it resumes.");
    }
    if (session.supervisor) return session.supervisor.showBrowser(agent, installing);
    return session.browser.show(agent, await this.agentFolder(agent), installing);
  }

  /**
   * As whom a terminal on the agent's computer runs, like its desktop; `cwd`: a folder inside the agent's (ADR 0215).
   * Its shell knows the sign-in the agent thinks with.
   */
  private async terminalUser(agent: AgentScope, cwd?: string): Promise<TerminalUser> {
    const agentUser = this.session?.agentUser;
    if (agentUser) await this.session?.supervisor?.agentPrepared(String(agent.id));
    const u = agentUser?.(agent);
    if (u) this.startContainers(u);
    const user = u
      ? systemTerminalUser(systemLauncher(u), agent, cwd)
      : await runnerTerminalUser(await this.agentFolder(agent), cwd, this.shared);
    // The agent's own sign-in, so its CLI typed there starts signed in (`AccountManager.terminalEnv`).
    const account = this.agentAccount(String(agent.id));
    const signIn = account
      ? await this.accounts.terminalEnv(account, u?.uid).catch((err: unknown) => {
          this.opts.log(`terminal: couldn't hand it its account (${err instanceof Error ? err.message : String(err)})`);
          return {};
        })
      : {};
    return { ...user, env: { ...user.env, ...signIn } };
  }

  /** The agent's folder in the connected workspace. */
  private async agentFolder(agent: AgentScope) {
    const workspace = this.session?.workspaceReal;
    if (!workspace) throw new RunnerError("internal", "This runner isn't connected to a workspace");
    return agentWorkspace(workspace, agent);
  }

  get home() {
    return this.opts.home;
  }

  get paired() {
    return this.config !== null;
  }

  // ── Lifecycle ──────────────────────────────────────────────────────────────

  /** Loads the config, starts watching it, connects when paired. */
  start() {
    if (this.booted) return;
    this.booted = true;
    void (this.opts.device ?? machineDevice)().then((d) => {
      this.device = d;
      this.queueStatus();
      this.sayDevice();
    });
    this.agents = readAgents(this.opts.home);
    this.logo = readCachedLogo(this.opts.home);
    this.desktops.restore();
    void sweepCertificates();
    let stored: StoredConfig | null = null;
    try {
      stored = readStoredConfig(this.opts.home);
    } catch (err) {
      this.opts.log(`config.json can't be read: ${err instanceof Error ? err.message : String(err)}`);
    }
    this.applyStored(stored, null, true);
    void this.accounts.recheckSignedOut().catch(() => undefined);
    // ChatGPT's and Grok Build's logins, whatever Claude's self-check says (it only gates Claude's part).
    const recheck = setInterval(
      () => void this.accounts.recheckSignedOut().catch(() => undefined),
      SELF_CHECK_EVERY_MS,
    );
    recheck.unref?.();
    this.timers.push(recheck);
    if (this.accountUsers) {
      this.accountUsers.sweep();
      this.sharedLoginSince = this.now();
      void this.checkSharedLogin();
      const check = setInterval(() => void this.checkSharedLogin(), SELF_CHECK_EVERY_MS);
      check.unref?.();
      this.timers.push(check);
    }
    if (this.opts.watch !== false) {
      this.stopWatch = watchConfig(this.opts.home, (text) => this.onConfigFile(text));
      const expiry = setInterval(() => this.expireRequests(), 60_000);
      expiry.unref?.();
      this.timers.push(expiry);
    }
    // A browser left idle closes by itself: the tray learns within a few seconds.
    const browsers = setInterval(() => this.browsersChanged(), BROWSER_STATE_POLL_MS);
    browsers.unref?.();
    this.timers.push(browsers);
    // A CLI installed while the runner stays up: with no app asking for the status, nothing else looks again. The
    // runner's own copies are checked as often (a fetch is due only where the CLI is wanted, ADR 0228 §6).
    void this.copies?.check();
    const clis = setInterval(() => {
      this.executors();
      void this.copies?.check();
    }, EXECUTORS_TTL_MS);
    clis.unref?.();
    this.timers.push(clis);
    // Packages for the desktops installed (or removed) while the runner stays up: only `hello` carries them.
    const screens = setInterval(() => this.screensLook(), this.opts.screensLookMs ?? SCREENS_LOOK_MS);
    screens.unref?.();
    this.timers.push(screens);
    const sample = () => {
      const s = this.session;
      this.traffic.add((s?.supervisor ?? s?.browser)?.takeTraffic() ?? { up: 0, down: 0 });
      void sampleLoad()
        .then((l) => {
          const oomKills = cgroupCounters(path.join(AGENTS_CGROUP, "memory.events"))?.oom_kill;
          const workspace = this.session?.workspaceReal;
          const disk = workspace ? agentsDisk(workspace, this.stored?.mode === "system") : null;
          return (disk ? diskSpace(disk) : Promise.resolve(null)).then((d) =>
            this.load.add(l && oomKills !== undefined ? { ...l, oomKills } : l, undefined, {
              ...diskFigures(d),
              ...(this.sharedGb === undefined ? {} : { sharedGb: this.sharedGb }),
              ...(this.diskParts ? { diskParts: this.diskParts.parts, diskAgents: this.diskParts.agents } : {}),
              ...(this.stored?.mode === "system" && process.platform === "linux"
                ? { agentTmpRamGb: Math.round((agentTmpMemoryBytes() / 2 ** 30) * 10) / 10 }
                : {}),
            }),
          );
        })
        .catch(() => undefined);
    };
    sample();
    const load = setInterval(sample, LOAD_SAMPLE_MS);
    load.unref?.();
    this.timers.push(load);
    const room = setInterval(() => this.reportRoom(), TASK_ROOM_REPORT_MS);
    room.unref?.();
    this.timers.push(room);
    const egress = setInterval(() => void this.sampleEgress(true), EGRESS_SAMPLE_MS);
    egress.unref?.();
    this.timers.push(egress);
    const network = setInterval(() => {
      this.observeNetwork();
      if (this.session && this.config && networkKey(this.session.network) !== networkKey(this.config))
        void this.reconcile();
    }, 2000);
    network.unref?.();
    this.timers.push(network);
    const sizes = setInterval(() => this.measureShared(), SHARED_SIZE_MS);
    sizes.unref?.();
    this.timers.push(sizes);
    const parts = setInterval(() => this.measureDisk(), DISK_PARTS_MS);
    parts.unref?.();
    this.timers.push(parts);
    const idleTmp = setInterval(() => this.cleanIdleTmp(), IDLE_TMP_SWEEP_MS);
    idleTmp.unref?.();
    this.timers.push(idleTmp);
    const sharing = setInterval(() => this.shareFiles(), SHARED_FIX_MS);
    sharing.unref?.();
    this.timers.push(sharing);
    // System mode: for an operator's network guard, at most once a minute.
    this.checkStandby();
    if (this.opts.watch !== false) this.stopStandbyWatch = watchStandby(this.opts.home, () => this.checkStandby());
    const standby = setInterval(() => {
      this.checkStandby();
      this.checkPark();
    }, STANDBY_POLL_MS);
    standby.unref?.();
    this.timers.push(standby);
    const relayed = setInterval(() => {
      if (!this.session?.supervisor) return;
      try {
        this.relayed.save(path.join(this.opts.home, RELAYED_FILE));
      } catch (err) {
        this.opts.log(`${RELAYED_FILE}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }, 60_000);
    relayed.unref?.();
    this.timers.push(relayed);
    this.timers.push(closeIdleUnderPressure(() => this.reclaimIdleBrains()));
    this.expireRequests();
  }

  /**
   * One idle Claude Code closes, the least recently used on this computer (any agent's in system mode); with none, an
   * idle Codex app-server.
   */
  private async reclaimIdleBrains(): Promise<boolean> {
    const s = this.session;
    if (!s) return false;
    if (s.supervisor) return s.accountBrains?.reclaim("") ?? s.supervisor.reclaimBrains();
    return reclaimIdleCli(s.brains, s.codexApp);
  }

  /**
   * Terminal mode: runs until the server refuses this runner for good (or
   * `stop()`). Throws when the first session can't start (a workspace that
   * can't be created).
   */
  async runStart(): Promise<ConnectionOutcome> {
    const outcome = new Promise<ConnectionOutcome>((resolve) => {
      this.startWaiter = resolve;
    });
    this.start();
    await this.reconciling;
    return outcome;
  }

  /** Stops everything; background tasks go on (ADR 0029). */
  async stop() {
    if (this.stopped) return;
    this.stopped = true;
    this.stopWatch?.();
    this.stopStandbyWatch?.();
    this.permissionNeeds.stop();
    for (const t of this.timers) clearInterval(t);
    if (this.sharedLoginRetry) clearTimeout(this.sharedLoginRetry);
    this.desktops.close();
    if (this.resumeTimer) clearTimeout(this.resumeTimer);
    this.pairing?.abort();
    this.pairing = null;
    this.asking?.window.abort();
    const s = this.session;
    this.session = null;
    if (s) await this.closeSession(s);
    this.holds?.close();
    this.callPriority?.close();
    await this.phones?.stop();
    this.iphone?.stop();
    this.fixer?.stop();
    this.installer?.stop();
    this.toolchains?.stop();
    await this.accounts.close().catch(() => undefined);
    await this.chain.catch(() => undefined);
    this.startWaiter?.({ exitCode: 0, reason: "stopped", message: "stopped" });
    this.startWaiter = null;
  }

  /** The app quits: no new work, what runs gets up to `graceMs` to finish, then everything stops. */
  async shutdown(graceMs = 5000) {
    this.stopping = true;
    const deadline = this.now() + graceMs;
    while ([...this.jobs.values()].some((j) => !j.background) && this.now() < deadline) {
      await new Promise((r) => setTimeout(r, 100));
    }
    await this.stop();
  }

  // ── Config ─────────────────────────────────────────────────────────────────

  private onConfigFile(text: string | null) {
    if (this.stopped || text === this.lastText) return;
    if (text === null) {
      this.opts.log("config.json was removed");
      this.applyStored(null, null, false);
      return;
    }
    let next: StoredConfig;
    try {
      next = normalizeStored(JSON.parse(text) as Record<string, unknown>);
    } catch {
      this.opts.log("config.json changed but isn't valid JSON; keeping the last good settings");
      this.lastText = text;
      return;
    }
    this.opts.log("config.json changed; applying it");
    this.applyStored(next, text, false);
  }

  /** Writes the config (mode 600, atomic) and applies it right away. */
  private write(next: StoredConfig) {
    const text = writeConfig(next, this.opts.home);
    this.applyStored(next, text, false);
  }

  private writeAccess(next: RunnerAccess) {
    // The shared folder's grant is the session's (`access()`), never the config's.
    const access = {
      ...next,
      folders: next.folders.filter((f) => f.path !== this.shared && !f.agents.includes(ALL_AGENTS)),
    };
    this.write({ ...(this.stored ?? {}), access: accessToStore(this.stored, access), exec: next.tools.commands });
  }

  private applyStored(next: StoredConfig | null, text: string | null, initial: boolean) {
    const prev = this.stored;
    const loginMethods = this.accounts.claudeLoginMethods();
    this.stored = next;
    this.lastText = text;
    let paired: RunnerConfig | null = null;
    try {
      paired = next ? pairedConfig(next, configPath(this.opts.home)) : null;
    } catch (err) {
      this.opts.log(err instanceof Error ? err.message : String(err));
    }
    this.config = paired;
    if (!paired && this.connState !== "unpaired") this.connState = "unpaired";
    if (paired && this.connState === "unpaired") this.connState = "connecting";

    // The stored field, not the effective state: an `until` that just passed is still news (auto-resume).
    const nextPause = pauseOf(next, this.now());
    if (!initial && JSON.stringify(prev?.paused ?? null) !== JSON.stringify(next?.paused ?? null)) {
      this.send({ type: "runner.state", paused: nextPause });
      if (nextPause.paused) this.stopHosted("This computer was paused.");
      this.record({
        kind: "pause",
        summary: nextPause.paused
          ? nextPause.until
            ? `paused until ${shortTime(nextPause.until, this.now())}`
            : "paused"
          : "resumed",
        said: !nextPause.paused
          ? { key: "resumed" }
          : nextPause.until
            ? { key: "pausedUntil", until: nextPause.until }
            : { key: "paused" },
        result: "ok",
      });
    }
    // Changed on the computer (its app, config.json) or from the apps (`limits.set`): the server shows the new one.
    if (!initial && this.taskLimit(prev) !== this.taskLimit(next)) {
      this.send({ type: "runner.state", paused: nextPause, maxTasks: this.taskLimit(next) });
    }
    this.armResume();
    // The switch goes with its route, so a CLI left running would go out directly.
    if (!initial && prev?.claudeSharedLogin && !next?.claudeSharedLogin) {
      this.stopHosted("This computer's Claude login for all agents was turned off.");
    }
    if (!initial && JSON.stringify(prev?.claudeSharedLogin) !== JSON.stringify(next?.claudeSharedLogin)) {
      this.sharedLoginBlocked = undefined;
      this.sharedLoginSince = this.now();
      this.keepHosted(this.agents);
      const methods = this.accounts.claudeLoginMethods();
      if (JSON.stringify(methods) !== JSON.stringify(loginMethods)) this.session?.connection.reconnect();
      void this.checkSharedLogin();
    }

    const prevAccess = withShared(effectiveAccess(prev), this.shared);
    const nextAccess = withShared(effectiveAccess(next), this.shared);
    if (!initial && JSON.stringify(prevAccess) !== JSON.stringify(nextAccess)) {
      this.send({ type: "access.changed", access: nextAccess });
      this.emit({ kind: "access.changed", access: nextAccess });
      for (const { summary, said } of this.describeAccessChange(prevAccess, nextAccess)) {
        this.record({ kind: "access", summary, said, result: "ok" });
      }
      this.resolveSatisfied(nextAccess);
      // The browser (or desktop) switch went off: the agents' browsers (or desktops) close now, not when next used.
      if (prevAccess.tools.browser === true && nextAccess.tools.browser !== true) {
        void this.session?.browser.closeAll();
      }
      // On: what the first command would install is installed now (system mode's comes with its installer).
      if (
        this.opts.mode !== "app" &&
        prevAccess.tools.browser !== true &&
        nextAccess.tools.browser === true &&
        !this.session?.supervisor
      ) {
        void this.session?.browser.prepareInBackground();
      }
      if (prevAccess.tools.desktop === true && nextAccess.tools.desktop !== true) void this.desktops.stopAll();
      if (prevAccess.tools.terminal === true && nextAccess.tools.terminal !== true) this.terminals.closeAll();
      // Desktop use needs both: its helpers stop with either.
      const use = (a: RunnerAccess) => a.tools.desktop === true && a.tools.commands;
      if (use(prevAccess) && !use(nextAccess)) this.session?.desktopUse.stopAll();
    }

    if (this.session && paired) {
      this.session.tasks.setLimits({
        maxConcurrent: this.taskLimit(paired),
        defaultMaxSeconds: paired.taskMaxSeconds ?? DEFAULT_LIMITS.taskMaxSeconds,
        pushHarder: paired.pushHarder === true,
      });
      const brainLimits = {
        idleMs: (paired.brainIdleMinutes ?? DEFAULT_LIMITS.brainIdleMinutes) * 60_000,
        maxProcesses: paired.brainMaxProcesses ?? DEFAULT_LIMITS.brainMaxProcesses,
      };
      this.session.brains.setLimits(brainLimits);
      this.session.accountBrains?.brains.setLimits(brainLimits);
      this.session.codexApp.setLimits(codexLimits(paired));
      this.session.supervisor?.stateChanged();
    }
    this.queueStatus();
    void this.reconcile();
  }

  /** Every CLI root hosts stops, its turn first. */
  private stopHosted(why: string) {
    this.session?.accountBrains?.dropTurns(new RunnerError("dropped", why));
    for (const u of readAgentUsers(this.opts.home)) this.accountUsers?.stopScopes(u.uid);
  }

  /** `TASK_ROOM_PROTOCOL`: tasks' room now, where memory is read. */
  private taskRoom(): { room?: TaskRoomReport } {
    const room = this.session?.tasks.room();
    return room ? { room } : {};
  }

  /** Tells the server the tasks' room when it changed: the device page's "room for about N more". */
  private reportRoom() {
    const { room } = this.taskRoom();
    const at = this.now();
    if (!room || !roomNews(this.roomSaid?.room ?? null, room, at - (this.roomSaid?.at ?? 0))) return;
    this.roomSaid = { room, at };
    this.send({ type: "runner.state", paused: this.pauseState(), maxTasks: this.taskLimit(this.stored), room });
  }

  private taskLimit(c: Pick<StoredConfig, "maxConcurrentTasks"> | null | undefined) {
    return c?.maxConcurrentTasks ?? DEFAULT_LIMITS.maxConcurrentTasks;
  }

  /** System mode: what each agent's worker must know about this computer. */
  private workerState(): WorkerState {
    const c = this.config;
    return {
      access: this.access(),
      paused: this.pauseState(),
      privateNetwork: Boolean(
        (this.session?.network ?? c)?.networkLauncher || (this.session?.network ?? c)?.networkMark,
      ),
      egressProxy: egressProxyState(),
      ...(c ? { commitHost: new URL(c.server).hostname } : {}),
      limits: {
        maxConcurrentTasks: this.taskLimit(c),
        taskMaxSeconds: c?.taskMaxSeconds ?? DEFAULT_LIMITS.taskMaxSeconds,
        brainIdleMinutes: c?.brainIdleMinutes ?? DEFAULT_LIMITS.brainIdleMinutes,
        brainMaxProcesses: c?.brainMaxProcesses ?? DEFAULT_LIMITS.brainMaxProcesses,
        codexIdleMinutes: c?.brainIdleMinutes ?? CODEX_DEFAULT_LIMITS.brainIdleMinutes,
        codexMaxProcesses: c?.brainMaxProcesses ?? CODEX_DEFAULT_LIMITS.brainMaxProcesses,
        pushHarder: c?.pushHarder === true,
        ...(this.opts.taskRoom ? { onRoom: true } : {}),
      },
    };
  }

  /** Resumes on its own when `until` passes (also after a restart). */
  private armResume() {
    if (this.resumeTimer) clearTimeout(this.resumeTimer);
    this.resumeTimer = null;
    const until = this.stored?.paused?.until;
    if (!until || this.stopped) return;
    const ms = Date.parse(until) - this.now();
    if (ms <= 0) {
      // Already past: written once, so the file says the truth too.
      queueMicrotask(() => {
        if (this.stored?.paused?.until === until) this.writeResume();
      });
      return;
    }
    this.resumeTimer = setTimeout(() => this.armResume(), Math.min(ms, 2 ** 31 - 1));
    this.resumeTimer.unref?.();
  }

  private writeResume() {
    if (!this.stored?.paused) return;
    const { paused: _paused, ...rest } = this.stored;
    this.write(rest);
  }

  private describeAccessChange(a: RunnerAccess, b: RunnerAccess): { summary: string; said: ActivitySaid }[] {
    const out: { summary: string; said: ActivitySaid }[] = [];
    const label: Record<keyof RunnerTools, string> = {
      claude: "Claude Code",
      codex: "Codex",
      cursor: "Cursor",
      opencode: "OpenCode",
      grok: "Grok Build",
      antigravity: "Antigravity CLI",
      devin: "Devin CLI",
      commands: "commands",
      browser: "the browser",
      desktop: "the agents' desktops",
      terminal: "the terminal",
    };
    for (const t of TOOL_NAMES)
      if ((a.tools[t] === true) !== (b.tools[t] === true)) {
        const on = b.tools[t] === true;
        out.push({
          summary: `${label[t]} turned ${on ? "on" : "off"}`,
          // A product's name stays its name; the app words the rest (`tools.<tool>`).
          said: { key: on ? "toolOn" : "toolOff", tool: t, name: label[t] },
        });
      }
    // Names only: "no agent" is the app's to say (an empty `agents`).
    const named = (ids: string[]) =>
      ids.map((id) => this.agents.find((x) => x.id === id)?.name ?? id.slice(0, 8)).join(", ");
    const names = (ids: string[]) => named(ids) || "no agent";
    for (const f of b.folders) {
      const old = a.folders.find((x) => x.path === f.path);
      const agents = named(f.agents);
      if (!old)
        out.push({
          summary: `allowed ${f.path} for ${names(f.agents)}`,
          said: { key: "folderAllowed", path: f.path, agents },
        });
      else if (JSON.stringify(old.agents) !== JSON.stringify(f.agents))
        out.push({
          summary: `${f.path} now for ${names(f.agents)}`,
          said: { key: "folderAgents", path: f.path, agents },
        });
    }
    for (const f of a.folders)
      if (!b.folders.some((x) => x.path === f.path))
        out.push({ summary: `removed ${f.path}`, said: { key: "folderRemoved", path: f.path } });
    return out;
  }

  // ── Sessions ───────────────────────────────────────────────────────────────

  private reconcile(): Promise<void> {
    const run = this.reconciling.catch(() => undefined).then(() => this.reconcileNow());
    this.reconciling = run.catch((err: unknown) => {
      const message = err instanceof Error ? err.message : String(err);
      this.opts.log(`couldn't start: ${message}`);
      // Terminal mode: a first start that fails ends the process (`runStart` rejects); later ones wait for a fix.
      if (this.opts.mode === "start" && this.firstSession) throw err;
    });
    return this.reconciling;
  }

  private async reconcileNow() {
    if (this.stopped) return;
    await this.closing;
    const want = this.config;
    const s = this.session;
    if (
      s &&
      want &&
      s.config.token === want.token &&
      s.config.server === want.server &&
      s.config.machineId === want.machineId &&
      s.config.workspace === want.workspace
    ) {
      if (s.supervisor && networkKey(s.network) !== networkKey(want)) {
        const next = networkConfig(want);
        if (!this.opts.workers && next.networkLauncher) trustedNetworkLauncher(next.networkLauncher);
        if (!s.changeNetwork(next)) {
          if (this.refusedNetworkKey !== networkKey(next))
            this.opts.log("Network settings are waiting for the local guard");
          this.refusedNetworkKey = networkKey(next);
          return;
        }
        this.refusedNetworkKey = null;
        this.egressGeneration++;
        this.egress.clear();
        s.connection.send({ type: "pong", at: this.now(), egress: { ip: null } });
        s.supervisor.setNetwork(next);
        s.supervisor.stateChanged();
        this.observeNetwork();
        void this.sampleEgress();
      }
      return;
    }
    if (s) {
      this.session = null;
      await this.closeSession(s);
    }
    if (!want) {
      this.queueStatus();
      return;
    }
    // Refused by the server with this token: nothing to retry until it is paired again.
    if (this.refused?.token === want.token) return;
    this.refused = null;
    await this.startSession(want);
    this.firstSession = false;
  }

  private async startSession(config: RunnerConfig) {
    const home = this.opts.home;
    const log = this.opts.log;
    agentsGoLast(config.mode !== "system");
    const workspaceReal = prepareWorkspace(config.workspace);
    const network = networkConfig(config);
    this.uidNetworks.set(network);
    this.refreshNetworkProcesses();
    const done = new Map<number, string>();
    let guard: LoopbackGuard | undefined;
    // Tests of system mode (`workers`) never touch the computer's groups.
    const sharedSpec =
      config.mode === "system"
        ? this.opts.workers
          ? undefined
          : config.managedBy === "host"
            ? orgShared(home, config.machineId)
            : systemShared()
        : null;
    this.shared = this.prepareShared(workspaceReal, sharedSpec);
    this.sharedGroup = sharedSpec && this.shared ? { path: this.shared, group: sharedSpec.group } : null;
    this.measureShared();
    this.measureDisk(true);
    this.shareFiles();
    const secretsDir = path.join(home, "secrets");
    const socketPath = mcpSocketPath(home);
    const mcpCommand = { socketPath, command: this.self.command };
    const tasks = new TaskManager({
      mcp: mcpCommand,
      root: path.join(home, "tasks"),
      workspaceReal,
      maxConcurrent: this.taskLimit(config),
      defaultMaxSeconds: config.taskMaxSeconds ?? DEFAULT_LIMITS.taskMaxSeconds,
      log,
      agentFolder: (agent) => agentWorkspace(workspaceReal, agent),
      secrets: (agent) => agentSecrets(secretsDir, agent),
      accounts: this.accounts,
      ...(this.self.compiled ? { wrapperCommand: [...this.self.command, "task-wrapper"] } : {}),
      onSettled: (t) => this.taskSettled(t),
      commitHost: () => this.workerState().commitHost,
      ...(this.opts.taskRoom ? { room: this.opts.taskRoom } : {}),
      pushHarder: config.pushHarder === true,
      // A task without room closes idle CLIs, then idle Codex app-servers, then idle browsers, as a turn does (system
      // mode: the workers').
      reclaim: async () => {
        const s = this.session?.supervisor;
        if (s) return (await s.reclaimBrains("")) || s.reclaimBrowsers();
        return (await reclaimIdleCli(brains, codexApp, "")) || browser.reclaimIdle();
      },
      ...(this.opts.caffeinate !== undefined ? { caffeinate: this.opts.caffeinate } : {}),
    });
    await tasks.init();
    // The bridge comes next: a process's run asks for its tools through it.
    let bridge: McpBridge | null = null;
    const brains = new BrainManager({
      root: path.join(home, "brains"),
      mcp: mcpCommand,
      prefetchTools: (id) => bridge?.prefetch(id),
      runnerHome: home,
      idleMs: (config.brainIdleMinutes ?? DEFAULT_LIMITS.brainIdleMinutes) * 60_000,
      maxProcesses: config.brainMaxProcesses ?? DEFAULT_LIMITS.brainMaxProcesses,
      accounts: this.accounts,
      spawn: spawnBehind,
      claudeVersion: () => this.executors().claude?.version ?? null,
      onLocalTools: (tools) => {
        if (this.localTools.note(tools)) this.executorsChanged();
      },
      // Single-user mode only: in system mode each agent is its own user, and the shared bin/ stays off every PATH.
      sharedFolder: () => (this.session?.agentUser != null ? null : this.shared),
      readyRoom,
      log,
    });
    const voice = new VoiceBrains({ root: path.join(home, "voice-brains"), accounts: this.accounts, log });
    const codexRuns = new Map<string, McpTaskInfo>();
    // Codex turns on long-lived app-servers (live steering); `codex exec` where they can't run.
    const codexApp = new CodexAppServers({
      runs: codexRuns,
      ...codexLimits(config),
      spawn: spawnBehind,
      onRateLimits: (account, rateLimits) =>
        this.accounts.noteCodexRateLimits(account ?? OWN_USAGE_ID.codex, rateLimits),
      log,
    });
    const mcp = new McpBridge({
      socketPath,
      task: (taskId) => tasks.mcpTask(taskId) ?? brains.mcpTask(taskId) ?? codexRuns.get(taskId) ?? null,
      onCall: (taskId, delta) => brains.bridgeCall(taskId, delta),
      onList: (taskId, at, ms) => brains.bridgeList(taskId, at, ms),
      log,
    });
    bridge = mcp;
    await mcp
      .listen()
      .catch((err: unknown) => log(`mission tools unavailable: ${err instanceof Error ? err.message : String(err)}`));
    const daemon = this;
    // Frames go out on whatever connection this session has at the time (it reconnects by itself).
    let live: RunnerConnection | null = null;
    // The live views of the agents' browsers (ADR 0040 §7.1): a viewed agent's frames go on a socket of their own.
    const views = new BrowserViews({
      dial: (streamId) => streams.dial(streamId, "browserView"),
      fallback: (frame) => void live?.send(frame),
      log,
    });
    const toServer = (frame: RunnerFrame): boolean => {
      if (frame.type === "browser.frame" && views.push(frame)) return true;
      if (frame.type === "browser.stream.ended") views.end(frame.agentId);
      return live?.send(frame) ?? false;
    };
    const browser = new BrowserManager({
      home,
      log,
      send: toServer,
      // Chrome's next picture comes once this one's view has room (`pacing=ack`).
      frameRoom: (agentId) => views.room(agentId),
      secret: (agent, name) => secretValue(secretsDir, agent, name),
      onChange: () => queueMicrotask(() => this.browsersChanged()),
      desktops: this.desktops,
      startPageData: (agent) => this.startPageData(agent.id),
      locale: (agent) => this.agents.find((a) => a.id === agent.id)?.locale,
      // System mode: the agents' workers serve the browser on the Chrome root installed.
      ...(config.mode === "system" ? { chromeInstall: false as const } : {}),
      // An older server drops it: its next hello carries the same.
      infoChanged: (info) => this.send({ type: "browser.changed", browser: info }),
    });
    // Browsers a previous run of this runner left open (a crash, a kill) close now.
    void browser.closeAll();
    // Single-user: every agent works as this runner's own user, so no `uids` and desktop use stays off (ADR 0062
    // §3). System mode: each agent's worker serves it as the agent's own user.
    // The person's apps (ADR 0258): only where agents work as the person's own user.
    const apps = new AppControl({
      ...(this.opts.appCommand ? { command: this.opts.appCommand, platform: this.opts.platform } : {}),
      home,
      log,
      systemMode: config.mode === "system",
      // The desktop also runs local server homes marked "host". Only app mode has a dialog.
      ...(this.opts.mode === "app"
        ? { needs: (p, trigger, agentId) => void this.permissionNeeds.add(p, trigger, agentId) }
        : {}),
      onChange: () => this.queueStatus(),
    });
    const desktopUse = new DesktopManager({
      desktops: this.desktops,
      workers: config.mode === "system",
      secrets: (agent) => agentSecrets(secretsDir, agent),
      browserPid: (agentId) => browser.chromePid(agentId),
      numbered: this.desktopRefsGiven,
      log,
    });
    this.egressShare ??= new EgressShare();
    const streams = new DataSockets({
      url: connectUrl(config.server, "stream"),
      token: config.token,
      relayed: this.relayed,
    });
    let supervisor: Supervisor | null = null;
    let agentUser: Session["agentUser"] = null;
    let accountBrains: AccountBrains | null = null;
    if (config.mode === "system") {
      const range = config.agentUidRange ?? DEFAULT_AGENT_UID_RANGE;
      const users = new AgentUsers({ home, range, log, ...(sharedSpec && this.shared ? { shared: sharedSpec } : {}) });
      for (const user of readAgentUsers(home)) {
        this.networkUsers.set(user.uid, user);
        // Keep already-running users out of cron/at even when their network must drain before preparation.
        if (!this.opts.workers) denySchedulers(user.user);
      }
      const resolveNetwork = (user: AgentUser): NetworkConfig => {
        this.networkUsers.set(user.uid, user);
        const running = supervisor?.runningNetwork(user.id) != null;
        if (!running) this.refreshNetworkProcesses();
        if (
          !this.uidNetworks.has(user.uid) &&
          this.networkProcesses.current === null &&
          process.platform === "linux" &&
          process.getuid?.() === 0 &&
          !this.opts.workers
        )
          throw new Error(
            "Cannot determine the agent's existing network context; retry once process inspection is available",
          );
        if (!this.uidNetworks.has(user.uid)) {
          const desktop = this.desktops.processId(user.id);
          const previous = this.networkProcesses.current?.filter((proc) => proc.uids.includes(user.uid)) ?? [];
          if (
            (desktop !== null && !desktopUsesHostNetwork(desktop)) ||
            previous.some((proc) => !desktopUsesHostNetwork(proc.pid))
          )
            throw new Error(
              "The agent's existing processes have no trusted network context; stop that agent's old processes before starting new work",
            );
          if (desktop !== null || previous.length > 0) this.uidNetworks.seed(user.uid, {});
        }
        const effective = this.uidNetworks.resolve(
          user.uid,
          running || this.networkScopesBusy(user.id) || this.networkProcessesBusy(user),
        );
        // Save the pin before any child can outlive this daemon, including a desktop still starting.
        this.uidNetworks.pending((uid) => uid === user.uid || this.networkUidBusy(uid));
        this.persistNetworkPins(network);
        if (this.config?.networkDrainSeconds && networkKey(effective) !== networkKey(network)) {
          throw new NetworkChangingError(this.config.networkDrainSeconds);
        }
        return effective;
      };
      const policy = {
        uidRange: config.managedBy === "host" ? DEFAULT_AGENT_UID_RANGE : range,
        refresh: () => void guard?.reconcile(),
      };
      const check = this.opts.workers?.check;
      const prepared = (user: AgentUser, effective: NetworkConfig) => {
        const known = this.agents.find((agent) => agent.id === user.id);
        if (!check)
          prepareSystemStartPage(user, known ?? { name: user.user, handle: user.user }, this.startPageData(user.id));
        done.set(user.uid, networkKey(effective));
      };
      const prepare = (user: AgentUser, effective = resolveNetwork(user)) => {
        if ((this.opts.workers && !check) || done.get(user.uid) === networkKey(effective)) return;
        if (check) check.now(user);
        else {
          denySchedulers(user.user);
          ensureBrowserBindPolicy({ ...user, ...effective }, this.self.command, policy);
        }
        prepared(user, effective);
      };
      // The runner's start: the same, the probes awaited, so the runner says hello and serves meanwhile.
      const prepareInBackground = async (user: AgentUser, signal: AbortSignal) => {
        const effective = resolveNetwork(user);
        if (done.get(user.uid) === networkKey(effective)) return;
        if (check) await check.background(user, signal);
        else {
          denySchedulers(user.user);
          await ensureBrowserBindPolicyAsync({ ...user, ...effective }, this.self.command, policy, signal);
        }
        prepared(user, effective);
      };
      // All root children and the worker use one effective UID context, including while a desktop starts.
      agentUser = (agent) => {
        const user = this.opts.workers?.user(agent) ?? users.ensure(agent);
        const effective = resolveNetwork(user);
        prepare(user, effective);
        if (!this.opts.workers) prepareSystemStartPage(user, agent, this.startPageData(agent.id));
        return { id: user.id, user: user.user, uid: user.uid, ...effective };
      };
      // Tests inject `workers`; a real guard (nft as root) belongs only to the real supervisor. On the
      // server's own computer one guard covers every organization's agents (`host.ts`): a guard per runner
      // would replace the others' rules with its own.
      guard =
        this.opts.workers || config.managedBy === "host"
          ? undefined
          : new LoopbackGuard({
              home,
              agentUids: () => readAgentUsers(home).map((u) => u.uid),
              uidRange: config.agentUidRange ?? DEFAULT_AGENT_UID_RANGE,
              networkMark: config.networkMark,
              services: () => [
                ...(readStoredConfig(home)?.services ?? []),
                ...runnerEndpoints(),
                ...loopbackEndpoints([config.server]),
                ...(this.egressPort ? [`tcp/${this.egressPort}`] : []),
              ],
              log,
            });
      if (!this.opts.workers && systemdBooted()) this.parkedClis ??= new ParkedClis({ home, log });
      const parked = this.parkedClis;
      supervisor = new Supervisor({
        home,
        requireRootBroker: !this.opts.workers,
        network,
        resolveNetwork: (user) => {
          const effective = resolveNetwork(user);
          prepare(user, effective);
          return effective;
        },
        networkBusy: (agentId) => {
          const user = [...this.networkUsers.values()].find((u) => u.id === agentId);
          return this.networkScopesBusy(agentId) || (!!user && this.networkProcessesBusy(user));
        },
        user: agentUser,
        start: launchWorker(this.self.command, policy, undefined, log, (id) => this.containersAllowed(id)),
        ...(config.managedBy === "host" || (this.opts.workers && !check)
          ? {}
          : {
              prepareExisting: (
                existing: AgentUser[],
                signal: AbortSignal,
                onFailed: (agentId: string, err: unknown) => void,
              ) => prepareAgentsInBackground(existing, prepareInBackground, policy, log, { signal, onFailed }),
            }),
        ...(this.opts.workers && !check ? {} : { prepareAgain: prepareInBackground }),
        stopAccountScopes: (uid) => this.accountUsers?.stopScopes(uid),
        ...(this.opts.workers || !rootlessContainers()
          ? {}
          : { stopContainers: (uid: number) => void stopContainers(uid) }),
        toolNotice: (agentId, notice) => accountBrains?.toolNotice(agentId, notice),
        taskStop: (agentId, taskId) => accountBrains?.stopTask(agentId, taskId),
        lend: (kind, accountId, uid) => this.accounts.lendTo(kind, accountId, uid),
        grant: (kind, accountId) => this.accounts.grant(kind, accountId),
        usage: (kind, accountId, info) =>
          kind === "codex"
            ? this.accounts.noteCodexRateLimits(accountId, info)
            : this.accounts.noteRateLimit(accountId, info),
        codexAuth: (accountId, auth) => this.accounts.keepCodexAuth(accountId, auth),
        grokAuth: (accountId, auth) => this.accounts.keepGrokAuth(accountId, auth),
        desktop: (agent, use) => this.workerDesktop(agent, use),
        desktopViewers: (agentId) => this.desktops.status({ id: agentId }).streams,
        desktopInCall: (agentId) => this.desktops.inCall(agentId),
        browserKept: (agentId) => this.holds?.kept(agentId) ?? false,
        account: (agentId) => this.agentAccount(agentId),
        accounts: (agentId) => this.agentAccounts(agentId),
        locale: (agentId) => this.agents.find((a) => a.id === agentId)?.locale,
        here: (agentId) => this.agents.some((a) => a.id === agentId),
        ...(this.opts.workers ? { start: this.opts.workers.start } : { gitCache: rootGitCache() }),
        ...(guard ? { guard } : {}),
        token: config.token,
        server: config.server,
        send: (frame) => live?.send(frame) ?? false,
        views,
        state: () => this.workerState(),
        relayed: this.relayed,
        ...(parked ? { parked } : {}),
        log,
      });
      // The locks need logind (systemd), and each agent its own user to take them as.
      if (!this.opts.workers && systemdBooted()) {
        this.holds ??= new Holds({
          home,
          log,
          onEnded: (holdId, reason) => this.send({ type: "keep.ended", holdId, reason }),
          onBrowser: () => this.session?.supervisor?.stateChanged(),
          closeBrowser: (agent) =>
            this.session?.supervisor?.run(
              { op: "browser.stop", agent },
              { signal: new AbortController().signal, output: () => {} },
            ) ?? Promise.resolve(),
        });
        this.holds.watch();
        this.callPriority ??= new CallPriority({ users: () => readAgentUsers(home) });
      }
      if (this.accountUsers) {
        accountBrains = new AccountBrains({
          root: path.join(home, "account-brains"),
          accounts: this.accounts,
          users: this.accountUsers,
          workers: supervisor,
          grants: (agentId) => realFoldersFor(this.access(), agentId),
          relay: this.self.command,
          shared: () => this.stored?.claudeSharedLogin,
          recheck: () => this.recheckSharedLogin(),
          idleMs: (config.brainIdleMinutes ?? DEFAULT_LIMITS.brainIdleMinutes) * 60_000,
          maxProcesses: config.brainMaxProcesses ?? DEFAULT_LIMITS.brainMaxProcesses,
          ...(parked ? { onParked: (pids) => parked.set("", parkedClis(pids)) } : {}),
          log,
        });
      }
    }
    // A view with room again, or ended: the agent's stream sends its next frame, here or from its worker.
    views.onRoom = (agentId) => {
      browser.room(agentId);
      supervisor?.browserRoom(agentId);
    };
    // Agents working as this runner's user: what their browsers' first command would install is installed now (in
    // system mode, the installer shares it with every agent).
    // The app offers to download a browser. When skipped, wait until someone actually asks for it.
    if (this.opts.mode !== "app" && !supervisor && this.access().tools.browser === true)
      void browser.prepareInBackground();
    this.toolchains ??= this.opts.toolchains
      ? { get: this.opts.toolchains, stop: () => {} }
      : cachedToolchains(path.join(home, TOOLCHAINS_FILE), undefined, {
          ...(process.platform === "win32"
            ? {}
            : {
                look: () => {
                  // Installed since the start: agents' commands find it too, not only this look.
                  if (config.mode !== "system") addUsualDirs();
                  return quickToolchains();
                },
              }),
          // An older server drops the frame: its next hello carries the same.
          onChange: (toolchains) => this.send({ type: "toolchains.changed", toolchains }),
        });
    // Phones are reached as the person (adb's key, the Mac's pairing with the iPhone): a system-mode runner has none.
    if (!this.phones && config.mode !== "system" && this.opts.phones !== false) {
      this.phones = new PhoneManager({
        log,
        onChange: (phones) => {
          this.send({ type: "phones.changed", phones });
          this.queueStatus();
        },
        iphonesWifiFile: () => iphonesWifiFileOf(home, this.stored?.machineId),
        ...(this.opts.caffeinate !== undefined ? { caffeinate: this.opts.caffeinate } : {}),
        ...this.opts.phones,
      });
      this.phones.start();
    }
    const callPriority = this.callPriority;
    const context: HandlerContext = {
      workspaceReal,
      ...(this.opts.platform ? { platform: this.opts.platform } : {}),
      appAsks: config.managedBy === "desktop",
      ...(config.managedBy === "desktop"
        ? {
            screen: async () => {
              const on = await this.screenOn();
              return on === false ? { on, shim: screenShimDir(home) } : { on };
            },
          }
        : {}),
      get exec() {
        return daemon.access().tools.commands;
      },
      token: config.token,
      server: config.server,
      ...(!supervisor && config.mode !== "system" ? { maestri: { home, machineId: config.machineId } } : {}),
      secretsDir,
      gitDir: path.join(home, "git"),
      // Agents here share the runner's user, so they share one cache (system mode: root's, through each worker).
      gitCache: path.join(home, "git-cache"),
      tasks,
      brains,
      voice,
      ...(accountBrains ? { accountBrains } : {}),
      // System mode: root runs only the CLIs of sign-ins several agents share; the others are their workers'.
      // Idle CLIs first (they restart in seconds), then idle Codex app-servers (their threads resume), then idle
      // agents' browsers (their logins stay on disk).
      reclaimBrains: supervisor
        ? async (spare, count) =>
            (await (accountBrains?.reclaim(spare, count) ?? supervisor.reclaimBrains(spare, count))) ||
            supervisor.reclaimBrowsers()
        : async (spare, count) => (await reclaimIdleCli(brains, codexApp, spare, count)) || browser.reclaimIdle(),
      ...(callPriority ? { callWork: (agentId) => callPriority.hold(agentId) } : {}),
      warmBrain: supervisor
        ? async (spare) => accountBrains?.warm(spare) || supervisor.warmBrain(spare)
        : async (spare) => brains.warm(spare) || voice.warm(spare),
      codex: { runnerHome: home, mcp: mcpCommand, runs: codexRuns, app: codexApp },
      paused: () => this.stopping || this.pauseState().paused,
      setPause: (paused, until, by) => (paused ? this.pause(until, by) : this.resume()),
      setTaskLimit: ({ maxTasks, pushHarder }) => {
        if (pushHarder !== undefined) this.write({ ...(this.stored ?? {}), pushHarder });
        const set = maxTasks === undefined ? this.configGet() : this.configSet({ maxConcurrentTasks: maxTasks });
        return { maxTasks: set.maxConcurrentTasks, ...this.taskRoom() };
      },
      // A config written later without the mode never turns a system session back into one that does agents' work.
      systemMode: () => config.mode === "system" || this.stored?.mode === "system",
      ...(supervisor ? { workers: supervisor } : {}),
      access: () => this.access(),
      accessOps: {
        request: (agent, req) => this.accessRequest(agent, req),
        reduce: (req) => this.accessReduce(req),
        allow: (req) => this.accessAllow(req),
        pick: (req) => this.accessPick(req),
      },
      browser,
      accounts: this.accounts,
      desktops: this.desktops,
      terminals: this.terminals,
      streams,
      browserViews: views,
      desktopUse,
      apps,
      desktopTaken: (agentId) => {
        if (supervisor) supervisor.desktopTaken(agentId);
        else {
          desktopUse.stopInput(agentId);
          browser.stopInput(agentId);
        }
      },
      ...(this.phones ? { phones: this.phones } : {}),
      ...(this.holds && agentUser ? { keep: this.keepOps(this.holds, agentUser) } : {}),
      xcodeFix: (req) => this.xcodeFixer().handle(req),
      clisCheck: async () => {
        await this.clisLook();
        return { executors: this.executors() };
      },
      cliInstall: (req) => this.cliInstaller().handle(req),
      cliFetch: (cli) => ({ fetch: isPinCli(cli) ? (this.copies?.retry(cli) ?? null) : null }),
      cliEnsure: async (kind) => this.cliReady(kind),
      xcodeOpen: () => this.iphoneSetup().open("xcode"),
      reportParts: () => this.reportParts(),
      egressShare: this.egressShare,
      egressProxy: (on) => this.rerouted(this.borrowEgress(on)),
      chooseProxy: (url) => this.rerouted(this.chooseProxy(url)),
      egressOnly: (on) => this.rerouted(this.useOnlyLent(on)),
      streamStarting: (streamId) => void this.send({ type: "stream.starting", streamId }),
    };
    // `hello` lists the accounts it already knows; a fresh look (each runs its CLI) never delays connecting:
    // it lands in `hello` if it finishes first, else comes after as `accounts.changed`. Nothing reaches the
    // server between `hello` and `welcome`, so what changed in that gap goes out with `welcome`.
    this.accounts.refresh(true).catch(() => undefined);
    /** The accounts and usage the last `hello` carried (JSON). */
    let told: string | undefined;
    /** The agents whose worker can't start, as the last `hello` said them (JSON). */
    let toldFailed: string | undefined;
    const connection = new RunnerConnection({
      url: connectUrl(config.server),
      token: config.token,
      info: () => {
        this.desktopsOutOfBox();
        const accounts = this.accounts.snapshot();
        const usage = this.ownUsage();
        told = JSON.stringify([accounts, usage]);
        const phones = this.phones?.list();
        if (phones) this.toldPhones = JSON.stringify(phones);
        const toolchains = this.toolchains?.get();
        const workersFailed = supervisor?.workersFailed();
        toldFailed = JSON.stringify(workersFailed);
        return {
          ...(workersFailed ? { workersFailed } : {}),
          ...(phones ? { phones } : {}),
          ...(toolchains ? { toolchains } : {}),
          permissions: this.permissionNeeds.list(),
          ...this.info(workspaceReal),
          browser: browser.info(),
          ...this.screens(desktopUse),
          terminal: this.terminals.info(),
          apps: apps.info(),
          ...(this.copies ? { clis: this.copies.info() } : {}),
          ...(accounts ? { accounts } : {}),
          ...usage,
          // Who may control a desktop or open a terminal follows it (ADR 0058 §4).
          ...(agentUser ? { mode: "system" as const } : {}),
          ...(this.holds ? { holds: this.holds.report() } : {}),
        };
      },
      executors: () => this.helloExecutors(),
      load: () => this.load.summary(),
      browserTraffic: () => this.traffic.summary(),
      egress: () => this.egress.current,
      context,
      // System mode: the agents' tasks and MCP calls are their workers'.
      ...(supervisor ? { tasks: supervisor, mcp: supervisor.mcp } : { mcp }),
      log,
      observer: this,
      onAgents: (raw, deleted) => this.setAgents(raw, deleted),
      onPins: (pins, released) => void this.copies?.setPins(pins, released),
      onBrowserHandoff: (frame) =>
        supervisor ? supervisor.handoff(frame) : browser.setHandoff(frame.agentId, frame.handoff),
      onState: (state) => {
        // Offline: frames have nowhere to go; the server starts the live view again when it is back.
        if (state !== "online") {
          this.observeEgress = false;
          browser.stopStreams();
          views.closeAll();
          // What it said about people's turns is stale; it says again on reconnect.
          browser.clearHandoffs();
        }
        this.setConnState(state);
      },
      onWelcome: (welcome) => {
        // Renamed in the apps (or given its default name there): the app on this computer says the new one.
        if (welcome.name && this.stored && this.stored.name !== welcome.name)
          this.write({ ...this.stored, name: welcome.name });
        this.observeEgress = welcome.observeEgress;
        this.egressOnly = welcome.egressOnly === true;
        this.egressRelay?.close();
        this.egressRelay = welcome.egressRelay
          ? startEgressRelay({
              path: path.join(home, EGRESS_RELAY_SOCKET),
              dial: (streamId, target) => streams.dial(streamId, "egress", undefined, target),
              upstream: () => this.customProxy,
            })
          : null;
        if (this.egressRelay) this.writeEgressPolicy();
        this.borrowsLent = welcome.egressProxy;
        this.publicHost = welcome.publicHost;
        void this.chooseProxy(welcome.proxy);
        this.sentNetworkTransition = "";
        this.observeNetwork();
        this.egressGeneration++;
        this.egress.reset();
        this.updateStartPages();
        void this.sampleEgress();
        this.flushDecisions();
        this.expireRequests();
        void this.askNextFolder();
        this.permissionNeeds.flush();
        this.permissionNeeds.start();
        const failed = supervisor?.workersFailed();
        if (failed && JSON.stringify(failed) !== toldFailed) this.send({ type: "workers.changed", failed });
        this.syncLogo(config);
        this.executorsChanged();
        this.sayDevice();
        const accounts = this.accounts.snapshot();
        const usage = this.ownUsage();
        if (accounts && JSON.stringify([accounts, usage]) !== told) {
          this.send({ type: "accounts.changed", accounts, ...usage });
        }
        const phones = this.phones?.list();
        if (phones && JSON.stringify(phones) !== this.toldPhones) this.send({ type: "phones.changed", phones });
      },
      ...(this.opts.dial ? { dial: this.opts.dial } : {}),
    });
    live = connection;
    const session: Session = {
      config,
      network,
      changeNetwork: (value) => {
        if (config.managedBy === "host" && value.networkMark !== network.networkMark) return false;
        if (guard && !guard.setNetworkMark(value.networkMark)) return false;
        delete network.networkLauncher;
        delete network.networkMark;
        delete network.networkRevision;
        Object.assign(network, value);
        this.uidNetworks.set(value);
        this.refreshNetworkProcesses();
        this.uidNetworks.pending((uid) => this.networkUidBusy(uid));
        done.clear();
        return true;
      },
      workspaceReal,
      tasks,
      brains,
      voice,
      accountBrains,
      codexApp,
      mcp,
      browser,
      streams,
      desktopUse,
      apps,
      connection,
      supervisor,
      agentUser,
    };
    this.session = session;
    // Asked before this session started (a runner started again mid-standby): it stays off the server.
    if (this.standby) connection.standby();
    supervisor?.boot();
    this.observeNetwork();
    log(
      `agentes-runner ${RUNNER_VERSION}: connecting to ${config.server} (workspace ${workspaceReal}${this.access().tools.commands ? "" : ", commands off"})`,
    );
    void connection.run().then((outcome) => this.sessionEnded(session, outcome));
  }

  /** `keep.*` (ADR 0176): each hold in the agent's slice, its program checked against the agent's user. */
  private keepOps(holds: Holds, user: (agent: AgentScope) => AgentUser): NonNullable<HandlerContext["keep"]> {
    return {
      start: async (agent, req) => {
        await this.session?.supervisor?.agentPrepared(String(agent.id));
        return holds.start(agent, user(agent), req);
      },
      end: (req) => holds.end(req),
    };
  }

  /** An operator's standby (ADR 0176), asked in `standby.json`: while it is in force, no link to the server. */
  private checkStandby() {
    const ask = readStandby(this.opts.home);
    // A standby drops the link, and a sleep after it freezes the CLI: with a turn or a command running, the computer
    // stays up and the one who asked (the guard, before a pause) hears why. That ask is void; the next one is asked
    // again.
    const { turns = 0, commands = 0 } = this.session?.connection ?? {};
    const refuse = refusesStandby(ask, this.standbyAsk, this.standby, turns + commands);
    if (refuse && ask) this.standbyRefused = ask.id;
    const on = standbyOn(ask) && ask?.id !== this.standbyRefused;
    if (on !== this.standby) {
      this.standby = on;
      const s = this.session;
      if (on) {
        this.opts.log("standby: the link to the server is down; everything else runs on");
        s?.connection.standby();
        s?.streams.closeAll();
      } else {
        this.opts.log("standby is over: connecting");
        s?.connection.resume();
      }
    }
    if (ask && ask.id !== this.standbyAsk) {
      this.standbyAsk = ask.id;
      try {
        const count = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`;
        if (refuse)
          this.opts.log(`standby refused: ${count(turns, "agent turn")} and ${count(commands, "command")} running`);
        ackStandby(
          this.opts.home,
          ask.id,
          refuse
            ? `An agent's ${turns > 0 ? "turn" : "command"} is running on this computer: no standby now.`
            : undefined,
        );
      } catch (err) {
        this.opts.log(`standby: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  /** An operator's park (`park.ts`): idle desktops parked, idle browsers eased, then the answer with how many. */
  private checkPark() {
    if (this.parking) return;
    const ask = takePark(this.opts.home);
    if (!ask) return;
    this.parking = true;
    void (async () => {
      const desktops = await this.desktops.parkIdle();
      const browsers = (await this.session?.browser.easeIdle()) ?? 0;
      this.opts.log(`park: ${desktops} idle desktops parked, ${browsers} idle browsers eased`);
      ackPark(this.opts.home, { id: ask.id, desktops, browsers });
    })()
      .catch((err: unknown) => {
        this.opts.log(`park: ${err instanceof Error ? err.message : String(err)}`);
      })
      .finally(() => {
        this.parking = false;
      });
  }

  private networkScopesBusy(agentId: string): boolean {
    return this.desktops.hasActivity(agentId) || this.terminals.count(agentId) > 0;
  }

  private networkUidBusy(uid: number): boolean {
    const user = this.networkUsers.get(uid);
    return (
      !!user &&
      (this.session?.supervisor?.runningNetwork(user.id) != null ||
        this.networkScopesBusy(user.id) ||
        this.networkProcessesBusy(user))
    );
  }

  private refreshNetworkProcesses() {
    const configured =
      this.config?.networkLauncher ||
      this.config?.networkMark ||
      this.config?.networkRevision ||
      this.uidNetworks.snapshot().some((pin) => pin.networkLauncher || pin.networkMark || pin.networkRevision);
    if (!configured) this.networkProcesses.begin(false);
    else if (process.platform === "linux" && process.getuid?.() === 0 && !this.opts.workers)
      this.networkProcesses.begin(true);
  }

  private networkProcessesBusy(user: AgentUser): boolean {
    if (process.platform !== "linux" || process.getuid?.() !== 0 || this.opts.workers) return false;
    return uidHasOtherProcesses(this.networkProcesses.current, user.uid, this.session?.supervisor?.runningPid(user.id));
  }

  private persistNetworkPins(network: NetworkConfig, pending?: number[]) {
    const pins = this.uidNetworks.snapshot();
    if (
      !this.writtenNetworkPins &&
      !network.networkLauncher &&
      !network.networkMark &&
      !network.networkRevision &&
      !pins.some((p) => p.networkLauncher || p.networkMark || p.networkRevision)
    )
      return;
    const pendingUids = pending ?? pins.filter((row) => networkKey(row) !== networkKey(network)).map((row) => row.uid);
    const transitions = this.networkDrain.snapshot();
    const key = JSON.stringify([networkKey(network), pins, pendingUids, transitions]);
    if (key === this.writtenNetworkPins) return;
    writeNetworkState(this.opts.home, network, pendingUids, pins, transitions);
    this.writtenNetworkPins = key;
  }

  private observeNetwork() {
    const session = this.session;
    if (!session?.supervisor || this.stopped) return;
    this.refreshNetworkProcesses();
    const pending = new Set(session.supervisor.drainNetwork());
    for (const uid of this.uidNetworks.pending((uid) => this.networkUidBusy(uid))) pending.add(uid);
    const transitions = this.networkDrain.update(
      [...pending].flatMap((uid) => {
        const user = this.networkUsers.get(uid);
        return user ? [{ uid, agentId: user.id }] : [];
      }),
      networkKey(session.network),
      this.config?.networkDrainSeconds,
      this.now(),
    );
    const active = new Set(transitions.map((t) => t.agentId));
    for (const id of this.retiredNetworkAgents) if (!active.has(id)) this.retiredNetworkAgents.delete(id);
    for (const id of this.networkRetirementWarnings) if (!active.has(id)) this.networkRetirementWarnings.delete(id);
    const summary = transitions.length
      ? {
          state: transitions.some((t) => t.state === "restart_required")
            ? ("restart_required" as const)
            : ("draining" as const),
          deadline: transitions.map((t) => t.deadline).sort()[0] as string,
          agents: transitions.map((t) => t.agentId),
        }
      : null;
    const summaryKey = JSON.stringify(summary);
    if (
      this.observeEgress &&
      summaryKey !== this.sentNetworkTransition &&
      session.connection.send({ type: "pong", at: this.now(), networkTransition: summary })
    ) {
      this.sentNetworkTransition = summaryKey;
    }
    try {
      this.persistNetworkPins(
        session.network,
        [...pending].sort((a, b) => a - b),
      );
      this.networkWriteFailed = false;
      // Persist and announce the deadline before ending only sessions this runner owns. The routing integrator
      // blocks any leftover stale process at that deadline; it must never infer completion from these closures.
      for (const transition of transitions) {
        if (transition.state !== "restart_required" || this.retiredNetworkAgents.has(transition.agentId)) continue;
        this.retiredNetworkAgents.add(transition.agentId);
        const why = "Network settings changed; this computer session is restarting";
        if (!this.networkRetirementWarnings.has(transition.agentId)) this.opts.log(`[${transition.agentId}] ${why}`);
        const failed = (error: unknown) => {
          this.retiredNetworkAgents.delete(transition.agentId);
          if (!this.networkRetirementWarnings.has(transition.agentId)) {
            this.networkRetirementWarnings.add(transition.agentId);
            this.opts.log(
              `[${transition.agentId}] Could not restart its computer sessions: ${error instanceof Error ? error.message : String(error)}`,
            );
          }
        };
        try {
          session.supervisor.retireNetworkAgent(transition.agentId, why);
          this.terminals.closeAgent(transition.agentId, why);
          // Ownership comes from the restored desktop registry, even when the current agent roster is missing.
          void this.desktops.stop({ id: transition.agentId }).catch(failed);
        } catch (error) {
          failed(error);
        }
      }
    } catch {
      if (!this.networkWriteFailed) this.opts.log("Could not write the active network settings");
      this.networkWriteFailed = true;
    }
  }

  /** The server changed the agents' way out: their address is looked up at once, and again until it is steady. */
  private async rerouted(change: Promise<boolean>): Promise<boolean> {
    const result = await change;
    this.egress.doubt();
    void this.sampleEgress();
    return result;
  }

  /** `regular`: the timer's look, which an idle computer with a steady address mostly passes over. */
  private async sampleEgress(regular = false) {
    const session = this.session;
    if (!session || !this.observeEgress || !session.agentUser || this.probingEgress || this.stopped) return;
    // Observe an existing agent context only: periodic probes must never create a user or prepare a desktop.
    const known = new Map(readAgentUsers(this.opts.home).map((user) => [user.id, user]));
    const pins = new Map(this.uidNetworks.snapshot().map((pin) => [pin.uid, pin]));
    const retiring = new Set(
      this.networkDrain
        .snapshot()
        .filter((item) => item.state === "restart_required")
        .map((item) => item.uid),
    );
    let user: AgentUser | undefined;
    for (const agent of this.agents) {
      const existing = this.opts.workers?.user(agent) ?? known.get(agent.id);
      if (!existing || retiring.has(existing.uid)) continue;
      const pin = pins.get(existing.uid);
      if (!pin && !this.opts.workers) continue;
      user = { ...existing, ...networkConfig(pin ?? session.network) };
      break;
    }
    const through = user ? `${user.uid} ${networkKey(user)}` : "";
    const look = this.egressLook;
    if (
      regular &&
      user &&
      through === look.through &&
      this.egress.steady &&
      session.connection.turns === 0 &&
      look.skipped < EGRESS_IDLE_SKIPS
    ) {
      look.skipped++;
      return;
    }
    this.egressLook = { through, skipped: 0 };
    this.probingEgress = true;
    const before = this.egress.current;
    const generation = this.egressGeneration;
    try {
      // Idle contexts are not kept alive for observations. Three skipped samples expire the last address too.
      const result = user ? await (this.opts.probeEgress ?? probeEgress)(session.config.server, user) : null;
      if (this.session === session && generation === this.egressGeneration) this.egress.record(result);
    } catch {
      if (this.session === session && generation === this.egressGeneration) this.egress.record(null);
    } finally {
      this.probingEgress = false;
      if (this.session === session && generation === this.egressGeneration) {
        const egress = this.egress.current;
        if (egress && egress !== before) session.connection.send({ type: "pong", at: this.now(), egress });
        if (this.startPagesFailed) this.updateStartPages();
      } else if (this.session && !this.stopped) void this.sampleEgress();
    }
  }

  private startPageData(agentId: string): StartPageData {
    const { locale, look, accent } = this.agents.find((a) => a.id === agentId) ?? {};
    return { locale, look, accent };
  }

  private updateStartPages() {
    if (!this.session) return;
    try {
      if (this.session.agentUser && !this.opts.workers) {
        for (const user of readAgentUsers(this.opts.home)) {
          const agent = this.agents.find((a) => a.id === user.id);
          if (agent) prepareSystemStartPage(user, agent, this.startPageData(agent.id));
        }
      } else this.session.browser.updateStartPages();
      this.startPagesFailed = false;
    } catch {
      this.startPagesFailed = true;
      this.opts.log("Could not update the browser start page");
    }
  }

  /**
   * ADR 0237 on a self-hosted server: this computer borrows a person's internet (`on`) or no longer does. Never where
   * the runner itself goes out through its operator's proxy: theirs wins.
   */
  private async borrowEgress(on: boolean): Promise<boolean> {
    this.borrowsLent = on;
    const server = this.config?.server;
    // A proxy the workspace chose (ADR 0262) runs the loopback proxy on any computer, borrowing or not.
    if ((on || this.customProxy) && server && !hasOwnProxy(process.env, this.session?.network ?? this.config)) {
      this.egressProxy ??= startEgressProxy({
        home: this.opts.home,
        dial: (streamId, target) =>
          this.session
            ? this.session.streams.dial(streamId, "egress", undefined, target)
            : Promise.reject(new Error("offline")),
        lent: () => this.borrowsLent,
        only: () => this.egressOnly,
        upstream: () => this.customProxy,
      });
      const proxy = await this.egressProxy.catch((error: unknown) => {
        this.opts.log(`The web proxy for agents didn't start: ${String(error)}`);
        this.egressProxy = null;
        return null;
      });
      this.egressPort = proxy?.port ?? null;
      this.egressLent = proxy !== null;
      setEgressProxy(
        proxy
          ? {
              port: proxy.port,
              direct: [...new Set([new URL(server).hostname, ...(this.publicHost ? [this.publicHost] : [])])],
              ...(this.egressOnly && this.borrowsLent ? { only: true } : {}),
            }
          : null,
      );
    } else {
      this.egressLent = false;
      setEgressProxy(null);
    }
    this.session?.supervisor?.stateChanged();
    return this.egressLent;
  }

  /** ADR 0262: the proxy its agents use now (`welcome.proxy`, `proxy.set`); null: none. */
  private async chooseProxy(url: string | null): Promise<boolean> {
    this.customProxy = url ? parseProxyUrl(url) : null;
    return this.borrowEgress(this.borrowsLent);
  }

  /** The guard's file next to the relay socket (`EGRESS_RELAY_POLICY`): a failed write keeps the last one. */
  private writeEgressPolicy() {
    try {
      writeEgressPolicy(this.opts.home, this.egressOnly);
    } catch (error) {
      this.opts.log(`Could not write the network guard's lent-internet policy: ${String(error)}`);
    }
  }

  /** `egress.only`: the workspace now uses only the lending computer's internet, or no longer. */
  private async useOnlyLent(on: boolean): Promise<boolean> {
    this.egressOnly = on;
    if (this.egressRelay) this.writeEgressPolicy();
    if (this.egressLent) await this.borrowEgress(this.borrowsLent);
    return on;
  }

  private async closeSession(s: Session) {
    this.egressRelay?.close();
    this.egressRelay = null;
    this.egressGeneration++;
    this.egress.reset();
    s.connection.stop();
    s.streams.closeAll();
    s.desktopUse.stopAll();
    await s.supervisor?.close();
    s.tasks.close();
    s.brains.close();
    s.voice.close();
    s.accountBrains?.close();
    this.parkedClis?.clear();
    s.codexApp.close();
    await s.browser.close().catch(() => undefined);
    await s.mcp.close().catch(() => undefined);
  }

  private sessionEnded(session: Session, outcome: ConnectionOutcome) {
    if (this.session !== session) return; // replaced or stopped on purpose
    this.session = null;
    this.closing = this.closeSession(session);
    if (outcome.reason === "stopped") return;
    this.refused = { token: session.config.token, reason: outcome.reason };
    this.connState = outcome.reason === "outdated" ? "outdated" : "refused";
    this.opts.log(outcome.message);
    this.queueStatus();
    if (this.opts.mode === "start") {
      this.startWaiter?.(outcome);
      this.startWaiter = null;
    }
  }

  private setConnState(state: "connecting" | "online" | "offline") {
    if (!this.config || state === this.connState) return;
    this.connState = state;
    this.queueStatus();
  }

  /** The shared folder's size, for the next load report (`du` in the background). */
  private measureShared() {
    const dir = this.shared;
    if (!dir) return;
    void sharedSizeGb(dir).then((gb) => {
      if (gb !== null && this.shared === dir) this.sharedGb = gb;
    });
  }

  /**
   * System mode on Linux, as root: what takes the workspace disk by kind, for the next load report (`du` in the
   * background). `kept`: a measure newer than `DISK_PARTS_MS` from before a restart stands instead.
   */
  private measureDisk(kept = false) {
    const workspace = this.session?.workspaceReal;
    if (!workspace || this.measuringDisk || this.opts.workers) return;
    if (this.stored?.mode !== "system" || process.platform !== "linux" || process.getuid?.() !== 0) return;
    if (kept) this.diskParts ??= keptDiskParts(this.opts.home, DISK_PARTS_MS);
    if (kept && this.diskParts) return;
    this.measuringDisk = true;
    void measureDiskParts(diskLayout(workspace, readAgentUsers(this.opts.home)))
      .then((parts) => {
        if (!parts) return;
        this.diskParts = parts;
        keepDiskParts(this.opts.home, parts);
      })
      .catch(() => undefined)
      .finally(() => {
        this.measuringDisk = false;
      });
  }

  /** System mode, as root: what agents with nothing running but their worker left in /tmp goes (`idleTmpLines`). */
  private cleanIdleTmp() {
    const supervisor = this.session?.supervisor;
    if (!supervisor || process.platform !== "linux" || process.getuid?.() !== 0 || this.opts.workers) return;
    const procs = readNetworkProcesses();
    const idle = readAgentUsers(this.opts.home)
      .filter((u) => !uidHasOtherProcesses(procs, u.uid, supervisor.runningPid(u.id)))
      .map((u) => u.uid);
    if (idle.length === 0) return;
    const clean = spawn("/usr/bin/systemd-tmpfiles", ["--clean", "-"], { stdio: ["pipe", "ignore", "ignore"] });
    (clean as unknown as EventEmitter).on("error", () => undefined);
    clean.stdin?.on("error", () => undefined);
    clean.stdin?.end(idleTmpLines(idle));
  }

  /** System mode: what agents moved or copied into the shared folder becomes the others' to change too. */
  private shareFiles() {
    const spec = this.sharedGroup;
    if (!spec || this.sharing) return;
    this.sharing = true;
    void shareAgentFiles(spec, readAgentUsers(this.opts.home))
      .then((problems) => {
        const said = problems.join("; ");
        // Once per new problem, not every minute.
        if (said && said !== this.sharingProblem) this.opts.log(`shared folder: ${said}`);
        this.sharingProblem = said;
      })
      .finally(() => {
        this.sharing = false;
      });
  }

  /**
   * The shared folder (ADR 0115), made where missing: system mode's (`spec`) or single-user mode's in the
   * workspace (`null`); `undefined`: none. Null when it couldn't be made: the agents work on in their own folders.
   */
  private prepareShared(workspaceReal: string, spec: Required<SharedSpec> | null | undefined): string | null {
    if (spec === undefined) return null;
    try {
      if (spec === null) return ensureSingleShared(workspaceReal);
      for (const p of ensureSystemShared(spec)) this.opts.log(`shared folder: ${p}`);
      return realpathSync(spec.path);
    } catch (err) {
      this.opts.log(`no shared folder: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  }

  /** What `hello` says (asked again on each connection). */
  private info(workspaceReal: string): RunnerInfo {
    const access = this.access();
    const device = this.deviceSaid();
    this.toldDevice = JSON.stringify(device);
    return {
      version: RUNNER_VERSION,
      protocol: MACHINE_PROTOCOL_VERSION,
      os: machineOs(),
      arch: os.arch(),
      ...(this.windowsBuild ? { windowsBuild: this.windowsBuild } : {}),
      hostname: os.hostname(),
      workspace: workspaceReal,
      exec: access.tools.commands,
      paused: this.pauseState(),
      access,
      size: {
        ...machineSize(agentsDisk(workspaceReal, this.stored?.mode === "system")),
        ...this.specs,
        ...device,
        maxTasks: this.taskLimit(this.stored),
        ...this.taskRoom(),
      },
      ...this.loginHello(),
      ...(this.accounts.authEgressGroup() ? { authEgressGroup: true as const } : {}),
      ...(this.stored?.managedBy === "desktop" ? { app: true as const } : {}),
    };
  }

  /** What is known of its model and kind of box. */
  private deviceSaid() {
    const { model, formFactor } = this.device ?? {};
    return { ...(model ? { model } : {}), ...(formFactor ? { formFactor } : {}) };
  }

  /** Read after `hello`: the server hears it now, or with `welcome` when it landed between the two. */
  private sayDevice() {
    const device = this.deviceSaid();
    const said = JSON.stringify(device);
    if (said === "{}" || said === this.toldDevice) return;
    if (this.send({ type: "runner.state", paused: this.pauseState(), device })) this.toldDevice = said;
  }

  /** The computer's own sign-ins' usage, when anything is known (`hello`, `accounts.changed`). */
  private ownUsage(): Pick<RunnerInfo, "ownUsage"> {
    const own = this.accounts.ownUsage();
    return Object.keys(own).length > 0 ? { ownUsage: own } : {};
  }

  /** The coding CLIs for `hello`: the ones installed (whether each may run is `access.tools`). */
  private helloExecutors(): RunnerInfo["executors"] {
    // Asked first: asking is what starts a look, and a runner with no app has no other first one.
    const found = this.executors();
    if (!this.executorsKnown()) return undefined;
    // Claude Code installed or logged in since the last look: the app shows it.
    const seen = JSON.stringify(found);
    if (seen !== this.lastExecutors) {
      this.lastExecutors = seen;
      this.queueStatus();
    }
    // Not filtered by the tools turned on: those reach the server on every change (`access.changed`),
    // while `hello` only goes out on connect, so a tool turned on later looked "not installed".
    return found;
  }

  /** `hello.desktop` and `hello.desktopUse` as they are now, kept as told. */
  private screens(desktopUse: DesktopManager) {
    const now = { desktop: this.desktops.info(), desktopUse: desktopUse.info() };
    this.toldScreens = JSON.stringify(now);
    return now;
  }

  /**
   * The agents' desktops out of the box: their packages installed by the runner where it can (`installMissing`), and
   * the desktop switch on once they run, unless the person turned it off (`tools disable desktop`, the installer's
   * `--no-desktop`), which also keeps the runner from installing them.
   */
  private desktopsOutOfBox() {
    const chosen = this.stored?.access?.tools.desktop;
    if (!this.opts.installDesktops || chosen === false) return;
    if (this.desktops.info().available) {
      if (chosen === undefined) this.writeAccess(setTool(this.access(), "desktop", true));
    } else if (this.opts.installDesktops()) {
      this.desktops
        .installMissing(() => this.screensLook())
        .catch((e) =>
          this.opts.log(`installing the agents' desktops failed: ${e instanceof Error ? e.message : String(e)}`),
        );
    }
  }

  /** The desktops became available (or not) since `hello`: a new one tells the server, which reads them nowhere else. */
  private screensLook() {
    const s = this.session;
    if (!s || this.toldScreens === "") return;
    this.desktopsOutOfBox();
    const now = JSON.stringify({ desktop: this.desktops.info(), desktopUse: s.desktopUse.info() });
    if (now === this.toldScreens) return;
    this.opts.log("the agents' desktops changed on this computer: connecting again to say so");
    this.toldScreens = now;
    s.connection.reconnect();
  }

  /**
   * A look found other CLIs than the server last heard of (`lastExecutors`): it hears now, or with `welcome` when the
   * look ended between `hello` and `welcome`, or with the next `hello` when offline.
   */
  private executorsChanged() {
    this.queueStatus();
    if (!this.executorsKnown()) return;
    const executors = this.executors();
    const seen = JSON.stringify(executors);
    if (seen !== this.lastExecutors && this.send({ type: "executors.changed", executors })) this.lastExecutors = seen;
  }

  private screenOn() {
    return this.opts.screenAllowed ? this.opts.screenAllowed() : screenAllowed(this.opts.platform);
  }

  private send(frame: RunnerFrame) {
    try {
      return this.session?.connection.send(frame) ?? false;
    } catch {
      return false;
    }
  }

  private emit(event: ControlEvent) {
    // Answered another way (the command, a wider grant, expired): its window goes.
    if (event.kind === "access.resolved" && this.asking?.requestId === event.requestId) this.asking.window.abort();
    try {
      this.opts.onEvent?.(event);
    } catch {
      // the app went away; stdin closing stops us
    }
  }

  /** The agents' browsers changed (or may have: the periodic check): the app hears it only on a real change. */
  private browsersChanged() {
    const now = JSON.stringify(this.session?.browser.states() ?? []);
    if (now === this.lastBrowsers) return;
    this.lastBrowsers = now;
    this.queueStatus();
  }

  private queueStatus() {
    if (this.statusQueued || !this.opts.onEvent) return;
    this.statusQueued = true;
    queueMicrotask(() => {
      this.statusQueued = false;
      if (!this.stopped) this.emit({ kind: "status", status: this.status() });
    });
  }

  /** App mode: refreshes the cached organization logo; a change reaches the app as `status` (`org.logoEtag`). */
  private syncLogo(config: RunnerConfig) {
    if (this.opts.mode !== "app" || this.logoSync) return;
    const before = this.logo;
    let stale = false;
    this.logoSync = syncOrgLogo({
      home: this.opts.home,
      server: config.server,
      token: config.token,
      cached: before,
      ...(this.opts.fetch ? { fetch: this.opts.fetch } : {}),
    })
      .then((logo) => {
        if (this.stopped) return;
        // Unpaired or paired elsewhere meanwhile: not this pairing's logo any more.
        if (this.config?.token !== config.token) {
          if (logo !== before) removeCachedLogo(this.opts.home);
          stale = true;
          return;
        }
        this.logo = logo;
        if (logo?.etag !== before?.etag) this.queueStatus();
      })
      .catch((err: unknown) => this.opts.log(`org logo: ${err instanceof Error ? err.message : String(err)}`))
      .finally(() => {
        this.logoSync = null;
        // A new pairing connected while this ran: its own logo.
        if (stale && this.config && this.connState === "online") this.syncLogo(this.config);
      });
  }

  /** The organization's logo as a `data:` URL for the app (`org.logo`), or null. */
  orgLogo(): { logo: string | null } {
    return { logo: this.config ? logoDataUrl(this.logo) : null };
  }

  private setAgents(raw: unknown, deletedIds?: unknown) {
    const list = parseAgents(raw);
    // System mode: an account folder stays with an agent's user only while that agent thinks with it.
    if (this.stored?.mode === "system") {
      const users = readAgentUsers(this.opts.home);
      const uids = new Map(users.map((u) => [u.id, u.uid]));
      const lent = new Map<string, number>();
      for (const a of list) {
        const uid = uids.get(a.id);
        if (!uid) continue;
        for (const id of [a.account, ...(a.accounts ?? [])]) if (id) lent.set(id, uid);
      }
      void this.accounts.keepLent(lent).catch(() => undefined);
      const here = new Set(list.map((a) => a.id));
      const gone = this.agents.filter((a) => !here.has(a.id)).map((a) => a.id);
      const deleted = new Set(Array.isArray(deletedIds) ? deletedIds : []);
      const hosted = this.session?.accountBrains;
      this.keepHosted(list);
      for (const id of gone) hosted?.keepAccount(null, [], id);
      for (const u of users) {
        const clear = deleted.has(u.id) && !here.has(u.id) && !this.swept.has(u.id);
        if (!clear && !gone.includes(u.id)) continue;
        hosted?.dropTurns(new RunnerError("dropped", "The agent left this computer."), u.id);
        // Its containers stop with it; back, its `restart: always` ones start again with its containers service.
        if (!this.opts.workers && rootlessContainers()) stopContainers(u.uid);
        // Archived or moved, it may come back: what the sign-ins hold for it stays until it is deleted.
        if (!clear) {
          this.accountUsers?.stopScopes(u.uid);
          continue;
        }
        this.swept.add(u.id);
        try {
          this.accountUsers?.sweepAgent(u);
        } catch (err) {
          this.opts.log(`${u.user}: couldn't clear it from its sign-ins (${err instanceof Error ? err.message : err})`);
        }
      }
      // Its brain changed (ADR 0169): a sandboxed one's containers service stops before its next turn; one let have it
      // again gets it now while its worker runs, else with its worker's next start.
      if (!this.opts.workers && rootlessContainers()) {
        const had = new Set(this.agents.filter((a) => a.containers).map((a) => a.id));
        for (const a of list) {
          const uid = uids.get(a.id);
          if (uid === undefined || Boolean(a.containers) === had.has(a.id)) continue;
          const agentUser = this.session?.agentUser;
          if (!a.containers) stopContainers(uid);
          else if (agentUser && this.session?.supervisor?.runningPid(a.id) !== undefined) {
            try {
              const u = agentUser(a);
              const problem = keepContainers(u, true);
              if (problem) this.opts.log(`[${u.user}] containers unavailable: ${problem}`);
            } catch (err) {
              // Its network is switching, say: its worker's next start brings the service.
              this.opts.log(`${a.handle}: its containers service waits (${err instanceof Error ? err.message : err})`);
            }
          }
        }
      }
    }
    // Desktops stay on, so one whose agent left (archived, moved) would hold its display and memory for good; the
    // others take their agent's current name and handle.
    void this.desktops.serve(list).catch(() => undefined);
    if (JSON.stringify(list) === JSON.stringify(this.agents)) return;
    const routeChanged = this.agents[0]?.id !== list[0]?.id;
    this.agents = list;
    if (routeChanged) {
      this.egressGeneration++;
      this.egress.clear();
      this.session?.connection.send({ type: "pong", at: this.now(), egress: { ip: null } });
      void this.sampleEgress();
    }
    this.updateStartPages();
    try {
      writeAgents(this.opts.home, list);
    } catch {
      // kept in memory
    }
    // System mode: each agent's worker closes what runs with an account it no longer thinks with.
    this.session?.supervisor?.stateChanged();
    this.queueStatus();
  }

  /** The account an agent thinks with, as the agents frame says, while that account is still here. */
  private agentAccount(agentId: string): string | null {
    const id = this.agents.find((a) => a.id === agentId)?.account;
    return id && this.accounts.has(id) ? id : null;
  }

  /** The other accounts it thinks with (`MachineAgent.accounts`), while still here. */
  private agentAccounts(agentId: string): string[] {
    return (this.agents.find((a) => a.id === agentId)?.accounts ?? []).filter((id) => this.accounts.has(id));
  }

  // ── State ──────────────────────────────────────────────────────────────────

  access(): RunnerAccess {
    return withShared(effectiveAccess(this.stored), this.shared);
  }

  pauseState(): RunnerPause {
    return pauseOf(this.stored, this.now());
  }

  /** The app's "Check again": the PATH and the coding CLIs looked up now, then the status with what was found. */
  async executorsCheck(): Promise<ControlStatus> {
    await this.copies?.pickPrepared();
    await this.clisLook();
    return this.status();
  }

  /**
   * A brain's CLI ready before its turn or sign-in (ADR 0228 §6): the person's own, else the runner's copy, fetched now
   * if it isn't here. Claude Code on Windows needs Git Bash first: the person's, else the runner's MinGit.
   */
  private async cliReady(kind: string) {
    const cli = CLI_OF_BRAIN[kind];
    if (!cli) return;
    if (cli === "claude" && process.platform === "win32") await this.copies?.ensure("git");
    await this.copies?.ensure(cli);
  }

  /** The PATH read again and the coding CLIs looked up now; a change reaches the server (`executors.changed`). */
  private async clisLook() {
    this.refreshPath?.();
    await this.executorsFresh();
  }

  /** Installing a coding CLI from the apps; once installed, looked up again at once, so the apps move on by themselves. */
  cliInstaller(): CliInstaller {
    const copies = this.copies;
    this.installer ??= new CliInstaller({
      log: this.opts.log,
      // System mode: never the vendor's installer as root, which would install for root alone.
      ...(copies?.forAgents ? { fetch: (tool) => copies.ensure(tool) } : {}),
      onDone: async (tool) => {
        await this.clisLook();
        return Boolean(this.executors()[tool]);
      },
      ...this.opts.cliInstall,
    });
    return this.installer;
  }

  status(): ControlStatus {
    const c = this.config;
    const s = this.stored;
    const browsers = this.session?.browser.states() ?? [];
    this.lastBrowsers = JSON.stringify(browsers);
    return {
      paired: c !== null,
      ...(s?.server ? { server: s.server } : {}),
      ...(c?.orgId
        ? { org: { id: c.orgId, name: c.orgName ?? "", ...(this.logo ? { logoEtag: this.logo.etag } : {}) } }
        : {}),
      ...(c ? { machine: { id: c.machineId, name: c.name } } : {}),
      ...(this.device ? { device: this.device } : {}),
      connection: c ? this.connState : "unpaired",
      ...(c && this.connState === "refused" && this.refused && this.refused.reason !== "outdated"
        ? { refusedReason: this.refused.reason as "invalid_token" | "revoked" | "replaced" }
        : {}),
      version: RUNNER_VERSION,
      protocol: MACHINE_PROTOCOL_VERSION,
      paused: this.pauseState(),
      executors: this.executors(),
      ...(c ? { workspace: this.session?.workspaceReal ?? c.workspace } : {}),
      agents: this.agents.map((a) => ({ ...a })),
      access: this.access(),
      browsers,
      apps: this.session?.apps.using() ?? [],
      ...(this.phones ? { phones: this.phones.list() } : {}),
      permissions: this.permissionNeeds.list(),
      ...(this.live() ? { live: true as const } : {}),
      // In system mode each agent runs as a user of its own, not as the runner's.
      ...(OS_USER && c?.mode !== "system" && s?.mode !== "system" ? { user: OS_USER } : {}),
      seq: ++this.statusSeq,
    };
  }

  /**
   * `ControlStatus.live`: what quitting would cut that is no job. A lent connection isn't in it (it may never stop), nor
   * a coding CLI's copy fetched in the background (the next start fetches it again).
   */
  private live(): boolean {
    const s = this.session;
    const fix = this.fixer?.state()?.state;
    return (
      this.working.size > 0 ||
      this.now() - this.workedAt < STEP_GAP_MS ||
      this.terminals.count() > 0 ||
      s?.streams.watched() === true ||
      s?.voice.inCall() === true ||
      this.accounts.signingIn() ||
      this.pairing !== null ||
      this.installer?.state()?.state === "running" ||
      this.iphone?.downloading === true ||
      this.phones?.buildingHelper() === true ||
      s?.browser.installingChrome() === true ||
      fix === "asking" ||
      fix === "running"
    );
  }

  jobList(): ControlJob[] {
    const out = [...this.jobs.values()];
    for (const t of this.session?.tasks.runningTasks() ?? []) {
      if (!this.jobs.has(t.taskId)) out.push(this.taskJob(t));
    }
    return out;
  }

  private requirePaired(): RunnerConfig {
    if (!this.config) throw new ControlError("not_paired", "This computer isn't connected yet");
    return this.config;
  }

  /**
   * The app's "Reconnect": the socket is dropped and dialed again at once. After a refusal (no session left)
   * it tries again with the same token: a token that is really gone is refused the same way, anything else
   * gets back online instead of staying off until the app restarts.
   */
  reconnect(): { reconnecting: boolean } {
    this.requirePaired();
    const s = this.session;
    if (!s) {
      if (!this.refused || this.refused.reason === "outdated") return { reconnecting: false };
      this.opts.log("reconnect asked by the app (after a refusal)");
      this.refused = null;
      void this.reconcile();
      return { reconnecting: true };
    }
    this.opts.log("reconnect asked by the app");
    s.connection.reconnect();
    return { reconnecting: true };
  }

  /** The app's dialog: the person allowed `permission` (or it was on already), so nothing waits on it. */
  permissionClear(permission: unknown): { cleared: boolean } {
    if (!isOsPermission(permission)) throw new ControlError("bad_request", "Unknown permission");
    return { cleared: this.permissionNeeds.clear(permission) };
  }

  /**
   * The tray's "Parar": the agent's browser closes on this computer (its
   * profile and logins stay). A live view watching it is told it ended.
   */
  async browserStop(agentId: string): Promise<{ stopped: boolean }> {
    this.requirePaired();
    const s = this.session;
    if (!s || !agentId) return { stopped: false };
    const agent = this.agents.find((a) => a.id === agentId);
    this.opts.log(`browser of ${agent?.handle ?? agentId} closed from the app`);
    const out = await s.browser.stop({ id: agentId, handle: agent?.handle ?? "agent" });
    this.browsersChanged();
    return out;
  }

  /** The menu bar's Stop on "<Agent> is using <App>": that agent's commands in the person's apps are refused a while. */
  appsStop(agentId: string): { stopped: boolean } {
    this.requirePaired();
    const s = this.session;
    if (!s || !agentId) return { stopped: false };
    const agent = this.agents.find((a) => a.id === agentId);
    this.opts.log(`apps use of ${agent?.handle ?? agentId} stopped from the app`);
    return s.apps.stop(agentId);
  }

  /** The desktop app's iPhone setup asking to look at the iPhone again now (`phone.look`). */
  async iphoneLook(): Promise<{ looking: boolean }> {
    return { looking: (await this.phones?.look()) ?? false };
  }

  /** The desktop app's iPhone setup repairing an iPhone's test helper (`phone.repair`). */
  async iphoneRepair(serial: string): Promise<{ repairing: boolean }> {
    if (!this.phones) throw new RunnerError("phone_missing", "This computer doesn't reach phones.");
    return this.phones.repair({ serial });
  }

  /** The desktop app's iPhone setup: what the Mac has, a download of the iOS platform, Xcode opened. */
  iphoneSetup(): IphoneSetup {
    this.iphone ??= new IphoneSetup({ log: this.opts.log, fixer: () => this.xcodeFixer(), ...this.opts.iphone });
    return this.iphone;
  }

  /**
   * Fixing the Mac's Xcode: once done, Xcode is looked at again at once, so the setup moves on by itself, and asked
   * once more why it is still blocked (the look may skip while another is under way).
   */
  xcodeFixer(): XcodeFixer {
    this.fixer ??= new XcodeFixer({
      log: this.opts.log,
      onDone: async () => {
        await this.toolchains?.lookQuick?.();
        return xcodeBlocked({});
      },
      ...this.opts.xcodeFix,
    });
    return this.fixer;
  }

  // ── Accounts (ADR 0041) ────────────────────────────────────────────────────

  /** The app's account list: every account on this computer with its CLI's status. */
  async accountsList(): Promise<ControlReplies["accounts.list"]> {
    return { accounts: await this.accounts.list() };
  }

  /**
   * The app's "Adicionar conta": the CLI's sign-in starts here, opens this
   * computer's browser and finishes by itself; the app polls `account.status`.
   */
  async accountBegin(kind: AccountKind): Promise<ControlReplies["account.begin"]> {
    if (!isAccountKind(kind)) throw new ControlError("bad_request", "Unknown account kind");
    const loginId = crypto.randomUUID();
    const r = await this.accounts.begin(kind, loginId);
    return { loginId, url: r.url ?? "", ...(r.userCode ? { userCode: r.userCode } : {}) };
  }

  /** The code Claude's page showed, typed in the app's "Adicionar conta": to the CLI waiting for it. */
  async accountCode(loginId: string, code: string): Promise<ControlReplies["account.code"]> {
    if (!isAccountId(loginId)) throw new ControlError("bad_request", "Invalid sign-in id");
    await this.accounts.localCode(loginId, code);
    return { sent: true };
  }

  accountStatus(loginId: string): ControlReplies["account.status"] {
    if (!isAccountId(loginId)) throw new ControlError("bad_request", "Invalid sign-in id");
    const r = this.accounts.status(loginId);
    return {
      state: r.state ?? "failed",
      ...(r.account ? { account: r.account } : {}),
      ...(r.error ? { error: r.error } : {}),
    };
  }

  async accountCancel(loginId: string): Promise<ControlReplies["account.cancel"]> {
    return { canceled: await this.accounts.cancel(loginId) };
  }

  async accountRemove(kind: AccountKind, accountId: string): Promise<ControlReplies["account.remove"]> {
    return { removed: await this.accounts.remove(kind, accountId) };
  }

  // ── Pause ──────────────────────────────────────────────────────────────────

  /** `by`: the person who paused it from the apps (`pause.set`); a pause on the computer itself has none. */
  pause(until: string | null, by?: string): RunnerPause {
    this.requirePaired();
    let value: string | null = null;
    if (until !== null && until !== undefined) {
      const t = typeof until === "string" ? Date.parse(until) : Number.NaN;
      if (Number.isNaN(t)) throw new ControlError("bad_request", "until must be an ISO time or null");
      if (t <= this.now()) throw new ControlError("bad_request", "until is in the past");
      value = new Date(t).toISOString();
    }
    this.write({ ...(this.stored ?? {}), paused: { until: value, ...(by ? { by } : {}) } });
    return this.pauseState();
  }

  resume(): RunnerPause {
    this.requirePaired();
    this.writeResume();
    return this.pauseState();
  }

  // ── Settings ───────────────────────────────────────────────────────────────

  configGet(): ControlConfig {
    const c = this.requirePaired();
    return {
      name: c.name,
      maxConcurrentTasks: this.taskLimit(c),
      taskMaxSeconds: c.taskMaxSeconds ?? DEFAULT_LIMITS.taskMaxSeconds,
      brainIdleMinutes: c.brainIdleMinutes ?? DEFAULT_LIMITS.brainIdleMinutes,
      brainMaxProcesses: c.brainMaxProcesses ?? DEFAULT_LIMITS.brainMaxProcesses,
      workspace: this.session?.workspaceReal ?? c.workspace,
      defaultMaxConcurrentTasks: DEFAULT_LIMITS.maxConcurrentTasks,
      ...(this.session?.tasks.room() ? { tasksOnRoom: true } : {}),
      ...(c.managedBy === "desktop" ? { managedBy: c.managedBy } : {}),
    };
  }

  configSet(patch: ControlConfigPatch): ControlConfig {
    this.requirePaired();
    if (typeof patch !== "object" || patch === null) throw new ControlError("bad_request", "patch must be an object");
    const next: StoredConfig = { ...(this.stored ?? {}) };
    if (patch.name !== undefined) {
      if (typeof patch.name !== "string" || !patch.name.trim() || patch.name.length > 100) {
        throw new ControlError("bad_request", "name must have 1 to 100 characters");
      }
      next.name = patch.name.trim();
    }
    for (const key of Object.keys(LIMIT_BOUNDS) as (keyof typeof LIMIT_BOUNDS)[]) {
      const v = patch[key];
      if (v === undefined) continue;
      const [min, max] = LIMIT_BOUNDS[key];
      if (typeof v !== "number" || !Number.isInteger(v) || v < min || v > max) {
        throw new ControlError("bad_request", `${key} must be a whole number from ${min} to ${max}`);
      }
      next[key] = v;
    }
    this.write(next);
    return this.configGet();
  }

  // ── Pairing ────────────────────────────────────────────────────────────────

  /**
   * App mode: the device-code sign-in; progress comes as events. Also
   * "Reconectar este Mac" on a home the server refused: the same server's
   * previous machine id goes along, so the site brings that machine back.
   */
  pairStart(
    server: string,
    name?: string,
    tools?: { claude?: boolean; codex?: boolean },
    link?: string,
  ): { started: true } {
    if (this.config && this.connState !== "refused")
      throw new ControlError("already_paired", "This computer is already connected. Disconnect it first.");
    if (link !== undefined && !LINK_CODE.test(link)) throw new ControlError("bad_request", "Not a connect link's code");
    let url: string;
    try {
      url = normalizeServerUrl(String(server ?? ""));
    } catch (err) {
      throw new ControlError("bad_request", err instanceof Error ? err.message : String(err));
    }
    const label = typeof name === "string" && name.trim() ? name.trim().slice(0, 100) : undefined;
    this.pairing?.abort();
    const ac = new AbortController();
    this.pairing = ac;
    void machineModel()
      .then((model) =>
        devicePair(
          url,
          { ...deviceInfo(label, previousMachineFor(this.stored, url), model), ...(link ? { link } : {}) },
          (code) =>
            this.emit({
              kind: "pair.code",
              userCode: code.userCode,
              verificationUrl: code.verificationUrl,
              expiresAt: new Date(this.now() + code.expiresIn * 1000).toISOString(),
            }),
          {
            signal: ac.signal,
            ...(this.opts.fetch ? { fetch: this.opts.fetch } : {}),
            ...(this.opts.pairSleep ? { sleep: this.opts.pairSleep } : {}),
            now: this.now,
          },
        ),
      )
      .then(
        (grant) => {
          if (this.pairing !== ac) return;
          this.pairing = null;
          try {
            const prev = this.stored;
            const base = this.opts.workspaceBase ?? expandHome("~/agentes");
            const workspace = prepareWorkspace(prev?.workspace ?? uniqueWorkspace(base, grant.org.name || grant.name));
            this.write(
              configFromGrant(prev, {
                server: url,
                grant,
                workspace,
                ...(label ? { name: label } : {}),
                tools: { claude: tools?.claude === true, codex: tools?.codex === true, commands: false },
                desktop: true,
              }),
            );
            const org = grant.org.name || url;
            this.record({
              kind: "pair",
              summary: `connected to ${org}`,
              said: { key: "connected", org },
              result: "ok",
            });
            const c = this.requirePaired();
            this.emit({
              kind: "pair.done",
              org: { id: grant.org.id, name: grant.org.name },
              machine: { id: c.machineId, name: c.name },
            });
          } catch (err) {
            this.emit({
              kind: "pair.failed",
              code: "internal",
              message: err instanceof Error ? err.message : String(err),
            });
          }
        },
        (err: unknown) => {
          if (this.pairing === ac) this.pairing = null;
          const code = err instanceof PairingError ? err.code : "internal";
          if (code === "canceled") return;
          this.emit({ kind: "pair.failed", code, message: err instanceof Error ? err.message : String(err) });
        },
      );
    return { started: true };
  }

  pairCancel(): { canceled: boolean } {
    const had = this.pairing !== null;
    this.pairing?.abort();
    this.pairing = null;
    return { canceled: had };
  }

  /**
   * Forgets the pairing: the token goes (nothing connects with it); settings
   * that aren't the organization's stay. `machineId` stays too, with the token
   * as `previousToken` (its only use is the proof), so pairing again with the
   * same server can bring that machine back (`previousMachineFor`).
   */
  unpair(): { unpaired: true } {
    const s = this.stored;
    if (!s?.token) return { unpaired: true };
    if (s.machineId && s.mode !== "system") removeMaestriPairings({ home: this.opts.home, machineId: s.machineId });
    const { token, orgId: _orgId, orgName, name: _name, paused: _paused, access, ...rest } = s;
    this.agents = [];
    try {
      writeAgents(this.opts.home, []);
    } catch {}
    this.logo = null;
    try {
      removeCachedLogo(this.opts.home);
    } catch {}
    this.refused = null;
    this.write({
      ...rest,
      previousToken: token,
      ...(access ? { access: { folders: [], tools: access.tools } } : {}),
    });
    this.record({
      kind: "pair",
      summary: `disconnected${orgName ? ` from ${orgName}` : ""}`,
      said: orgName ? { key: "disconnectedFrom", org: orgName } : { key: "disconnected" },
      result: "ok",
    });
    return { unpaired: true };
  }

  // ── Access (protocol 10) ───────────────────────────────────────────────────

  private checkOpts() {
    return {
      runnerHome: this.opts.home,
      ...(this.config ? { workspace: this.session?.workspaceReal ?? this.config.workspace } : {}),
    };
  }

  private findFolder(given: string): string {
    const access = this.access();
    const abs = expandHome(String(given ?? ""));
    let real = abs;
    try {
      real = realpathSync(abs);
    } catch {}
    const f = access.folders.find((x) => x.path === abs || x.path === real || x.path === given);
    if (!f) throw new ControlError("not_found", `${given} is not an allowed folder`);
    return f.path;
  }

  private agentIds(v: unknown): string[] {
    if (!Array.isArray(v)) throw new ControlError("bad_request", "agents must be a list of agent ids");
    return v.filter((x): x is string => typeof x === "string" && x.length > 0 && x.length <= 64);
  }

  foldersAdd(folder: string, agents: string[]): RunnerAccess {
    this.requirePaired();
    const real = checkFolder(folder, this.checkOpts());
    this.writeAccess(addFolder(this.access(), real, this.agentIds(agents)));
    return this.access();
  }

  foldersRemove(folder: string, agentId?: string): RunnerAccess {
    this.requirePaired();
    this.writeAccess(removeFolder(this.access(), this.findFolder(folder), agentId || undefined));
    return this.access();
  }

  foldersSetAgents(folder: string, agents: string[]): RunnerAccess {
    this.requirePaired();
    this.writeAccess(setFolderAgents(this.access(), this.findFolder(folder), this.agentIds(agents)));
    return this.access();
  }

  toolsSet(tool: keyof RunnerTools, on: boolean): RunnerAccess {
    this.requirePaired();
    if (typeof on !== "boolean") throw new ControlError("bad_request", "on must be true or false");
    this.writeAccess(setTool(this.access(), tool, on));
    return this.access();
  }

  accessPending(): ControlAccessRequest[] {
    this.expireRequests();
    return this.requests.list().map(({ agentHandle: _h, ...r }) => r);
  }

  /** The person's answer on the machine (the only way access widens). */
  accessAnswer(requestId: string, decision: "granted" | "denied", scope: "agent" | "all"): { access: RunnerAccess } {
    this.requirePaired();
    this.expireRequests();
    const r = this.requests.get(String(requestId ?? ""));
    if (!r) throw new ControlError("not_found", "That request is gone (answered or expired)");
    if (decision !== "granted" && decision !== "denied")
      throw new ControlError("bad_request", "decision must be granted or denied");
    const all = scope === "all";
    if (decision === "granted") {
      const real = checkFolder(r.path, this.checkOpts());
      const ids = all ? [...new Set([r.agent.id, ...this.agents.map((a) => a.id)])] : [r.agent.id];
      // Built before the request is taken out: a folder that can't be added (the cap) leaves it pending, never "granted".
      const next = addFolder(this.access(), real, ids);
      // Taken out before the write: the access change that follows must not resolve it again as "agent".
      this.requests.resolve(r.requestId, "granted", all ? "all" : "agent");
      this.writeAccess(next);
    } else {
      this.requests.resolve(r.requestId, "denied");
      this.record({
        agent: r.agent,
        kind: "access",
        summary: `not now: ${r.path}`,
        said: { key: "accessNotNow", path: r.path },
        result: "refused",
      });
    }
    this.emit({ kind: "access.resolved", requestId: r.requestId, decision });
    this.flushDecisions();
    return { access: this.access() };
  }

  /** `access.request` from the server: the agent asks for a folder; the person decides here. */
  async accessRequest(
    agent: AgentScope,
    req: Extract<MachineRequest, { op: "access.request" }>,
  ): Promise<MachineReplies["access.request"]> {
    if (!AccessRequests.validId(req.requestId)) throw new RunnerError("bad_request", "Invalid request id");
    if (typeof req.path !== "string" || !req.path.trim() || req.path.length > 1024) {
      throw new RunnerError("bad_request", "path must be a folder on this computer");
    }
    const given = req.path.trim();
    if (!given.startsWith("~") && !path.isAbsolute(given)) {
      throw new RunnerError("bad_request", "path must be absolute (a folder on this computer, like ~/Projects/app)");
    }
    const abs = expandHome(given);
    const id = String(agent.id);
    if (allowedFor(this.access(), id, abs)) return { requestId: req.requestId, status: "granted" };
    const handle = String(agent.handle ?? "");
    const name = this.agentName(agent);
    const existing = this.requests.get(req.requestId);
    if (!existing) this.toAsk.add(req.requestId);
    const stored = this.requests.add({
      requestId: req.requestId,
      agent: { id, name, handle },
      path: abs,
      reason: typeof req.reason === "string" ? req.reason : "",
    });
    if (!existing) {
      const { agentHandle: _h, ...request } = stored;
      this.emit({ kind: "access.requested", request });
      this.record({
        agent: { id, name },
        kind: "access",
        summary: `asked for ${abs}`,
        said: { key: "accessAsked", path: abs },
        result: "running",
      });
      this.opts.print?.(
        `${name} asks for the folder ${abs}${stored.reason ? ` (${firstLine(stored.reason)})` : ""}. To allow it: agentes-runner folders allow ${shellWord(abs)} --agent ${handle}`,
      );
      void this.askNextFolder();
    }
    return { requestId: req.requestId, status: "pending" };
  }

  /** Shows the pending requests the person hasn't seen yet, one window at a time (`DaemonOptions.askFolder`). */
  private async askNextFolder() {
    const ask = this.opts.askFolder;
    if (!ask || this.asking || this.stopped) return;
    const r = this.requests.list().find((x) => this.toAsk.has(x.requestId));
    if (!r) return;
    this.toAsk.delete(r.requestId);
    const window = new AbortController();
    this.asking = { requestId: r.requestId, window };
    try {
      // What the window shows is what is allowed: a link moved while it was open is not.
      const real = checkFolder(r.path, this.checkOpts());
      const answer = await ask({ name: r.agent.name, path: real, reason: r.reason }, window.signal);
      if (window.signal.aborted || this.stopped) return;
      if (answer === "granted") {
        if (checkFolder(r.path, this.checkOpts()) !== real) throw new Error(`${r.path} changed while it was asked`);
        this.accessAnswer(r.requestId, "granted", "agent");
        return;
      }
      // The same agent asked for the same folder more than once: one no, or one window nobody answered, is for all.
      for (const same of this.requests.list()) {
        if (same.agent.id !== r.agent.id || same.path !== r.path) continue;
        this.toAsk.delete(same.requestId);
        if (answer === "denied") this.accessAnswer(same.requestId, "denied", "agent");
      }
    } catch (err) {
      this.opts.log(`folder request: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      this.asking = null;
      void this.askNextFolder();
    }
  }

  /** `access.reduce` from the site: removes, never widens. */
  async accessReduce(req: Extract<MachineRequest, { op: "access.reduce" }>): Promise<MachineReplies["access.reduce"]> {
    const before = this.access();
    const next = reduceAccess(before, req);
    if (JSON.stringify(next) !== JSON.stringify(before)) this.writeAccess(next);
    return { access: this.access() };
  }

  /**
   * `access.allow` from the apps (`ACCESS_ALLOW_PROTOCOL`): the computer's owner turned a tool on there. Applied as
   * its own switch, and whoever is at the computer is told, with a way to turn it back off.
   */
  async accessAllow(req: Extract<MachineRequest, { op: "access.allow" }>): Promise<MachineReplies["access.allow"]> {
    const tool = req.tool;
    if (!TOOL_NAMES.includes(tool)) throw new RunnerError("bad_request", `Unknown tool ${String(tool).slice(0, 40)}`);
    const before = this.access();
    if (before.tools[tool] !== true) {
      this.writeAccess(setTool(before, tool, true));
      const byName = (typeof req.byName === "string" ? req.byName : "").slice(0, 80);
      this.emit({ kind: "access.allowed", tool, byName });
      this.opts.print?.(
        `${byName || "Its owner"} turned on ${tool} from agentes.chat. To turn it off: agentes-runner tools disable ${tool}`,
      );
    }
    return { access: this.access() };
  }

  /**
   * `access.pick` from the apps (`FOLDER_PICK_PROTOCOL`): someone who manages this computer asks for a folder. The
   * agentes.chat app here shows who asks, and the person here picks it (or says not now): nothing is allowed by this
   * call itself. With `requestId`, an agent's pending request is shown again. Without the app, nobody here would see it.
   */
  async accessPick(req: Extract<MachineRequest, { op: "access.pick" }>): Promise<MachineReplies["access.pick"]> {
    if (this.stored?.managedBy !== "desktop") {
      throw new RunnerError("bad_request", "no_app: this computer has no agentes.chat app to pick a folder in");
    }
    const str = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");
    const requestId = str(req.requestId, 100);
    if (requestId && !this.requests.get(requestId)) {
      throw new RunnerError("not_found", "That request is gone (answered or expired)");
    }
    const agentId = str(req.agentId, 100);
    const agentName = str(req.agentName, 80);
    this.emit({
      kind: "access.pick",
      pick: {
        byName: str(req.byName, 80),
        ...(agentId ? { agentId } : {}),
        ...(agentName ? { agentName } : {}),
        ...(requestId ? { requestId } : {}),
        at: new Date().toISOString(),
      },
    });
    return { asked: true };
  }

  /** Pending requests that a new grant now covers (a terminal `folders allow`, a config edit) are granted. */
  private resolveSatisfied(access: RunnerAccess) {
    let any = false;
    for (const r of this.requests.list()) {
      if (!allowedFor(access, r.agent.id, r.path)) continue;
      this.requests.resolve(r.requestId, "granted", "agent");
      this.emit({ kind: "access.resolved", requestId: r.requestId, decision: "granted" });
      any = true;
    }
    if (any) this.flushDecisions();
  }

  private expireRequests() {
    const gone = this.requests.expire();
    for (const r of gone) {
      this.emit({ kind: "access.resolved", requestId: r.requestId, decision: "expired" });
      this.record({
        agent: r.agent,
        kind: "access",
        summary: `request expired: ${r.path}`,
        said: { key: "accessExpired", path: r.path },
        result: "refused",
      });
    }
    if (gone.length) this.flushDecisions();
  }

  /** Decisions the server hasn't had yet (after each `welcome`, and right after a decision). */
  private flushDecisions() {
    const sent: string[] = [];
    for (const d of this.requests.undelivered()) {
      if (
        !this.send({
          type: "access.decided",
          requestId: d.requestId,
          decision: d.decision,
          ...(d.scope ? { scope: d.scope } : {}),
        })
      )
        break;
      sent.push(d.requestId);
    }
    this.requests.delivered(sent);
  }

  // ── Jobs and the activity log ──────────────────────────────────────────────

  private agentName(agent: AgentScope | undefined): string {
    if (!agent) return "";
    const given = (agent as { name?: unknown }).name;
    if (typeof given === "string" && given.trim()) return given.trim().slice(0, 100);
    return this.agents.find((a) => a.id === agent.id)?.name ?? String(agent.handle ?? "");
  }

  private agentRef(agent: AgentScope | undefined) {
    return agent ? { id: String(agent.id), name: this.agentName(agent) } : undefined;
  }

  /** Appends to the activity log and tells the app (in order with the job events). */
  private record(entry: Omit<ActivityEntry, "at">, redact?: (text: string) => string) {
    const written = this.activity.append(entry, redact);
    this.emit({ kind: "activity", entry: written });
  }

  private redactor(agent: AgentScope | undefined): Promise<((t: string) => string) | undefined> {
    const dir = path.join(this.opts.home, "secrets");
    return agentSecrets(dir, agent)
      .then((s) => s?.redact)
      .catch(() => undefined);
  }

  private queue(fn: () => Promise<void> | void) {
    this.chain = this.chain.then(fn).catch((err: unknown) => {
      this.opts.log(`activity: ${err instanceof Error ? err.message : String(err)}`);
    });
  }

  /** What a request is, for the app: null for ops that aren't work (status, output, secrets…). */
  private describe(req: MachineRequest): Pick<ControlJob, "kind" | "summary" | "said" | "where" | "command"> | null {
    const p = (v: unknown) => String(v ?? "") || ".";
    switch (req.op) {
      case "read":
        return { kind: "read", summary: `read ${p(req.path)}`, said: { key: "read", path: p(req.path) } };
      case "write":
        // The platform's own file (run_code's script), not the agent's work.
        if (req.internal) return null;
        return { kind: "write", summary: `wrote ${p(req.path)}`, said: { key: "wrote", path: p(req.path) } };
      case "pull":
        return { kind: "write", summary: `wrote ${p(req.path)}`, said: { key: "wrote", path: p(req.path) } };
      case "list":
        return { kind: "list", summary: `looked at ${p(req.path)}`, said: { key: "looked", path: p(req.path) } };
      case "search":
        return { kind: "list", summary: `searched ${p(req.path)}`, said: { key: "looked", path: p(req.path) } };
      case "push":
        return { kind: "push", summary: `sent ${p(req.path)}`, said: { key: "sent", path: p(req.path) } };
      case "exec": {
        // A label (run_code's language and first line) says what ran better than its script's command line.
        const command =
          typeof req.label === "string" && req.label.trim() ? req.label.trim() : String(req.command ?? "");
        return {
          kind: "exec",
          summary: firstLine(command, 80),
          command,
          ...(typeof req.cwd === "string" && req.cwd.trim() ? { where: path.basename(req.cwd.trim()) } : {}),
        };
      }
      case "brain.turn": {
        const brain = req.kind === "codex" ? "Codex" : "Claude Code";
        return { kind: "brain", summary: `thinking with ${brain}`, said: { key: "thinking", brain } };
      }
      case "git.sync": {
        // Clones are work people see; the quick update before each turn is not.
        const clones = Array.isArray(req.repos) ? req.repos.filter((r) => r?.clone === true) : [];
        if (clones.length === 0) return null;
        const repos = clones.map((r) => String(r.repo ?? "")).join(", ");
        return { kind: "exec", summary: `git clone ${repos}`, command: `git clone ${repos}` };
      }
      default:
        return null;
    }
  }

  started(id: string, req: MachineRequest) {
    if (req.agent && NEW_WORK_OPS.has(req.op)) this.working.add(id);
    const d = this.describe(req);
    if (!d) return;
    const agent = this.agentRef(req.agent);
    const startedAt = new Date(this.now()).toISOString();
    this.queue(async () => {
      const redact = d.command ? await this.redactor(req.agent) : undefined;
      const clean = (s: string) => redactCommon(redact ? redact(s) : s);
      const job: ControlJob = {
        id,
        ...(agent ? { agent } : {}),
        kind: d.kind,
        summary: clean(d.summary),
        ...(d.said ? { said: d.said } : {}),
        ...(d.where ? { where: d.where } : {}),
        ...(d.command ? { command: clean(d.command).slice(0, 2000) } : {}),
        startedAt,
      };
      this.jobs.set(id, job);
      this.emit({ kind: "job.started", job });
    });
  }

  finished(id: string, req: MachineRequest, outcome: RequestOutcome) {
    if (this.working.delete(id)) this.workedAt = this.now();
    const result = outcomeResult(req, outcome);
    if (req.op === "task.start") {
      this.queue(() => this.taskStarted(req, outcome, result));
      return;
    }
    const d = this.describe(req);
    if (!d) return;
    const agent = this.agentRef(req.agent);
    const permission =
      outcome.ok && req.op === "exec" ? (outcome.data as MachineReplies["exec"]).permission : undefined;
    this.queue(async () => {
      const job = this.jobs.get(id);
      this.jobs.delete(id);
      if (job) this.emit({ kind: "job.finished", jobId: id, result });
      const redact = d.command ? await this.redactor(req.agent) : undefined;
      if (permission) {
        this.permissionNeeds.add(permission, redactCommon(redact ? redact(d.summary) : d.summary), agent?.id);
      }
      const kind = d.kind === "exec" ? "command" : d.kind === "brain" ? "brain" : "file";
      this.record(
        {
          ...(agent ? { agent } : {}),
          kind,
          summary:
            result === "refused" && !outcome.ok
              ? `${d.summary} (refused: ${firstLine(outcome.error.message, 80)})`
              : d.summary,
          // Refused: the line's mark says so, in the person's language.
          ...(d.said ? { said: d.said } : {}),
          ...(d.command ? { command: d.command } : {}),
          ...(d.where ? { where: d.where } : {}),
          result,
        },
        redact,
      );
    });
  }

  private taskJob(t: SettledTask): ControlJob {
    const agent = this.agents.find((a) => a.id === t.agentId);
    return {
      id: t.taskId,
      agent: { id: t.agentId, name: agent?.name ?? t.agentHandle },
      kind: "task",
      summary:
        t.executor === "shell" ? firstLine(t.command, 80) : t.executor === "codex" ? "Codex task" : "Claude Code task",
      // A shell task's line is its command; a CLI's, words the app says.
      ...(t.executor === "shell" ? {} : { said: { key: "task", executor: t.executor } }),
      where: path.basename(t.cwd),
      ...(t.executor === "shell" ? { command: t.command } : {}),
      startedAt: t.startedAt,
      background: true,
    };
  }

  private async taskStarted(
    req: Extract<MachineRequest, { op: "task.start" }>,
    outcome: RequestOutcome,
    result: "ok" | "failed" | "refused",
  ) {
    const agent = this.agentRef(req.agent);
    const redact = await this.redactor(req.agent);
    const clean = (s: string) => redactCommon(redact ? redact(s) : s);
    const executor = req.executor === "claude" || req.executor === "codex" ? req.executor : "shell";
    if (!outcome.ok) {
      this.record(
        {
          ...(agent ? { agent } : {}),
          kind: "task",
          summary: `${executor === "shell" ? firstLine(String(req.command ?? ""), 80) : executor === "codex" ? "Codex task" : "Claude Code task"} didn't start: ${firstLine(outcome.error.message, 80)}`,
          said: {
            key: "taskNotStarted",
            ...(executor === "shell" ? { what: firstLine(String(req.command ?? ""), 80) } : { executor }),
          },
          result,
        },
        redact,
      );
      return;
    }
    const data = outcome.data as MachineReplies["task.start"];
    const running = this.session?.tasks.runningTasks().find((t) => t.taskId === data.taskId);
    const job = running
      ? this.taskJob(running)
      : this.taskJob({
          taskId: data.taskId,
          agentId: String(req.agent?.id ?? ""),
          agentHandle: String(req.agent?.handle ?? ""),
          executor,
          command: data.command,
          cwd: data.cwd,
          startedAt: data.startedAt,
        });
    if (agent) job.agent = agent;
    job.summary = clean(job.summary);
    if (job.command) job.command = clean(job.command).slice(0, 2000);
    this.jobs.set(job.id, job);
    this.emit({ kind: "job.started", job });
    this.record({
      ...(job.agent ? { agent: job.agent } : {}),
      kind: "task",
      summary: `started: ${job.summary}`,
      said: { key: "taskStarted", ...taskWhat(job) },
      ...(job.command ? { command: job.command } : {}),
      ...(job.where ? { where: job.where } : {}),
      result: "running",
    });
  }

  private taskSettled(t: SettledTask) {
    this.queue(async () => {
      const job = this.jobs.get(t.taskId) ?? this.taskJob(t);
      this.jobs.delete(t.taskId);
      const done = t.done;
      const ok = done ? done.exitCode === 0 && !done.canceled && !done.interrupted && !done.timedOut : false;
      const result = done?.canceled ? "refused" : ok ? "ok" : "failed";
      this.emit({ kind: "job.finished", jobId: t.taskId, result });
      const redact = await this.redactor({ id: t.agentId, handle: t.agentHandle });
      const how = done?.canceled
        ? "canceled"
        : done?.interrupted
          ? "interrupted"
          : done?.timedOut
            ? "stopped (time limit)"
            : ok
              ? "finished"
              : `failed (exit ${done?.exitCode ?? "?"})`;
      const said: ActivitySaid = done?.canceled
        ? { key: "taskCanceled", ...taskWhat(job) }
        : done?.interrupted
          ? { key: "taskInterrupted", ...taskWhat(job) }
          : done?.timedOut
            ? { key: "taskTimedOut", ...taskWhat(job) }
            : ok
              ? { key: "taskFinished", ...taskWhat(job) }
              : { key: "taskFailed", exit: String(done?.exitCode ?? "?"), ...taskWhat(job) };
      this.record(
        {
          ...(job.agent ? { agent: job.agent } : {}),
          kind: "task",
          summary: `${how}: ${job.summary}`,
          said,
          ...(job.command ? { command: job.command } : {}),
          ...(job.where ? { where: job.where } : {}),
          result,
        },
        redact,
      );
    });
  }

  // ── Diagnostics ────────────────────────────────────────────────────────────

  diagnostics(): string {
    const c = this.config;
    const access = this.access();
    const ex = this.executors();
    const bun = (process.versions as { bun?: string }).bun;
    const lines = [
      `agentes runner ${RUNNER_VERSION} (machine protocol ${MACHINE_PROTOCOL_VERSION}, control ${CONTROL_PROTOCOL_VERSION})`,
      `Runtime: ${bun ? `bun ${bun}` : `node ${process.version}`}${this.self.compiled ? " (compiled)" : ""}`,
      `OS: ${os.type()} ${os.release()} (${process.platform} ${os.arch()})`,
      `Home: ${this.opts.home}`,
      `Config: ${configPath(this.opts.home)}`,
      ...(this.opts.logFile ? [`Log: ${this.opts.logFile}`] : []),
      `Workspace: ${c ? (this.session?.workspaceReal ?? c.workspace) : "-"}`,
      `Server: ${this.stored?.server ?? "-"}`,
      `Machine: ${c ? `${c.name} (${c.machineId})` : "not connected"}`,
      `Organization: ${c?.orgName ? `${c.orgName} (${c.orgId ?? ""})` : "-"}`,
      `Managed by: ${c?.managedBy ?? "terminal"}`,
      `Connection: ${c ? this.connState : "unpaired"}`,
      `Paused: ${this.pauseState().paused ? (this.pauseState().until ?? "until resumed") : "no"}`,
      `Tools: ${TOOL_NAMES.map((t) => `${t} ${access.tools[t] ? "on" : "off"}`).join(", ")}`,
      `Allowed folders: ${access.folders.length}`,
      `Claude Code: ${ex.claude ? `${ex.claude.version}${ex.claude.loggedIn === false ? " (not logged in)" : ""}` : "not found"}`,
      `Codex: ${ex.codex ? ex.codex.version : "not found"}`,
      `Agents: ${this.agents.length}`,
      `Running now: ${this.jobList().length}`,
      "",
      "Recent log:",
      ...(this.opts.logFile ? tailLines(this.opts.logFile, 200) : []),
    ];
    let text = lines.join("\n");
    if (c?.token) text = text.split(c.token).join("agm_***");
    return redactCommon(text);
  }

  /**
   * What a problem report someone sends adds from this computer (`report.collect`, and the desktop app's `report`):
   * facts and the end of the log, scrubbed here. Never the home, config or workspace paths, the computer's name, the
   * organization's name or the server's address.
   */
  reportParts(): RunnerReportParts {
    const c = this.config;
    const access = this.access();
    const ex = this.executors();
    const bun = (process.versions as { bun?: string }).bun;
    const server = (() => {
      try {
        return this.stored?.server ? new URL(this.stored.server).host : "";
      } catch {
        return "";
      }
    })();
    const known: [string, KnownLabel][] = [
      [this.opts.home, "computer"],
      [os.homedir(), "computer"],
      [os.hostname(), "computer"],
      ...(c?.name ? ([[c.name, "computer"]] as [string, KnownLabel][]) : []),
      ...(c?.orgName ? ([[c.orgName, "workspace"]] as [string, KnownLabel][]) : []),
      ...(server ? ([[server, "server"]] as [string, KnownLabel][]) : []),
    ];
    const tail = this.opts.logFile ? tailLines(this.opts.logFile, REPORT_LOG_LINES) : [];
    const logTail = tail.map((line) => scrubLogLine(c?.token ? line.split(c.token).join("agm_***") : line, known));
    return {
      runner: RUNNER_VERSION,
      protocol: MACHINE_PROTOCOL_VERSION,
      runtime: bun ? `bun ${bun}` : `node ${process.version}`,
      os: `${process.platform} ${os.release()}`,
      arch: os.arch(),
      compiled: !!this.self.compiled,
      managedBy: c?.managedBy ?? "terminal",
      connection: c ? this.connState : "unpaired",
      paused: this.pauseState().paused,
      tools: Object.fromEntries(TOOL_NAMES.map((t) => [t, !!access.tools[t]])),
      executors: {
        ...(ex.claude ? { claude: ex.claude.version } : {}),
        ...(ex.codex ? { codex: ex.codex.version } : {}),
        ...(ex.claude?.loggedIn !== undefined ? { claudeLoggedIn: ex.claude.loggedIn } : {}),
      },
      agents: this.agents.length,
      runningNow: this.jobList().length,
      browser: { state: (this.session?.browser.states().length ?? 0) > 0 ? "open" : "closed" },
      logTail,
    };
  }
}

/** ok / failed / refused for one request. */
function outcomeResult(req: MachineRequest, outcome: RequestOutcome): "ok" | "failed" | "refused" {
  if (!outcome.ok) return REFUSED.has(outcome.error.code) ? "refused" : "failed";
  if (req.op === "exec") {
    const d = outcome.data as { exitCode?: number } | null;
    return d && d.exitCode === 0 ? "ok" : "failed";
  }
  if (req.op === "brain.turn") {
    const d = outcome.data as { final?: { type?: string } } | null;
    return d?.final?.type === "error" ? "failed" : "ok";
  }
  return "ok";
}

/** A path as one word for a shell command line people copy. */
function shellWord(p: string) {
  return /^[\w./~:-]+$/.test(p) ? p : `'${p.replace(/'/g, `'\\''`)}'`;
}

/** Root's shared git cache on a system-mode computer (ADR 0116 §4); its owner is made on the first clone. */
function rootGitCache() {
  let owner: { uid: number; gid: number } | null = null;
  return systemGitCache({
    root: GIT_CACHE_DIR,
    owner: () => {
      owner ??= ensureGitCacheUser();
      return owner;
    },
    grant: (dir, uid) => grantGitCache(dir, uid),
  });
}
