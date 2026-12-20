import type { PubSub, VoiceService, VoiceServiceConfig } from "@agenteschat/adapters";
import { and, type Database, type Executor, eq, inArray, isNull, schema, sql } from "@agenteschat/db";
import { isFeminineName } from "@agenteschat/i18n/format";
import { isLiveKind } from "@agenteschat/live";
import { audienceError, canTalkTo, speakerOf } from "../audience";
import { addChannelMember, postRefusal, readableChannelIds, readsOrMayJoin, requireChannelAccess } from "../channels";
import { dmPeople, noDmRefusal } from "../dms";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../errors";
import { publishChannelEvent, publishListChanged, publishUserEvent } from "../events";
import { notify, resolveNotifications } from "../notifications";
import { can, type Membership } from "../organizations";
import { enqueue } from "../outbox";
import { personLocale } from "../requester";
import { isRightHand } from "../right-hand";
import { closedRefusal, standingRefusal } from "../standing";
import { officeGroups } from "./camera";
import { openCallRecap } from "./recap";
import { liveRecordingOf, type RecordingDeps, stopCallRecording } from "./recordings";
import type {
  CallEndReason,
  CallJoin,
  CallKind,
  CallMediaView,
  CallParticipantView,
  CallPresence,
  CallView,
  CallWork,
} from "./types";

const { calls, callParticipants, channels, agents, users, artifacts } = schema;

export const CALL_RECAP_JOB = "call.recap";
export const CALL_SWEEP_JOB = "call.sweep";
export const CALL_SAY_JOB = "call.say";
export const CALL_RING_TIMEOUT_JOB = "call.ring_timeout";

/** How long a call rings on the people it rings before it counts as missed. */
export const RING_MS = 45_000;
/** How long after a call ends its recap waits for the last words, unless the voice service says they are all in. */
export const RECAP_DELAY_MS = 20_000;
/** One person alone this long without a word: the call ends (their app asks "Still here?" a minute before). */
export const IDLE_END_MS = 5 * 60_000;
/** No word heard this long and the voice service has no room for it any more: the call is over. */
export const STALE_END_MS = 30 * 60_000;
/** The sweep leaves a call with nobody in it this long: its starter is still being added (leaving ends it at once). */
const EMPTY_GRACE_MS = 30_000;
/**
 * A call whose last person dropped (the voice service saw them go, they never pressed Leave) stays live this long, so
 * their app can rejoin it. Mirrors `RECONNECT_LIMIT_MS` in `packages/client/src/lib/call-reconnect.ts`.
 */
export const REJOIN_GRACE_MS = 120_000;
/**
 * A person handed a join counts as on their way this long; the media server's word that they arrived makes them in.
 * Past it they never arrived (a dropped network, a closed app): no leave will ever come for them, so the sweep says so.
 */
export const JOIN_GRACE_MS = 60_000;
/** A join handed this recently may still be connecting: the media server not seeing it yet proves nothing. */
const CONNECTING_MS = 10_000;
const CONFIG_TTL_MS = 60_000;

export interface CallsDeps {
  db: Database;
  pubsub: PubSub;
  voice: VoiceService;
  /** Wakes the workers after a job was queued. */
  wake?: () => void;
  now?: () => Date;
  /** Where recordings go; absent: calls aren't recorded on this server. */
  recordings?: RecordingDeps;
}

type CallRow = typeof calls.$inferSelect;
type ChannelRow = typeof channels.$inferSelect;

const nowOf = (deps: Pick<CallsDeps, "now">) => deps.now?.() ?? new Date();

let configCache: { voice: VoiceService; at: number; value: VoiceServiceConfig } | null = null;

/** The voice service's switch, read at most once a minute per process; its last answer stands while it is away. */
export async function voiceConfig(deps: Pick<CallsDeps, "voice" | "now">): Promise<VoiceServiceConfig> {
  const now = nowOf(deps).getTime();
  if (configCache?.voice === deps.voice && now - configCache.at < CONFIG_TTL_MS) return configCache.value;
  try {
    const value = await deps.voice.config();
    configCache = { voice: deps.voice, at: now, value };
    return value;
  } catch {
    if (configCache?.voice === deps.voice) return configCache.value;
    return { calls: "off", orgs: [] };
  }
}

/** Forgets the switch read last (tests). */
export function forgetVoiceConfig() {
  configCache = null;
}

/** Whether calls here can be recorded: the voice service films them and this server keeps recordings. */
export async function recordingAvailable(deps: Pick<CallsDeps, "voice" | "now" | "recordings">) {
  return !!deps.recordings && (await voiceConfig(deps)).recording === "on";
}

/** Whether people of this workspace may start calls now: the service lists it, and the workspace may work. */
export async function callsAvailable(deps: Pick<CallsDeps, "db" | "voice" | "now">, orgId: string): Promise<boolean> {
  const config = await voiceConfig(deps);
  if (config.calls !== "on") return false;
  if (config.orgs !== "all" && !config.orgs.includes(orgId)) return false;
  return !(await standingRefusal(deps.db, orgId));
}

const unavailable = () => new ConflictError("Calls can't be started in this workspace now", "call.unavailable");

async function requireAvailable(deps: CallsDeps, orgId: string) {
  if (!(await callsAvailable(deps, orgId))) throw unavailable();
}

/** The whole call as the apps draw it. */
export async function callView(db: Executor, call: CallRow, channelKind?: string): Promise<CallView> {
  const kind =
    channelKind ??
    (await db.select({ kind: channels.kind }).from(channels).where(eq(channels.id, call.channelId)))[0]?.kind;
  const rows = await db
    .select()
    .from(callParticipants)
    .where(eq(callParticipants.callId, call.id))
    .orderBy(callParticipants.updatedAt);
  const agentIds = rows.flatMap((p) => (p.agentId && (p.state === "in" || p.state === "joining") ? [p.agentId] : []));
  const offices = call.state === "live" ? await officeGroups(db, call.orgId, call.channelId, agentIds) : new Map();
  return {
    id: call.id,
    channelId: call.channelId,
    kind: kind === "dm" ? "dm" : "channel",
    state: call.state,
    startedAt: call.startedAt.toISOString(),
    endedAt: call.endedAt?.toISOString() ?? null,
    endReason: call.endReason ?? null,
    participants: rows.map(
      (p): CallParticipantView => ({
        kind: p.kind,
        id: (p.kind === "person" ? p.userId : p.agentId) ?? "",
        state: p.state,
        voice: p.kind === "agent" ? (p.voice ?? "on") : null,
        ...(p.kind === "agent" ? { office: offices.get(p.agentId ?? "") ?? null } : {}),
        micOn: p.micOn,
        cameraOn: p.cameraOn,
        screenOn: p.screenOn,
      }),
    ),
    work: await stageWork(db, call, rows),
    recording: call.state === "live" ? await liveRecordingOf(db, call.id) : null,
  };
}

/** The stage's file while its agent is still in the call. */
async function stageWork(
  db: Executor,
  call: CallRow,
  rows: { agentId: string | null; state: string }[],
): Promise<CallWork | null> {
  const agentId = call.stageAgentId;
  const fileId = call.stageFileId;
  if (call.state !== "live" || !agentId || !fileId) return null;
  if (!rows.some((p) => p.agentId === agentId && p.state === "in")) return null;
  const [file] = await db
    .select({ kind: artifacts.kind })
    .from(artifacts)
    .where(and(eq(artifacts.id, fileId), eq(artifacts.orgId, call.orgId), isNull(artifacts.deletedAt)));
  return file && isLiveKind(file.kind) ? { agentId, fileId, kind: file.kind } : null;
}

/**
 * An agent came into a live file (`here`) or left it: every live call it is in shows the file on its stage, or stops
 * showing it. The newest file wins the stage; leaving clears only the file it showed.
 */
export async function callStageChanged(
  deps: Pick<CallsDeps, "db" | "pubsub">,
  input: { orgId: string; agentId: string; fileId: string; here: boolean },
) {
  const { db } = deps;
  const { orgId, agentId, fileId } = input;
  const changed = input.here
    ? await db
        .update(calls)
        .set({ stageAgentId: agentId, stageFileId: fileId })
        .where(
          and(
            eq(calls.orgId, orgId),
            eq(calls.state, "live"),
            sql`(${calls.stageAgentId} is distinct from ${agentId} or ${calls.stageFileId} is distinct from ${fileId})`,
            sql`exists (select 1 from ${callParticipants} where ${callParticipants.callId} = ${calls.id} and ${callParticipants.agentId} = ${agentId} and ${callParticipants.state} = 'in')`,
          ),
        )
        .returning()
    : await db
        .update(calls)
        .set({ stageAgentId: null, stageFileId: null })
        .where(
          and(
            eq(calls.orgId, orgId),
            eq(calls.state, "live"),
            eq(calls.stageAgentId, agentId),
            eq(calls.stageFileId, fileId),
          ),
        )
        .returning();
  for (const call of changed) await publishCall(deps, call, "call.updated");
  return changed.length;
}

/** Tells the channel's subscribers and the sidebars that the call changed. */
export async function publishCall(
  deps: Pick<CallsDeps, "db" | "pubsub">,
  call: CallRow,
  type: "call.started" | "call.updated" | "call.ended",
) {
  if (!deps.pubsub) return;
  const view = await callView(deps.db, call);
  await publishChannelEvent(deps.pubsub, { type, channelId: call.channelId, call: view });
  await publishListChanged(deps.pubsub, call.orgId, "calls");
}

const callableKind = (channel: ChannelRow): CallKind => {
  if (channel.kind === "dm") return "dm";
  if (channel.kind === "channel") return "channel";
  throw new ValidationError("Calls happen in channels and direct conversations", "call.not_here");
};

/** The person may talk in this conversation: a call is one more way of posting in it. */
async function requireCaller(db: Database, userId: string, orgId: string, channelId: string) {
  const access = await requireChannelAccess(db, userId, orgId, channelId);
  const closed = closedRefusal(access.membership.standing);
  if (closed) throw closed;
  if (!can(access.membership, "post")) throw postRefusal(access.workspace);
  return access;
}

async function loadCall(db: Executor, orgId: string, callId: string): Promise<CallRow> {
  const [call] = await db
    .select()
    .from(calls)
    .where(and(eq(calls.orgId, orgId), eq(calls.id, callId)));
  if (!call) throw new NotFoundError("Call not found", "call.not_found");
  return call;
}

/** The call, for someone who may read its conversation. */
export async function callFor(deps: Pick<CallsDeps, "db">, userId: string, orgId: string, callId: string) {
  const call = await loadCall(deps.db, orgId, callId);
  const access = await requireChannelAccess(deps.db, userId, orgId, call.channelId);
  return { call, ...access };
}

export async function getCall(deps: Pick<CallsDeps, "db">, userId: string, orgId: string, callId: string) {
  const { call, channel } = await callFor(deps, userId, orgId, callId);
  return callView(deps.db, call, channel.kind);
}

export async function personName(db: Executor, userId: string) {
  const [row] = await db.select({ name: users.name }).from(users).where(eq(users.id, userId));
  return row?.name ?? "";
}

/** A call's title for the voice service and the recap: the channel's name, or who is in the DM. */
export async function callRoomTitle(db: Executor, channel: Pick<ChannelRow, "kind" | "name" | "dmKey">) {
  if (channel.kind !== "dm") return channel.name;
  const parts = (channel.dmKey ?? "").split("|");
  const userIds = parts.flatMap((p) => (p.startsWith("u:") ? [p.slice(2)] : []));
  const agentIds = parts.flatMap((p) => (p.startsWith("a:") ? [p.slice(2)] : []));
  const names = [
    ...(userIds.length ? await db.select({ name: users.name }).from(users).where(inArray(users.id, userIds)) : []),
    ...(agentIds.length ? await db.select({ name: agents.name }).from(agents).where(inArray(agents.id, agentIds)) : []),
  ].map((r) => r.name);
  return names.join(", ").slice(0, 200);
}

/** What a person in a call may publish: every person may send their mic, camera and screen. */
export const PERSON_PUBLISH = { audio: true, video: true, screen: true } as const;

async function joinFor(deps: CallsDeps, call: CallRow, userId: string): Promise<CallJoin> {
  return deps.voice.token(call.orgId, call.id, {
    identity: `u:${userId}`,
    name: await personName(deps.db, userId),
    kind: "person",
    publish: PERSON_PUBLISH,
  });
}

async function setPerson(
  db: Executor,
  call: CallRow,
  userId: string,
  state: "ringing" | "joining" | "left" | "declined" | "missed",
  now: Date,
  invitedBy?: string,
) {
  const stamps = state === "joining" ? { leftAt: null } : state === "left" ? { leftAt: now } : ({} as object);
  await db
    .insert(callParticipants)
    .values({
      orgId: call.orgId,
      callId: call.id,
      kind: "person",
      userId,
      state,
      invitedByUserId: invitedBy ?? null,
      updatedAt: now,
      ...stamps,
    })
    .onConflictDoUpdate({
      target: [callParticipants.callId, callParticipants.userId],
      targetWhere: sql`${callParticipants.kind} = 'person'`,
      set: { state, updatedAt: now, ...stamps },
    });
}

/**
 * This device is joining: the person is on their way until the media server says they arrived. One device per person
 * in a call, the newest: a session they still have in the room is let go first, so everyone else sees a plain leave
 * and a join rather than the media server swapping two sessions under one name, and the old device says why it left.
 */
async function takeSeat(deps: CallsDeps, call: CallRow, userId: string, now: Date) {
  const [row] = await deps.db
    .select({ state: callParticipants.state })
    .from(callParticipants)
    .where(and(eq(callParticipants.callId, call.id), eq(callParticipants.userId, userId)));
  if (row?.state === "in" || row?.state === "joining") {
    await deps.voice.removePerson(call.orgId, call.id, `u:${userId}`).catch(() => {});
  }
  await setPerson(deps.db, call, userId, "joining", now);
}

/**
 * Starts the conversation's call, or joins the one going on: at most one live call per conversation. A new call in a
 * DM rings the other people in it, and invites the agent of a DM with an agent.
 */
export async function startOrJoinCall(
  deps: CallsDeps,
  userId: string,
  orgId: string,
  channelId: string,
): Promise<{ call: CallView; join: CallJoin }> {
  const { db } = deps;
  const { channel, membership } = await requireCaller(db, userId, orgId, channelId);
  const kind = callableKind(channel);
  await requireAvailable(deps, orgId);
  const dmAgentId =
    kind === "dm"
      ? (channel.dmKey ?? "")
          .split("|")
          .find((p) => p.startsWith("a:"))
          ?.slice(2)
      : undefined;
  // Refused before anything starts: a call nobody may have with this agent never rings.
  if (dmAgentId) await requireAgentCaller(deps, channel, membership, userId, dmAgentId);
  const now = nowOf(deps);
  let [call] = await db
    .select()
    .from(calls)
    .where(and(eq(calls.channelId, channelId), eq(calls.state, "live")));
  let started = false;
  if (!call) {
    const id = crypto.randomUUID();
    // The room first: a call row with no room would show people a call they can't join.
    await deps.voice.createCall({ callId: id, orgId, kind, title: await callRoomTitle(db, channel) });
    const [fresh] = await db
      .insert(calls)
      .values({ id, orgId, channelId, startedByUserId: userId, startedAt: now, lastActivityAt: now })
      .onConflictDoNothing()
      .returning();
    if (fresh) {
      call = fresh;
      started = true;
    } else {
      // Someone else's call started a moment before; the room made here closes by itself, empty.
      [call] = await db
        .select()
        .from(calls)
        .where(and(eq(calls.channelId, channelId), eq(calls.state, "live")));
      if (!call) throw new ConflictError("The call ended while it started, try again", "call.retry");
    }
  }
  await takeSeat(deps, call, userId, now);
  await db.update(calls).set({ lastActivityAt: now }).where(eq(calls.id, call.id));
  await stopRinging(deps, call, userId, "answered");
  const join = await joinFor(deps, call, userId);
  if (started && kind === "dm") {
    for (const other of dmPeople(channel.dmKey).filter((id) => id !== userId)) {
      await ring(deps, call, channel, other, userId);
    }
    // Checked above: what fails now is the voice service, and the person is in the call to try again.
    if (dmAgentId) await bringAgent(deps, call, channel, membership, userId, dmAgentId).catch(() => {});
  }
  const [fresh] = await db.select().from(calls).where(eq(calls.id, call.id));
  const current = fresh ?? call;
  await publishCall(deps, current, started ? "call.started" : "call.updated");
  return { call: await callView(db, current, channel.kind), join };
}

async function ring(deps: CallsDeps, call: CallRow, channel: ChannelRow, userId: string, from: string) {
  const now = nowOf(deps);
  await setPerson(deps.db, call, userId, "ringing", now, from);
  // One timer per ring: a person rung again (after a decline or a miss) gets a fresh one, and the old one finds a
  // newer ring than its own and leaves it be.
  await enqueue(deps.db, {
    orgId: call.orgId,
    kind: CALL_RING_TIMEOUT_JOB,
    payload: { callId: call.id, userId, ringAt: now.toISOString() },
    dedupeKey: `${CALL_RING_TIMEOUT_JOB}:${call.id}:${userId}:${now.getTime()}`,
    runAt: new Date(now.getTime() + RING_MS),
  });
  deps.wake?.();
  await publishUserEvent(deps.pubsub, call.orgId, userId, {
    type: "call.ringing",
    callId: call.id,
    channelId: call.channelId,
    kind: channel.kind === "dm" ? "dm" : "channel",
    from: { kind: "person", id: from },
  });
  await notify(deps, {
    orgId: call.orgId,
    userIds: [userId],
    kind: "call_incoming",
    // Per ring: the key of an earlier ring of this person (declined or missed, so done) would swallow this one and
    // its push, as a non-merging kind notifies once per key.
    groupKey: `call:${call.id}:${now.getTime()}`,
    waiting: true,
    actor: { type: "user", id: from },
    source: { callId: call.id, channelId: channel.id, dmId: channel.kind === "dm" ? channel.id : undefined },
  }).catch(() => []);
}

/** The ring stops on every device of this person, and its inbox row goes. */
async function stopRinging(
  deps: Pick<CallsDeps, "db" | "pubsub">,
  call: CallRow,
  userId: string,
  reason: "answered" | "declined" | "missed" | "ended",
) {
  await publishUserEvent(deps.pubsub, call.orgId, userId, {
    type: "call.ring_ended",
    callId: call.id,
    channelId: call.channelId,
    reason,
  });
  await resolveNotifications(deps, call.orgId, {
    // Every ring of this call, and rows keyed `call:<id>` alone from before rings had keys of their own.
    groupKeyPrefix: `call:${call.id}`,
    userIds: [userId],
    kind: "call_incoming",
  }).catch(() => 0);
}

export async function callToken(deps: CallsDeps, userId: string, orgId: string, callId: string) {
  const { call } = await callFor(deps, userId, orgId, callId);
  if (call.state !== "live") throw new ConflictError("This call has ended", "call.ended");
  await requireCaller(deps.db, userId, orgId, call.channelId);
  await requireAvailable(deps, orgId);
  await takeSeat(deps, call, userId, nowOf(deps));
  await stopRinging(deps, call, userId, "answered");
  await publishCall(deps, call, "call.updated");
  return joinFor(deps, call, userId);
}

/** A person row that counts as in the call at `now`: connected, or handed a join within `graceMs`. */
const present = (now: Date, graceMs: number) =>
  sql`(${callParticipants.state} = 'in' or (${callParticipants.state} = 'joining' and ${callParticipants.updatedAt} > ${new Date(now.getTime() - graceMs).toISOString()}::timestamptz))`;

/** People in the call now (their apps connected, or on their way). Agents never count: a call is its people's. */
async function peopleIn(db: Executor, callId: string, now: Date, graceMs = JOIN_GRACE_MS) {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(callParticipants)
    .where(and(eq(callParticipants.callId, callId), eq(callParticipants.kind, "person"), present(now, graceMs)));
  return Number(row?.n ?? 0);
}

export async function leaveCall(deps: CallsDeps, userId: string, orgId: string, callId: string) {
  const { call } = await callFor(deps, userId, orgId, callId);
  if (call.state !== "live") return;
  // Their devices leave the media server too (`sfu` calls). Not awaited: the leave never waits on the voice service,
  // and the call's end or the service's 30 s presence window closes the session anyway.
  void deps.voice
    .media(call.orgId, call.id, {
      identity: `u:${userId}`,
      name: "",
      publish: PERSON_PUBLISH,
      request: { op: "close" },
    })
    .catch(() => null);
  await personLeft(deps, call, userId);
}

/**
 * A person left (their app, or the voice service saw them go): the call ends with its last person, unless they only
 * dropped; then the sweep ends it once `REJOIN_GRACE_MS` passes with nobody back.
 */
export async function personLeft(deps: CallsDeps, call: CallRow, userId: string, how: "left" | "dropped" = "left") {
  const now = nowOf(deps);
  await deps.db
    .update(callParticipants)
    .set({ state: "left", leftAt: now, updatedAt: now, ...NO_MEDIA })
    .where(
      and(
        eq(callParticipants.callId, call.id),
        eq(callParticipants.userId, userId),
        inArray(callParticipants.state, ["in", "joining"]),
      ),
    );
  if (how === "left" && ((await peopleIn(deps.db, call.id, now)) === 0 || (await nobodyArriving(deps, call, now))))
    await endCall(deps, call.id, "empty");
  else await publishCall(deps, call, "call.updated");
}

/**
 * Everyone left is a join handed past `CONNECTING_MS` that never arrived, and the media server has nobody in the
 * room: they are not coming (a dropped network), so the call doesn't wait out `JOIN_GRACE_MS` for them.
 */
async function nobodyArriving(deps: CallsDeps, call: CallRow, now: Date) {
  if ((await peopleIn(deps.db, call.id, now, CONNECTING_MS)) > 0) return false;
  return (await deps.voice.people(call.orgId, call.id).catch(() => null)) === 0;
}

export async function declineCall(deps: CallsDeps, userId: string, orgId: string, callId: string) {
  const { call, channel } = await callFor(deps, userId, orgId, callId);
  const declined = await deps.db
    .update(callParticipants)
    .set({ state: "declined", updatedAt: nowOf(deps) })
    .where(
      and(
        eq(callParticipants.callId, call.id),
        eq(callParticipants.userId, userId),
        eq(callParticipants.state, "ringing"),
      ),
    )
    .returning({ id: callParticipants.id });
  await stopRinging(deps, call, userId, "declined");
  if (declined.length === 0 || call.state !== "live") return;
  await endIfNobodyLeftToAnswer(deps, call, channel);
}

/** A DM between two people whose other person said no or never answered: nobody is left to talk to. */
async function endIfNobodyLeftToAnswer(deps: CallsDeps, call: CallRow, channel: Pick<ChannelRow, "kind" | "dmKey">) {
  if (channel.kind !== "dm" || (channel.dmKey ?? "").includes("a:")) return publishCall(deps, call, "call.updated");
  const waiting = await deps.db
    .select({ id: callParticipants.id })
    .from(callParticipants)
    .where(and(eq(callParticipants.callId, call.id), eq(callParticipants.state, "ringing")));
  if (waiting.length === 0 && (await peopleIn(deps.db, call.id, nowOf(deps))) <= 1)
    await endCall(deps, call.id, "empty");
  else await publishCall(deps, call, "call.updated");
}

/**
 * The ring's time ran out (`call.ring_timeout`): still ringing, the person missed it. `ringAt` is the ring this timer
 * was set for: a later ring of the same person (rung again) has its own timer.
 */
export async function ringTimedOut(deps: CallsDeps, callId: string, userId: string, ringAt?: Date) {
  const [call] = await deps.db.select().from(calls).where(eq(calls.id, callId));
  if (!call) return;
  const missed = await deps.db
    .update(callParticipants)
    .set({ state: "missed", updatedAt: nowOf(deps) })
    .where(
      and(
        eq(callParticipants.callId, call.id),
        eq(callParticipants.userId, userId),
        eq(callParticipants.state, "ringing"),
        ringAt ? sql`${callParticipants.updatedAt} <= ${ringAt.toISOString()}` : undefined,
      ),
    )
    .returning({ invitedBy: callParticipants.invitedByUserId });
  if (missed.length === 0) return;
  await stopRinging(deps, call, userId, "missed");
  await notifyMissed(deps, call, userId, missed[0]?.invitedBy ?? call.startedByUserId);
  if (call.state !== "live") return;
  const [channel] = await deps.db.select().from(channels).where(eq(channels.id, call.channelId));
  if (channel) await endIfNobodyLeftToAnswer(deps, call, channel);
}

async function notifyMissed(deps: CallsDeps, call: CallRow, userId: string, from: string | null) {
  const [channel] = await deps.db.select({ kind: channels.kind }).from(channels).where(eq(channels.id, call.channelId));
  await notify(deps, {
    orgId: call.orgId,
    userIds: [userId],
    kind: "call_missed",
    groupKey: `call_missed:${call.id}`,
    actor: from ? { type: "user", id: from } : null,
    source: { callId: call.id, channelId: call.channelId, dmId: channel?.kind === "dm" ? call.channelId : undefined },
  }).catch(() => []);
}

/** Someone spoke or said they are still there: the idle end starts over. */
const NO_MEDIA: CallMediaView = { micOn: null, cameraOn: null, screenOn: null };

/**
 * Someone in the call says what their microphone, camera and screen are doing now; true when it changed. Only while
 * they are in it: leaving clears it.
 */
export async function setCallMedia(
  db: Executor,
  callId: string,
  who: { kind: "person" | "agent"; id: string },
  media: CallMediaView,
): Promise<boolean> {
  const same = and(
    eq(callParticipants.callId, callId),
    who.kind === "person" ? eq(callParticipants.userId, who.id) : eq(callParticipants.agentId, who.id),
    inArray(callParticipants.state, ["joining", "in"]),
    sql`(${callParticipants.micOn}, ${callParticipants.cameraOn}, ${callParticipants.screenOn}) is distinct from (${media.micOn}::boolean, ${media.cameraOn}::boolean, ${media.screenOn}::boolean)`,
  );
  const changed = await db.update(callParticipants).set(media).where(same).returning({ id: callParticipants.id });
  return changed.length > 0;
}

/** My microphone, camera and screen in a live call, as my device says them. */
export async function callMedia(deps: CallsDeps, userId: string, orgId: string, callId: string, media: CallMediaView) {
  const { call } = await callFor(deps, userId, orgId, callId);
  if (call.state !== "live") return;
  if (await setCallMedia(deps.db, call.id, { kind: "person", id: userId }, media)) {
    await publishCall(deps, call, "call.updated");
  }
}

export async function callActivity(deps: CallsDeps, userId: string, orgId: string, callId: string) {
  const { call } = await callFor(deps, userId, orgId, callId);
  if (call.state !== "live") return;
  await deps.db
    .update(calls)
    .set({ lastActivityAt: nowOf(deps) })
    .where(eq(calls.id, call.id));
}

/**
 * Whether this person may bring the agent into a call here: the same rules as talking to it in the conversation (its
 * audience, `talk_to_agents`, `dm_agents` in a DM). An agent that isn't a member of the channel joins it only when
 * the person may place it there.
 */
async function requireAgentCaller(
  deps: CallsDeps,
  channel: ChannelRow,
  membership: Membership,
  userId: string,
  agentId: string,
) {
  const { db } = deps;
  const [agent] = await db
    .select()
    .from(agents)
    .where(and(eq(agents.orgId, channel.orgId), eq(agents.id, agentId), isNull(agents.archivedAt)));
  if (!agent) throw new NotFoundError("Agent not found", "agent.not_found");
  if (!canTalkTo(agent, userId, speakerOf(membership))) throw await audienceError(db, agent, userId);
  if (channel.kind === "dm") {
    const refusal = noDmRefusal(membership, agent);
    if (refusal) throw refusal;
    if (!isRightHand(agent) && !(channel.dmKey ?? "").split("|").includes(`a:${agentId}`)) {
      throw new ForbiddenError("Only the agent of this conversation joins its call", "call.agent_not_here");
    }
    return agent;
  }
  if (isRightHand(agent)) return agent;
  const [member] = await db
    .select({ id: schema.channelMembers.id })
    .from(schema.channelMembers)
    .where(and(eq(schema.channelMembers.channelId, channel.id), eq(schema.channelMembers.agentId, agentId)));
  if (member) return agent;
  try {
    await addChannelMember(db, userId, channel.orgId, channel.id, { agentId }, { pubsub: deps.pubsub });
  } catch (error) {
    if (error instanceof ForbiddenError) {
      throw new ForbiddenError(
        `${agent.name} isn't in this channel, and only its owner or an admin can add it`,
        "call.agent_not_member",
        { agentId, agentName: agent.name },
      );
    }
    throw error;
  }
  return agent;
}

/** Brings an agent into the call: the voice service answers whether it is in, or joins in a moment. */
async function bringAgent(
  deps: CallsDeps,
  call: CallRow,
  channel: ChannelRow,
  membership: Membership,
  userId: string,
  agentId: string,
) {
  const { db } = deps;
  const agent = await requireAgentCaller(deps, channel, membership, userId, agentId);
  const now = nowOf(deps);
  await db
    .insert(callParticipants)
    .values({
      orgId: call.orgId,
      callId: call.id,
      kind: "agent",
      agentId,
      state: "joining",
      voice: "on",
      invitedByUserId: userId,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: [callParticipants.callId, callParticipants.agentId],
      targetWhere: sql`${callParticipants.kind} = 'agent'`,
      set: { state: "joining", invitedByUserId: userId, updatedAt: now, leftAt: null },
    });
  await db.update(calls).set({ hadAgent: true }).where(eq(calls.id, call.id));
  const taken = await db
    .select({ voiceId: agents.voiceId })
    .from(agents)
    .where(and(eq(agents.orgId, call.orgId), sql`${agents.voiceId} is not null`, sql`${agents.id} <> ${agentId}`));
  const locale = await personLocale(db, userId);
  const answer = await deps.voice
    .addAgent(call.orgId, call.id, {
      agentId,
      name: agent.name,
      role: agent.role,
      voiceId: agent.voiceId,
      voiceSource: agent.voiceSource ?? "auto",
      voiceHint: isFeminineName(agent.name) ? "feminine" : "masculine",
      takenVoiceIds: taken.flatMap((t) => (t.voiceId ? [t.voiceId] : [])),
      look: agent.callLook,
      locale,
    })
    .catch(async (error) => {
      // Never a tile stuck on "joining" for an agent the service never took.
      await agentLeft(db, call.id, agentId, nowOf(deps));
      throw error;
    });
  // A first voice, or an automatic one the service picked again; a person's choice stays.
  if (answer.voiceId && answer.voiceId !== agent.voiceId && agent.voiceSource !== "chosen") {
    await db
      .update(agents)
      .set({ voiceId: answer.voiceId, voiceSource: "auto" })
      .where(
        and(
          eq(agents.id, agentId),
          agent.voiceId ? eq(agents.voiceId, agent.voiceId) : isNull(agents.voiceId),
          sql`${agents.voiceSource} is distinct from 'chosen'`,
        ),
      );
  }
  await db
    .update(callParticipants)
    .set({
      state: answer.state === "joined" ? "in" : "joining",
      voice: answer.voice,
      ...(answer.state === "joined" ? { joinedAt: now } : {}),
      updatedAt: now,
    })
    .where(and(eq(callParticipants.callId, call.id), eq(callParticipants.agentId, agentId)));
}

export async function inviteAgent(deps: CallsDeps, userId: string, orgId: string, callId: string, agentId: string) {
  const { call } = await callFor(deps, userId, orgId, callId);
  if (call.state !== "live") throw new ConflictError("This call has ended", "call.ended");
  const { channel, membership } = await requireCaller(deps.db, userId, orgId, call.channelId);
  await requireAvailable(deps, orgId);
  await bringAgent(deps, call, channel, membership, userId, agentId);
  await publishCall(deps, call, "call.updated");
  return callView(deps.db, call, channel.kind);
}

/**
 * Rings a person into the call, on every device of theirs: the same ring as a DM's. Only someone who may be in the
 * conversation: in a DM, its own people; in a channel, who reads it, or whom the caller may add to it (added first).
 * Someone in the call already is left as they are; someone who declined or missed it is rung again.
 */
export async function invitePerson(deps: CallsDeps, userId: string, orgId: string, callId: string, personId: string) {
  const { call } = await callFor(deps, userId, orgId, callId);
  if (call.state !== "live") throw new ConflictError("This call has ended", "call.ended");
  const { channel } = await requireCaller(deps.db, userId, orgId, call.channelId);
  await requireAvailable(deps, orgId);
  if (personId === userId) throw new ValidationError("You are in this call already", "call.person_self");
  const name = await personName(deps.db, personId);
  if (channel.kind === "dm") {
    if (!dmPeople(channel.dmKey).includes(personId)) {
      throw new ForbiddenError("Only the people of this conversation join its call", "call.person_not_here");
    }
  } else if (!(await mayAnswer(deps.db, personId, orgId, channel.id))) {
    try {
      await addChannelMember(deps.db, userId, orgId, channel.id, { userId: personId }, { pubsub: deps.pubsub });
    } catch (error) {
      if (!(error instanceof ForbiddenError || error instanceof ValidationError)) throw error;
    }
    if (!(await mayAnswer(deps.db, personId, orgId, channel.id))) {
      throw new ForbiddenError(
        `${name || "This person"} isn't in this channel, and only its creator or an admin can add them`,
        "call.person_not_member",
        { userId: personId, personName: name },
      );
    }
  }
  const [row] = await deps.db
    .select({ state: callParticipants.state })
    .from(callParticipants)
    .where(and(eq(callParticipants.callId, call.id), eq(callParticipants.userId, personId)));
  if (row?.state !== "in" && row?.state !== "joining" && row?.state !== "ringing")
    await ring(deps, call, channel, personId, userId);
  await publishCall(deps, call, "call.updated");
  return callView(deps.db, call, channel.kind);
}

/** Whether this person could answer a call here: they may post in the conversation (`requireCaller`). */
async function mayAnswer(db: Database, userId: string, orgId: string, channelId: string) {
  try {
    await requireCaller(db, userId, orgId, channelId);
    return true;
  } catch (error) {
    if (error instanceof ForbiddenError || error instanceof NotFoundError || error instanceof ConflictError)
      return false;
    throw error;
  }
}

export async function removeAgent(deps: CallsDeps, userId: string, orgId: string, callId: string, agentId: string) {
  const { call } = await callFor(deps, userId, orgId, callId);
  const { channel, membership } = await requireCaller(deps.db, userId, orgId, call.channelId);
  const [agent] = await deps.db
    .select()
    .from(agents)
    .where(and(eq(agents.orgId, orgId), eq(agents.id, agentId)));
  if (!agent) throw new NotFoundError("Agent not found", "agent.not_found");
  if (!canTalkTo(agent, userId, speakerOf(membership))) throw await audienceError(deps.db, agent, userId);
  if (call.state === "live") await deps.voice.removeAgent(orgId, call.id, agentId);
  await agentLeft(deps.db, call.id, agentId, nowOf(deps));
  await publishCall(deps, call, "call.updated");
  return callView(deps.db, call, channel.kind);
}

/** The agent in a live call, for someone who may talk to it there (as `removeAgent` checks). */
async function requireAgentInCall(deps: CallsDeps, userId: string, orgId: string, callId: string, agentId: string) {
  const { call } = await callFor(deps, userId, orgId, callId);
  if (call.state !== "live") throw new ConflictError("This call has ended", "call.ended");
  const { channel, membership } = await requireCaller(deps.db, userId, orgId, call.channelId);
  const [agent] = await deps.db
    .select()
    .from(agents)
    .where(and(eq(agents.orgId, orgId), eq(agents.id, agentId)));
  if (!agent) throw new NotFoundError("Agent not found", "agent.not_found");
  if (!canTalkTo(agent, userId, speakerOf(membership))) throw await audienceError(deps.db, agent, userId);
  const [inCall] = await deps.db
    .select({ id: callParticipants.id })
    .from(callParticipants)
    .where(
      and(
        eq(callParticipants.callId, call.id),
        eq(callParticipants.agentId, agentId),
        inArray(callParticipants.state, ["in", "joining"]),
      ),
    );
  if (!inCall) throw new NotFoundError(`${agent.name} isn't in this call`, "call.agent_not_in_call");
  return { call, channel };
}

/**
 * Stops an agent speaking in the call, for everyone, and keeps it quiet until someone lets it speak again: it still
 * listens and answers in the chat. Whoever may take it out of the call may quiet it.
 */
export async function quietAgent(
  deps: CallsDeps,
  userId: string,
  orgId: string,
  callId: string,
  agentId: string,
  quiet: boolean,
) {
  const { call, channel } = await requireAgentInCall(deps, userId, orgId, callId, agentId);
  await deps.voice.quietAgent(orgId, call.id, agentId, quiet);
  return callView(deps.db, call, channel.kind);
}

/** A live call, for who manages the workspace's people (owners and admins). */
async function requireHost(deps: CallsDeps, userId: string, orgId: string, callId: string, refused: ForbiddenError) {
  const { call, channel, membership } = await callFor(deps, userId, orgId, callId);
  if (!can(membership, "manage_members")) throw refused;
  if (call.state !== "live") throw new ConflictError("This call has ended", "call.ended");
  return { call, channel };
}

/**
 * Takes a person out of the call: their app is disconnected. Only who manages the workspace's people (owners and
 * admins) may, and never themselves (that is Leave).
 *
 * Their seat is marked left before the media server lets their session go: the media server tells the app only that
 * it was let go, the same as when the person's newer device takes the seat, and the app reads which from the call.
 */
export async function removePerson(deps: CallsDeps, userId: string, orgId: string, callId: string, personId: string) {
  const refused = new ForbiddenError("Only owners and admins can take someone out of a call", "call.remove_forbidden");
  const { call, channel } = await requireHost(deps, userId, orgId, callId, refused);
  if (personId === userId) throw new ValidationError("Leave the call instead", "call.remove_self");
  const now = nowOf(deps);
  await deps.db
    .update(callParticipants)
    .set({ state: "left", leftAt: now, updatedAt: now })
    .where(
      and(
        eq(callParticipants.callId, call.id),
        eq(callParticipants.userId, personId),
        inArray(callParticipants.state, ["in", "joining"]),
      ),
    );
  await deps.voice.removePerson(orgId, call.id, `u:${personId}`);
  await personLeft(deps, call, personId);
  return callView(deps.db, call, channel.kind);
}

/** Turns someone's microphone off for everyone in the call (owners and admins); they turn it back on themselves. */
export async function mutePerson(deps: CallsDeps, userId: string, orgId: string, callId: string, personId: string) {
  const refused = new ForbiddenError("Only owners and admins can turn off someone's microphone", "call.mute_forbidden");
  const { call, channel } = await requireHost(deps, userId, orgId, callId, refused);
  await deps.voice.mutePerson(orgId, call.id, `u:${personId}`);
  return callView(deps.db, call, channel.kind);
}

export async function agentLeft(db: Executor, callId: string, agentId: string, now: Date) {
  await db
    .update(callParticipants)
    .set({ state: "left", leftAt: now, updatedAt: now, ...NO_MEDIA })
    .where(
      and(
        eq(callParticipants.callId, callId),
        eq(callParticipants.agentId, agentId),
        inArray(callParticipants.state, ["joining", "in"]),
      ),
    );
  await db
    .update(calls)
    .set({ stageAgentId: null, stageFileId: null })
    .where(and(eq(calls.id, callId), eq(calls.stageAgentId, agentId)));
}

/**
 * Ends a live call for everyone (a no-op on an ended one): who was in it left, who it still rang missed it, the
 * voice service closes its room, and the recap is queued when an agent was there.
 */
export async function endCall(
  deps: Pick<CallsDeps, "db" | "pubsub" | "voice" | "now" | "wake" | "recordings">,
  callId: string,
  reason: CallEndReason,
): Promise<boolean> {
  const { db } = deps;
  const now = nowOf(deps);
  // While everyone is still in it, so they hear why it stopped; its card posts before the recap, which links it.
  await stopCallRecording(deps as CallsDeps, callId, "call_ended").catch(() => {});
  const ended = await db.transaction(async (tx) => {
    const [call] = await tx
      .update(calls)
      .set({ state: "ended", endedAt: now, endReason: reason })
      .where(and(eq(calls.id, callId), eq(calls.state, "live")))
      .returning();
    if (!call) return null;
    await tx
      .update(callParticipants)
      .set({ state: "left", leftAt: now, updatedAt: now })
      .where(and(eq(callParticipants.callId, callId), inArray(callParticipants.state, ["in", "joining"])));
    const missed = await tx
      .update(callParticipants)
      .set({ state: "missed", updatedAt: now })
      .where(and(eq(callParticipants.callId, callId), eq(callParticipants.state, "ringing")))
      .returning({ userId: callParticipants.userId, invitedBy: callParticipants.invitedByUserId });
    if (call.hadAgent) {
      await enqueue(tx, {
        orgId: call.orgId,
        kind: CALL_RECAP_JOB,
        payload: { callId },
        dedupeKey: `${CALL_RECAP_JOB}:${callId}`,
        runAt: new Date(now.getTime() + RECAP_DELAY_MS),
        maxAttempts: 4,
      });
    }
    return { call, missed };
  });
  if (!ended) return false;
  deps.wake?.();
  // The recap's card shows at once, "writing", before the room closes and its last words come in.
  if (ended.call.hadAgent) await openCallRecap(deps, callId).catch(() => null);
  await deps.voice.endCall(ended.call.orgId, callId).catch(() => "gone");
  for (const m of ended.missed) {
    if (!m.userId) continue;
    await stopRinging(deps, ended.call, m.userId, "ended");
    await notifyMissed(deps as CallsDeps, ended.call, m.userId, m.invitedBy ?? ended.call.startedByUserId);
  }
  await publishCall(deps, ended.call, "call.ended");
  return true;
}

/** The live calls in the conversations this person reads, for the sidebar's rosters. */
export async function liveCalls(deps: Pick<CallsDeps, "db">, userId: string, orgId: string): Promise<CallView[]> {
  const live = await deps.db
    .select({ call: calls, kind: channels.kind })
    .from(calls)
    .innerJoin(channels, eq(channels.id, calls.channelId))
    .where(and(eq(calls.orgId, orgId), eq(calls.state, "live")));
  if (live.length === 0) return [];
  const readable = await readableChannelIds(
    deps.db,
    orgId,
    userId,
    live.map((l) => l.call.channelId),
  );
  const out: CallView[] = [];
  for (const l of live) if (readable.has(l.call.channelId)) out.push(await callView(deps.db, l.call, l.kind));
  return out;
}

/**
 * Who is in a live call now, for the "In a call" line on member rows and profile cards. `channelId` names the call
 * only when it is a channel this person reads or may join: a DM, or a private channel they aren't in, is never named.
 */
export async function callPresence(
  deps: Pick<CallsDeps, "db">,
  userId: string,
  orgId: string,
): Promise<CallPresence[]> {
  const rows = await deps.db
    .select({
      channelId: calls.channelId,
      kind: channels.kind,
      who: callParticipants.kind,
      userId: callParticipants.userId,
      agentId: callParticipants.agentId,
    })
    .from(callParticipants)
    .innerJoin(calls, eq(calls.id, callParticipants.callId))
    .innerJoin(channels, eq(channels.id, calls.channelId))
    .where(and(eq(calls.orgId, orgId), eq(calls.state, "live"), inArray(callParticipants.state, ["in", "joining"])));
  if (rows.length === 0) return [];
  const named = rows.filter((r) => r.kind === "channel").map((r) => r.channelId);
  const readable = named.length > 0 ? await readsOrMayJoin(deps.db, orgId, userId, named) : new Set<string>();
  return rows.flatMap((r) => {
    const id = r.who === "person" ? r.userId : r.agentId;
    if (!id) return [];
    return [{ kind: r.who, id, channelId: r.kind === "channel" && readable.has(r.channelId) ? r.channelId : null }];
  });
}

/**
 * The idle end's backstop (`call.sweep`, every minute): one query over live calls. People handed a join who never
 * arrived within `JOIN_GRACE_MS` left. A call ends with nobody in it (and `REJOIN_GRACE_MS` past its last person's
 * drop), with one person silent past `IDLE_END_MS`, and when nothing was heard past `STALE_END_MS` and the voice
 * service has no room for it. Two or more people stay connected in silence.
 */
export async function sweepCalls(deps: CallsDeps): Promise<number> {
  const at = nowOf(deps);
  const now = at.getTime();
  const gone = await deps.db
    .update(callParticipants)
    .set({ state: "left", leftAt: at, updatedAt: at, ...NO_MEDIA })
    .where(
      and(
        eq(callParticipants.kind, "person"),
        eq(callParticipants.state, "joining"),
        sql`${callParticipants.updatedAt} <= ${new Date(now - JOIN_GRACE_MS).toISOString()}::timestamptz`,
        sql`${callParticipants.callId} in (select id from calls where state = 'live')`,
      ),
    )
    .returning({ callId: callParticipants.callId });
  const rows = await deps.db
    .select({
      call: calls,
      people: sql<number>`(select count(*)::int from call_participants p
        where p.call_id = calls.id and p.kind = 'person' and p.state in ('in', 'joining'))`,
      // Only people who reached the room: a join that never arrived leaves nothing to rejoin.
      lastLeftAt: sql<string | null>`(select max(p.left_at) from call_participants p
        where p.call_id = calls.id and p.kind = 'person' and p.joined_at is not null)`,
    })
    .from(calls)
    .where(eq(calls.state, "live"));
  const changed = new Set(gone.map((g) => g.callId));
  let ended = 0;
  for (const row of rows) {
    const { call } = row;
    const people = Number(row.people);
    const quietMs = now - call.lastActivityAt.getTime();
    let reason: CallEndReason | null = null;
    const goneMs = row.lastLeftAt ? now - new Date(row.lastLeftAt).getTime() : Number.POSITIVE_INFINITY;
    if (people === 0 && quietMs > EMPTY_GRACE_MS && goneMs > REJOIN_GRACE_MS) reason = "empty";
    else if (people === 1 && quietMs > IDLE_END_MS) reason = "idle";
    else if (quietMs > STALE_END_MS && !(await deps.voice.hasCall(call.orgId, call.id).catch(() => true))) {
      reason = "stale";
    }
    if (reason && (await endCall(deps, call.id, reason))) ended++;
    else if (changed.has(call.id)) await publishCall(deps, call, "call.updated");
  }
  return ended;
}

/** A deleted conversation's live call ends for everyone in it, before its rows go (`channel.delete`). */
export async function endChannelCalls(deps: CallsDeps, orgId: string, channelId: string) {
  const live = await deps.db
    .select({ id: calls.id })
    .from(calls)
    .where(and(eq(calls.orgId, orgId), eq(calls.channelId, channelId), eq(calls.state, "live")));
  for (const call of live) await endCall(deps, call.id, "deleted");
}
