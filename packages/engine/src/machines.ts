import { createHash, randomBytes } from "node:crypto";
import {
  ACCESS_ALLOW_PROTOCOL,
  AGENTS_CLI_PROTOCOL,
  BROWSER_PROFILE_PROTOCOL,
  CLI_INSTALL_PROTOCOL,
  DESKTOP_PROTOCOL,
  EGRESS_SHARE_PROTOCOL,
  HEARTBEAT_MS,
  MACHINE_CLOSE,
  MACHINE_TOKEN_PREFIX,
  type MachineAgent,
  MIN_RUNNER_PROTOCOL,
  type PubSub,
  REMOTE_PAUSE_PROTOCOL,
  type ReportedDevice,
  RUNNER_STOPPED_CLOSE,
  type TaskRoomReport,
} from "@agenteschat/adapters";
import {
  and,
  type Database,
  desc,
  type Executor,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  or,
  type SQL,
  schema,
  sql,
} from "@agenteschat/db";
import { appLocale } from "@agenteschat/i18n/locale";
import { type Agent, getAgent, workspaceHomeId } from "./agents";
import { agentOwnerIds, listsAgentSql, managesAgent, managesAgentSql, ownsAgent, REACH_COLUMNS } from "./audience";
import { type AuditEntry, recordAudit } from "./audit";
import { isComputerBrain, isSandboxedBrain } from "./brains/types";
import { caches } from "./cache";
import { ForbiddenError, NotFoundError, ValidationError } from "./errors";
import { publishOrgEvent } from "./events";
import { untilClock } from "./format";
import { knownModel } from "./machine-names";
import { can, type Membership, requireActiveMembership, requirePermission } from "./organizations";
import { maySql } from "./permissions";
import { isRightHand, RIGHT_HAND } from "./right-hand";
import {
  oneUserComputer,
  ownPlaceComputers,
  removedSeatIds,
  removeSeat,
  SHARED_SEAT,
  seatName,
  seatPlaceOf,
  seatPlaces,
  setSeatPlace,
} from "./right-hand-seats";
import { folderPickable, runByApp, runnerUpdateOf } from "./runner-update";

const { machines, agents, organizations, users, organizationMembers } = schema;

/**
 * Connected computers (ADR 0025): the machine token, the list, pause and
 * access as the runner reports them (ADR 0036), and which computer each
 * agent uses. Connecting one is `machine-device.ts`; the live socket is the
 * hub's (`machine-hub.ts`); this file only reads and writes rows.
 */
export type MachineRow = typeof machines.$inferSelect;

/** A machine whose last sign of life is older than this is offline, whatever its row says (a replica may have died). */
export const MACHINE_STALE_MS = 3 * HEARTBEAT_MS;

/**
 * Running tasks of a machine that went offline become `interrupted` after this (it may just be a network blip
 * or a runner dialing again); it is also when an offline computer becomes an outage people see.
 */
export const TASK_OFFLINE_GRACE_MS = 2 * 60_000;

/**
 * `descriptionChars`: a device's description (`machines.description`, `machine_phones.description`), kept short
 * because the prompt of every agent in the workspace names it, and `promptDescriptionChars` of it does there.
 */
export const MACHINE_LIMITS = { nameChars: 80, descriptionChars: 280, promptDescriptionChars: 140 };

/**
 * Server-side signals (never forwarded to clients), for whichever replica
 * holds the machine's socket: `machine.revoke` closes it; `machine.agents`
 * sends the org's machines their `agents` frame again.
 */
export const MACHINE_CONTROL_TOPIC = "machines:control";

export interface MachineDeps {
  db: Database;
  pubsub?: PubSub;
  /** Our public base URL (the verification link). */
  publicUrl: string;
  now?: () => Date;
}

export const REMOVED_COMPUTER_MESSAGE =
  "Your connected computer was removed. Ask an admin or your owner to choose another one.";

/**
 * The machine can't be reached now (runner not connected): nothing was sent. The workspace's own computer
 * (`managed`) has no runner for anyone to start: it comes back by itself. `kind` has no default, so no
 * caller tells a workspace to start a runner it doesn't have.
 */
export class MachineOfflineError extends Error {
  constructor(
    readonly machineName: string,
    kind: string | null | undefined,
    /** Away for what we do to it (`shownMaintenance`): said instead of not answering. */
    maintenance?: ShownMaintenance | null,
  ) {
    super(
      maintenance?.away
        ? maintenanceWords(machineName, maintenance)
        : kind === "managed"
          ? `The computer ${machineName} isn't answering right now. It usually comes back within minutes.`
          : `The computer ${machineName} is offline. Ask its owner to start agentes.chat there.`,
    );
    this.name = "MachineOfflineError";
  }
}

/**
 * The request was sent and the link to the machine (or the agent's process there) went away before its
 * answer: it may have stopped partway or finished, with effects. `serverStop`: our own server stopped (a
 * restart), not the computer or its network.
 */
export class MachineDroppedError extends MachineOfflineError {
  readonly serverStop: boolean;
  constructor(machineName: string, options: { serverStop?: boolean; message?: string } = {}) {
    super(machineName, null);
    this.name = "MachineDroppedError";
    this.serverStop = options.serverStop === true;
    this.message =
      options.message ??
      `The connection to the computer ${machineName} dropped while this ran: it may have stopped partway or finished, and may have had effects. Check before running it again.`;
  }
}

/**
 * The owner paused the machine (ADR 0036 §6): no new work starts there until
 * they resume (or `until` passes). The message is for the agent to relay.
 */
export class MachinePausedError extends Error {
  readonly code = "machine_paused";
  constructor(
    readonly machineName: string,
    /** ISO time, or null: until the owner resumes. */
    readonly until: string | null,
    timezone?: string | null,
  ) {
    super(pausedMessage(machineName, until, timezone));
    this.name = "MachinePausedError";
  }
}

/** "The owner paused the computer X until 16:24 (UTC)." in the owner's time zone when known. */
export function pausedMessage(name: string, until: string | null, timezone?: string | null, now = new Date()) {
  if (!until) return `The owner paused the computer ${name} until they resume it. Nothing new can start there now.`;
  const at = new Date(until);
  const zone = timezone || "UTC";
  let when: string;
  try {
    when = untilClock(at, now, zone);
  } catch {
    when = until.slice(11, 16);
  }
  return `The owner paused the computer ${name} until ${when}${zone === "UTC" ? " UTC" : ""}. Nothing new can start there before that.`;
}

export const sha256Hex = (text: string) => createHash("sha256").update(text).digest("hex");

/** `agm_` + 32 random bytes, base64url. */
export const generateMachineToken = () => `${MACHINE_TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;

/** Online and seen recently: a row left `online` by a replica that died goes stale. */
export function machineOnline(row: Pick<MachineRow, "online" | "lastSeenAt" | "deletedAt">, now = new Date()) {
  if (!row.online || row.deletedAt || !row.lastSeenAt) return false;
  return now.getTime() - row.lastSeenAt.getTime() <= MACHINE_STALE_MS;
}

/** The operator put the workspace's own computer in standby (ADR 0161): offline by design until something wants it. */
export const inStandby = (row: Pick<MachineRow, "kind" | "standbyAt">) =>
  row.kind === "managed" && row.standbyAt !== null;

/**
 * Asleep in standby as people see it (ADR 0161): waking as it should. Taken out of standby before its runner's hello
 * (it is starting), it still is until that hello (`wake_wanted_at` set). One wanted awake (`wake_wanted_at`) that
 * hasn't said hello within the outage grace is down, and shows so (`machine.wake_overdue` tells the apps).
 */
export const shownStandby = (
  row: Pick<MachineRow, "deletedAt" | "kind" | "standbyAt" | "wakeWantedAt">,
  now = new Date(),
) =>
  !row.deletedAt &&
  row.kind === "managed" &&
  (row.standbyAt !== null || row.wakeWantedAt !== null) &&
  (row.wakeWantedAt === null || now.getTime() - row.wakeWantedAt.getTime() < TASK_OFFLINE_GRACE_MS);

/**
 * Online as people see it: a computer in standby reads as online and ready, never asleep or seen at a time, while it
 * wakes as it should (`shownStandby`). Operators' views and the run logic use `machineOnline` and `inStandby`.
 */
export const shownOnline = (
  row: Pick<MachineRow, "online" | "lastSeenAt" | "deletedAt" | "kind" | "standbyAt" | "wakeWantedAt">,
  now = new Date(),
) => machineOnline(row, now) || shownStandby(row, now);

/**
 * Online as the AI choices see it: a computer reconnecting (`shownReconnecting`) counts, since its runs wait for it,
 * so neither it nor its accounts read offline meanwhile.
 */
export const shownReachable = (row: Parameters<typeof shownOnline>[0] & ReconnectRow, now = new Date()) =>
  shownOnline(row, now) || shownReconnecting(row, now) !== null;

/** The longest the apps say what we do to a computer with no time it should end: past it, its real state shows. */
export const MOVING_SHOWN_MS = 2 * 60 * 60_000;
/** How long past its expected end what we do is still said ("taking longer than expected"), then its real state. */
export const MAINTENANCE_OVERRUN_MS = 30 * 60_000;
/** The longest what we do is said after the operator's latest word, whatever its `eta`: a far one can't stick. */
export const MAINTENANCE_LONGEST_MS = 24 * 60 * 60_000;

/** How a computer's socket closes when our own server stops (a deploy, a restart): never the computer's doing. */
export const SERVER_STOP_CLOSE = { code: 1001, reason: "server stopping" } as const;
/**
 * How it closes when our server hands the computer to another of its processes: any code but 1001, which every runner
 * waits up to 30 s after, so it dials again within a second.
 */
export const SERVER_HANDOVER_CLOSE = { code: 1012, reason: "handed over" } as const;

let serverStartedAt: number | null = null;
/** The longest our own stop (a deploy) keeps a computer cut off by it reconnecting: one gone longer is just offline. */
export const SERVER_DOWN_LONGEST_MS = 30 * 60_000;

/** This server's start (`startServer`): computers cut off by our own stop count as reconnecting from it on. */
export const setServerStartedAt = (at: number | null = Date.now()) => {
  serverStartedAt = at;
};

/** What the apps say of a computer: what we do to it (`MAINTENANCE_KINDS`), or `reconnecting` (`shownReconnecting`). */
export const SHOWN_MAINTENANCE_KINDS = [...schema.MAINTENANCE_KINDS, "reconnecting"] as const;

/** What we do to the workspace's own computer as people see it (`shownMaintenance`). */
export interface ShownMaintenance {
  kind: (typeof SHOWN_MAINTENANCE_KINDS)[number];
  since: string;
  eta: string | null;
  detail: schema.MaintenanceDetail | null;
  /** It is away for it: the apps say this instead of offline. False: it works, maybe slower. */
  away: boolean;
}

/**
 * What we do to the workspace's own computer as people see it (ADR 0257): a move, a restart, an update, a disk
 * conversion or its host's maintenance, as the operator last said (`moving_at`), until `MAINTENANCE_OVERRUN_MS` past
 * its expected end (or `MOVING_SHOWN_MS` after the last word when it has none). Away, it is said instead of offline;
 * online, only work that runs beside its own (a move's copy, a conversion), since it may be slower. Null: nothing to
 * say. Standby is never one: it shows as online (ADR 0161).
 */
export function shownMaintenance(
  row: ReconnectRow & Pick<MachineRow, "movingAt" | "maintenance">,
  now = new Date(),
): ShownMaintenance | null {
  const said = maintenanceSaid(row, now);
  if (!said) return shownReconnecting(row, now);
  const away = !machineOnline(row, now);
  if (!away && !besideItsWork(said)) return null;
  return { ...said, away };
}

type ReconnectRow = Pick<MachineRow, "online" | "lastSeenAt" | "deletedAt" | "kind"> &
  Partial<Pick<MachineRow, "disconnects" | "movedToMachineId" | "standbyAt" | "wakeWantedAt">>;

/**
 * A computer just gone that comes back by itself (a network blip, its runner dialing again, our own restart): the
 * apps say it is reconnecting, never offline, for the outage grace (`TASK_OFFLINE_GRACE_MS`, when an outage starts
 * and its runs stop waiting quietly). One cut off by our own stop counts it from this server's start: no runner could
 * dial back while it was down. Not one that quit (`stopped`), went to another workspace, or sleeps in standby. A
 * workspace's own computer never quits: its runner stops only for the platform's own restarts (an update), so its
 * `stopped` is a reconnect too.
 */
export function shownReconnecting(row: ReconnectRow, now = new Date()): ShownMaintenance | null {
  if (row.deletedAt || row.movedToMachineId || !row.lastSeenAt || machineOnline(row, now)) return null;
  if (shownStandby({ ...row, standbyAt: row.standbyAt ?? null, wakeWantedAt: row.wakeWantedAt ?? null }, now))
    return null;
  const seen = row.lastSeenAt.getTime();
  const last = row.disconnects?.[0];
  const closed = last && Date.parse(last.at) >= seen ? last : undefined;
  if (closed?.code === RUNNER_STOPPED_CLOSE && row.kind !== "managed") return null;
  const ourStop =
    (closed?.code === SERVER_STOP_CLOSE.code || closed?.code === SERVER_HANDOVER_CLOSE.code) &&
    serverStartedAt !== null &&
    serverStartedAt > seen &&
    serverStartedAt - Date.parse(closed.at) < SERVER_DOWN_LONGEST_MS;
  const until = (ourStop ? (serverStartedAt as number) : seen) + TASK_OFFLINE_GRACE_MS;
  if (now.getTime() >= until) return null;
  return {
    kind: "reconnecting",
    since: (closed ? new Date(closed.at) : row.lastSeenAt).toISOString(),
    eta: new Date(until).toISOString(),
    detail: null,
    away: true,
  };
}

/**
 * Until when a computer away counts as just gone (`shownReconnecting`), from what its status says: runs wait for it
 * quietly until then. Past it, or never seen: an outage.
 */
export function reconnectEnds(status: {
  lastSeenAt?: string | null;
  maintenance?: { kind: string; eta: string | null } | null;
}) {
  const m = status.maintenance;
  if (m?.kind === "reconnecting" && m.eta) return Date.parse(m.eta);
  return status.lastSeenAt ? Date.parse(status.lastSeenAt) + TASK_OFFLINE_GRACE_MS : Number.NEGATIVE_INFINITY;
}

/** Work we do beside the computer's own (a move's copy, a disk conversion): it keeps working meanwhile. */
const besideItsWork = (m: Pick<ShownMaintenance, "kind" | "detail">) =>
  m.kind === "converting" || m.detail === "copying";

/** The operator's latest word on what it does to the computer, while it still counts (`shownMaintenance`), online or not. */
function maintenanceSaid(
  row: Pick<MachineRow, "deletedAt" | "kind" | "movingAt" | "maintenance">,
  now: Date,
): Omit<ShownMaintenance, "away"> | null {
  if (row.kind !== "managed" || row.deletedAt || !row.movingAt) return null;
  const m = row.maintenance;
  const said = row.movingAt.getTime();
  const until = m?.eta
    ? Math.min(Date.parse(m.eta) + MAINTENANCE_OVERRUN_MS, said + MAINTENANCE_LONGEST_MS)
    : said + MOVING_SHOWN_MS;
  if (!(now.getTime() < until)) return null;
  return {
    kind: m?.kind ?? "moving",
    since: m?.since ?? row.movingAt.toISOString(),
    eta: m?.eta ?? null,
    detail: m?.detail ?? null,
  };
}

/**
 * The platform is restarting or recovering the computer (a restart, an update, its server's maintenance, a move's
 * handover), online or not: a turn it fails meanwhile is the recovery's doing, so its run waits for it instead of failing.
 */
export function platformRecovering(
  row: Pick<MachineRow, "deletedAt" | "kind" | "movingAt" | "maintenance">,
  now = new Date(),
) {
  const said = maintenanceSaid(row, now);
  return said !== null && !besideItsWork(said);
}

/** Online, its runner connected again within `ms` of its last drop (an update's restart, a crash). */
export function reconnectedWithin(row: Pick<MachineRow, "online" | "disconnects">, ms: number, now = new Date()) {
  const last = row.disconnects[0]?.at;
  return row.online && last !== undefined && now.getTime() - Date.parse(last) < ms;
}

/**
 * Away for what we do to it (`shownMaintenance`): the apps say that, never offline or not answering. Reconnecting is
 * not: apps from before `maintenance` read this alone, as a move.
 */
export const shownMoving = (
  row: Pick<MachineRow, "online" | "lastSeenAt" | "deletedAt" | "kind" | "movingAt" | "maintenance">,
  now = new Date(),
) => {
  const m = shownMaintenance(row, now);
  return m?.away === true && m.kind !== "reconnecting";
};

const KIND_WORDS: Record<ShownMaintenance["kind"], string> = {
  moving: "moving to a new server",
  restarting: "restarting",
  updating: "updating its software",
  converting: "upgrading its disk",
  host_maintenance: "on a server under maintenance",
  reconnecting: "reconnecting",
};

/**
 * What we do to it in an agent's words (English, as tools and notes speak): what, why and when it should be back.
 * "restarting: it stopped answering, so it was restarted automatically, back in about 2 minutes".
 */
export function maintenancePhrase(m: ShownMaintenance, now = new Date()) {
  const why =
    m.detail === "unresponsive"
      ? ": it stopped answering, so it was restarted automatically"
      : m.detail === "copying" && !m.away
        ? ": its files are being copied, so it may be slower"
        : m.detail === "handover"
          ? ": its last changes are being handed over"
          : "";
  const left = m.eta ? Math.ceil((Date.parse(m.eta) - now.getTime()) / 60_000) : null;
  const back =
    left === null
      ? m.away
        ? ", back in a few minutes"
        : ""
      : left <= 0
        ? ", taking longer than expected"
        : `, ${m.away ? "back" : "done"} in about ${left} minute${left === 1 ? "" : "s"}`;
  return `${KIND_WORDS[m.kind]}${why}${back}`;
}

/** "The computer X is restarting: it stopped answering, so it was restarted automatically, back in about 2 minutes." */
export const maintenanceWords = (name: string, m: ShownMaintenance, now = new Date()) =>
  `The computer ${name} is ${maintenancePhrase(m, now)}.`;

export type OfflineCause = "unresponsive" | "stopped" | "dropped";

/**
 * Why a computer someone brought is offline, from its runner's last close: `unresponsive` (no pong: no network, or
 * the computer too busy to answer), `stopped` (its runner stopped for good), `dropped` (anything else, our restarts
 * included). Null: online, the workspace's own computer, or no close recorded since its last sign of life (a replica
 * that died records none).
 */
export function offlineCause(
  row: Pick<MachineRow, "kind" | "disconnects" | "lastSeenAt">,
  online: boolean,
): OfflineCause | null {
  const last = row.disconnects[0];
  if (online || row.kind === "managed" || !last) return null;
  if (row.lastSeenAt && row.lastSeenAt.getTime() > Date.parse(last.at)) return null;
  if (last.code === MACHINE_CLOSE.timeout) return "unresponsive";
  if (last.code === RUNNER_STOPPED_CLOSE) return "stopped";
  return "dropped";
}

/** The pause in force now (a past `until` is over); null when not paused. */
export function machinePause(
  row: Pick<MachineRow, "paused" | "pausedUntil">,
  now = new Date(),
): { until: string | null } | null {
  if (!row.paused) return null;
  if (row.pausedUntil && row.pausedUntil.getTime() <= now.getTime()) return null;
  return { until: row.pausedUntil?.toISOString() ?? null };
}

/** Who paused a computer from the apps, by id, among the org's members (a runner's word alone names no outsider). */
export async function pauserNames(db: Database, orgId: string, ids: readonly string[]): Promise<Map<string, string>> {
  const wanted = [...new Set(ids)];
  if (wanted.length === 0) return new Map();
  const rows = await db
    .select({ id: users.id, name: users.name })
    .from(organizationMembers)
    .innerJoin(users, eq(users.id, organizationMembers.userId))
    .where(and(eq(organizationMembers.orgId, orgId), inArray(organizationMembers.userId, wanted)));
  return new Map(rows.map((r) => [r.id, r.name]));
}

/** A pause as the apps read it: until when, and who paused it from the apps (null: on the computer itself). */
export async function pauseForApps(
  db: Database,
  orgId: string,
  pause: { until: string | null; by?: string | null } | null,
): Promise<{ until: string | null; by: { id: string; name: string } | null } | null> {
  if (!pause) return null;
  const name = pause.by ? (await pauserNames(db, orgId, [pause.by])).get(pause.by) : undefined;
  return { until: pause.until, by: pause.by && name !== undefined ? { id: pause.by, name } : null };
}

/**
 * A runner's reported pause with `by` kept only for a member of the org: the runner's config can outlive the person
 * (`machines.paused_by_user_id` references `users`), and its word alone names no outsider.
 */
export async function memberPause<P extends { until: string | null; by?: string | null }>(
  db: Database,
  orgId: string,
  pause: P | null,
): Promise<P | null> {
  if (!pause?.by) return pause;
  return (await pauserNames(db, orgId, [pause.by])).has(pause.by) ? pause : { ...pause, by: null };
}

/** The time zone the machine's owner reads times in (their own, else UTC). */
export async function machineOwnerTimezone(db: Database, row: Pick<MachineRow, "orgId" | "pairedByUserId">) {
  if (!row.pairedByUserId) return null;
  const [m] = await db
    .select({ timezone: organizationMembers.timezone })
    .from(organizationMembers)
    .where(and(eq(organizationMembers.orgId, row.orgId), eq(organizationMembers.userId, row.pairedByUserId)));
  return m?.timezone ?? null;
}

/** Throws `MachinePausedError` when the owner paused this machine. */
export async function assertNotPaused(db: Database, row: MachineRow, now = new Date()) {
  const pause = machinePause(row, now);
  if (!pause) return;
  throw new MachinePausedError(row.name, pause.until, await machineOwnerTimezone(db, row).catch(() => null));
}

export const cleanMachineName = (name: string | undefined | null) =>
  (name ?? "")
    .replace(/[\p{Cc}]/gu, " ")
    .trim()
    .slice(0, MACHINE_LIMITS.nameChars);

/**
 * A device's description as it is kept: one line (it is named on one line of the prompt), with no control characters,
 * within `MACHINE_LIMITS.descriptionChars` (`device.description_too_long` past it). Empty clears it.
 */
export function cleanDeviceDescription(text: string) {
  const clean = text.replace(/[\p{Cc}\s]+/gu, " ").trim();
  if (clean.length > MACHINE_LIMITS.descriptionChars) {
    throw new ValidationError(
      `Keep the description to ${MACHINE_LIMITS.descriptionChars} characters`,
      "device.description_too_long",
    );
  }
  return clean;
}

/** `machine.status { machineId, online }` to every member of the org. */
export async function publishMachineStatus(
  pubsub: PubSub | undefined,
  orgId: string,
  machineId: string,
  online: boolean,
) {
  await publishOrgEvent(pubsub, { type: "org.broadcast", orgId, event: { type: "machine.status", machineId, online } });
}

/** The machine a token belongs to; null for unknown, revoked (deleted) or outdated runners. */
export async function authenticateMachine(db: Database, token: string): Promise<MachineRow | null> {
  if (!token.startsWith(MACHINE_TOKEN_PREFIX) || token.length > 200) return null;
  const [row] = await db
    .select()
    .from(machines)
    .where(and(eq(machines.tokenHash, sha256Hex(token)), isNull(machines.deletedAt)));
  if (!row || row.protocol < MIN_RUNNER_PROTOCOL) return null;
  return row;
}

export async function getMachine(db: Database, orgId: string, machineId: string): Promise<MachineRow | null> {
  const [row] = await db
    .select()
    .from(machines)
    .where(and(eq(machines.orgId, orgId), eq(machines.id, machineId), isNull(machines.deletedAt)));
  return row ?? null;
}

/** By id only (the hub and the provider: the id comes from our own rows). */
export async function getMachineById(db: Database, machineId: string): Promise<MachineRow | null> {
  const [row] = await db.select().from(machines).where(eq(machines.id, machineId));
  return row ?? null;
}

/** Whether a computer serves the agents' desktops (ADR 0058 §9): protocol 18, its switch on, and able to. */
export const servesDesktops = (m: {
  protocol: number;
  access?: { tools: { desktop?: boolean } } | null;
  executors?: MachineRow["executors"] | null;
}) => m.protocol >= DESKTOP_PROTOCOL && m.access?.tools.desktop === true && m.executors?.desktop?.available === true;

/** The account whose folder system mode lends to the agent's OS user (ADR 0059 §8): the one it thinks with. */
const lentAccount = (a: { brain: string; account: string | null }) => (a.brain !== "model" ? a.account : null);

/**
 * Whether a person may run commands as the OS user an agent's desktop and terminal run as (ADR 0058 §4): what
 * controlling the desktop or opening the terminal gives. In system mode each agent is its own user: the org's
 * admins (`control_computers`) and the agent's owner (with `own_computers`); while that user holds the owner's
 * sign-in (`signIn`, ADR 0059 §8), only those admins who also manage agents (`manages`), who could read that sign-in
 * there. Otherwise every agent is the runner's own user, which holds every agent's folder, the computer's sign-ins
 * and its token: only the person who paired the computer (with `own_computers`), and nobody on one nobody paired.
 */
export function drivesComputer(
  machine: Pick<MachineRow, "pairedByUserId" | "executors">,
  person: DrivingPerson,
  signIn = false,
) {
  return driveRefusal(machine, person, signIn) === null;
}

/**
 * Why a person may not drive the computer (`drivesComputer`), null when they may: `pairer` (not the person who
 * paired a computer outside system mode), `owner_plan` (an admin who doesn't manage agents while the agent's user
 * holds its owner's sign-in), `role` (their roles give them the agents' browsers but not the whole computer here),
 * `not_allowed` (neither an admin nor the agent's owner).
 */
export type DriveRefusal = "pairer" | "owner_plan" | "role" | "not_allowed";
export interface DrivingPerson {
  userId: string;
  /** `control_computers`. */
  admin: boolean;
  /** `own_computers`: the whole computer of an agent they own, or of one they paired. */
  own: boolean;
  owner: boolean;
  /** Manages the agent (`managesAgent`, ADR 0085 addendum of 2026-11-17): drives it on its owner's plan too. */
  manages?: boolean;
  /** `control_browsers`: told `role` rather than `not_allowed`. */
  browsers?: boolean;
}
export function driveRefusal(
  machine: Pick<MachineRow, "pairedByUserId" | "executors">,
  person: DrivingPerson,
  signIn = false,
): DriveRefusal | null {
  if (machine.executors?.mode !== "system") {
    if (machine.pairedByUserId !== person.userId) return "pairer";
    return person.own ? null : "role";
  }
  if (person.owner && person.own) return null;
  if (!person.admin) return person.owner || person.browsers ? "role" : "not_allowed";
  return signIn && !person.manages ? "owner_plan" : null;
}

/**
 * The computers a person connected in these workspaces that leave with them: every one, a system-mode server too (it
 * runs on hardware they control), unless an admin marked it the workspace's (`belongs_to_workspace`).
 */
export async function personalMachines(db: Executor, userId: string, orgIds: string[]) {
  if (orgIds.length === 0) return [];
  return db
    .select({ id: machines.id, orgId: machines.orgId, name: machines.name, kind: machines.kind })
    .from(machines)
    .where(
      and(
        inArray(machines.orgId, orgIds),
        eq(machines.pairedByUserId, userId),
        eq(machines.kind, "connected"),
        eq(machines.belongsToWorkspace, false),
        isNull(machines.deletedAt),
      ),
    )
    .orderBy(machines.createdAt);
}

/** The computer of an agent that the person may drive (`drivesComputer`); refused otherwise. */
export async function requireComputerDriver(
  db: Database,
  userId: string,
  orgId: string,
  agentId: string,
  shared = false,
): Promise<MachineRow> {
  const { machine, refusal } = await computerDriving(db, userId, orgId, agentId, shared);
  if (refusal) {
    throw new ForbiddenError(
      refusal === "pairer"
        ? "Only the person who connected this computer can use it as the agent"
        : refusal === "owner_plan"
          ? "Only the agent's owner and admins who manage agents can use its computer as the agent while it thinks with the owner's plan"
          : refusal === "role"
            ? "Your roles give you the agents' browsers, not their whole computer"
            : "Only admins and the agent's owner can use its computer as the agent",
    );
  }
  return machine;
}

/**
 * The agent's computer and why this person may not drive it (`driveRefusal`), null when they may. `shared`: the right
 * hand's shared seat (ADR 0175) is meant, not the person's own; it means nothing for any other agent.
 */
export async function computerDriving(db: Database, userId: string, orgId: string, agentId: string, shared = false) {
  const membership = await requireActiveMembership(db, userId, orgId);
  const [agent] = await db
    .select({
      machineId: agents.machineId,
      account: agents.brainAccountId,
      builtin: agents.builtin,
      ...REACH_COLUMNS,
    })
    .from(agents)
    .where(and(eq(agents.id, agentId), eq(agents.orgId, orgId)));
  if (!agent) throw new NotFoundError("Agent not found");
  // The right hand's computer is each person's own seat on the workspace's (ADR 0175): theirs to drive with the role
  // key that gives a person their own agents' computers, and reached only as themselves (`viewerScope`). Where every
  // agent there is one OS user, driving a seat is driving that user, which reads every other seat and agent: the rule
  // of any agent's there (`driveRefusal`), so only who connected the computer.
  const home = isRightHand(agent) ? (await seatPlaceOf(db, orgId, shared ? SHARED_SEAT : userId)).machineId : null;
  const machineId = home ?? agent.machineId;
  const machine = machineId ? await getMachine(db, orgId, machineId) : null;
  if (!machine) throw new NotFoundError("This agent has no computer");
  if (home && !shared && !oneUserComputer(machine)) {
    const keyed = can(membership, "own_computers") || can(membership, "control_computers");
    return { machine, refusal: keyed ? null : ("role" as const) };
  }
  const person = {
    userId,
    admin: can(membership, "control_computers"),
    own: can(membership, "own_computers"),
    owner: ownsAgent(agent, userId, membership.roleIds),
    manages: managesAgent(agent, userId, membership),
    browsers: can(membership, "control_browsers"),
  };
  // The shared seat is driven like any agent's computer, by the rule above. Its OS user never holds a plan's sign-in:
  // the right hand thinks as another user (ADR 0137 §4).
  return { machine, refusal: driveRefusal(machine, person, !home && lentAccount(agent) !== null) };
}

/** Whether this person may drive the agent's computer now (`computerDriving`); false where it has none. */
export const mayDriveComputer = (db: Database, userId: string, orgId: string, agentId: string, shared = false) =>
  computerDriving(db, userId, orgId, agentId, shared).then(
    (d) => d.refusal === null,
    () => false,
  );

/**
 * Who an agent asks for help on its desktop: only people who may drive its computer. Its owner when they may,
 * else everyone who may (the person who paired it; the admins in system mode). Empty: nobody here may. For the right
 * hand it is its shared seat's drivers (`computerDriving` with `shared`): a person's own seat asks only that person.
 */
export async function computerDrivers(db: Database, orgId: string, agentId: string): Promise<string[]> {
  const [agent] = await db
    .select({
      machineId: agents.machineId,
      ownerUserId: agents.ownerUserId,
      ownerRoleId: agents.ownerRoleId,
      brain: agents.brain,
      account: agents.brainAccountId,
      builtin: agents.builtin,
    })
    .from(agents)
    .where(and(eq(agents.id, agentId), eq(agents.orgId, orgId)));
  const home = isRightHand(agent) ? await workspaceHomeId(db, orgId) : null;
  const machineId = home ?? agent?.machineId;
  const machine = machineId ? await getMachine(db, orgId, machineId) : null;
  if (!agent || !machine) return [];
  const signIn = !home && lentAccount(agent) !== null;
  // Its owner, or whoever holds its owner role now (ADR 0085, addendum of 2026-11-21), as `computerDriving` reads it.
  const owners = await agentOwnerIds(db, orgId, agent);
  const named = [...owners, machine.pairedByUserId].filter((id): id is string => !!id);
  // Who may drive it (`control_computers`, `own_computers`, ADR 0085), read once per member, and the people named above;
  // `manages`: who manages this agent (`managesAgentSql`, ADR 0085 addendum of 2026-11-17).
  const everyone = await db
    .select({
      userId: organizationMembers.userId,
      admin: maySql(orgId, organizationMembers.userId, "control_computers"),
      own: maySql(orgId, organizationMembers.userId, "own_computers"),
      manages: sql<boolean>`exists (select 1 from ${agents} ag where ag.id = ${agentId}::uuid
        and ag.org_id = ${orgId}::uuid and ${managesAgentSql("ag", sql`${organizationMembers.userId}`)})`,
    })
    .from(organizationMembers)
    .where(eq(organizationMembers.orgId, orgId))
    .orderBy(organizationMembers.createdAt);
  const members = everyone.filter((m) => m.admin || named.includes(m.userId));
  const drivers = members
    .filter((m) => drivesComputer(machine, { ...m, owner: owners.includes(m.userId) }, signIn))
    .map((m) => m.userId);
  const ownersDriving = drivers.filter((id) => owners.includes(id));
  return ownersDriving.length > 0 ? ownersDriving : drivers;
}

/** How long a computer is said to go out through a lent one after it last did (ADR 0237). */
export const EGRESS_VIA_SHOWN_MS = 5 * 60_000;

/** A borrowing computer's last lent connection, while recent: whose computer carries its web traffic now. */
export function egressViaNow(via: { machineId: string; at: string } | null | undefined, now = new Date()) {
  return via && now.getTime() - Date.parse(via.at) < EGRESS_VIA_SHOWN_MS ? via.machineId : null;
}

/** How long the computers that borrowed say that the removal of the one lent "only" ended it. */
const ONLY_ENDED_SHOWN_MS = 7 * 24 * 60 * 60_000;

let lendingOnThisServer = false;

/**
 * ADR 0237 on a self-hosted server (set once at boot: every server but one whose computers a provisioner makes,
 * `MACHINE_PROVISIONING=external`): people's computers lend their internet to this server's own computer, to
 * computers marked the workspace's that don't lend, and to the server's own reads of web pages for agents. Off, only
 * the workspace's managed computer borrows.
 */
export function setServerLending(on: boolean) {
  lendingOnThisServer = on;
}

export const serverLending = () => lendingOnThisServer;

type LendingFacts = Pick<MachineRow, "kind" | "os" | "protocol"> & { executors?: { app?: true } | null };

/**
 * ADR 0237: a connected computer that is a server rather than a person's desktop: a Linux runner the agentes.chat app
 * doesn't run (a Terminal install on a VPS or a server-room box). Where this server lends, it borrows by default.
 */
export const serverBox = (m: LendingFacts) => m.kind === "connected" && m.os === "linux" && !runByApp(m);

/**
 * Whether a computer goes out through a lending one (ADR 0237): the workspace's managed computer, and, where the
 * server lends (`serverLending`), this server's own computer and, with its own switch off, one marked the workspace's
 * or a server box (`serverBox`). A lending computer never borrows (its switch is on), nor does a person's own desktop
 * that doesn't lend.
 */
export function borrowsInternet(m: LendingFacts & Pick<MachineRow, "belongsToWorkspace" | "egressShare">): boolean {
  if (m.kind === "managed") return true;
  if (!lendingOnThisServer) return false;
  if (m.kind === "host") return true;
  return m.kind === "connected" && !m.egressShare && (m.belongsToWorkspace || serverBox(m));
}

/**
 * ADR 0237, at a connected computer's hello where this server lends: a server box whose switch its owner never turned
 * on (`egress_share_at` null) has it turned off, so it borrows instead of lending. A newly paired one and one paired
 * before alike; once off it stays as the owner sets it.
 */
export const lendsOffAtHello = (m: LendingFacts & Pick<MachineRow, "egressShare" | "egressShareAt">) =>
  lendingOnThisServer && m.egressShare && m.egressShareAt === null && serverBox(m);

/**
 * Whether `orgId`'s agents use only a lending computer's internet (ADR 0237, amendment 2026-11-27 c): a person's
 * computer that lends it has "Use only this computer's internet" on.
 */
export async function usesOnlyLent(db: Executor, orgId: string): Promise<boolean> {
  return (await onlyLenders(db, orgId)).length > 0;
}

/** The computers `orgId` is lent "only" (`usesOnlyLent`), the newest pick first. */
const onlyLenders = (db: Executor, orgId: string) =>
  db
    .select({
      id: machines.id,
      name: machines.name,
      stalledAt: machines.egressStalledAt,
      paused: machines.paused,
      pausedUntil: machines.pausedUntil,
      lastSeenAt: machines.lastSeenAt,
      pairedByUserId: machines.pairedByUserId,
    })
    .from(machines)
    .where(
      and(
        eq(machines.orgId, orgId),
        eq(machines.kind, "connected"),
        eq(machines.egressShare, true),
        eq(machines.egressOnly, true),
        gte(machines.protocol, EGRESS_SHARE_PROTOCOL),
        isNull(machines.deletedAt),
      ),
    )
    .orderBy(desc(sql`coalesce(${machines.egressShareAt}, ${machines.createdAt})`));

const noInternetOf = (cause: string | undefined): "own" | "ours" | null =>
  cause === "own" || cause === "ours" ? cause : null;

/**
 * The computer `orgId`'s agents use only the internet of (`usesOnlyLent`), while none such carries: offline or paused
 * (a paused one lends nothing, the server passes it over, as the apps say in `machineViews`), or online with its lent
 * connections failing (`stalled`, `egress_stalled_at`). They have no internet now. Null otherwise. `since`: when it
 * stopped carrying (its stall, else when it was last seen), `pairedByUserId`: whose it is.
 */
export async function lentOnlyOffline(
  deps: { db: Executor; machines?: { status(machineId: string): Promise<{ online: boolean } | null> } },
  orgId: string,
): Promise<{
  machineId: string;
  name: string;
  stalled: boolean;
  since: Date | null;
  pairedByUserId: string | null;
} | null> {
  const rows = await onlyLenders(deps.db, orgId);
  const [first] = rows;
  if (!first || !deps.machines) return null;
  const online = await Promise.all(rows.map((r) => deps.machines?.status(r.id).catch(() => null)));
  const up = rows.map((r, i) => online[i]?.online === true && !machinePause(r));
  if (rows.some((r, i) => up[i] && !r.stalledAt)) return null;
  const stalled = rows.find((_r, i) => up[i]);
  const shown = stalled ?? first;
  return {
    machineId: shown.id,
    name: shown.name,
    stalled: stalled !== undefined,
    since: (stalled ? shown.stalledAt : shown.lastSeenAt) ?? null,
    pairedByUserId: shown.pairedByUserId,
  };
}

/**
 * What an agent reads when nothing reaches the internet because the computer it is lent "only" doesn't carry it:
 * offline, or online but passing nothing on (`stalled`).
 */
export const lentOfflineText = (name: string, stalled = false) =>
  `No internet: ${name} ${stalled ? "is online but doesn't pass its connection on" : "is offline"}, and this workspace's agents use only its internet ("Use only this computer's internet" on its page). Nothing reaches the internet until it ${stalled ? "carries connections again" : "is back online"}.`;

/**
 * The workspace's computer's observed way out, its country kept only when it was seen on the route its agents take
 * now: through the lent computer since that one began carrying them, or the usual way while none is online to lend.
 * Otherwise the flag would be the last route's (the Cloud's own exit) until the next observation comes in.
 */
export function egressOnRoute(m: Pick<MachineRow, "egress" | "egressVia">, lenderOnline: boolean, now = new Date()) {
  const e = m.egress?.ip ? { ...m.egress, ip: m.egress.ip } : null;
  if (!e?.country) return e;
  const via = egressViaNow(m.egressVia, now) ? m.egressVia : null;
  const onRoute = via ? !via.since || e.at >= via.since : !lenderOnline;
  return onRoute ? e : { ip: e.ip, at: e.at };
}

/**
 * What each agent keeps on a computer's disk as one person may see it: only the agents shown to them there, and the
 * right hand's seats added up under its own id, so no seat's (one person's) figure goes out.
 */
function diskByAgent(
  gb: Record<string, number>,
  shown: ReadonlySet<string>,
  seats: ReadonlySet<string>,
  rightHandId: string | undefined,
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [id, n] of Object.entries(gb)) {
    const as = seats.has(id) || id === rightHandId ? rightHandId : shown.has(id) ? id : undefined;
    if (as) out[as] = Math.round(((out[as] ?? 0) + n) * 10) / 10;
  }
  return out;
}

/**
 * The machines of an org as one person sees them: every member sees them;
 * the workspace path, the access report and a connected computer's details (host name, model, versions, when it was
 * last seen) only admins and the pairer. How a program's fetch stands (`cliFetch`, `cliFetchable`) is everyone's: it
 * is what an agent's owner waits on or asks for there, and `machine.updated` says it to every member.
 */
async function machineViews(db: Database, actorId: string, orgId: string, only?: string, now = new Date()) {
  const membership = await requirePermission(db, actorId, orgId, "read");
  const admin = can(membership, "configure");
  const rows = await db
    .select({ machine: machines, pairedByName: users.name })
    .from(machines)
    .leftJoin(users, eq(users.id, machines.pairedByUserId))
    .where(and(eq(machines.orgId, orgId), isNull(machines.deletedAt), ...(only ? [eq(machines.id, only)] : [])))
    .orderBy(machines.createdAt);
  const ids = rows.map((r) => r.machine.id);
  const pausers = await pauserNames(
    db,
    orgId,
    rows.flatMap((r) => (r.machine.pausedByUserId ? [r.machine.pausedByUserId] : [])),
  );
  const using = ids.length
    ? await db
        .select({
          id: agents.id,
          name: agents.name,
          handle: agents.handle,
          machineId: agents.machineId,
          listed: listsAgentSql("agents", sql`${actorId}::text`, membership),
        })
        .from(agents)
        .where(and(eq(agents.orgId, orgId), inArray(agents.machineId, ids), isNull(agents.archivedAt)))
        // The agents' order everywhere else (the sidebar, the team): who came first.
        .orderBy(agents.createdAt)
    : [];
  // The right hand uses the workspace's own computer, as each person's own seat there and a shared one (ADR 0175):
  // listed on the computer the viewer's own place is on (theirs when they picked one they connected), so the apps
  // show whoever looks their own.
  const home = await workspaceHomeId(db, orgId);
  const homeRow = rows.find((r) => r.machine.id === home)?.machine;
  const placeId = (await seatPlaceOf(db, orgId, actorId)).machineId;
  const placeRow = rows.find((r) => r.machine.id === placeId)?.machine;
  // A seat's home is measured under the seat's id (`diskAgents`): the disk counts it as the right hand's.
  const seatIds = new Set(
    rows.some(({ machine: m }) => m.load?.diskAgents)
      ? (
          await db
            .select({ id: schema.rightHandSeats.id })
            .from(schema.rightHandSeats)
            .where(eq(schema.rightHandSeats.orgId, orgId))
        ).map((s) => s.id)
      : [],
  );
  const [rightHand] =
    homeRow || placeRow || seatIds.size > 0
      ? await db
          .select({ id: agents.id, name: agents.name, handle: agents.handle, owner: agents.ownerUserId })
          .from(agents)
          .where(and(eq(agents.orgId, orgId), eq(agents.builtin, RIGHT_HAND), isNull(agents.archivedAt)))
      : [];
  if (rightHand && placeRow) using.push({ ...rightHand, machineId: placeRow.id, listed: true });
  // Its shared seat there is opened like any agent's computer, by the admins of computers and its owner
  // (`computerDriving` with `shared`): only they are shown it.
  const sharedSeat =
    rightHand && homeRow && (can(membership, "control_computers") || rightHand.owner === actorId)
      ? { machineId: homeRow.id, agentId: rightHand.id }
      : null;
  // A person's computer online to lend its internet (ADR 0237): the agents' next connections go out through it.
  const lenders = rows.filter(
    ({ machine: r }) => r.kind === "connected" && r.egressShare && r.protocol >= EGRESS_SHARE_PROTOCOL,
  );
  const lends = ({ machine: r }: (typeof rows)[number]) =>
    machineOnline(r, now) && !machinePause(r, now) && r.egressStalledAt === null;
  const lenderOnline = lenders.some(lends);
  // Lent "only" (amendment 2026-11-27 c) and none such lends now: the agents have no internet, and the apps say whose.
  const onlyLenders = lenders.filter((r) => r.machine.egressOnly);
  // One online that passes nothing on is the one to name: it is there, and the reason is its own.
  const onlyLender = onlyLenders.some(lends)
    ? undefined
    : (onlyLenders.filter((r) => machineOnline(r.machine, now)).at(-1) ?? onlyLenders.at(-1));
  // The last one lent "only" was removed, which ended it: said a while, or nobody sees why their address changed.
  const [ended] =
    onlyLenders.length === 0 && rows.some((r) => borrowsInternet(r.machine))
      ? await db
          .select({ name: machines.name, at: machines.deletedAt })
          .from(machines)
          .where(
            and(
              eq(machines.orgId, orgId),
              eq(machines.kind, "connected"),
              eq(machines.egressShare, true),
              eq(machines.egressOnly, true),
              gte(machines.deletedAt, new Date(now.getTime() - ONLY_ENDED_SHOWN_MS)),
            ),
          )
          .orderBy(desc(machines.deletedAt))
          .limit(1)
      : [];
  // Runs waiting on a computer's own internet (`agentsReach`): its page says so.
  const cutOff = await (await import("./agents-reach")).noInternetWaits(db, orgId);
  return rows.map(({ machine: m, pairedByName }) => {
    const mine = m.pairedByUserId === actorId;
    const pause = machinePause(m, now);
    // The workspace's own computer (ADR 0056 §10) is a service people use, not a box they look into.
    const managed = m.kind === "managed";
    const details = admin || mine || managed;
    const online = shownOnline(m, now);
    const viaId = egressViaNow(m.egressVia, now);
    const via = viaId ? rows.find((r) => r.machine.id === viaId) : undefined;
    // A private agent stays out for whom it is unlisted (`listsAgentTo`), but not on the computer of who paired it.
    const shown = using.filter((a) => a.machineId === m.id && (a.listed || mine));
    return {
      id: m.id,
      name: m.name,
      /** `connected` (a person paired it), `host` (the server's own) or `managed` (the workspace's, never removed here). */
      kind: m.kind,
      online,
      offlineCause: offlineCause(m, online),
      /** Offline because the computer was connected to another workspace (ADR 0025), which is never named here. */
      movedAway: !online && m.movedToMachineId !== null,
      /** The workspace's own computer is asleep in standby (ADR 0161) and wakes as it should: nothing is wrong. */
      standby: shownStandby(m, now),
      /** Away for what we do to it (`shownMoving`): apps from before `maintenance` read this alone. */
      moving: shownMoving(m, now),
      /** What we do to the workspace's own computer now (`shownMaintenance`), said instead of offline. */
      maintenance: shownMaintenance(m, now),
      networkTransition: managed ? m.networkTransition : null,
      /** The workspace's own computer's agents wait for their way out, as the operator says: a line, never an error. */
      egressWaiting: managed && machineOnline(m, now) && m.egressWaitingAt !== null,
      egress: managed && machineOnline(m, now) ? egressOnRoute(m, lenderOnline, now) : null,
      /** ADR 0237: the person's computer whose internet this computer's agents' web traffic uses now. */
      egressVia: via ? { machineId: via.machine.id, name: via.machine.name, userName: via.pairedByName } : null,
      /**
       * ADR 0237 amendment 2026-11-27 c, the workspace's own computer: its agents use only this person's computer's
       * internet, and it is offline or paused, so they have none now. Null: they have internet.
       */
      egressOffline:
        managed && onlyLender
          ? {
              machineId: onlyLender.machine.id,
              name: onlyLender.machine.name,
              userName: onlyLender.pairedByName,
              /** Online, but its lent connections fail (`egress_stalled_at`). */
              stalled: machineOnline(onlyLender.machine, now) && onlyLender.machine.egressStalledAt !== null,
              userId: onlyLender.machine.pairedByUserId,
            }
          : null,
      /** The computer it used only the internet of was removed (within `ONLY_ENDED_SHOWN_MS`): it no longer does. */
      egressOnlyEnded: ended?.at && borrowsInternet(m) ? { name: ended.name, at: ended.at.toISOString() } : null,
      /** Its agents wait for its own internet (`agentsReach` `own`, or `ours` on the workspace's computer). */
      noInternet: noInternetOf(cutOff.get(m.id)?.cause),
      lastSeenAt: details ? (m.lastSeenAt?.toISOString() ?? null) : null,
      hostname: managed || !details ? "" : m.hostname,
      os: managed ? "other" : m.os,
      arch: managed || !details ? "" : m.arch,
      /** Its model and kind of box, which the apps draw it by; null: unknown, or the workspace's own. */
      model: managed || !details ? null : knownModel({ hostname: m.hostname, model: m.size?.model }) || null,
      formFactor: managed ? null : (m.size?.formFactor ?? null),
      /** `system`: each agent works as its own OS user (ADR 0057); `single`: all as the runner's user. */
      mode: m.executors?.mode === "system" ? ("system" as const) : ("single" as const),
      runnerVersion: details ? m.runnerVersion : "",
      /** The runner's machine protocol (9+: pause; 10+: access on the machine). */
      protocol: m.protocol,
      /** Its runner is behind this server and how its owner updates it (`runnerUpdateOf`); null: nothing to do. */
      update: runnerUpdateOf(m),
      /** The agentes.chat app runs it, not a Terminal install (`runByApp`); the workspace's own computer: neither. */
      app: !managed && runByApp(m),
      /** Its runner can hold browser profiles (ADR 0110); a system-mode computer has none at all (`mode`). */
      browserProfiles: m.protocol >= BROWSER_PROFILE_PROTOCOL,
      execAllowed: m.execAllowed,
      /** The owner paused it (ADR 0036 §6); `until` null: until they resume; `by`: who did it from the apps. */
      paused: pause
        ? {
            until: pause.until,
            by:
              m.pausedByUserId && pausers.has(m.pausedByUserId)
                ? { id: m.pausedByUserId, name: pausers.get(m.pausedByUserId) ?? "" }
                : null,
          }
        : null,
      /** Its app can be paused from here (`REMOTE_PAUSE_PROTOCOL`); the workspace's own computer never is. */
      remotePause: !managed && m.protocol >= REMOTE_PAUSE_PROTOCOL,
      /** Its tools can be turned on from here by the person who paired it (`ACCESS_ALLOW_PROTOCOL`, ADR 0036 §8). */
      accessAllow: !managed && m.protocol >= ACCESS_ALLOW_PROTOCOL,
      /**
       * Its coding CLIs can be looked for again from here and installed by the person who paired it
       * (`CLI_INSTALL_PROTOCOL`); never the workspace's own computer, which installs them itself.
       */
      cliInstall: !managed && m.protocol >= CLI_INSTALL_PROTOCOL,
      /** A folder can be asked for from here: the agentes.chat app there shows who asks and picks it (`folderPickable`). */
      folderPick: folderPickable(m),
      /** The coding CLIs there that can't start, with their own error line; admins and the pairer only. */
      cliErrors: (admin || mine) && !managed ? (m.executors?.broken ?? null) : null,
      /**
       * ADR 0228 §6: the coding CLIs its runner fetches there (none on the workspace's own computer, nor in system mode
       * before `AGENTS_CLI_PROTOCOL`; in system mode only for agents who reach none), and where each fetch stands
       * (`fetching` with bytes, `ready`, `failed` with why).
       */
      cliFetchable:
        managed || (m.executors?.mode === "system" && m.protocol < AGENTS_CLI_PROTOCOL)
          ? []
          : (m.executors?.copies?.fetchable ?? []),
      cliFetch: managed ? null : (m.executors?.copies?.fetch ?? null),
      /** What holds Codex's commands on a Windows computer (`CODEX_UNELEVATED_PROTOCOL`); null elsewhere or unknown. */
      codexSandbox: details && m.os === "windows" ? (m.executors?.codex?.sandbox ?? null) : null,
      pairedBy: m.pairedByUserId ? { id: m.pairedByUserId, name: pairedByName ?? "" } : null,
      agents: shown.map((a) => ({ id: a.id, name: a.name, handle: a.handle })),
      /**
       * The right hand's id where this computer holds its shared seat (ADR 0175) and this person may open it, as they
       * may any agent's computer here; null otherwise.
       */
      sharedSeatOf: sharedSeat?.machineId === m.id ? sharedSeat.agentId : null,
      /** Shown to admins and the person who paired it only. */
      workspace: (admin || mine) && !managed ? m.workspace : null,
      /** Folders and tools allowed on the machine (protocol 10); admins and the pairer only, null otherwise or unknown. */
      access: admin || mine ? (m.access ?? null) : null,
      /**
       * Its workspace disk and shared folder (ADR 0115) as its runner last measured them; admins and the pairer
       * only, null otherwise or from a runner that doesn't say.
       */
      disk:
        (admin || mine) && m.load?.diskFreeGb !== undefined
          ? {
              freeGb: m.load.diskFreeGb,
              use: m.load.diskUse ?? null,
              sharedGb: m.load.sharedGb ?? null,
              sizeGb: m.load.diskGb ?? null,
              parts: m.load.diskParts ?? null,
              agents: m.load.diskAgents
                ? diskByAgent(m.load.diskAgents, new Set(shown.map((a) => a.id)), seatIds, rightHand?.id)
                : null,
            }
          : null,
      /** Whether the agent browser can run there (protocol 12, ADR 0040); null when its runner doesn't say. */
      browser: m.executors?.browser
        ? {
            available: m.executors.browser.available,
            version: details ? (m.executors.browser.version ?? null) : null,
            chrome: details ? (m.executors.browser.chrome ?? null) : null,
            reason: m.executors.browser.reason ?? null,
            code: m.executors.browser.code ?? null,
            /** No Google Chrome there, nor the runner's Chrome for Testing: its agents' browsers fail (ADR 0133). */
            chromeMissing: m.executors.browser.chromeMissing === true,
            /** `chrome` is the runner's own Chrome for Testing, since the computer has no browser of its own. */
            chromeForTesting: m.executors.browser.chromeForTesting === true,
          }
        : null,
      /** Whether the agents' desktops can run there (protocol 18, ADR 0058); null when its runner doesn't say. */
      desktop: m.executors?.desktop
        ? {
            available: m.executors.desktop.available,
            reason: m.executors.desktop.reason ?? null,
            code: m.executors.desktop.code ?? null,
          }
        : null,
      /** Whether agents can use their desktops there (protocol 21, ADR 0062); null when its runner doesn't say. */
      desktopUse: m.executors?.desktopUse
        ? {
            available: m.executors.desktopUse.available,
            reason: m.executors.desktopUse.reason ?? null,
            code: m.executors.desktopUse.code ?? null,
          }
        : null,
      /** This person may rename, delete or reduce its access. */
      canManage: admin || mine,
      createdAt: m.createdAt.toISOString(),
    };
  });
}

/** `GET …/machines`. */
export function listMachines(db: Database, actorId: string, orgId: string, now = new Date()) {
  return machineViews(db, actorId, orgId, undefined, now);
}

export type MachineView = Awaited<ReturnType<typeof listMachines>>[number];

/** One machine as `actorId` sees it. */
export async function machineView(db: Database, actorId: string, orgId: string, machineId: string) {
  const [view] = await machineViews(db, actorId, orgId, machineId);
  if (!view) throw new NotFoundError("Computer not found", "machine.not_found");
  return view;
}

/**
 * Its size as stored, with a new task limit (`TASK_LIMIT_PROTOCOL`) and room (`TASK_ROOM_PROTOCOL`); a row with no
 * size yet keeps none.
 */
export const withTaskLimit = (maxTasks: number, room?: TaskRoomReport) => {
  const limit = sql`jsonb_set(${machines.size}, '{maxTasks}', to_jsonb(${maxTasks}::int))`;
  return room ? sql`jsonb_set(${limit}, '{room}', ${JSON.stringify(room)}::jsonb)` : limit;
};

/** `size` (the column, or it with a new task limit) with the model and kind of box its runner read after `hello`. */
export const withDevice = (device: ReportedDevice, size: SQL | typeof machines.size = machines.size) =>
  sql`${size} || ${JSON.stringify(device)}::jsonb`;

/** `machine.updated` to every member: what changed (no access details: those are for admins and the pairer). */

export async function publishMachineUpdated(
  pubsub: PubSub | undefined,
  orgId: string,
  machineId: string,
  change: Record<string, unknown>,
) {
  await publishOrgEvent(pubsub, {
    type: "org.broadcast",
    orgId,
    event: { type: "machine.updated", machineId, ...change },
  });
}

/**
 * `PUT …/machines/{machineId}/egress-waiting`: the operator says the workspace's own computer's agents wait for their
 * way out (`egress_waiting_at` keeps the first time), or no longer; its people's apps read it again. Null: the
 * workspace has no such managed computer.
 */
export async function setMachineEgressWaiting(
  deps: { db: Database; pubsub?: PubSub },
  orgId: string,
  machineId: string,
  waiting: boolean,
) {
  const [row] = await deps.db
    .update(machines)
    .set({ egressWaitingAt: waiting ? sql`coalesce(${machines.egressWaitingAt}, now())` : null })
    .where(
      and(
        eq(machines.orgId, orgId),
        eq(machines.id, machineId),
        eq(machines.kind, "managed"),
        isNull(machines.deletedAt),
      ),
    )
    .returning({ id: machines.id });
  if (!row) return null;
  await publishMachineUpdated(deps.pubsub, orgId, machineId, { egressWaiting: waiting });
  // Its way out is back: runs waiting on it as ours (`agentsReach`) go on now, not at their next retry.
  if (!waiting) {
    const { resumeRunsWaitingForMachine } = await import("./run-resume");
    await resumeRunsWaitingForMachine(deps.db, machineId, { pubsub: deps.pubsub }).catch(() => []);
  }
  return { waiting };
}

/** What the operator says it does to the workspace's own computer (`PUT …/maintenance`). */
export interface MaintenanceSaid {
  kind: schema.MaintenanceKind;
  eta?: Date | null;
  detail?: schema.MaintenanceDetail | null;
}

/**
 * `PUT …/machines/{machineId}/maintenance`: the operator says what it does to the workspace's own computer (ADR 0257),
 * or (null) that it is done; its people's apps read it again. Said again with the same kind it keeps its `since` and
 * takes the new time and step; `moving_at` is the latest word, which `MOVING_SHOWN_MS` counts from when there is no
 * `eta`. Null: the workspace has no such managed computer.
 */
export async function setMachineMaintenance(
  deps: { db: Database; pubsub?: PubSub },
  orgId: string,
  machineId: string,
  said: MaintenanceSaid | null,
) {
  const where = and(
    eq(machines.orgId, orgId),
    eq(machines.id, machineId),
    eq(machines.kind, "managed"),
    isNull(machines.deletedAt),
  );
  const [now] = await deps.db
    .select({ movingAt: machines.movingAt, maintenance: machines.maintenance })
    .from(machines)
    .where(where);
  if (!now) return null;
  const was = now.movingAt ? (now.maintenance ?? { kind: "moving", since: now.movingAt.toISOString() }) : null;
  const record: schema.MachineMaintenanceRecord | null = said
    ? {
        kind: said.kind,
        since: was?.kind === said.kind ? was.since : new Date().toISOString(),
        eta: said.eta?.toISOString() ?? null,
        detail: said.detail ?? null,
      }
    : null;
  const [row] = await deps.db
    .update(machines)
    .set({ movingAt: record ? sql`now()` : null, maintenance: record })
    .where(where)
    .returning({ id: machines.id });
  if (!row) return null;
  // `moving`: what apps from before kinds read (they ask for the list again).
  await publishMachineUpdated(deps.pubsub, orgId, machineId, { moving: record !== null, maintenance: record });
  return { maintenance: record };
}

/**
 * `PUT …/machines/{machineId}/moving` (from before kinds): a move said, or that the move ended. Ended, it leaves any
 * other kind in place: a restart said during the move still shows until the computer's hello.
 */
export async function setMachineMoving(
  deps: { db: Database; pubsub?: PubSub },
  orgId: string,
  machineId: string,
  moving: boolean,
) {
  if (!moving) {
    const [row] = await deps.db
      .select({ maintenance: machines.maintenance })
      .from(machines)
      .where(and(eq(machines.orgId, orgId), eq(machines.id, machineId)));
    if (row?.maintenance && row.maintenance.kind !== "moving") return { moving };
  }
  const set = await setMachineMaintenance(deps, orgId, machineId, moving ? { kind: "moving" } : null);
  return set && { moving };
}

/** How many `deletedAgentIds` lists: a computer that misses one only keeps that agent's transcripts. */
const DELETED_AGENTS_LISTED = 500;

/**
 * The org's agents gone for good, the latest first, and the right hand's seats of people who left (ADR 0175). A
 * computer clears what it holds for those it knew, and stops their work.
 */
export async function deletedAgentIds(db: Database, orgId: string): Promise<string[]> {
  const [rows, seats] = await Promise.all([
    db
      .select({ id: agents.id })
      .from(agents)
      .where(and(eq(agents.orgId, orgId), isNotNull(agents.deletedAt)))
      .orderBy(desc(agents.deletedAt))
      .limit(DELETED_AGENTS_LISTED),
    removedSeatIds(db, orgId, DELETED_AGENTS_LISTED),
  ]);
  return [...seats, ...rows.map((a) => a.id)];
}

/** The agents of the org pointed at this machine, as its `agents` frame lists them (protocol 9). */
export async function machineAgents(db: Database, orgId: string, machineId: string): Promise<MachineAgent[]> {
  const rows = await db
    .select({
      id: agents.id,
      handle: agents.handle,
      name: agents.name,
      appearance: agents.appearance,
      brain: agents.brain,
      account: agents.brainAccountId,
      builtin: agents.builtin,
      locale: users.locale,
      accent: organizations.accent,
    })
    .from(agents)
    .innerJoin(organizations, eq(organizations.id, agents.orgId))
    .leftJoin(users, eq(users.id, agents.ownerUserId))
    .where(
      and(
        eq(agents.orgId, orgId),
        isNull(agents.archivedAt),
        // The team's right hand on a plan signed in here (ADR 0137 §1, §11: the workspace's or a person's own): its
        // user holds those sign-ins while it thinks.
        or(
          eq(agents.machineId, machineId),
          and(
            eq(agents.builtin, RIGHT_HAND),
            or(
              sql`exists (select 1 from ${schema.machineAccounts} ma
                where ma.id = ${agents.brainAccountId} and ma.org_id = ${agents.orgId} and ma.machine_id = ${machineId}::uuid)`,
              sql`exists (select 1 from ${schema.rightHandBrains} rb join ${schema.machineAccounts} ma
                on ma.org_id = rb.org_id and ma.id = rb.brain_account_id
                where rb.org_id = ${agents.orgId} and ma.machine_id = ${machineId}::uuid)`,
              sql`exists (select 1 from ${schema.rightHandBrains} rb
                where rb.org_id = ${agents.orgId} and rb.machine_id = ${machineId}::uuid)`,
            ),
          ),
        ),
      ),
    )
    .orderBy(agents.createdAt);
  const personal: { id: string }[] = rows.some((a) => a.builtin === RIGHT_HAND)
    ? await db
        .select({ id: schema.rightHandBrains.brainAccountId })
        .from(schema.rightHandBrains)
        .innerJoin(
          schema.machineAccounts,
          and(
            eq(schema.machineAccounts.orgId, schema.rightHandBrains.orgId),
            eq(schema.machineAccounts.id, schema.rightHandBrains.brainAccountId),
          ),
        )
        .where(and(eq(schema.rightHandBrains.orgId, orgId), eq(schema.machineAccounts.machineId, machineId)))
        .then((rows) => rows.flatMap((r) => (r.id ? [{ id: r.id }] : [])))
    : [];
  const listed = rows.map((a): MachineAgent => {
    const own = a.builtin === RIGHT_HAND ? lentAccount(a) : null;
    const extra = a.builtin === RIGHT_HAND ? [...new Set(personal.map((p) => p.id))].filter((id) => id !== own) : [];
    // The right hand off any workspace plan here thinks only with people's own: the first is its frame's account.
    const account = a.builtin === RIGHT_HAND ? (own ?? extra.shift() ?? null) : lentAccount(a);
    return {
      id: a.id,
      handle: a.handle,
      name: a.name,
      locale: agentLocale(a.locale),
      ...(a.appearance
        ? { look: { color: a.appearance.color, eyes: a.appearance.eyes, accessory: a.appearance.accessory } }
        : {}),
      ...(a.accent ? { accent: a.accent } : {}),
      // System mode keeps an account's folder with this agent's user only while it thinks with it.
      ...(account ? { account } : {}),
      ...(extra.length > 0 ? { accounts: extra } : {}),
      // Where a sandbox of its CLI's own is what holds its turns, a containers service outside it would be a way out.
      ...(a.builtin !== RIGHT_HAND && !isSandboxedBrain(a.brain) ? { containers: true } : {}),
    };
  });
  // The right hand's seats (ADR 0175), each listed like an agent of its own on the computer it sits on: the
  // workspace's own, or a computer its person connected and picked.
  const here = (await seatPlaces(db, orgId)).filter((seat) => seat.place === machineId);
  const rightHand = here.length > 0 ? await rightHandRow(db, orgId) : null;
  if (!rightHand) return listed;
  return [...listed, ...here.map((seat) => seatListed(rightHand, seat))];
}

type RightHandRow = NonNullable<Awaited<ReturnType<typeof rightHandRow>>>;

const agentLocale = (locale: string | null) => appLocale([locale], true) ?? "en";

async function rightHandRow(db: Database, orgId: string) {
  const [row] = await db
    .select({
      handle: agents.handle,
      name: agents.name,
      appearance: agents.appearance,
      accent: organizations.accent,
    })
    .from(agents)
    .innerJoin(organizations, eq(organizations.id, agents.orgId))
    .where(and(eq(agents.orgId, orgId), eq(agents.builtin, RIGHT_HAND), isNull(agents.archivedAt)));
  return row ?? null;
}

/**
 * A seat as the `agents` frame lists it: the right hand's look, whose it is beside its name (`seatName`), the
 * person's language (the shared seat's has none of its own).
 */
const seatListed = (a: RightHandRow, seat: Awaited<ReturnType<typeof seatPlaces>>[number]): MachineAgent => ({
  id: seat.id,
  handle: a.handle,
  name: seatName(a.name, seat),
  locale: agentLocale(seat.locale),
  ...(a.appearance
    ? { look: { color: a.appearance.color, eyes: a.appearance.eyes, accessory: a.appearance.accessory } }
    : {}),
  ...(a.accent ? { accent: a.accent } : {}),
  // Its turns never run there (the locked chat turn is the agent's own), so its containers service is no way out.
  containers: true,
});

/**
 * The agents on the org's machines changed (pointed at or away, renamed, a
 * new look or workspace accent, archived): the replica holding each machine's socket sends its
 * `agents` frame again.
 */
export async function publishMachineAgentsChanged(pubsub: PubSub | undefined, orgId: string) {
  await pubsub?.publish(MACHINE_CONTROL_TOPIC, { type: "machine.agents", orgId }).catch(() => undefined);
}

/** The person who paired it, or an admin (`configure`). */
export async function requireMachineManager(db: Database, actorId: string, orgId: string, machineId: string) {
  const membership = await requirePermission(db, actorId, orgId, "read");
  const machine = await getMachine(db, orgId, machineId);
  if (!machine) throw new NotFoundError("Computer not found", "machine.not_found");
  if (!can(membership, "configure") && machine.pairedByUserId !== actorId) {
    throw new ForbiddenError(
      "Only an admin or the person who connected this computer can change it",
      "machine.forbidden",
    );
  }
  return machine;
}

export async function renameMachine(
  deps: Pick<MachineDeps, "db" | "pubsub">,
  actorId: string,
  orgId: string,
  machineId: string,
  input: { name: string },
) {
  const machine = await requireMachineManager(deps.db, actorId, orgId, machineId);
  const name = cleanMachineName(input.name);
  if (!name) throw new ValidationError("Give the computer a name", "machine.name_required");
  await deps.db.update(machines).set({ name, updatedAt: new Date() }).where(eq(machines.id, machine.id));
  await recordAudit(deps.db, {
    orgId,
    actor: { type: "person", id: actorId },
    action: "machine.renamed",
    target: { type: "machine", id: machine.id },
    details: { from: machine.name, to: name },
  });
  await publishMachineUpdated(deps.pubsub, orgId, machine.id, { name });
  return { id: machine.id, name };
}

/** A person removes a computer (the person who paired it or an admin); the workspace's own computer only goes with its provisioner. */
export async function deleteMachine(
  deps: Pick<MachineDeps, "db" | "pubsub">,
  actorId: string,
  orgId: string,
  machineId: string,
) {
  const machine = await requireMachineManager(deps.db, actorId, orgId, machineId);
  if (machine.kind === "managed") {
    throw new ForbiddenError("This is the workspace's own computer: it can't be removed here", "machine.managed");
  }
  await removeMachine(deps, machine, { type: "person", id: actorId });
}

/**
 * Removes a machine: its token stops working, its socket is closed
 * (`refused: revoked`, on whichever replica holds it), and agents that used
 * it are left with no computer (remembered in `previous_agent_ids`, so
 * reconnecting the same computer gives them back). Soft delete, audited.
 * `also` runs in the same transaction.
 */
export async function removeMachine(
  deps: Pick<MachineDeps, "db" | "pubsub">,
  machine: MachineRow,
  actor: AuditEntry["actor"],
  also?: (tx: Executor) => Promise<unknown>,
) {
  const freed = await deps.db.transaction(async (tx) => {
    const ids = await detachMachine(tx, machine);
    await also?.(tx);
    return ids;
  });
  await announceRemovedMachine(deps, machine, actor, freed);
}

/** `removeMachine`'s writes, in the caller's transaction: the agents it leaves with no computer. */
export async function detachMachine(tx: Executor, machine: Pick<MachineRow, "id" | "orgId" | "kind">) {
  const now = new Date();
  // The right hand's shared seat (ADR 0175) goes with the workspace's own computer: another one starts it anew.
  if ((await workspaceHomeId(tx, machine.orgId)) === machine.id) await removeSeat(tx, machine.orgId, SHARED_SEAT);
  const rows = await tx
    .update(agents)
    // Its accounts (ADR 0041) stay with it: the agents leave them.
    .set({ machineId: null, brainAccountId: null, updatedAt: now })
    .where(and(eq(agents.orgId, machine.orgId), eq(agents.machineId, machine.id)))
    .returning({ id: agents.id });
  // Agents of other computers too: a mission or a run may have taken their browser to this one.
  await tx
    .update(agents)
    .set({ browserMachineId: null })
    .where(and(eq(agents.orgId, machine.orgId), eq(agents.browserMachineId, machine.id)));
  const ids = rows.map((r) => r.id);
  // Remembered so reconnecting this computer gives them back (`confirmDeviceCode`). A connected
  // computer's token hash stays too: a removed row never authenticates (`authenticateMachine`), and
  // the token is how that computer proves it is this machine when it asks to come back
  // (`startDeviceCode`, ADR 0036 §5). The workspace's own computers lose it.
  await tx
    .update(machines)
    .set({
      deletedAt: now,
      ...(machine.kind === "connected" ? {} : { tokenHash: null }),
      online: false,
      connectedReplica: null,
      // A managed computer issued again comes back on this row, not asleep (ADR 0161), its agents waiting for nothing.
      standbyAt: null,
      wakeWantedAt: null,
      egressWaitingAt: null,
      movingAt: null,
      maintenance: null,
      previousAgentIds: ids,
      updatedAt: now,
    })
    .where(eq(machines.id, machine.id));
  // Its phones keep their rows (names, rules) for a host that reports them again.
  await tx
    .update(schema.machinePhones)
    .set({ machineId: null, holder: null, updatedAt: now })
    .where(and(eq(schema.machinePhones.orgId, machine.orgId), eq(schema.machinePhones.machineId, machine.id)));
  return ids;
}

/** After `detachMachine` commits: the audit row, its socket closed wherever it is, and the apps told. */
export async function announceRemovedMachine(
  deps: Pick<MachineDeps, "db" | "pubsub">,
  machine: Pick<MachineRow, "id" | "orgId" | "name">,
  actor: AuditEntry["actor"],
  freed: string[],
) {
  const orgId = machine.orgId;
  for (const agentId of freed) caches.agents.delete(`${orgId}:${agentId}`);
  await recordAudit(deps.db, {
    orgId,
    actor,
    action: "machine.deleted",
    target: { type: "machine", id: machine.id },
    details: { name: machine.name, agents: freed },
  });
  await deps.pubsub
    ?.publish(MACHINE_CONTROL_TOPIC, { type: "machine.revoke", machineId: machine.id })
    .catch(() => undefined);
  await publishOrgEvent(deps.pubsub, {
    type: "org.broadcast",
    orgId,
    event: { type: "machine.deleted", machineId: machine.id },
  });
  for (const agentId of freed) {
    await publishOrgEvent(deps.pubsub, {
      type: "org.broadcast",
      orgId,
      event: { type: "agent.computer", agentId, target: { kind: "none" } },
    });
  }
  // Lazy: usage-pause's graph reaches task-manager while agent-work, which imports this module's graph, is loading.
  const { wakeAgentsBrainWaits } = await import("./usage-pause");
  await wakeAgentsBrainWaits(deps, orgId, freed);
}

/** How long after a computer move its agent's waits are woken (`setAgentComputerTarget`). */
export const TARGET_WAKE_DELAY_MS = 10_000;

/** Which computer an agent uses (`GET …/computer` `target`). */
export type ComputerTarget = { kind: "none" } | { kind: "machine"; machineId: string; name: string; online: boolean };

export async function computerTarget(db: Database, orgId: string, agentId: string): Promise<ComputerTarget> {
  const agent = await getAgent(db, orgId, agentId);
  if (!agent?.machineId) return { kind: "none" };
  const machine = await getMachine(db, orgId, agent.machineId);
  if (!machine) return { kind: "none" };
  return { kind: "machine", machineId: machine.id, name: machine.name, online: shownOnline(machine) };
}

/** Who besides its owner may use a computer they connected, as the right hand's place picker says it. */
export type PlaceAudience = "owner" | "people" | "everyone";

/**
 * Where the viewer's own right hand works (ADR 0175, amendment of 2026-12-02), for its "Computador" row: the place
 * now (`current`, null with none), why it went back to the workspace's (`fallback`, with the computer that was picked),
 * the workspace's computer, and the computers of theirs it may move to, each with who else may use it. `canPick`: their
 * role lets them use their own agents' computers. Nobody reads another person's.
 */
export async function rightHandPlaceView(db: Database, actorId: string, orgId: string) {
  const membership = await requirePermission(db, actorId, orgId, "read");
  const place = await seatPlaceOf(db, orgId, actorId);
  const homeId = await workspaceHomeId(db, orgId);
  const home = homeId ? await getMachine(db, orgId, homeId) : null;
  const theirs = await ownPlaceComputers(db, orgId, actorId);
  const chosen =
    place.fallback && place.chosen
      ? await db.select({ name: machines.name }).from(machines).where(eq(machines.id, place.chosen))
      : [];
  return {
    current: place.machineId ? { machineId: place.machineId, own: place.own } : null,
    fallback: place.fallback ? { reason: place.fallback, name: chosen[0]?.name ?? null } : null,
    workspace: home ? { machineId: home.id, name: home.name, online: shownOnline(home) } : null,
    canPick: can(membership, "own_computers"),
    computers: theirs.map((m) => ({
      machineId: m.id,
      name: m.name,
      os: m.os,
      online: machineOnline(m),
      audience: (m.audienceMode === "people" &&
      m.audienceUserIds.every((id) => id === actorId) &&
      m.audienceRoleIds.length === 0
        ? "owner"
        : m.audienceMode) as PlaceAudience,
    })),
  };
}

export type RightHandPlaceView = Awaited<ReturnType<typeof rightHandPlaceView>>;

/**
 * The viewer puts their own right hand on a computer they connected, or with null back on the workspace's
 * (`setSeatPlace`). Audited; the computers hear who they serve now.
 */
export async function setRightHandPlace(
  deps: Pick<MachineDeps, "db" | "pubsub">,
  actorId: string,
  orgId: string,
  machineId: string | null,
): Promise<RightHandPlaceView> {
  await requirePermission(deps.db, actorId, orgId, "read");
  const before = await seatPlaceOf(deps.db, orgId, actorId);
  await setSeatPlace(deps.db, orgId, actorId, machineId, (org) => publishMachineAgentsChanged(deps.pubsub, org));
  await recordAudit(deps.db, {
    orgId,
    actor: { type: "person", id: actorId },
    action: "right_hand.place",
    target: { type: "machine", id: machineId },
    details: { from: before.own ? before.machineId : null, to: machineId },
  });
  return rightHandPlaceView(deps.db, actorId, orgId);
}

let workspaceComputers = false;

/**
 * With external provisioning (agentes.chat Cloud) the workspace's computer is every agent's home: a computer someone
 * brought is a target an agent names for a call or a task, never where it lives.
 */
export function setWorkspaceComputers(on: boolean) {
  workspaceComputers = on;
}

/** Whether a computer may be an agent's home (`setWorkspaceComputers`). */
export const mayBeHome = (m: Pick<MachineRow, "kind">) => !workspaceComputers || m.kind !== "connected";

/**
 * Why the person can't point the agent at a computer (null: at none), as the error that says so; null: they can. Who
 * manages the agent may give it any; its owner one they connected, or the workspace's own.
 */
export function computerTargetRefusal(
  agent: Agent,
  machine: MachineRow | null,
  actorId: string,
  membership: Membership,
): ForbiddenError | null {
  if (machine && isRightHand(agent))
    return new ForbiddenError(
      "Each person picks where their own right hand works, on its page (PUT …/me/right-hand-place), not here.",
      "agent.right_hand_computer",
    );
  if (machine && !mayBeHome(machine))
    return new ForbiddenError(
      `${machine.name} can't be an agent's computer here: agents live on the workspace computer and use ${machine.name} when they name it.`,
      "device.not_home",
    );
  if (managesAgent(agent, actorId, membership)) return null;
  if (!ownsAgent(agent, actorId, membership.roleIds))
    return new ForbiddenError("Only an admin or the agent's owner can choose its computer", "machine.forbidden");
  // The workspace's own computers (managed, host) are nobody's: any agent of the workspace may use them.
  if (machine && machine.kind === "connected" && machine.pairedByUserId !== actorId)
    return new ForbiddenError(
      "You can only give your agent a computer you connected yourself. Ask an admin for this one.",
      "machine.forbidden",
    );
  return null;
}

/**
 * Points an agent at a connected machine, or at none with null. Who manages it (`managesAgent`, ADR 0085 addendum of
 * 2026-11-17) may; so may the agent's owner when they paired that machine or it is the workspace's own (leaving it with
 * none only needs the owner). Never at a brought computer where workspaces have their own (`mayBeHome`).
 */
export async function setAgentComputerTarget(
  deps: Pick<MachineDeps, "db" | "pubsub">,
  actorId: string,
  orgId: string,
  agentId: string,
  machineId: string | null,
  /** false: the caller moves its waiting runs itself (`moveAgentsFromMachine`), or `setAgentBrain` follows. */
  options: { wakeWaits?: boolean } = {},
): Promise<ComputerTarget & { planDropped?: PlanDropped }> {
  const membership = await requirePermission(deps.db, actorId, orgId, "read");
  const agent = await getAgent(deps.db, orgId, agentId);
  if (!agent || agent.archivedAt) throw new NotFoundError("Agent not found");
  const machine = machineId ? await getMachine(deps.db, orgId, machineId) : null;
  if (machineId && !machine) throw new NotFoundError("Computer not found", "machine.not_found");
  const refused = computerTargetRefusal(agent, machine, actorId, membership);
  if (refused) throw refused;
  const moved = (machine?.id ?? null) !== agent.machineId;
  // An account is a folder on one computer (ADR 0041): on another computer the agent takes the same person's sign-in
  // of the same plan there, else none, and the move says the plan stayed behind.
  const plan = moved && agent.brainAccountId ? await planOnComputer(deps.db, orgId, agent, machine?.id ?? null) : null;
  await deps.db
    .update(agents)
    .set({
      machineId: machine?.id ?? null,
      ...(moved ? { brainAccountId: plan?.accountId ?? null } : {}),
      updatedAt: new Date(),
    })
    .where(and(eq(agents.orgId, orgId), eq(agents.id, agentId)));
  caches.agents.delete(`${orgId}:${agentId}`);
  await recordAudit(deps.db, {
    orgId,
    actor: { type: "person", id: actorId },
    action: "agent.computer_target",
    target: { type: "agent", id: agentId },
    details: { from: agent.machineId, to: machine?.id ?? null, name: machine?.name ?? null },
  });
  const target: ComputerTarget = machine
    ? { kind: "machine", machineId: machine.id, name: machine.name, online: shownOnline(machine) }
    : { kind: "none" };
  await publishOrgEvent(deps.pubsub, {
    type: "org.broadcast",
    orgId,
    event: { type: "agent.computer", agentId, target },
  });
  // The machine it left and the one it joined list their agents again (protocol 9).
  await publishMachineAgentsChanged(deps.pubsub, orgId);
  // Later than at once: an account on the new computer is saved next (`setAgentBrain`), and a run claimed between the
  // two would find no sign-in there. That save's wake shares the job's dedupe key, so the job keeps this later time.
  if (moved && options.wakeWaits !== false) {
    const { wakeAgentsBrainWaits } = await import("./usage-pause");
    await wakeAgentsBrainWaits(deps, orgId, [agentId], { delayMs: TARGET_WAKE_DELAY_MS });
  }
  return plan?.dropped && isComputerBrain(agent.brain) ? { ...target, planDropped: plan.dropped } : target;
}

/** An agent's plan that stayed on the computer it left: its kind, and a coding plan's provider. */
export interface PlanDropped {
  kind: string;
  provider: string | null;
}

/**
 * The account an agent moving to `machineId` keeps thinking with: one on that computer of the same kind and provider,
 * signed in by the same person, active, and free for it (shared, or no other agent's). None: `dropped` says which.
 */
async function planOnComputer(
  db: Database,
  orgId: string,
  agent: { id: string; brainAccountId: string | null },
  machineId: string | null,
): Promise<{ accountId: string | null; dropped?: PlanDropped }> {
  const ma = schema.machineAccounts;
  const [old] = agent.brainAccountId
    ? await db
        .select({ kind: ma.kind, provider: ma.provider, createdBy: ma.createdBy })
        .from(ma)
        .where(and(eq(ma.orgId, orgId), eq(ma.id, agent.brainAccountId)))
    : [];
  if (!old) return { accountId: null };
  const [same] =
    machineId && old.createdBy
      ? await db
          .select({ id: ma.id })
          .from(ma)
          .where(
            and(
              eq(ma.orgId, orgId),
              eq(ma.machineId, machineId),
              eq(ma.kind, old.kind),
              sql`${ma.provider} is not distinct from ${old.provider}`,
              eq(ma.createdBy, old.createdBy),
              eq(ma.status, "active"),
              or(
                eq(ma.shared, true),
                sql`not exists (select 1 from ${agents} a where a.org_id = ${ma.orgId} and a.brain_account_id = ${ma.id}
                      and a.archived_at is null and a.id <> ${agent.id})`,
              ),
            ),
          )
          .orderBy(sql`${ma.lastUsedAt} desc nulls last`)
          .limit(1)
      : [];
  if (same) return { accountId: same.id };
  return { accountId: null, ...(machineId ? { dropped: { kind: old.kind, provider: old.provider } } : {}) };
}
