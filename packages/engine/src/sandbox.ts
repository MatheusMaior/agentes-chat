import {
  AGENT_FOLDERS_PROTOCOL,
  LOCAL_MCP_LIMITS,
  LOCAL_MCP_PROTOCOL,
  LOCAL_MCP_TOOL,
  LOCAL_MCP_VAR,
  type LocalMcpServerInfo,
  OWN_MCP_PROTOCOL,
  OWN_MCP_TOOLS_PROTOCOL,
  type PubSub,
  type SandboxProvider,
} from "@agenteschat/adapters";
import { and, type Database, eq, isNotNull, isNull, or, schema, sql } from "@agenteschat/db";
import { getAgent, getAgentCached } from "./agents";
import { accountDisplayName, accountNameColumns } from "./ai-accounts/name";
import { managesAgent, ownsAgent } from "./audience";
import { recordAudit } from "./audit";
import { caches } from "./cache";
import type { WorkspaceComputer } from "./context";
import {
  checkDeviceUse,
  deviceOwner,
  noteDeviceInUse,
  pickDevice,
  seenAgo,
  waitHint,
  workspaceDevices,
} from "./device-resolve";
import { ForbiddenError, NotFoundError, ValidationError } from "./errors";
import { cutText, cutTextEnd } from "./format";
import { codeCommitAuthor } from "./git/person-account";
import { computerBackSoon, type MachineCaller } from "./machine-hub";
import { createMachineSandboxProvider, type DeviceOwner } from "./machine-provider";
import { computerPreparing } from "./machine-provisioning";
import {
  type ComputerTarget,
  computerTarget,
  getMachine,
  MachineOfflineError,
  MachinePausedError,
  type MachineRow,
  REMOVED_COMPUTER_MESSAGE,
  type ShownMaintenance,
} from "./machines";
import { missionOfRun } from "./mission-context";
import { requirePermission } from "./organizations";
import { place, placeName } from "./places";
import { isRightHand } from "./right-hand";
import { machineScope, NO_HOME_MESSAGE, type RunRef, type ScopeContext, toolMachineId } from "./right-hand-seats";
import { runnerUpdateWay } from "./runner-update";
import { SANDBOX_FILES_SCOPE, SANDBOX_SCOPE } from "./sandbox-scope";
import { grantedScopeKeys, isAllowed, toolAccess, VAULT_LIST_TOOL, VAULT_READ_SCOPE } from "./tools/scopes";
import type { ToolContext } from "./tools/types";

const { orgSandboxSettings } = schema;

export { SANDBOX_FILES_SCOPE, SANDBOX_SCOPE };

export const SANDBOX_LIMITS = {
  /** The most an organization's default command timeout (`execTimeoutSeconds`) can be. */
  maxTimeoutSeconds: 600,
  /** The most one command may take: connected computers run long jobs (e.g. Claude Code). */
  machineMaxTimeoutSeconds: 3600,
  stdoutChars: 20_000,
  stderrChars: 8_000,
  /** What a computer sends back per stream of a command whose result is cut to the two above (head and tail). */
  outputBytes: 128 * 1024,
  fileReadChars: 40_000,
  maxFileBytes: 5 * 1024 * 1024,
  codeChars: 100_000,
};

export interface SandboxDeps {
  db: Database;
  /** Connected machines (ADR 0025): the provider over the hub, and the hub for names and online state. */
  machines?: { hub: MachineCaller } | null;
  now?: () => Date;
  /**
   * The git proxy (ADR 0024 addendum): `git.sync` hands a connected computer our credential for
   * `{publicUrl}/api/git/…`, so its clones and pushes go through us and it never holds a GitHub token.
   */
  git?: { publicUrl: string; secret: string } | null;
  /** Our public base URL: computers send files (`pushFile`) to `{publicUrl}/api/machines/uploads/{id}`. */
  publicUrl?: string;
  /** Each workspace gets its own computer here: an agent with none waits for it (`computerPreparing`). */
  workspaceComputer?: WorkspaceComputer;
  /** Tells a device's owner when someone else's agent uses it (`device.in_use`). */
  pubsub?: PubSub;
}

/** Told when the agent has no computer. */
export const NO_COMPUTER_MESSAGE = `You have no computer: no connected computer was chosen for you. Ask an admin or your owner to connect one (${place("devices")}).`;

/** Told instead while the workspace's own computer is still being prepared (ADR 0056 §10). */
export const PREPARING_COMPUTER_MESSAGE =
  "Your workspace's computer is still being prepared: commands, files and the browser work once it is ready, and the workspace's owners are told then. Tell the person it isn't ready yet; nothing is lost meanwhile.";

/** The computer a tool acts on (ADR 0025): a connected machine and the channel to it. */
export interface ComputerHandle {
  /** The machine's id (what the channel calls it). */
  id: string;
  provider: SandboxProvider;
  /** Our name for it, recorded with uploads: `machine:<machine id>`. */
  ref: string;
  /** The connected machine: only it may complete its uploads. */
  machineId: string;
}

/** The organization's Run code settings: they apply on every agent's computer. */
export interface SandboxSettings {
  enabled: boolean;
  /** Default timeout of one command, in seconds. */
  execTimeoutSeconds: number;
  /** Every `run_code` / `run_skill_script` waits for a person's approval. */
  requireApproval: boolean;
}

export const DEFAULT_SANDBOX_SETTINGS: SandboxSettings = {
  enabled: true,
  execTimeoutSeconds: 60,
  requireApproval: false,
};

/** The computer can't be used now (turned off for the organization, no computer): the tool says why. */
export class SandboxUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SandboxUnavailableError";
  }
}

/** The organization's settings (no row: the defaults). */
export async function getSandboxSettings(db: Database, orgId: string): Promise<SandboxSettings> {
  const [row] = await db.select().from(orgSandboxSettings).where(eq(orgSandboxSettings.orgId, orgId));
  if (!row) return { ...DEFAULT_SANDBOX_SETTINGS };
  return { enabled: row.enabled, execTimeoutSeconds: row.execTimeoutSeconds, requireApproval: row.requireApproval };
}

/** `run_code` as the gateway checks it: what running commands on a computer takes. */
export const RUN_CODE_TOOL = { name: "run_code", scope: SANDBOX_SCOPE } as const;

/**
 * Whether the agent may run commands on a computer: its grants allow `run_code` (`toolAccess`: a denial wins, then
 * the tool, then `sandbox:run`) and the workspace's code environment is on. The agent's desktop needs it, and so does
 * an agent that thinks through the API to work in a code session. `refused` says which of the two is missing.
 */
export async function codeRunning(
  db: Database,
  orgId: string,
  agentId: string,
  granted?: Set<string>,
  settingsOf = () => getSandboxSettings(db, orgId),
): Promise<{ refused: "grant" | "off" } | { refused: null; approvals: boolean }> {
  const keys = granted ?? (await grantedScopeKeys(db, orgId, agentId));
  if (!isAllowed(toolAccess(keys, RUN_CODE_TOOL))) return { refused: "grant" };
  const settings = await settingsOf();
  return settings.enabled ? { refused: null, approvals: settings.requireApproval } : { refused: "off" };
}

/**
 * Org settings (admins, `configure`). The default timeout is clamped between 5 s and
 * `SANDBOX_LIMITS.maxTimeoutSeconds`.
 */
export async function updateSandboxSettings(
  db: Database,
  actorId: string,
  orgId: string,
  patch: Partial<SandboxSettings>,
): Promise<SandboxSettings> {
  await requirePermission(db, actorId, orgId, "configure");
  const current = await getSandboxSettings(db, orgId);
  const next: SandboxSettings = {
    enabled: patch.enabled ?? current.enabled,
    execTimeoutSeconds: Math.min(
      SANDBOX_LIMITS.maxTimeoutSeconds,
      Math.max(5, patch.execTimeoutSeconds ?? current.execTimeoutSeconds),
    ),
    requireApproval: patch.requireApproval ?? current.requireApproval,
  };
  await db
    .insert(orgSandboxSettings)
    .values({ orgId, ...next })
    .onConflictDoUpdate({ target: orgSandboxSettings.orgId, set: { ...next, updatedAt: new Date() } });
  await recordAudit(db, {
    orgId,
    actor: { type: "person", id: actorId },
    action: "sandbox.settings_updated",
    target: { type: "organization", id: orgId },
    details: { ...next },
  });
  return next;
}

/**
 * Runs `fn` on the agent's computer: in a mission's thread the mission's computer (ADR 0029), else the agent's
 * connected machine (ADR 0025); with neither, a clear refusal.
 */
export async function withSandbox<T>(
  deps: SandboxDeps,
  ctx: ToolContext,
  fn: (computer: ComputerHandle) => Promise<T>,
  options: { allowPaused?: boolean; computer?: string; label?: string } = {},
): Promise<T> {
  const [agent, mission] = await Promise.all([getAgentCached(deps.db, ctx.orgId, ctx.agentId), missionOfRun(ctx)]);
  const asked = options.computer?.trim();
  if (asked) {
    if (mission) {
      const own = mission.machineId ? await deps.machines?.hub.status(mission.machineId) : null;
      if (!own || (own.id !== asked && own.name.toLowerCase() !== asked.toLowerCase()))
        throw new SandboxUnavailableError(
          "In a mission's thread the work runs on the mission's computer: leave `computer` out.",
        );
    } else return withTargetComputer(deps, ctx, asked, agent, fn, options);
  }
  // In a mission's thread the work runs on the mission's computer (ADR 0029), never on another one.
  if (mission) {
    if (!mission.machineId) {
      throw new SandboxUnavailableError("This mission has no computer yet: its owner chooses one first.");
    }
    return withMachine(
      deps,
      ctx,
      { machineId: mission.machineId, handle: agent?.handle ?? "agent", name: agent?.name },
      fn,
      options,
    );
  }
  // In a code session (ADR 0215) the work runs on the session's computer, where its worktree is; with no worktree
  // there for its own agent, nothing runs in the agent's own folder instead.
  if (ctx.codeSession?.unavailable) throw new SandboxUnavailableError(ctx.codeSession.unavailable);
  const machineId = ctx.codeSession?.place?.machineId ?? (await toolMachineId(deps.db, agent, ctx));
  if (agent && machineId) {
    return withMachine(deps, ctx, { machineId, handle: agent.handle, name: agent.name }, fn, options);
  }
  if (isRightHand(agent)) throw new SandboxUnavailableError(NO_HOME_MESSAGE);
  const preparing = await computerPreparing(deps, ctx.orgId);
  throw new SandboxUnavailableError(preparing ? PREPARING_COMPUTER_MESSAGE : NO_COMPUTER_MESSAGE);
}

/**
 * A device the agent named (`computer`, bring your own devices): resolved by name, checked against its rule for the
 * person the agent works for (its own computer always passes), then used like the agent's own. Its `access` stays the
 * ceiling; an offline one says how to wait for it.
 */
async function withTargetComputer<T>(
  deps: SandboxDeps,
  ctx: ToolContext,
  asked: string,
  agent: {
    id?: string;
    orgId: string;
    handle: string;
    name: string;
    machineId: string | null;
    builtin?: string | null;
  } | null,
  fn: (computer: ComputerHandle) => Promise<T>,
  options: { allowPaused?: boolean; label?: string },
): Promise<T> {
  const settings = await getSandboxSettings(deps.db, ctx.orgId);
  if (!settings.enabled)
    throw new SandboxUnavailableError("The agents' computers are turned off for this organization.");
  const hub = deps.machines?.hub;
  if (!hub) throw new SandboxUnavailableError("Connected computers are not available on this server.");
  const picked = pickDevice((await workspaceDevices(ctx.db, ctx.orgId)).computers, asked, "computer");
  if (!picked.ok) throw new SandboxUnavailableError(picked.message);
  const computer = picked.item;
  const target = { kind: "computer" as const, computer };
  const check = await checkDeviceUse(deps, ctx, target, options.label);
  if (!check.ok) throw new SandboxUnavailableError(check.message);
  let entered = false;
  try {
    return await withConnectedMachine(
      hub,
      ctx,
      {
        machineId: computer.id,
        handle: agent?.handle ?? "agent",
        ...(agent?.name ? { name: agent.name } : {}),
        device: await deviceOwner(ctx, computer),
      },
      async (handle) => {
        entered = true;
        await noteDeviceInUse(deps, ctx, target, check.requester, options.label);
        return fn(handle);
      },
      options,
    );
  } catch (error) {
    // Away before anything was sent (a drop midway may have run, and says so itself).
    if (!entered && error instanceof MachineOfflineError)
      throw new SandboxUnavailableError(
        `${computer.name} is offline (${seenAgo(computer.lastSeenAt)}). ${waitHint(computer.name)}`,
      );
    throw error;
  }
}

/**
 * The agent's connected machine (ADR 0025): online or a clear refusal, and only while the organization runs
 * code on its agents' computers (`enabled`).
 */
async function withMachine<T>(
  deps: SandboxDeps,
  ctx: ToolContext,
  { machineId, handle, name }: { machineId: string; handle: string; name?: string },
  fn: (computer: ComputerHandle) => Promise<T>,
  options: { allowPaused?: boolean } = {},
): Promise<T> {
  const settings = await getSandboxSettings(deps.db, ctx.orgId);
  if (!settings.enabled)
    throw new SandboxUnavailableError("The agents' computers are turned off for this organization.");
  const machines = deps.machines;
  if (!machines) throw new SandboxUnavailableError("Connected computers are not available on this server.");
  return withConnectedMachine(machines.hub, ctx, { machineId, handle, ...(name ? { name } : {}) }, fn, options);
}

/**
 * One connected machine as a computer handle, without the org's computer
 * switch: the agent browser (ADR 0040) works on a connected machine whether
 * or not the org runs code there, and its site-bound secrets go to that machine.
 * `device`: a person's computer the agent named, not its own, whose refusals point to that person.
 */
export async function withConnectedMachine<T>(
  hub: MachineCaller,
  ctx: ScopeContext & Pick<ToolContext, "signal">,
  { machineId, device }: { machineId: string; handle?: string; name?: string; device?: DeviceOwner },
  fn: (computer: ComputerHandle) => Promise<T>,
  options: { allowPaused?: boolean } = {},
): Promise<T> {
  let status = await hub.status(machineId);
  // A run's call (it has a `signal`) waits for a computer just gone, its runner dialing again. A person's request
  // or a job doesn't: deleting an agent whose computer just went away would wait the whole time once per secret.
  const { signal } = ctx;
  if (signal && status?.orgId === ctx.orgId && !status.online) {
    if (await computerBackSoon(hub, machineId, { signal, canceled: () => signal.aborted })) {
      status = await hub.status(machineId);
    }
  }
  if (!status || status.orgId !== ctx.orgId) {
    throw new SandboxUnavailableError(REMOVED_COMPUTER_MESSAGE);
  }
  if (!status.online) throw new MachineOfflineError(status.name, status.kind, status.maintenance);
  // Paused by its owner (ADR 0036 §6): nothing new starts there; the agent relays why and until when.
  if (status.paused && !options.allowPaused)
    throw new MachinePausedError(status.name, status.paused.until, status.paused.timezone);
  // An old runner would ignore `agent` and put every agent in the same folder.
  if (status.protocol < AGENT_FOLDERS_PROTOCOL) {
    throw new SandboxUnavailableError(
      `The agentes.chat program on the computer ${status.name} is out of date (it can't give each agent its own folder). ${runnerUpdateWay(status)}`,
    );
  }
  // The right hand's requests go to the seat its run works in (a person's own, the shared one), or nowhere (ADR 0175).
  const scope = await machineScope(hub, ctx, machineId);
  // In a code session the commands' commits are authored as the person who asked, by their own GitHub account
  // (ADR 0215 §13).
  const author = await codeCommitAuthor(ctx.db, ctx.orgId, ctx.runId).catch(() => null);
  const provider = createMachineSandboxProvider(hub, author ? { ...scope, author } : scope, device);
  return fn({ id: machineId, provider, ref: `machine:${machineId}`, machineId });
}

/** Which computer the agent's tools act on, as the agent reads it (tool descriptions, `computer_status`). */
export async function agentComputerInfo(
  deps: Pick<SandboxDeps, "db" | "machines" | "workspaceComputer">,
  orgId: string,
  agentId: string,
  /** In a mission's thread: the mission's computer (ADR 0029), which may not be the agent's. */
  machineOverride?: { machineId: string | null } | null,
  /** The call behind it: where the right hand's seat for it sits (`toolMachineId`). */
  run?: RunRef,
): Promise<
  /** `preparing`: the workspace's own computer is on its way (ADR 0056 §10). */
  | { kind: "none"; preparing: boolean }
  | {
      kind: "machine";
      machineId: string;
      name: string;
      /** The workspace's own computer (ADR 0056 §10): always on, nobody's to turn on or off. */
      managed: boolean;
      online: boolean;
      execAllowed: boolean;
      os: string;
      /** Each agent works as its own OS user there (`hello.mode`, ADR 0058 §10). */
      system: boolean;
      /** The runner's protocol (4+: background tasks; 10+: folders granted on the machine). */
      protocol: number;
      /** The owner paused it (protocol 9). */
      paused: { until: string | null; timezone: string | null } | null;
      /** The folders the machine allows this agent beyond its own folder (protocol 10; empty when none or unknown). */
      folders: string[];
      /** What we do to the workspace's own computer now (`shownMaintenance`). */
      maintenance: ShownMaintenance | null;
    }
  | { kind: "removed" }
> {
  const agent = await getAgentCached(deps.db, orgId, agentId);
  if (machineOverride && !machineOverride.machineId) return { kind: "removed" };
  const machineId = machineOverride?.machineId ?? (await toolMachineId(deps.db, agent, run));
  if (!machineId) return { kind: "none", preparing: await computerPreparing(deps, orgId) };
  const status = await deps.machines?.hub.status(machineId);
  if (!status || status.orgId !== orgId) return { kind: "removed" };
  return {
    kind: "machine",
    machineId: status.id,
    name: status.name,
    managed: status.kind === "managed",
    online: status.online,
    execAllowed: status.execAllowed,
    os: status.os,
    system: status.executors?.mode === "system",
    protocol: status.protocol,
    paused: status.paused ?? null,
    folders: status.access ? status.access.folders.filter((f) => f.agents.includes(agentId)).map((f) => f.path) : [],
    maintenance: status.maintenance ?? null,
  };
}

/** `GET …/agents/{id}/computer`: which computer the agent uses (ADR 0025). */
export interface AgentComputerView {
  target: ComputerTarget;
  /** For whoever owns or manages the agent on a person's own computer (`ownersComputer`); null elsewhere. */
  ownMcp: OwnMcp | null;
}

/**
 * Why the agent's Claude Code can't load its computer owner's own MCP servers there: another brain; agents that each
 * work as their own OS user (none of them reads the owner's settings); a saved sign-in on a runner before
 * `LOCAL_MCP_PROTOCOL`, whose folder is that Claude Code's home instead of the owner's; or a runner older than
 * `OWN_MCP_PROTOCOL`, which would load the folder's settings.
 */
export type OwnMcpBlock = "brain" | "system" | "sign_in" | "runner";

/** One of the owner's servers on the agent's computer, as the agent page shows it. */
export interface OwnMcpServer extends LocalMcpServerInfo {
  on: boolean;
  /** The Vault keys (variable names) picked for it by hand. */
  keys: string[];
  /** Variables it waits for (`needs`) that a Vault key of that name fills by itself (`linkedKeys`). */
  auto: string[];
  /** Variables it waits for that no key fills: it isn't ready until each is in the Vault. */
  missing: string[];
  /** Its tools this agent doesn't get. */
  hidden: string[];
}

/** "Use this computer's own MCP servers" (ADR 0032): what is on, and what keeps it from working now. */
export interface OwnMcp {
  on: boolean;
  blocked: OwnMcpBlock | null;
  /**
   * Each server the computer reports (`LOCAL_MCP_PROTOCOL`), picked or not. Absent: an older runner there, which
   * loads every server or none (`on`).
   */
  servers?: OwnMcpServer[];
  /** The viewer connected the computer: they may add a server or a key. Anyone who manages the agent may remove. */
  canAdd: boolean;
  /**
   * Vault keys shared with the agent that the viewer may pick for a server: the team's and the viewer's own. Null: the
   * agent may not see the Vault ("See the Vault" off), so no server of it takes a key.
   */
  vaultKeys: string[] | null;
  /** Whose plan the agent thinks with, so whose account these servers' data reaches; null: the computer's own sign-in. */
  plan: { label: string; owner: string | null } | null;
}

/** What `agents.own_mcp_servers` holds: each picked server with its keys and the tools it hides from the agent. */
export type OwnMcpPick = { name: string; keys?: string[]; hidden?: string[] };

/**
 * The variables `server` waits for that a Vault key of the same name fills without being picked: a program on the
 * computer only, from `vault` (the keys shared with the agent that the computer's owner may hand it).
 */
export const linkedKeys = (server: LocalMcpServerInfo, pick: OwnMcpPick, vault: readonly string[] | null) =>
  server.type === "stdio" && vault
    ? (server.needs ?? []).filter((n) => vault.includes(n) && !(pick.keys ?? []).includes(n))
    : [];

const ownMcpBlock = (
  agent: { brain: string; brainAccountId: string | null },
  machine: Pick<MachineRow, "kind" | "executors" | "protocol">,
): OwnMcpBlock | null =>
  agent.brain !== "claude_code"
    ? "brain"
    : machine.executors?.mode === "system"
      ? "system"
      : agent.brainAccountId && machine.protocol < LOCAL_MCP_PROTOCOL
        ? "sign_in"
        : // The server's own computer only ever gets picked servers, never the owner's settings (`personalMcp`).
          machine.protocol < (machine.kind === "host" ? LOCAL_MCP_PROTOCOL : OWN_MCP_PROTOCOL)
          ? "runner"
          : null;

/** The servers the computer reports (`LOCAL_MCP_PROTOCOL`); null on an older runner. */
const reportedServers = (machine: Pick<MachineRow, "executors" | "protocol">): LocalMcpServerInfo[] | null =>
  machine.protocol < LOCAL_MCP_PROTOCOL ? null : (machine.executors?.claude?.mcpServers ?? []);

/** What is on for the agent on this computer now: null (the column) is every server it reports. */
function currentPicks(
  agent: { ownMcpMachineId: string | null; ownMcpServers: OwnMcpPick[] | null },
  machine: Pick<MachineRow, "id" | "executors" | "protocol">,
): OwnMcpPick[] {
  if (agent.ownMcpMachineId !== machine.id) return [];
  return agent.ownMcpServers ?? (reportedServers(machine) ?? []).map((s) => ({ name: s.name }));
}

/**
 * Whether `next` lets in anything `current` doesn't: a server, a key for one, or a tool it hid. Only whoever connected
 * the computer widens; narrowing (hiding a tool too) is open to anyone who manages the agent.
 */
export function widens(current: readonly OwnMcpPick[], next: readonly OwnMcpPick[]): boolean {
  return next.some((n) => {
    const was = current.find((c) => c.name === n.name);
    return (
      !was ||
      (n.keys ?? []).some((k) => !(was.keys ?? []).includes(k)) ||
      (was.hidden ?? []).some((h) => !(n.hidden ?? []).includes(h))
    );
  });
}

/**
 * A computer that is one person's own, so its user-scope MCP servers are theirs to lend (ADR 0032): one they connected,
 * or the server's own computer (`host`) whose runner runs every agent as its one OS user (single mode, as on the Mac
 * the desktop app runs the server on), as its recorded pairer (ADR 0085 §3). A host in system mode, or one whose mode
 * isn't known yet (no hello), and the workspace's computers (`managed`) are nobody's.
 */
const ownersComputer = (machine: Pick<MachineRow, "kind" | "pairedByUserId" | "executors" | "lastSeenAt">) =>
  machine.pairedByUserId !== null &&
  (machine.kind === "connected" ||
    (machine.kind === "host" && machine.lastSeenAt !== null && machine.executors?.mode !== "system"));

/** The agent and its person's own computer (`ownersComputer`), for anyone who owns or manages the agent; else null. */
async function ownMcpComputer(db: Database, orgId: string, agentId: string) {
  const agent = await getAgent(db, orgId, agentId);
  const machine = agent?.machineId ? await getMachine(db, orgId, agent.machineId) : null;
  if (!agent || !machine || !ownersComputer(machine)) return null;
  return { agent, machine };
}

/** Key names of the Vault shared with the agent that `viewerId` may hand it: the team's and their own. */
async function vaultKeysFor(db: Database, orgId: string, agentId: string, viewerId: string): Promise<string[] | null> {
  const granted = await grantedScopeKeys(db, orgId, agentId);
  if (!isAllowed(toolAccess(granted, { name: VAULT_LIST_TOOL, scope: VAULT_READ_SCOPE }))) return null;
  const { vaultItems } = schema;
  const rows = await db
    .selectDistinct({ name: vaultItems.keyName })
    .from(vaultItems)
    .where(
      and(
        eq(vaultItems.orgId, orgId),
        eq(vaultItems.kind, "key"),
        isNotNull(vaultItems.keyName),
        or(isNull(vaultItems.ownerUserId), eq(vaultItems.ownerUserId, viewerId)),
        or(eq(vaultItems.allAgents, true), sql`${agentId}::uuid = any(${vaultItems.agentIds})`),
      ),
    );
  return rows.flatMap((r) => (r.name ? [r.name] : [])).sort();
}

/** The plan the agent thinks with, and whose it is. */
async function planOf(
  db: Database,
  orgId: string,
  accountId: string | null,
  viewerId: string,
): Promise<OwnMcp["plan"]> {
  if (!accountId) return null;
  const { machineAccounts, users } = schema;
  const [row] = await db
    .select({ ...accountNameColumns, owner: users.name })
    .from(machineAccounts)
    .leftJoin(users, eq(users.id, machineAccounts.createdBy))
    .where(and(eq(machineAccounts.orgId, orgId), eq(machineAccounts.id, accountId)));
  return row ? { label: accountDisplayName(row, viewerId), owner: row.owner ?? null } : null;
}

/** The setting as `viewerId` (who owns or manages the agent) sees it. */
export async function ownMcpOf(db: Database, viewerId: string, orgId: string, agentId: string): Promise<OwnMcp | null> {
  const at = await ownMcpComputer(db, orgId, agentId);
  if (!at) return null;
  return viewOf(db, at.agent, at.machine, viewerId);
}

async function viewOf(
  db: Database,
  agent: NonNullable<Awaited<ReturnType<typeof getAgent>>>,
  machine: MachineRow,
  viewerId: string,
): Promise<OwnMcp> {
  const picks = currentPicks(agent, machine);
  const reported = reportedServers(machine);
  const owner = machine.pairedByUserId;
  const [vaultKeys, ownersKeys, plan] = await Promise.all([
    vaultKeysFor(db, agent.orgId, agent.id, viewerId),
    owner && owner !== viewerId ? vaultKeysFor(db, agent.orgId, agent.id, owner) : null,
    planOf(db, agent.orgId, agent.brainAccountId, viewerId),
  ]);
  const linkable = owner === viewerId ? vaultKeys : ownersKeys;
  return {
    on: picks.length > 0 || (reported === null && agent.ownMcpMachineId === machine.id),
    blocked: ownMcpBlock(agent, machine),
    ...(reported
      ? {
          servers: reported.map((s) => {
            const pick = picks.find((p) => p.name === s.name) ?? { name: s.name };
            const keys = pick.keys ?? [];
            const auto = linkedKeys(s, pick, linkable);
            return {
              ...s,
              on: picks.includes(pick),
              keys,
              auto,
              missing: s.type === "stdio" ? (s.needs ?? []).filter((n) => !keys.includes(n) && !auto.includes(n)) : [],
              hidden: pick.hidden ?? [],
            };
          }),
        }
      : {}),
    canAdd: machine.pairedByUserId === viewerId,
    vaultKeys,
    plan,
  };
}

/** `PUT …/computer/own-mcp`: every server or none (`on`, any runner), or these servers (`servers`, protocol 100). */
export type OwnMcpChange = { on: boolean } | { servers: OwnMcpPick[] };

/**
 * Lets the agent's Claude Code load MCP servers of whoever connected its computer, there only (ADR 0032). Theirs to
 * give: adding a server or a key takes that person, who also manages or owns the agent. Taking one away is open to
 * anyone who manages the agent. A key goes only to a stdio server, only to an agent that may see the Vault, and only
 * one shared with it.
 */
export async function setAgentOwnMcp(
  db: Database,
  actorId: string,
  orgId: string,
  agentId: string,
  change: OwnMcpChange | boolean,
): Promise<OwnMcp> {
  await requireComputerManager(db, actorId, orgId, agentId);
  const at = await ownMcpComputer(db, orgId, agentId);
  if (!at) {
    throw new ValidationError(
      "This agent isn't on a person's own computer, so there are no MCP servers of theirs to use.",
      "machine.own_mcp_no_computer",
    );
  }
  const { agent, machine } = at;
  const asked: OwnMcpChange = typeof change === "boolean" ? { on: change } : change;
  const reported = reportedServers(machine);
  const current = currentPicks(agent, machine);
  let next: OwnMcpPick[] | null;
  if ("on" in asked) {
    next = asked.on ? null : [];
  } else {
    if (!reported) throw new ValidationError(OWN_MCP_BLOCKED.runner, "machine.own_mcp_blocked");
    next = asked.servers.map((p) => ({
      name: p.name,
      ...(p.keys?.length ? { keys: [...new Set(p.keys)] } : {}),
      ...(p.hidden?.length ? { hidden: [...new Set(p.hidden)].sort() } : {}),
    }));
    if (new Set(next.map((p) => p.name)).size !== next.length) {
      throw new ValidationError("Each server once.", "machine.own_mcp_invalid");
    }
    for (const p of next) {
      const server = reported.find((s) => s.name === p.name);
      if (!server) {
        throw new ValidationError(
          `${p.name} isn't one of this computer's MCP servers. Add it there with claude mcp add --scope user, then pick it.`,
          "machine.own_mcp_unknown",
        );
      }
      if (p.hidden) {
        if (p.hidden.length > LOCAL_MCP_LIMITS.tools || p.hidden.some((h) => !LOCAL_MCP_TOOL.test(h))) {
          throw new ValidationError(
            `At most ${LOCAL_MCP_LIMITS.tools} hidden tools per server, each named as the server names it.`,
            "machine.own_mcp_invalid",
          );
        }
        const was = current.find((c) => c.name === p.name)?.hidden ?? [];
        if (machine.protocol < OWN_MCP_TOOLS_PROTOCOL && p.hidden.some((h) => !was.includes(h))) {
          throw new ValidationError(OWN_MCP_BLOCKED.runner, "machine.own_mcp_blocked");
        }
      }
      if (!p.keys) continue;
      if (server.type !== "stdio") {
        throw new ValidationError(
          `${p.name} isn't a program on the computer, so it takes no Vault key.`,
          "machine.own_mcp_invalid",
        );
      }
      if (p.keys.length > LOCAL_MCP_LIMITS.keys || p.keys.some((k) => !LOCAL_MCP_VAR.test(k))) {
        throw new ValidationError(
          `At most ${LOCAL_MCP_LIMITS.keys} keys per server, each a variable name.`,
          "machine.own_mcp_invalid",
        );
      }
    }
  }
  const resolved: OwnMcpPick[] = next ?? (reported ?? []).map((s) => ({ name: s.name }));
  if (next === null || widens(current, resolved)) {
    if (machine.pairedByUserId !== actorId) {
      throw new ForbiddenError(
        "Only the person whose computer this agent uses can let it use more of their MCP servers or keys there. Ask them.",
        "machine.not_owner",
      );
    }
    const blocked = ownMcpBlock(agent, machine);
    if (blocked) throw new ValidationError(OWN_MCP_BLOCKED[blocked], "machine.own_mcp_blocked");
    const added = resolved.flatMap((p) => {
      const was = current.find((c) => c.name === p.name)?.keys ?? [];
      return (p.keys ?? []).filter((k) => !was.includes(k));
    });
    if (added.length > 0) {
      const keys = await vaultKeysFor(db, orgId, agentId, actorId);
      if (!keys) {
        throw new ValidationError(
          "This agent may not see the Vault. Turn on See the Vault in its tools first, then pick the key.",
          "machine.own_mcp_vault_off",
        );
      }
      const unshared = added.find((k) => !keys.includes(k));
      if (unshared) {
        throw new ValidationError(
          `No Vault key named ${unshared} is shared with this agent. Share it in ${placeName("vault")}, then pick it.`,
          "machine.own_mcp_vault_key",
        );
      }
    }
  }
  const off = next !== null && next.length === 0;
  await db
    .update(schema.agents)
    .set({ ownMcpMachineId: off ? null : machine.id, ownMcpServers: off ? null : next, updatedAt: new Date() })
    .where(and(eq(schema.agents.orgId, orgId), eq(schema.agents.id, agentId)));
  caches.agents.delete(`${orgId}:${agentId}`);
  await recordAudit(db, {
    orgId,
    actor: { type: "person", id: actorId },
    action: "agent.own_mcp",
    target: { type: "agent", id: agentId },
    details: { machineId: machine.id, on: !off, servers: off ? [] : (next ?? "all") },
  });
  const after = await getAgent(db, orgId, agentId);
  return viewOf(db, after ?? agent, machine, actorId);
}

const OWN_MCP_BLOCKED: Record<OwnMcpBlock, string> = {
  brain: "Only Claude Code loads this computer's own MCP servers. Switch the agent to Claude Code first.",
  system: "On this computer each agent works as its own user, so none of them reads your MCP servers.",
  sign_in:
    "This agent signs in with a saved account, and the agentes.chat program on this computer is too old to give it your MCP servers. Update it, or switch the agent to the computer's own sign-in.",
  runner: "The agentes.chat program on this computer is too old for this. Update it, then turn this on.",
};

/** What a turn loads of the owner's servers: every one (`personal`, a runner before 100), or these by name. */
export type OwnMcpTurn = { personal: true } | { servers: (OwnMcpPick & { auto?: string[] })[] };

/**
 * `ClaudeCodeBrainDeps.ownMcp`: only for a turn on the very computer it was turned on for: on any other computer (a
 * move, a lent one) it is off. A runner at `LOCAL_MCP_PROTOCOL` gets the picked servers by name (every reported one
 * when the column is null), with a saved account too; an older one every server or none, never with a saved account,
 * and never when only some were picked. Each server's keys are the picked ones (`keys`) and those its variables name
 * (`linkedKeys`, `auto`: a turn loads the server without one it can't release); its hidden tools go with it, and a runner before `OWN_MCP_TOOLS_PROTOCOL`, which can't hide them,
 * gets none of a server that hides some.
 */
export async function agentOwnMcp(
  db: Database,
  turn: { orgId: string; agentId: string; session?: { machineId: string }; account?: unknown },
): Promise<OwnMcpTurn | null> {
  if (!turn.session) return null;
  const agent = await getAgentCached(db, turn.orgId, turn.agentId);
  // The right hand's locked turn loads nobody's servers (ADR 0137 §4).
  if (!agent?.ownMcpMachineId || agent.ownMcpMachineId !== turn.session.machineId || isRightHand(agent)) return null;
  const machine = await getMachine(db, turn.orgId, agent.ownMcpMachineId);
  if (!machine || !ownersComputer(machine) || ownMcpBlock(agent, machine)) return null;
  if (machine.protocol < LOCAL_MCP_PROTOCOL) {
    return turn.account || agent.ownMcpServers !== null ? null : { personal: true };
  }
  const reported = reportedServers(machine) ?? [];
  const picks = currentPicks(agent, machine).filter(
    (p) => !p.hidden?.length || machine.protocol >= OWN_MCP_TOOLS_PROTOCOL,
  );
  const waits = picks.some((p) => reported.find((s) => s.name === p.name)?.needs?.length);
  const vault =
    waits && machine.pairedByUserId ? await vaultKeysFor(db, turn.orgId, turn.agentId, machine.pairedByUserId) : null;
  const servers = picks.map((p) => {
    const server = reported.find((s) => s.name === p.name);
    const keys = p.keys ?? [];
    const auto = (server ? linkedKeys(server, p, vault) : []).slice(0, LOCAL_MCP_LIMITS.keys - keys.length);
    return {
      name: p.name,
      ...(keys.length ? { keys } : {}),
      ...(auto.length ? { auto } : {}),
      ...(p.hidden?.length ? { hidden: p.hidden } : {}),
    };
  });
  return servers.length > 0 ? { servers } : null;
}

/** The agent's owner or who manages it (`managesAgent`, ADR 0085 addendum of 2026-11-17). */
export async function requireComputerManager(db: Database, actorId: string, orgId: string, agentId: string) {
  const membership = await requirePermission(db, actorId, orgId, "read");
  const agent = await getAgent(db, orgId, agentId);
  if (!agent || agent.archivedAt) throw new NotFoundError("Agent not found");
  if (!managesAgent(agent, actorId, membership) && !ownsAgent(agent, actorId, membership.roleIds)) {
    throw new ForbiddenError("Only an admin or the agent's owner can manage its computer");
  }
}

/** `GET …/agents/{id}/computer`: the agent's owner or an admin. */
export async function getAgentComputer(
  db: Database,
  actorId: string,
  orgId: string,
  agentId: string,
): Promise<AgentComputerView> {
  await requireComputerManager(db, actorId, orgId, agentId);
  const [target, ownMcp] = await Promise.all([
    computerTarget(db, orgId, agentId),
    ownMcpOf(db, actorId, orgId, agentId),
  ]);
  return { target, ownMcp };
}

/** Keeps the start and end of long output, cutting the middle. */
export function truncateOutput(text: string, max: number) {
  if (text.length <= max) return text;
  const head = Math.floor(max * 0.6);
  const tail = max - head;
  return `${cutText(text, head)}\n[… ${text.length - max} characters cut …]\n${cutTextEnd(text, tail)}`;
}
