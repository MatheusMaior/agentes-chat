import { randomBytes, randomInt } from "node:crypto";
import { type MachineOs, MIN_RUNNER_PROTOCOL, type PubSub } from "@agenteschat/adapters";
import { and, count, type Database, type Executor, eq, gt, gte, inArray, isNull, ne, schema } from "@agenteschat/db";
import { recordAudit } from "./audit";
import { caches } from "./cache";
import type { DeviceAudience } from "./devices";
import { ForbiddenError, isUniqueViolation, NotFoundError, ValidationError } from "./errors";
import { publishOrgEvent } from "./events";
import { defaultMachineName, distinctMachineName, hostnameLike, knownModel, machineOwner } from "./machine-names";
import {
  cleanMachineName,
  generateMachineToken,
  MACHINE_CONTROL_TOPIC,
  type MachineRow,
  type MachineView,
  machineView,
  publishMachineAgentsChanged,
  publishMachineUpdated,
  sha256Hex,
} from "./machines";
import { notifyMachineConnected } from "./notification-producers";
import { can, getMembership, requireActiveMembership } from "./organizations";
import { firstIn, productEvent } from "./product-events";
import { closedRefusal } from "./standing";
import { withoutTrailingSlashes } from "./url-text";

const { agents, machineDeviceCodes, machines, organizations, users } = schema;

/**
 * Connecting a computer (ADR 0036 §5): a device-code flow like OAuth's. The
 * computer (the desktop app or `agentes-runner pair`) asks for a code, shows
 * it with a link, and polls; a signed-in person opens the link, compares the
 * code, picks the organization and confirms (or says "it wasn't me"). The
 * machine row is made on confirm, with no token yet; the token is issued to
 * the computer's next poll, exactly once, and only its hash is kept.
 *
 * Against a link sent by someone else (device-code phishing): 10 minutes,
 * single use, the page shows what asked and from roughly where, admins are
 * notified of every new computer, and a new computer gets no agents until
 * someone points one at it.
 *
 * Reconnecting: a computer the server refused (removed, token revoked) asks
 * again with `previousMachineId` and the token it had for that machine
 * (`previousToken`), which proves it is that computer: machine ids are seen by
 * every member, so an id alone would let any computer take over another's row
 * (its permissions and agents). A removed computer's token hash stays on its
 * row for this (`removeMachine`; a removed row never authenticates). Without a
 * matching token, or for the workspace's own computers (`host`, `managed`), the
 * code is an ordinary new computer. When the person confirming picks that
 * machine's organization and may manage it (admin, or who paired it), the
 * same row comes back: same name and permissions, a fresh token, and the
 * agents that used it before its removal get it back. Anything else (other
 * organization, no permission, unknown id) is an ordinary new computer.
 *
 * Moving (ADR 0025, amendment of 2026-11-12: a runner home holds one connection): a computer still connected to one
 * workspace that is confirmed in another leaves the first once it takes its new token. Its old row is marked
 * (`movedToMachineId`), so that workspace says it is connected to another one, and the computer comes back there as
 * that row: holding the new machine's token proves it is the computer that left. The mark goes once it takes its token
 * here.
 */
export type DeviceCodeRow = typeof machineDeviceCodes.$inferSelect;

/** A code lives this long. */
export const DEVICE_CODE_TTL_MS = 10 * 60_000;
/** Seconds the computer waits between polls (`slow_down` when faster). */
export const DEVICE_POLL_INTERVAL_S = 3;
/** Pending codes one address may hold at once. */
export const DEVICE_MAX_PENDING_PER_IP = 10;
/** No letters or digits people confuse (0/O, 1/I/L). */
export const USER_CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export const USER_CODE_LENGTH = 6;

/** Polls this much earlier than the interval still count as on time (network jitter). */
const POLL_SLACK_MS = 750;
const OSES: MachineOs[] = ["linux", "darwin", "windows"];

export interface DeviceDeps {
  db: Database;
  pubsub?: PubSub;
  now?: () => Date;
}

/** One address holds too many pending codes (the route answers 429). */
export class DeviceCodeLimitError extends Error {
  constructor() {
    super("Too many pending connection codes from this address. Wait a few minutes and try again.");
    this.name = "DeviceCodeLimitError";
  }
}

/** `K7Q4ZP`: uniform over the alphabet (`randomInt` has no modulo bias). */
export function generateUserCode() {
  let code = "";
  for (let i = 0; i < USER_CODE_LENGTH; i++) code += USER_CODE_ALPHABET[randomInt(USER_CODE_ALPHABET.length)];
  return code;
}

/** A user code as people may type or paste it (`k7q·4zp`, `K7Q-4ZP`): letters and digits, upper case. */
export const normalizeUserCode = (code: string) => code.toUpperCase().replace(/[^A-Z0-9]/g, "");

/** `K7Q·4ZP`, how both sides show it. */
export const formatUserCode = (code: string) => `${code.slice(0, 3)}·${code.slice(3)}`;

export interface DeviceStartInput {
  name: string;
  os: string;
  arch: string;
  hostname: string;
  version: string;
  /** Its maker's model as the runner read it ("MacBook Pro"); older runners send none. */
  model?: string;
  /** Optional extras a runner may send; copied to the machine (its `hello` updates them anyway). */
  protocol?: number;
  workspace?: string;
  exec?: boolean;
  /** The machine this computer was before (it was refused); see "Reconnecting" above. */
  previousMachineId?: string;
  /** The token this computer had for `previousMachineId`: without it, no reconnect. */
  previousToken?: string;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface DeviceRequester {
  ip: string;
  /** Best effort, from the requesting address ("São Paulo, BR"); absent when unknown. */
  approxLocation?: string | null;
}

const nowOf = (deps: { now?: () => Date }) => deps.now?.() ?? new Date();

/**
 * `POST /api/machines/device` (no session): a new code for the computer.
 * At most `DEVICE_MAX_PENDING_PER_IP` pending codes per address. With `link` (a connect link, `device-links.ts`) the
 * code is that link's organization's and only the link's maker can approve it: nobody can confirm it by typing it.
 */
export async function startDeviceCode(
  deps: DeviceDeps & { publicUrl: string },
  input: DeviceStartInput,
  requester: DeviceRequester,
  link?: { id: string; orgId: string },
) {
  if (input.protocol !== undefined && input.protocol < MIN_RUNNER_PROTOCOL) {
    throw new ValidationError("This version of agentes.chat is too old. Download the latest one.", "machine.outdated");
  }
  const now = nowOf(deps);
  const ip = requester.ip.slice(0, 100);
  const [pending] = await deps.db
    .select({ n: count() })
    .from(machineDeviceCodes)
    .where(
      and(
        eq(machineDeviceCodes.requesterIp, ip),
        eq(machineDeviceCodes.status, "pending"),
        gt(machineDeviceCodes.expiresAt, now),
      ),
    );
  if (Number(pending?.n ?? 0) >= DEVICE_MAX_PENDING_PER_IP) throw new DeviceCodeLimitError();
  const previousMachineId = await provenPreviousMachine(deps.db, input);
  const deviceCode = randomBytes(32).toString("base64url");
  const expiresAt = new Date(now.getTime() + DEVICE_CODE_TTL_MS);
  for (let attempt = 0; ; attempt++) {
    const userCode = generateUserCode();
    try {
      await deps.db.insert(machineDeviceCodes).values({
        deviceCodeHash: sha256Hex(deviceCode),
        userCode,
        name: cleanMachineName(input.name),
        os: OSES.find((o) => o === input.os) ?? "other",
        arch: input.arch.slice(0, 40),
        hostname: input.hostname.slice(0, 200),
        model: (input.model ?? "").slice(0, 100),
        runnerVersion: input.version.slice(0, 40),
        ...(input.protocol !== undefined ? { protocol: input.protocol } : {}),
        ...(input.workspace !== undefined ? { workspace: input.workspace.slice(0, 500) } : {}),
        ...(input.exec !== undefined ? { execAllowed: input.exec } : {}),
        ...(previousMachineId ? { previousMachineId } : {}),
        ...(link ? { orgId: link.orgId, linkId: link.id } : {}),
        requesterIp: ip,
        approxLocation: requester.approxLocation?.slice(0, 120) || null,
        expiresAt,
        createdAt: now,
      });
      const base = withoutTrailingSlashes(deps.publicUrl);
      return {
        deviceCode,
        userCode,
        verificationUrl: `${base}/conectar?code=${userCode}`,
        expiresIn: DEVICE_CODE_TTL_MS / 1000,
        interval: DEVICE_POLL_INTERVAL_S,
      };
    } catch (error) {
      // Another pending code has the same user code (rare): draw again.
      if (!isUniqueViolation(error) || attempt >= 4) throw error;
    }
  }
}

/**
 * The machine a code may ask to come back as: only one whose token the
 * computer still holds (the hash stays on a removed row, see "Reconnecting"),
 * and only a computer someone connected (`connected`), never the server's own
 * (`host`) or the workspace's provisioned one (`managed`). Null otherwise.
 */
async function provenPreviousMachine(db: Database, input: DeviceStartInput): Promise<string | null> {
  const id = input.previousMachineId;
  const token = input.previousToken;
  if (!id || !UUID_RE.test(id) || !token) return null;
  const [machine] = await db
    .select({ id: machines.id })
    .from(machines)
    .where(
      and(eq(machines.id, id.toLowerCase()), eq(machines.kind, "connected"), eq(machines.tokenHash, sha256Hex(token))),
    );
  return machine?.id ?? null;
}

export type DeviceTokenError = "authorization_pending" | "slow_down" | "access_denied" | "expired_token";

export type DeviceTokenResult =
  | {
      ok: true;
      token: string;
      machineId: string;
      name: string;
      org: { id: string; name: string };
      /** Who may use it, as it joined, and the name of whoever connected it: the computer says so when it connects. */
      audience: DeviceAudience["mode"];
      owner: string | null;
    }
  | { ok: false; error: DeviceTokenError };

/**
 * `POST /api/machines/device/token` (no session): the computer's poll.
 * Pending until confirmed (`slow_down` when polled faster than the
 * interval), `access_denied` after "it wasn't me", `expired_token` after 10
 * minutes or once the token was taken. Confirmed: the machine's token, once.
 */
export async function pollDeviceToken(deps: DeviceDeps, deviceCode: string): Promise<DeviceTokenResult> {
  const now = nowOf(deps);
  const [row] = await deps.db
    .select()
    .from(machineDeviceCodes)
    .where(eq(machineDeviceCodes.deviceCodeHash, sha256Hex(deviceCode)));
  if (!row) return { ok: false, error: "expired_token" };
  if (row.status === "denied") return { ok: false, error: "access_denied" };
  if (row.status === "redeemed") return { ok: false, error: "expired_token" };
  if (row.expiresAt.getTime() <= now.getTime()) {
    // Confirmed but never collected: the machine made on confirm can't ever connect.
    // A reconnected machine stays (offline, no token): it has agents and permissions to keep.
    if (row.status === "confirmed" && row.machineId && row.machineId !== row.previousMachineId) {
      await dropUncollected(deps, row, now);
    }
    return { ok: false, error: "expired_token" };
  }
  if (row.status === "pending") {
    const early =
      row.lastPolledAt !== null &&
      now.getTime() - row.lastPolledAt.getTime() < DEVICE_POLL_INTERVAL_S * 1000 - POLL_SLACK_MS;
    await deps.db
      .update(machineDeviceCodes)
      .set({ lastPolledAt: now })
      .where(eq(machineDeviceCodes.id, row.id))
      .catch(() => undefined);
    return { ok: false, error: early ? "slow_down" : "authorization_pending" };
  }
  // Confirmed: the token goes out once (two polls racing: one wins).
  const token = generateMachineToken();
  const issued = await deps.db.transaction(async (tx) => {
    const [claimed] = await tx
      .update(machineDeviceCodes)
      .set({ status: "redeemed", lastPolledAt: now })
      .where(and(eq(machineDeviceCodes.id, row.id), eq(machineDeviceCodes.status, "confirmed")))
      .returning();
    if (!claimed?.machineId || !claimed.orgId) return null;
    const [machine] = await tx
      .update(machines)
      .set({ tokenHash: sha256Hex(token), movedToMachineId: null, updatedAt: now })
      .where(and(eq(machines.id, claimed.machineId), eq(machines.orgId, claimed.orgId), isNull(machines.deletedAt)))
      .returning();
    // Removed on the site before the computer collected it.
    if (!machine) return null;
    // The computer left the workspace it was connected to: that one says so (see "Moving" above).
    let left: { id: string; orgId: string } | undefined;
    if (claimed.previousMachineId && claimed.previousMachineId !== machine.id) {
      // Rows it left before follow it (moves in a chain), so each workspace can still bring it back; one in the
      // workspace it joins now is not elsewhere any more.
      await tx
        .update(machines)
        .set({ movedToMachineId: machine.id })
        .where(and(eq(machines.movedToMachineId, claimed.previousMachineId), ne(machines.orgId, machine.orgId)));
      await tx
        .update(machines)
        .set({ movedToMachineId: null })
        .where(and(eq(machines.movedToMachineId, claimed.previousMachineId), eq(machines.orgId, machine.orgId)));
      [left] = await tx
        .update(machines)
        .set({ movedToMachineId: machine.id, updatedAt: now })
        .where(
          and(
            eq(machines.id, claimed.previousMachineId),
            ne(machines.orgId, machine.orgId),
            isNull(machines.deletedAt),
          ),
        )
        .returning({ id: machines.id, orgId: machines.orgId });
    }
    const [org] = await tx
      .select({ id: organizations.id, name: organizations.name })
      .from(organizations)
      .where(eq(organizations.id, machine.orgId));
    const [owner] = machine.pairedByUserId
      ? await tx.select({ name: users.name }).from(users).where(eq(users.id, machine.pairedByUserId))
      : [];
    return { machine, org: org ?? { id: machine.orgId, name: "" }, owner: owner?.name ?? null, left };
  });
  if (!issued) return { ok: false, error: "expired_token" };
  if (issued.left) await publishMachineUpdated(deps.pubsub, issued.left.orgId, issued.left.id, { movedAway: true });
  await recordAudit(deps.db, {
    orgId: issued.machine.orgId,
    // Nobody confirmed a code the operator's provisioner issued (ADR 0056 §10).
    actor: row.confirmedByUserId ? { type: "person", id: row.confirmedByUserId } : { type: "system", id: null },
    action: "machine.paired",
    target: { type: "machine", id: issued.machine.id },
    details: { name: issued.machine.name, hostname: issued.machine.hostname, os: issued.machine.os },
  });
  return {
    ok: true,
    token,
    machineId: issued.machine.id,
    name: issued.machine.name,
    org: issued.org,
    audience: issued.machine.audienceMode,
    owner: issued.owner,
  };
}

/** A machine whose code expired before the computer took its token: removed (it has no token to connect with). */
async function dropUncollected(deps: DeviceDeps, row: DeviceCodeRow, now: Date) {
  if (!row.machineId || !row.orgId) return;
  const [dropped] = await deps.db
    .update(machines)
    .set({ deletedAt: now, updatedAt: now })
    .where(
      and(
        eq(machines.id, row.machineId),
        eq(machines.orgId, row.orgId),
        isNull(machines.tokenHash),
        isNull(machines.deletedAt),
        // Made on this code's confirm: one that came back (a moved computer's old row) predates the code.
        gte(machines.createdAt, row.createdAt),
      ),
    )
    .returning({ id: machines.id });
  if (!dropped) return;
  await deps.pubsub
    ?.publish(MACHINE_CONTROL_TOPIC, { type: "machine.revoke", machineId: dropped.id })
    .catch(() => undefined);
  await publishOrgEvent(deps.pubsub, {
    type: "org.broadcast",
    orgId: row.orgId,
    event: { type: "machine.deleted", machineId: row.machineId },
  });
}

/** A pending, unexpired code by what the person typed or followed; null otherwise. A connect link's never is. */
async function pendingCode(db: Database, userCode: string, now: Date) {
  const code = normalizeUserCode(userCode);
  if (code.length !== USER_CODE_LENGTH) return null;
  const [row] = await db
    .select()
    .from(machineDeviceCodes)
    .where(
      and(
        eq(machineDeviceCodes.userCode, code),
        eq(machineDeviceCodes.status, "pending"),
        gt(machineDeviceCodes.expiresAt, now),
        isNull(machineDeviceCodes.linkId),
      ),
    );
  return row ?? null;
}

const notFound = () =>
  new NotFoundError("This code is unknown or expired. Start again on the computer.", "machine.device_not_found");

/**
 * What the confirm page shows (`GET /api/app/machines/device/{userCode}`), for
 * any signed-in person. `reconnect` only when the code asks to come back as a
 * machine this person may manage (others see an ordinary new computer).
 */
export async function getDeviceCode(deps: DeviceDeps, userCode: string, actorId?: string) {
  const row = await pendingCode(deps.db, userCode, nowOf(deps));
  if (!row) throw notFound();
  const base = { ...deviceCodeView(row), name: await suggestedName(deps.db, row, actorId) };
  if (!actorId || !row.previousMachineId) return base;
  const [current] = await deps.db
    .select({ orgId: machines.orgId, deletedAt: machines.deletedAt })
    .from(machines)
    .where(eq(machines.id, row.previousMachineId));
  // Still connected to a workspace: confirming it in another takes it from there. Which one is said only to a member.
  const view: DeviceCodeView =
    current && !current.deletedAt
      ? {
          ...base,
          connected: { orgId: (await getMembership(deps.db, actorId, current.orgId)) ? current.orgId : null },
        }
      : base;
  // Coming back where it left (a row marked moved to it, one this person may manage) wins over staying where it is now.
  let target: Awaited<ReturnType<typeof reconnectTarget>> = null;
  for (const id of await movedBackRows(deps.db, row.previousMachineId)) {
    target = await reconnectTarget(deps.db, actorId, id);
    if (target) break;
  }
  target ??= await reconnectTarget(deps.db, actorId, row.previousMachineId);
  if (!target) return view;
  const { machine, orgName } = target;
  return { ...view, reconnect: { machineId: machine.id, name: machine.name, orgId: machine.orgId, orgName } };
}

/** The rows a computer left for `machineId` (`movedToMachineId`), in `orgId` when given. */
async function movedBackRows(db: Database, machineId: string, orgId?: string): Promise<string[]> {
  const rows = await db
    .select({ id: machines.id })
    .from(machines)
    .where(
      and(
        eq(machines.movedToMachineId, machineId),
        isNull(machines.deletedAt),
        ...(orgId ? [eq(machines.orgId, orgId)] : []),
      ),
    )
    .orderBy(machines.updatedAt);
  return rows.map((r) => r.id);
}

/**
 * The machine a code asks to come back as, when `actorId` may manage it: a
 * member of its organization who can post and is an admin (`configure`) or
 * paired it. Removed machines count (that is the point). Null otherwise.
 */
async function reconnectTarget(
  db: Database,
  actorId: string,
  machineId: string,
  orgId?: string,
): Promise<{ machine: MachineRow; orgName: string } | null> {
  const [machine] = await db
    .select()
    .from(machines)
    .where(and(eq(machines.id, machineId), ...(orgId ? [eq(machines.orgId, orgId)] : [])));
  // Only a computer someone connected: the workspace's own (`managed`, its provisioner's code) and the
  // server's own (`host`, its sync) never come back as someone's computer.
  if (machine?.kind !== "connected") return null;
  const member = await getMembership(db, actorId, machine.orgId);
  if (!member || closedRefusal(member.standing) || !can(member, "pair_computers")) return null;
  if (!can(member, "configure") && machine.pairedByUserId !== actorId) return null;
  return { machine, orgName: member.orgName };
}

/**
 * The name a computer asking to connect is offered under: the one it was started with (`--name`), else the one
 * `defaultMachineName` makes for `ownerId`, who would connect it.
 */
export async function suggestedName(db: Executor, row: DeviceCodeRow, ownerId: string | null | undefined) {
  const given = cleanMachineName(row.name);
  if (given && !hostnameLike(given, row.hostname)) return given;
  return defaultMachineName(row, await machineOwner(db, ownerId));
}

export function deviceCodeView(row: DeviceCodeRow): DeviceCodeView {
  return {
    userCode: row.userCode,
    name: row.name,
    os: row.os,
    arch: row.arch,
    hostname: row.hostname,
    model: knownModel(row) || null,
    version: row.runnerVersion,
    approxLocation: row.approxLocation ?? null,
    createdAt: row.createdAt.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
  };
}

export interface DeviceCodeView {
  userCode: string;
  name: string;
  os: string;
  arch: string;
  hostname: string;
  /** Its model as its runner read it at pairing (`knownModel`), which the apps draw it by; null: unknown. */
  model: string | null;
  version: string;
  approxLocation: string | null;
  createdAt: string;
  expiresAt: string;
  /** The code reconnects this machine (shown only to people who may manage it). */
  reconnect?: { machineId: string; name: string; orgId: string; orgName: string };
  /**
   * The computer is connected to a workspace now: confirming it in another takes it from there. `orgId` only when the
   * person is a member of that one, else null (one they can't pick here).
   */
  connected?: { orgId: string | null };
}

/**
 * `POST …/organizations/{orgId}/machines/device/{userCode}/confirm`: a member
 * who can post connects the computer to this organization. The machine is
 * made now (no token yet, no agents), the org's admins are notified, and the
 * computer gets its token on its next poll. A reconnect (the code names a
 * machine of this organization the person may manage) reuses that row
 * instead: see "Reconnecting" above.
 */
export async function confirmDeviceCode(
  deps: DeviceDeps,
  actorId: string,
  orgId: string,
  userCode: string,
  input: { name?: string | null },
): Promise<MachineView> {
  await requirePairing(deps.db, actorId, orgId);
  const pending = await pendingCode(deps.db, userCode, nowOf(deps));
  if (!pending) throw notFound();
  return confirmPendingCode(deps, actorId, orgId, pending, input);
}

async function requirePairing(db: Database, actorId: string, orgId: string) {
  const membership = await requireActiveMembership(db, actorId, orgId);
  if (!can(membership, "pair_computers")) {
    throw new ForbiddenError(
      "Only members who can post in the organization can connect a computer",
      "machine.forbidden",
    );
  }
}

/**
 * `confirmDeviceCode` for a code already found pending (a connect link's request, `approveJoinRequest`), with the
 * rule a new computer starts with (`audience`, else Only its owner).
 */
export async function confirmPendingCode(
  deps: DeviceDeps,
  actorId: string,
  orgId: string,
  pending: DeviceCodeRow,
  input: { name?: string | null; audience?: DeviceAudience },
): Promise<MachineView> {
  await requirePairing(deps.db, actorId, orgId);
  const now = nowOf(deps);
  const [back] = pending.previousMachineId ? await movedBackRows(deps.db, pending.previousMachineId, orgId) : [];
  const previous = pending.previousMachineId
    ? ((await reconnectTarget(deps.db, actorId, back ?? pending.previousMachineId, orgId))?.machine ?? null)
    : null;
  const machine = await deps.db.transaction(async (tx) => {
    const [claimed] = await tx
      .update(machineDeviceCodes)
      .set({ status: "confirmed", orgId, confirmedByUserId: actorId, decidedAt: now })
      .where(
        and(
          eq(machineDeviceCodes.id, pending.id),
          eq(machineDeviceCodes.status, "pending"),
          gt(machineDeviceCodes.expiresAt, now),
        ),
      )
      .returning();
    if (!claimed) return null;
    const reported = {
      hostname: claimed.hostname,
      os: claimed.os,
      arch: claimed.arch,
      runnerVersion: claimed.runnerVersion,
      ...(claimed.protocol !== null ? { protocol: claimed.protocol } : {}),
      ...(claimed.workspace !== null ? { workspace: claimed.workspace } : {}),
      ...(claimed.execAllowed !== null ? { execAllowed: claimed.execAllowed } : {}),
    };
    let row: MachineRow | undefined;
    let restored: string[] = [];
    if (previous) {
      // The same row: name and permissions stay; the old token stops working
      // now (the new one is issued to the computer's next poll).
      [row] = await tx
        .update(machines)
        .set({
          ...reported,
          tokenHash: null,
          online: false,
          connectedReplica: null,
          deletedAt: null,
          previousAgentIds: [],
          updatedAt: now,
        })
        .where(and(eq(machines.id, previous.id), eq(machines.orgId, orgId)))
        .returning();
      if (row && previous.previousAgentIds.length > 0) {
        // Back to the agents that used it, unless they got another computer meanwhile.
        const back = await tx
          .update(agents)
          .set({ machineId: row.id, updatedAt: now })
          .where(
            and(
              eq(agents.orgId, orgId),
              inArray(agents.id, previous.previousAgentIds),
              isNull(agents.machineId),
              isNull(agents.archivedAt),
            ),
          )
          .returning({ id: agents.id });
        restored = back.map((a) => a.id);
      }
    } else {
      // A name typed on the confirm page stays; with none, the one the computer asked under, or its default.
      const name = await distinctMachineName(
        tx,
        orgId,
        cleanMachineName(input.name) || (await suggestedName(tx, claimed, actorId)),
      );
      const rule = input.audience
        ? {
            audienceMode: input.audience.mode,
            audienceUserIds: input.audience.userIds,
            audienceRoleIds: input.audience.roleIds,
          }
        : {};
      [row] = await tx
        .insert(machines)
        .values({ orgId, name, pairedByUserId: actorId, ...reported, ...rule, createdAt: now, updatedAt: now })
        .returning();
    }
    if (!row) throw new Error("machine write returned nothing");
    await tx.update(machineDeviceCodes).set({ machineId: row.id }).where(eq(machineDeviceCodes.id, claimed.id));
    return { row, restored, ip: claimed.requesterIp, location: claimed.approxLocation };
  });
  if (!machine) throw notFound();
  const { row, restored } = machine;
  const where = {
    name: row.name,
    hostname: row.hostname,
    os: row.os,
    arch: row.arch,
    ip: machine.ip,
    ...(machine.location ? { location: machine.location } : {}),
  };
  if (previous) {
    for (const agentId of restored) caches.agents.delete(`${orgId}:${agentId}`);
    // A socket still open with the old token (another copy of the runner) is closed, and where its internet is the only
    // one used (ADR 0237), the borrowing computers hear it is again.
    await deps.pubsub
      ?.publish(MACHINE_CONTROL_TOPIC, { type: "machine.revoke", machineId: row.id })
      .catch(() => undefined);
    await recordAudit(deps.db, {
      orgId,
      actor: { type: "person", id: actorId },
      action: "machine.reconnected",
      target: { type: "machine", id: row.id },
      details: { ...where, wasRemoved: previous.deletedAt !== null, agents: restored },
    });
  } else {
    await recordAudit(deps.db, {
      orgId,
      actor: { type: "person", id: actorId },
      action: "machine.connected",
      target: { type: "machine", id: row.id },
      details: where,
    });
    await productEvent(deps.db, {
      orgId,
      userId: actorId,
      event: "computer_connected",
      props: { os: row.os },
      first: { event: "first_computer_connected", is: firstIn.computer(orgId) },
    });
  }
  await publishOrgEvent(deps.pubsub, {
    type: "org.broadcast",
    orgId,
    event: { type: "machine.paired", machineId: row.id, name: row.name },
  });
  for (const agentId of restored) {
    await publishOrgEvent(deps.pubsub, {
      type: "org.broadcast",
      orgId,
      event: {
        type: "agent.computer",
        agentId,
        target: { kind: "machine", machineId: row.id, name: row.name, online: false },
      },
    });
  }
  await publishMachineAgentsChanged(deps.pubsub, orgId);
  await notifyMachineConnected(deps, row, actorId).catch(() => undefined);
  return machineView(deps.db, actorId, orgId, row.id);
}

/** `POST /api/app/machines/device/{userCode}/deny` ("Não fui eu"): the computer's next poll gets `access_denied`. */
export async function denyDeviceCode(deps: DeviceDeps, actorId: string, userCode: string) {
  const now = nowOf(deps);
  const [denied] = await deps.db
    .update(machineDeviceCodes)
    .set({ status: "denied", confirmedByUserId: actorId, decidedAt: now })
    .where(
      and(
        eq(machineDeviceCodes.userCode, normalizeUserCode(userCode)),
        eq(machineDeviceCodes.status, "pending"),
        gt(machineDeviceCodes.expiresAt, now),
        isNull(machineDeviceCodes.linkId),
      ),
    )
    .returning({ id: machineDeviceCodes.id });
  if (!denied) throw notFound();
}
