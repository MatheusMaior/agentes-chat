import type { PubSub } from "@agenteschat/adapters";
import { DEVICE_LIMITS, type PairedBrowser } from "@agenteschat/adapters/browser-device";
import {
  and,
  type Database,
  type Executor,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lt,
  notInArray,
  schema,
  sql,
} from "@agenteschat/db";
import { canTalkTo, REACH_COLUMNS, speakerOf } from "../audience";
import { recordAudit } from "../audit";
import { randomToken, sha256 } from "../crypto";
import { noDmRefusal } from "../dms";
import { ForbiddenError, NotFoundError, UnauthorizedError, ValidationError } from "../errors";
import { publishUserEvent } from "../events";
import { can, type Membership, requireChangePermission, requirePermission } from "../organizations";
import { toolAllowScope, toolDenyScope } from "../tools/scopes";
import { BROWSER_SCOPE, PERSONAL_BROWSER } from "./types";

const {
  browserDevices: devices,
  browserDeviceGrants: grants,
  browserDeviceCalls: calls,
  agents,
  agentScopes,
  machines,
} = schema;
export type BrowserDeviceRow = typeof devices.$inferSelect;
export const BROWSER_STALE_MS = 55_000;
const PAIR_MS = 5 * 60_000;

export interface BrowserDeviceDeps {
  db: Database;
  pubsub: PubSub;
}

export interface BrowserDeviceView {
  id: string;
  name: string;
  agentIds: string[];
  paused: boolean;
  online: boolean;
  lastSeenAt: string | null;
  /** The owner's computer it runs on; null: not known. An empty `name` is "Chrome on <that computer>" in the apps. */
  machineId: string | null;
}

export function browserDeviceView(device: BrowserDeviceRow, agentIds: string[], now = Date.now()): BrowserDeviceView {
  const { id, name, lastSeenAt, paused, machineId } = device;
  return {
    id,
    name,
    agentIds,
    machineId,
    paused,
    online: !!lastSeenAt && lastSeenAt.getTime() > now - BROWSER_STALE_MS,
    lastSeenAt: lastSeenAt?.toISOString() ?? null,
  };
}

const owner = (orgId: string, userId: string) =>
  and(eq(devices.orgId, orgId), eq(devices.ownerUserId, userId), isNull(devices.pairExpiresAt));

/** Whether the person has a browser paired that this agent may use when they ask in their DM. */
export async function hasPersonalBrowser(db: Database, orgId: string, agentId: string, userId: string) {
  const [found] = await db
    .select({ id: devices.id })
    .from(devices)
    .where(
      and(
        owner(orgId, userId),
        sql`not exists (select 1 from ${agentScopes} where ${eq(agentScopes.orgId, orgId)} and ${eq(agentScopes.agentId, agentId)} and ${eq(agentScopes.scope, toolDenyScope(PERSONAL_BROWSER))})`,
      ),
    )
    .limit(1);
  return Boolean(found);
}

export const browserDeviceTopic = (id: string) => `browser-device:${id}`;

export async function notifyBrowser(
  deps: BrowserDeviceDeps,
  device: Pick<BrowserDeviceRow, "id" | "orgId" | "ownerUserId">,
) {
  await Promise.all([
    deps.pubsub.publish(browserDeviceTopic(device.id), { type: "changed" }),
    publishUserEvent(deps.pubsub, device.orgId, device.ownerUserId, { type: "devices.changed", orgId: device.orgId }),
  ]).catch(() => {});
}

/** An agent's tombstone keeps its id. Delete its grants to cancel pending calls and return the browsers to wake after commit. */
export async function revokeAgentBrowsers(db: Executor, orgId: string, agentId: string) {
  const removed = await db
    .delete(grants)
    .where(and(eq(grants.orgId, orgId), eq(grants.agentId, agentId)))
    .returning({ id: grants.deviceId });
  const ids = removed.map((d) => d.id);
  if (!ids.length) return [];
  return db
    .select({ id: devices.id, orgId: devices.orgId, ownerUserId: devices.ownerUserId })
    .from(devices)
    .where(and(eq(devices.orgId, orgId), inArray(devices.id, ids)));
}

/** Only agents the person can talk to and that have browser access. A device grant never adds a tool scope. */
async function eligible(db: Executor, membership: Membership, userId: string, deviceId?: string) {
  if (!can(membership, "post")) return [];
  const { orgId } = membership;
  const scoped = and(
    eq(agentScopes.orgId, orgId),
    eq(agentScopes.agentId, agents.id),
    isNull(agentScopes.connectionId),
  );
  const rows = await db
    .select({
      id: agents.id,
      name: agents.name,
      appearance: agents.appearance,
      builtin: agents.builtin,
      ...REACH_COLUMNS,
    })
    .from(agents)
    .where(
      and(
        eq(agents.orgId, orgId),
        isNull(agents.archivedAt),
        isNull(agents.deletedAt),
        sql`exists (select 1 from ${agentScopes} where ${scoped} and ${inArray(agentScopes.scope, [BROWSER_SCOPE, toolAllowScope(PERSONAL_BROWSER)])})`,
        sql`not exists (select 1 from ${agentScopes} where ${scoped} and ${eq(agentScopes.scope, toolDenyScope(PERSONAL_BROWSER))})`,
        deviceId
          ? sql`exists (select 1 from ${grants} where ${grants.orgId} = ${orgId} and ${grants.deviceId} = ${deviceId} and ${grants.agentId} = ${agents.id})`
          : undefined,
      ),
    )
    .orderBy(agents.name);
  return rows
    .filter((a) => canTalkTo(a, userId, speakerOf(membership)) && !noDmRefusal(membership, a))
    .map(({ id, name, appearance }) => ({ id, name, ...(appearance ? { appearance } : {}) }));
}

/** Unlike computers, even the list of profiles is private to its owner. */
export async function listPersonalBrowsers(db: Database, orgId: string, userId: string) {
  const member = await requirePermission(db, userId, orgId, "read");
  const rows = await db
    .select({ device: devices, agentId: grants.agentId })
    .from(devices)
    .leftJoin(grants, and(eq(grants.orgId, orgId), eq(grants.deviceId, devices.id)))
    .where(owner(orgId, userId))
    .orderBy(devices.createdAt, grants.agentId);
  const seen = new Map<string, BrowserDeviceView>();
  for (const { device, agentId } of rows) {
    const view = seen.get(device.id) ?? browserDeviceView(device, []);
    if (agentId) view.agentIds.push(agentId);
    seen.set(device.id, view);
  }
  return {
    browsers: [...seen.values()],
    // Without a browser yet too: its agents are chosen before its code is made.
    browserAgents: can(member, "pair_computers") ? await eligible(db, member, userId) : [],
  };
}

/**
 * The computers a browser may say it runs on: its owner's own, never a server, the workspace's or this server's
 * computer. Mirrors `browserHostChoices` in packages/client/src/lib/devices.ts.
 */
const browserHosts = (orgId: string, userId: string) =>
  and(
    eq(machines.orgId, orgId),
    eq(machines.pairedByUserId, userId),
    eq(machines.kind, "connected"),
    isNull(machines.deletedAt),
    sql`${machines.executors}->>'mode' is distinct from 'system'`,
  );

/** A runner's `os` for the platform a browser's request names (`Sec-CH-UA-Platform`, else its User-Agent). */
export function browserPlatformOs(headers: Headers): string | null {
  const platform = headers.get("sec-ch-ua-platform")?.replaceAll('"', "").toLowerCase() ?? "";
  const agent = headers.get("user-agent") ?? "";
  if (platform === "macos" || (!platform && /Macintosh|Mac OS X/.test(agent))) return "darwin";
  if (platform === "windows" || (!platform && /Windows/.test(agent))) return "windows";
  if (platform === "linux" || (!platform && /Linux/.test(agent) && !/Android|CrOS/.test(agent))) return "linux";
  return null;
}

/** The computer a newly paired browser runs on: only when its owner has exactly one of that system. */
async function guessHost(db: Executor, orgId: string, userId: string, os: string | null) {
  if (!os) return null;
  const found = await db
    .select({ id: machines.id })
    .from(machines)
    .where(and(browserHosts(orgId, userId), eq(machines.os, os)))
    .limit(2);
  return found.length === 1 ? (found[0]?.id ?? null) : null;
}

/** The name the extension and the agents see: the given one, else its computer's while that one isn't removed. */
export async function shownName(db: Executor, device: Pick<BrowserDeviceRow, "name" | "machineId" | "orgId">) {
  if (device.name || !device.machineId) return device.name || "Chrome";
  const [host] = await db
    .select({ name: machines.name })
    .from(machines)
    .where(and(eq(machines.orgId, device.orgId), eq(machines.id, device.machineId), isNull(machines.deletedAt)));
  return host?.name || "Chrome";
}

/** The agents the person may choose, each once. One they can't is refused, so a stale list never grants less than shown. */
async function chosenAgents(db: Executor, member: Membership, userId: string, agentIds: string[]) {
  const ids = [...new Set(agentIds)];
  if (!ids.length) return ids;
  const allowed = new Set((await eligible(db, member, userId)).map((a) => a.id));
  if (ids.some((id) => !allowed.has(id))) throw new ForbiddenError();
  return ids;
}

/**
 * A code its owner makes in the app, good once and for five minutes. It carries the agents they chose there, so the
 * browser is ready as it connects, with nothing left to do back in the app. An app that names none (one from before the
 * choice) gives every agent its owner may: only the owner's own request in their DM drives a browser (ADR 0303 §2).
 * `desktopApp`: made in the desktop app.
 */
export async function createBrowserPairing(
  db: Database,
  orgId: string,
  userId: string,
  { agentIds, desktopApp = false }: { agentIds?: string[]; desktopApp?: boolean } = {},
) {
  const member = await requireChangePermission(db, userId, orgId, "pair_computers");
  const code = `acbp_${randomToken()}`;
  const expiresAt = new Date(Date.now() + PAIR_MS);
  const id = await db.transaction(async (tx) => {
    const members = schema.organizationMembers;
    await tx
      .select({ id: members.userId })
      .from(members)
      .where(and(eq(members.orgId, orgId), eq(members.userId, userId)))
      .for("update");
    // A replacement code invalidates a previous one, without changing any paired profile.
    await tx
      .delete(devices)
      .where(and(eq(devices.orgId, orgId), eq(devices.ownerUserId, userId), isNotNull(devices.pairExpiresAt)));
    const [created] = await tx
      .insert(devices)
      .values({ orgId, ownerUserId: userId, pairExpiresAt: expiresAt, tokenHash: sha256(code), desktopApp })
      .returning({ id: devices.id });
    if (!created) throw new Error("Could not create browser pairing");
    const ids = agentIds
      ? await chosenAgents(tx, member, userId, agentIds)
      : (await eligible(tx, member, userId)).map((a) => a.id);
    if (ids.length) await tx.insert(grants).values(ids.map((agentId) => ({ orgId, deviceId: created.id, agentId })));
    return created.id;
  });
  return { id, code, expiresAt: expiresAt.toISOString() };
}

function browserName(name: string) {
  const clean = name.replace(/\s+/g, " ").trim();
  if (!clean || clean.length > DEVICE_LIMITS.name) throw new ValidationError("Give this browser a name");
  return clean;
}

function audit(db: Executor, device: BrowserDeviceRow, action: string, details?: Record<string, unknown>) {
  return recordAudit(db, {
    orgId: device.orgId,
    actor: { type: "person", id: device.ownerUserId },
    action: `browser_device.${action}`,
    target: { type: "browser_device", id: device.id },
    details,
  });
}

/** What the extension knows of itself: its shown name, its workspace and the agents its owner gave it. */
function pairedView(
  device: BrowserDeviceRow,
  member: Membership,
  agents: PairedBrowser["agents"],
  name: string,
): PairedBrowser {
  const { id, orgId, desktopApp } = device;
  return { id, name, orgId, workspace: member.orgName, agents, ...(desktopApp ? { desktopApp } : {}) };
}

/**
 * `os`: the runner's name of the system the browser runs on (`browserPlatformOs`). When its owner has exactly one
 * computer of that system, the browser is listed under it and named after it (an empty name), since the extension's
 * own name is only a placeholder.
 */
export async function pairBrowser(deps: BrowserDeviceDeps, code: string, name: string, os: string | null = null) {
  const token = `acbd_${randomToken(32)}`;
  const result = await deps.db.transaction(async (tx) => {
    const [paired] = await tx
      .update(devices)
      .set({
        name: browserName(name),
        tokenHash: sha256(token),
        pairExpiresAt: null,
        lastSeenAt: new Date(),
      })
      .where(and(eq(devices.tokenHash, sha256(code)), gt(devices.pairExpiresAt, new Date())))
      .returning();
    if (!paired) throw new UnauthorizedError("The pairing code is invalid or expired");
    const member = await requireChangePermission(tx, paired.ownerUserId, paired.orgId, "pair_computers");
    const machineId = await guessHost(tx, paired.orgId, paired.ownerUserId, os);
    const device = machineId ? { ...paired, machineId, name: "" } : paired;
    if (machineId)
      await tx
        .update(devices)
        .set({ machineId, name: "" })
        .where(and(eq(devices.orgId, device.orgId), eq(devices.id, device.id)));
    // The agents chosen with the code, but one that lost its browser access or its owner's reach since.
    const agents = await eligible(tx, member, device.ownerUserId, device.id);
    const browser = pairedView(device, member, agents, await shownName(tx, device));
    const agentIds = agents.map((a) => a.id);
    const details = { ...(agentIds.length ? { agentIds } : {}), ...(machineId ? { machineId } : {}) };
    await audit(tx, device, "paired", Object.keys(details).length ? details : undefined);
    return { device, browser };
  });
  await notifyBrowser(deps, result.device);
  return { token, browser: result.browser };
}

export async function authenticateBrowser(db: Database, token: string): Promise<BrowserDeviceRow> {
  if (!/^acbd_[A-Za-z0-9_-]{43}$/.test(token)) throw new UnauthorizedError();
  const [device] = await db
    .select()
    .from(devices)
    .where(and(eq(devices.tokenHash, sha256(token)), isNull(devices.pairExpiresAt)));
  if (!device) throw new UnauthorizedError();
  await requireChangePermission(db, device.ownerUserId, device.orgId, "pair_computers");
  return device;
}

export async function pairedBrowser(db: Database, device: BrowserDeviceRow): Promise<PairedBrowser> {
  const { orgId, ownerUserId, id } = device;
  const member = await requireChangePermission(db, ownerUserId, orgId, "pair_computers");
  const [name, agents] = await Promise.all([shownName(db, device), eligible(db, member, ownerUserId, id)]);
  return pairedView(device, member, agents, name);
}

/** Whether the browser's owner may give it to `agentId`, as `updatePersonalBrowser` checks a grant. */
export async function browserGivable(db: Database, device: BrowserDeviceRow, agentId: string) {
  const member = await requireChangePermission(db, device.ownerUserId, device.orgId, "pair_computers");
  return (await eligible(db, member, device.ownerUserId)).some((a) => a.id === agentId);
}

export async function updatePersonalBrowser(
  deps: BrowserDeviceDeps,
  orgId: string,
  userId: string,
  id: string,
  patch: { name?: string; agentIds?: string[]; machineId?: string | null },
) {
  const member = await requireChangePermission(deps.db, userId, orgId, "pair_computers");
  const device = await deps.db.transaction(async (tx) => {
    const [device] = await tx
      .select()
      .from(devices)
      .where(and(owner(orgId, userId), eq(devices.id, id)))
      .for("update");
    if (!device) throw new NotFoundError();
    if (patch.name !== undefined) {
      device.name = browserName(patch.name);
      await tx
        .update(devices)
        .set({ name: device.name })
        .where(and(eq(devices.orgId, orgId), eq(devices.id, id)));
    }
    if (patch.machineId !== undefined) {
      if (patch.machineId) {
        const [host] = await tx
          .select({ id: machines.id })
          .from(machines)
          .where(and(browserHosts(orgId, userId), eq(machines.id, patch.machineId)));
        if (!host) throw new ValidationError("Choose one of your own computers");
      }
      device.machineId = patch.machineId;
      await tx
        .update(devices)
        .set({ machineId: patch.machineId })
        .where(and(eq(devices.orgId, orgId), eq(devices.id, id)));
    }
    if (patch.agentIds) {
      const ids = await chosenAgents(tx, member, userId, patch.agentIds);
      // Removing a grant also cancels its pending command. A rename must not interrupt a task.
      await tx
        .delete(grants)
        .where(
          and(
            eq(grants.orgId, orgId),
            eq(grants.deviceId, id),
            ids.length ? notInArray(grants.agentId, ids) : undefined,
          ),
        );
      if (ids.length)
        await tx
          .insert(grants)
          .values(ids.map((agentId) => ({ orgId, deviceId: id, agentId })))
          .onConflictDoNothing();
    }
    const details = {
      ...(patch.agentIds ? { agentIds: patch.agentIds } : {}),
      ...(patch.machineId !== undefined ? { machineId: patch.machineId } : {}),
    };
    await audit(tx, device, "updated", Object.keys(details).length ? details : undefined);
    return device;
  });
  await notifyBrowser(deps, device);
}

export async function removePersonalBrowser(deps: BrowserDeviceDeps, orgId: string, userId: string, id: string) {
  await requirePermission(deps.db, userId, orgId, "read");
  const device = await deps.db.transaction(async (tx) => {
    const [device] = await tx
      .delete(devices)
      .where(and(owner(orgId, userId), eq(devices.id, id)))
      .returning();
    if (!device) throw new NotFoundError();
    await audit(tx, device, "removed");
    return device;
  });
  await notifyBrowser(deps, device);
}

export async function pausePersonalBrowser(deps: BrowserDeviceDeps, device: BrowserDeviceRow, paused: boolean) {
  const { id, orgId } = device;
  await deps.db.transaction(async (tx) => {
    const [row] = await tx
      .update(devices)
      .set({ paused })
      .where(and(eq(devices.orgId, orgId), eq(devices.id, id)))
      .returning();
    if (!row) throw new UnauthorizedError();
    if (paused) await tx.delete(calls).where(and(eq(calls.orgId, orgId), eq(calls.deviceId, id)));
    await audit(tx, row, paused ? "paused" : "resumed");
  });
  await notifyBrowser(deps, device);
}

export async function sweepBrowserDevices(db: Database, now = new Date()) {
  await db.delete(calls).where(lt(calls.expiresAt, now));
  await db.delete(devices).where(lt(devices.pairExpiresAt, now));
}
