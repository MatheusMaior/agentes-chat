import type { PubSub } from "@agenteschat/adapters";
import {
  type BrowserAnswer,
  type BrowserCommand,
  type BrowserOffer,
  browserSite,
} from "@agenteschat/adapters/browser-device";
import { and, type Database, eq, gt, inArray, isNotNull, isNull, lt, schema, sql } from "@agenteschat/db";
import { UUID } from "../authority";
import { aesGcmDecrypt, aesGcmEncrypt, deriveSecret } from "../crypto";
import { ConflictError, ForbiddenError, UnauthorizedError, ValidationError } from "../errors";
import { ownerOnlyPerson } from "../personal-use";
import { assertCanWork } from "../standing";
import type { ToolContext } from "../tools/types";
import {
  BROWSER_STALE_MS,
  type BrowserDeviceDeps,
  type BrowserDeviceRow,
  browserDeviceTopic,
  browserDeviceView,
  notifyBrowser,
  pairedBrowser,
} from "./devices";

const {
  browserDevices: devices,
  browserDeviceGrants: grants,
  browserDeviceCalls: calls,
  channels,
  agentRuns,
  agents,
  messages,
} = schema;
type Call = typeof calls.$inferSelect;
type Run = Pick<ToolContext, "orgId" | "agentId" | "runId">;
export interface BrowserLinkDeps extends BrowserDeviceDeps {
  secret: string;
}

/** Keep the waiting command and its answer opaque even to a database dump. Each direction has its own binding. */
function box(secret: string, c: Pick<Call, "id" | "orgId" | "deviceId" | "runId" | "agentId">) {
  const key = Buffer.from(deriveSecret(secret, "browser-device-calls"), "hex");
  const aad = [c.orgId, c.deviceId, c.agentId, c.runId, c.id].join("/");
  return {
    seal: (kind: "request" | "reply", data: BrowserAnswer | BrowserCommand) =>
      aesGcmEncrypt(key, Buffer.from(JSON.stringify(data)), `${aad}/${kind}`),
    open: <T>(kind: "request" | "reply", data: string): T =>
      JSON.parse(aesGcmDecrypt(key, data, `${aad}/${kind}`).toString("utf8")),
  };
}

/**
 * Only a person's own request in their private DM. Resolve both the requester and the agent from the stored run.
 * `granted` false: the person's paired, unpaused browsers this agent has no grant on yet (`request_permission` offers
 * them), under the same conditions.
 */
export async function browsersForRun(db: Database, ctx: Run, deviceId?: string, granted = true) {
  const { orgId, agentId, runId } = ctx;
  if (!UUID.test(runId) || !UUID.test(agentId) || !UUID.test(orgId)) return [];
  const rows = await db
    .select({ device: devices, domains: agents.browserAllowedDomains, agentName: agents.name })
    .from(devices)
    .leftJoin(grants, and(eq(grants.orgId, orgId), eq(grants.deviceId, devices.id), eq(grants.agentId, agentId)))
    .innerJoin(agents, and(eq(agents.orgId, orgId), eq(agents.id, agentId), isNull(agents.archivedAt)))
    .innerJoin(agentRuns, and(eq(agentRuns.orgId, orgId), eq(agentRuns.id, runId), eq(agentRuns.agentId, agentId)))
    .innerJoin(channels, and(eq(channels.orgId, orgId), eq(channels.id, agentRuns.channelId)))
    .innerJoin(
      messages,
      and(eq(messages.orgId, orgId), eq(messages.channelId, channels.id), eq(messages.id, agentRuns.triggerMessageId)),
    )
    .where(
      and(
        eq(devices.orgId, orgId),
        // A code's grants wait for the browser it is for.
        isNull(devices.pairExpiresAt),
        granted ? isNotNull(grants.agentId) : and(isNull(grants.agentId), eq(devices.paused, false)),
        deviceId ? eq(devices.id, deviceId) : undefined,
        eq(channels.kind, "dm"),
        eq(channels.dmKey, sql`'a:' || ${agents.id}::text || '|u:' || ${devices.ownerUserId}`),
        eq(messages.authorType, "person"),
        eq(messages.authorUserId, devices.ownerUserId),
        eq(messages.origin, "app"),
        isNull(messages.deletedAt),
        eq(agentRuns.background, false),
        eq(agentRuns.status, "running"),
      ),
    )
    .orderBy(devices.createdAt);
  const first = rows[0];
  if (!first || (await ownerOnlyPerson({ db, orgId, agentId, runId })) !== first.device.ownerUserId) return [];
  return rows;
}

const gone = () => new ConflictError("This browser request is no longer active");

/** Rechecked when offering the action and again after any local permission prompt. */
async function permit(deps: BrowserLinkDeps, call: Call) {
  const [target] = await browsersForRun(deps.db, call, call.deviceId);
  if (!target || target.device.paused) throw gone();
  await assertCanWork(deps.db, call.orgId, call.agentId);
  const browser = await pairedBrowser(deps.db, target.device);
  if (!browser.agents.some((a) => a.id === call.agentId)) throw new ForbiddenError();
  const command = box(deps.secret, call).open<BrowserCommand>("request", call.command);
  const { domains, agentName } = target;
  if ("url" in command && !browserSite(command.url, domains)) throw new ForbiddenError("This site isn't allowed");
  return { command, domains, agentName };
}

/** Subscribe before reading, so even an answer between the read and the wait wakes the caller. */
function wakeOnChange(pubsub: PubSub, deviceId: string, waitingFor: "call" | "answer", signal?: AbortSignal) {
  let wake: (() => void) | undefined;
  let changed = false;
  const notify = () => {
    changed = true;
    wake?.();
  };
  // A reply wakes the agent, never the extension's next poll. Grant changes must wake both.
  const off = pubsub.subscribe(browserDeviceTopic(deviceId), ({ type }) => {
    if (type === waitingFor || type === "changed") notify();
  });
  signal?.addEventListener("abort", notify);
  return {
    async wait(ms: number) {
      if (!changed && !signal?.aborted && ms > 0) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, ms);
          wake = () => {
            clearTimeout(timer);
            resolve();
          };
        });
      }
      changed = false;
      wake = undefined;
    },
    dispose() {
      off();
      signal?.removeEventListener("abort", notify);
    },
  };
}

const signalDevice = ({ pubsub }: BrowserDeviceDeps, deviceId: string, type: "call" | "answer") =>
  pubsub.publish(browserDeviceTopic(deviceId), { type }).catch(() => {});

const expired = { ok: false, text: "This browser action stopped or expired. Check the tab before trying it again." };

/** One command in flight per browser, even when two different server replicas have work for it. */
export async function callPersonalBrowser(
  deps: BrowserLinkDeps,
  ctx: Run & { signal?: AbortSignal },
  deviceId: string,
  command: BrowserCommand,
): Promise<BrowserAnswer> {
  if (ctx.signal?.aborted) return expired;
  const [target] = await browsersForRun(deps.db, ctx, deviceId);
  if (!target) return { ok: false, text: "This browser isn't shared with you here." };
  if (target.device.paused || !browserDeviceView(target.device, []).online)
    return { ok: false, text: "The person's browser is paused or offline. Ask them to reconnect or resume it." };
  if ("url" in command && !browserSite(command.url, target.domains))
    return { ok: false, text: "This site isn't allowed." };

  const { orgId, agentId, runId } = ctx;
  const id = Bun.randomUUIDv7();
  const ids = { orgId, agentId, runId, id, deviceId };
  const crypt = box(deps.secret, ids);
  const expiresAt = new Date(Date.now() + 120_000);
  const { db } = deps;
  await db
    .delete(calls)
    .where(and(eq(calls.orgId, orgId), eq(calls.deviceId, deviceId), lt(calls.expiresAt, new Date())));
  const [placed] = await db
    .insert(calls)
    .values({ ...ids, command: crypt.seal("request", command), expiresAt })
    .onConflictDoNothing()
    .returning({ id: calls.id });
  if (!placed) return { ok: false, text: "This browser is busy with another action. Wait for it to finish." };
  const onCall = and(eq(calls.orgId, orgId), eq(calls.id, id));
  const waiter = wakeOnChange(deps.pubsub, deviceId, "answer", ctx.signal);
  try {
    void signalDevice(deps, deviceId, "call");
    while (!ctx.signal?.aborted && Date.now() < expiresAt.getTime()) {
      const [row] = await db.select({ reply: calls.reply }).from(calls).where(onCall);
      if (!row) return expired;
      if (row.reply) return crypt.open<BrowserAnswer>("reply", row.reply);
      // If an instance missed a NOTIFY it can still recover the result.
      await waiter.wait(Math.min(3000, expiresAt.getTime() - Date.now()));
    }
    return expired;
  } finally {
    waiter.dispose();
    await db.delete(calls).where(onCall);
  }
}

const forDevice = (device: BrowserDeviceRow) =>
  and(eq(calls.orgId, device.orgId), eq(calls.deviceId, device.id), gt(calls.expiresAt, new Date()));

/** The extension polls below Chromium's worker idle limit. Neither end replays a command after a lost reply. */
export async function pollPersonalBrowser(
  deps: BrowserLinkDeps,
  device: BrowserDeviceRow,
  signal?: AbortSignal,
  wait = true,
): Promise<BrowserOffer | null> {
  const { db } = deps;
  const waiter = wakeOnChange(deps.pubsub, device.id, "call", signal);
  try {
    const [live] = await db
      .update(devices)
      .set({ lastSeenAt: new Date() })
      .where(and(eq(devices.id, device.id), eq(devices.orgId, device.orgId), eq(devices.tokenHash, device.tokenHash)))
      .returning();
    if (!live) throw new UnauthorizedError();
    if (!device.lastSeenAt || device.lastSeenAt.getTime() < Date.now() - BROWSER_STALE_MS)
      void notifyBrowser(deps, live);
    const take = async () => {
      const [call] = await db
        .update(calls)
        .set({ state: "offered" })
        .where(and(forDevice(live), eq(calls.state, "pending")))
        .returning();
      return call;
    };
    let call = live.paused ? undefined : await take();
    if (!call && wait) {
      await waiter.wait(18_000);
      if (!signal?.aborted && !live.paused) call = await take();
    }
    if (!call) return null;
    try {
      return { id: call.id, agentId: call.agentId, expiresAt: call.expiresAt.getTime(), ...(await permit(deps, call)) };
    } catch {
      await db.delete(calls).where(and(eq(calls.orgId, device.orgId), eq(calls.id, call.id)));
      void signalDevice(deps, live.id, "answer");
      return null;
    }
  } finally {
    waiter.dispose();
  }
}

/** A one-use go-ahead, requested by the extension immediately before acting. */
export async function beginBrowserAction(deps: BrowserLinkDeps, device: BrowserDeviceRow, id: string) {
  const [call] = await deps.db
    .select()
    .from(calls)
    .where(and(forDevice(device), eq(calls.id, id), eq(calls.state, "offered")));
  if (!call) throw gone();
  const { domains } = await permit(deps, call);
  const [started] = await deps.db
    .update(calls)
    .set({ state: "started" })
    .where(and(forDevice(device), eq(calls.id, id), eq(calls.state, "offered")))
    .returning({ id: calls.id });
  if (!started) throw gone();
  return { domains };
}

export async function answerBrowserAction(
  deps: BrowserLinkDeps,
  device: BrowserDeviceRow,
  id: string,
  answer: BrowserAnswer,
) {
  const state = answer.ok ? eq(calls.state, "started") : inArray(calls.state, ["offered", "started"]);
  const [call] = await deps.db
    .select()
    .from(calls)
    .where(and(forDevice(device), eq(calls.id, id), state));
  if (!call) throw gone();
  const crypt = box(deps.secret, call);
  const command = crypt.open<BrowserCommand>("request", call.command);
  if (answer.image !== undefined && (!answer.ok || command.action !== "screenshot"))
    throw new ValidationError("Unexpected image");
  if (answer.ok) await permit(deps, call);
  const [done] = await deps.db
    .update(calls)
    .set({ state: "done", reply: crypt.seal("reply", answer) })
    .where(and(forDevice(device), eq(calls.id, id), state))
    .returning({ id: calls.id });
  if (!done) throw gone();
  await signalDevice(deps, device.id, "answer");
}
