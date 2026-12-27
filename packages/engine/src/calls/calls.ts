import type { Presence, PubSub, VoiceService, VoiceServiceConfig } from "@agenteschat/adapters";
import {
  and,
  type Database,
  type Executor,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  like,
  notInArray,
  or,
  type SQL,
  schema,
  sql,
} from "@agenteschat/db";
import { isFeminineName } from "@agenteschat/i18n/format";
import { isLiveKind } from "@agenteschat/live";
import { cameraSceneMeta, defaultCameraScenes } from "@agenteschat/ui/camera/catalog";
import { readableTitles } from "../artifacts";
import { audienceError, canTalkTo, speakerOf } from "../audience";
import { rootMessageId, UUID } from "../authority";
import { addChannelMember, postRefusal, readableChannelIds, readsOrMayJoin, requireChannelAccess } from "../channels";
import { dmPeople, noDmRefusal, openPersonAgentDm, peopleDmOf } from "../dms";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../errors";
import {
  type CallRing,
  type CallRingEndedEvent,
  type CallRingEvent,
  type CallRingingEvent,
  type CallRingOverEvent,
  publishChannelEvent,
  publishListChanged,
  publishMessageCreated,
  publishPersonEvent,
  publishUserEvent,
} from "../events";
import type { MachineCaller } from "../machine-hub";
import { noticeOn, noticePrefsOf } from "../notice-prefs";
import { callAskOf } from "../notices";
import { notify, resolveNotifications } from "../notifications";
import { can, getMembership, type Membership, requireActiveMembership } from "../organizations";
import { enqueue } from "../outbox";
import { enqueueRingOver } from "../push";
import { personLocale } from "../requester";
import { isRightHand, RIGHT_HAND_AUTO, RIGHT_HAND_DEFAULTS } from "../right-hand";
import { assertAgentsOn, closedRefusal, standingRefusal } from "../standing";
import { officeGroups } from "./camera";
import { callControls } from "./control";
import { agentRingLine, leaveAgentWords, writeMissedLine } from "./missed-line";
import { openCallRecap } from "./recap";
import { liveRecordingOf, type RecordingDeps, stopCallRecording } from "./recordings";
import { isGuest, JOIN_GRACE_MS, present, REJOIN_GRACE_MS } from "./seats";
import {
  type CallAgentAi,
  type CallEndReason,
  type CallJoin,
  type CallKind,
  type CallMediaView,
  type CallOwner,
  type CallParticipantView,
  type CallPresence,
  type CallView,
  type CallWork,
  RING_MS,
} from "./types";

const {
  calls,
  callMeetings,
  callParticipants,
  calendarEvents,
  channels,
  agents,
  agentRuns,
  messages,
  users,
  artifacts,
  notifications,
  organizationMembers,
  organizations,
} = schema;

export const CALL_RECAP_JOB = "call.recap";
export const CALL_SWEEP_JOB = "call.sweep";
export const CALL_SAY_JOB = "call.say";
/** Says what work asked out loud waits on. A kind of its own: an older process would say it as an answer. */
export const CALL_WAIT_JOB = "call.wait";
/** Looks at the AI of the agents in a call (`lookAtCallAis`): on its seat, whom one can't answer now and why. */
export const CALL_AI_JOB = "call.ai";
export const CALL_RING_TIMEOUT_JOB = "call.ring_timeout";
export const CALL_SCREEN_OFF_JOB = "call.screen_off";
/** Each minute with no payload: who the calendar sends to calls and outside meetings. With `callId`: to that call now. */
export const CALENDAR_JOINS_JOB = "calendar.joins";

/** How long after a call ends its recap waits for the last words, unless the voice service says they are all in. */
export const RECAP_DELAY_MS = 20_000;
/** One person alone this long without a word: the call ends (their app asks "Still here?" a minute before). */
export const IDLE_END_MS = 5 * 60_000;
/** No word heard this long and the voice service has no room for it any more: the call is over. */
export const STALE_END_MS = 30 * 60_000;
/**
 * The sweep leaves a call with nobody in it this long: its starter is still being added (leaving ends it at once), or
 * the agent that calls someone is on its way in.
 */
export const EMPTY_GRACE_MS = 30_000;
/** A join handed this recently may still be connecting: the media server not seeing it yet proves nothing. */
const CONNECTING_MS = 10_000;
/**
 * An agent rings this long at most. Longer than the voice service gives one to start (three minutes) before it says it
 * let it go: only one the service says nothing more of (a lost word, no place freed for it) gets here.
 */
export const AGENT_RING_MS = 4 * 60_000;
const CONFIG_TTL_MS = 60_000;

export interface CallsDeps {
  db: Database;
  pubsub: PubSub;
  voice: VoiceService;
  /** Wakes the workers after a job was queued. */
  wake?: () => void;
  now?: () => Date;
  /** The agents' computers: absent, whether an agent's desktop has anything to show isn't known. */
  hub?: MachineCaller;
  /** Where recordings go; absent: calls aren't recorded on this server. */
  recordings?: RecordingDeps;
  /** Who has the app open: a device of theirs that rings. Absent: only the devices that take pushes are known. */
  presence?: Pick<Presence, "online"> | undefined;
}

type CallRow = typeof calls.$inferSelect;
/** Who calls: a person, or an agent that called someone (`agent-rings.ts`). */
type Caller = CallOwner;
/** Whom a call's server lines are written for: who started it, or whom an agent called. */
export const callPerson = (call: Pick<CallRow, "startedByUserId" | "agentRing">) =>
  call.startedByUserId ?? call.agentRing?.personId ?? null;
/** The outside meeting this call is, or null: people who aren't of the workspace hear and speak in it. */
export async function outsideMeetingOf(db: Executor, call: Pick<CallRow, "id" | "orgId">) {
  const [row] = await db
    .select({
      id: callMeetings.id,
      agentId: callMeetings.agentId,
      byUserId: callMeetings.byUserId,
      platform: callMeetings.platform,
      state: callMeetings.state,
      /** Its page says who is there: its voice service tells speakers apart. */
      seesPeople: sql<boolean>`${callMeetings.people}->'total' is not null`,
    })
    .from(callMeetings)
    .where(and(eq(callMeetings.orgId, call.orgId), eq(callMeetings.callId, call.id)));
  return row ?? null;
}

/** The meeting as a member of its call: what is heard in it, whoever says it. Never a person of the workspace. */
export const meetingIdentity = (meetingId: string) => `u:meet_${meetingId}`;
/** That member's name: the voice service seats nobody without one. */
export const MEETING_NAME = "Someone in the meeting";

type ChannelRow = typeof channels.$inferSelect;

const nowOf = (deps: Pick<CallsDeps, "now">) => deps.now?.() ?? new Date();

/** The people in this conversation's live call right now (none when no call is live there). */
export async function peopleInLiveCall(db: Executor, channelId: string): Promise<Set<string>> {
  const rows = await db
    .select({ userId: callParticipants.userId })
    .from(callParticipants)
    .innerJoin(calls, eq(calls.id, callParticipants.callId))
    .where(and(eq(calls.channelId, channelId), eq(calls.state, "live"), eq(callParticipants.state, "in")));
  return new Set(rows.flatMap((r) => (r.userId ? [r.userId] : [])));
}

let configCache: { voice: VoiceService; at: number; value: VoiceServiceConfig } | null = null;
/** The switch while nothing has read it yet. */
const UNREAD_CONFIG: VoiceServiceConfig = { calls: "off", orgs: [], ownAiOrgs: "all" };

/**
 * The voice service's switch, read at most once a minute per process; its last answer stands while it is away. Never
 * read yet, it is off and every agent is on its own AI: the server's key answers only where the switch says so.
 */
export async function voiceConfig(deps: Pick<CallsDeps, "voice" | "now">): Promise<VoiceServiceConfig> {
  const now = nowOf(deps).getTime();
  if (configCache?.voice === deps.voice && now - configCache.at < CONFIG_TTL_MS) return configCache.value;
  try {
    const value = await deps.voice.config();
    configCache = { voice: deps.voice, at: now, value };
    return value;
  } catch {
    if (configCache?.voice === deps.voice) return configCache.value;
    return UNREAD_CONFIG;
  }
}

/** Whether the switch can't be read and never was: what can wait does, rather than take `voiceConfig`'s word for good. */
export const voiceConfigUnread = async (deps: Pick<CallsDeps, "voice" | "now">) =>
  (await voiceConfig(deps)) === UNREAD_CONFIG;

/** Forgets the switch read last (tests). */
export function forgetVoiceConfig() {
  configCache = null;
}

/** Whether calls here can be recorded: the voice service films them and this server keeps recordings. */
export async function recordingAvailable(deps: Pick<CallsDeps, "voice" | "now" | "recordings">) {
  return !!deps.recordings && (await voiceConfig(deps)).recording === "on";
}

/** Whether anyone of the workspace can be brought into a direct call: the voice service makes its agents forget first. */
export async function guestsAvailable(deps: Pick<CallsDeps, "voice" | "now">) {
  return (await voiceConfig(deps)).guests === true;
}

/**
 * Whether this workspace's agents think on their own AI in calls; unlisted, as with a voice service older than the list,
 * the server's answers there for them.
 */
export async function callsOnOwnAi(deps: Pick<CallsDeps, "voice" | "now">, orgId: string) {
  const { ownAiOrgs } = await voiceConfig(deps);
  return ownAiOrgs === "all" || !!ownAiOrgs?.includes(orgId);
}

/** Whether people of this workspace may start calls now: the service lists it, and the workspace may work. */
export async function callsAvailable(deps: Pick<CallsDeps, "db" | "voice" | "now">, orgId: string): Promise<boolean> {
  const config = await voiceConfig(deps);
  if (config.calls !== "on") return false;
  if (config.orgs !== "all" && !config.orgs.includes(orgId)) return false;
  return !(await standingRefusal(deps.db, orgId));
}

/**
 * Whether this workspace's agents may call people: the service lists it, and they speak on their own AI there. Unlisted,
 * as with a voice service older than the list, they have nothing to call with.
 */
export async function agentCallsOn(deps: Pick<CallsDeps, "db" | "voice" | "now">, orgId: string): Promise<boolean> {
  const { agentCallOrgs } = await voiceConfig(deps);
  if (agentCallOrgs !== "all" && !agentCallOrgs?.includes(orgId)) return false;
  return (await callsOnOwnAi(deps, orgId)) && (await callsAvailable(deps, orgId));
}

export const callUnavailable = () =>
  new ConflictError("Calls can't be started in this workspace now", "call.unavailable");

async function requireAvailable(deps: Pick<CallsDeps, "db" | "voice" | "now">, orgId: string) {
  if (!(await callsAvailable(deps, orgId))) throw callUnavailable();
}

/** When someone first came into the call: kept as they come back from a drop, for the direct call's clock. */
export const keepsFirstJoin = (now: Date) =>
  sql`coalesce(${callParticipants.joinedAt}, ${now.toISOString()}::timestamptz)`;

/**
 * Not a call an agent started that rings nobody yet: no person has a seat there, so nobody is shown it. The agent comes
 * in first, and may never get in.
 */
const shownSql = sql`(${calls.startedByAgentId} is null or exists (select 1 from call_participants s
  where s.call_id = ${calls.id} and s.kind = 'person'))`;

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
  const controls = agentIds.length > 0 && call.state === "live" ? await callControls(db, call.id) : new Map();
  return {
    id: call.id,
    channelId: call.channelId,
    kind: kind === "dm" ? "dm" : "channel",
    state: call.state,
    startedAt: call.startedAt.toISOString(),
    startedBy: call.startedByAgentId
      ? { kind: "agent", id: call.startedByAgentId }
      : call.startedByUserId
        ? { kind: "person", id: call.startedByUserId }
        : null,
    endedAt: call.endedAt?.toISOString() ?? null,
    endReason: call.endReason ?? null,
    participants: rows.map(
      (p): CallParticipantView => ({
        kind: p.kind,
        id: (p.kind === "person" ? p.userId : p.agentId) ?? "",
        state: p.state,
        joinedAt: p.joinedAt?.toISOString() ?? null,
        voice: p.kind === "agent" ? (p.voice ?? "on") : null,
        ...(p.kind === "agent"
          ? {
              office: offices.get(p.agentId ?? "") ?? null,
              screenAsked: p.screenBy === "ask",
              controlledBy: controls.get(p.agentId ?? "") ?? null,
              ai: p.ai as CallAgentAi | null,
            }
          : {}),
        micOn: p.micOn,
        cameraOn: p.cameraOn,
        screenOn: p.screenOn,
        ...(p.guest ? { guest: true as const } : {}),
      }),
    ),
    work: await stageWork(db, call, rows),
    recording: call.state === "live" ? await liveRecordingOf(db, call.id) : null,
    meetingId: (await outsideMeetingOf(db, call))?.id ?? null,
  };
}

/** Who is no longer, or never was, in the call. */
const GONE = ["left", "declined", "missed"];

/**
 * The call as one person may see it. A guest sees who is there now and their own seat, never who was asked or left (nor
 * that one of them placed the call), and the stage's file only when it is one they may open.
 */
export async function callViewFor(
  db: Database,
  call: CallRow,
  viewer: { userId: string; guest: boolean },
  channelKind?: string,
): Promise<CallView> {
  return forGuest(db, call, await callView(db, call, channelKind), viewer);
}

async function forGuest(
  db: Database,
  call: CallRow,
  view: CallView,
  viewer: { userId: string; guest: boolean },
): Promise<CallView> {
  if (!viewer.guest) return view;
  const { userId } = viewer;
  const opens = view.work && (await readableTitles(db, { type: "person", userId }, call.orgId, [view.work.fileId]))[0];
  const participants = view.participants.filter((p) => p.id === userId || !GONE.includes(p.state));
  return {
    ...view,
    guest: true,
    startedBy: participants.some((p) => p.id === view.startedBy?.id) ? view.startedBy : null,
    work: opens === undefined ? null : view.work,
    participants,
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
 * The call a run's work was asked for in: the run a `call_ask` woke, and any its work led to (a consult, an answer that
 * came back, a follow-up). Null for other work, a run that only read the ask while at work on something else included.
 */
async function callBehindRun(db: Executor, orgId: string, runId: string): Promise<string | null> {
  if (!UUID.test(runId)) return null;
  const [run] = await db
    .select({ triggerMessageId: agentRuns.triggerMessageId, background: agentRuns.background })
    .from(agentRuns)
    .where(and(eq(agentRuns.orgId, orgId), eq(agentRuns.id, runId)));
  const rootId = run && !run.background ? await rootMessageId(db, orgId, run.triggerMessageId) : null;
  if (!rootId) return null;
  const [root] = await db
    .select({ meta: messages.meta })
    .from(messages)
    .where(and(eq(messages.orgId, orgId), eq(messages.id, rootId)));
  return callAskOf(root?.meta)?.callId ?? null;
}

/**
 * An agent's run came into a live file (`here`) or left it: the call its work was asked for in shows the file on its
 * stage, or stops showing it, while the agent is there. A file opened for anything else never reaches a call: its
 * people, and its recording, would see work from a conversation that isn't theirs. The newest file wins the stage;
 * leaving clears only the file it showed.
 */
export async function callStageChanged(
  deps: Pick<CallsDeps, "db" | "pubsub">,
  input: { orgId: string; agentId: string; fileId: string; runId: string; here: boolean },
) {
  const { db } = deps;
  const { orgId, agentId, fileId } = input;
  const callId = await callBehindRun(db, orgId, input.runId);
  if (!callId) return 0;
  const changed = input.here
    ? await db
        .update(calls)
        .set({ stageAgentId: agentId, stageFileId: fileId })
        .where(
          and(
            eq(calls.orgId, orgId),
            eq(calls.id, callId),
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
            eq(calls.id, callId),
            eq(calls.state, "live"),
            eq(calls.stageAgentId, agentId),
            eq(calls.stageFileId, fileId),
          ),
        )
        .returning();
  for (const call of changed) await publishCall(deps, call, "call.updated");
  return changed.length;
}

/**
 * Tells the channel's subscribers and the sidebars that the call changed, and each guest on their own topic, as they may
 * see it: they never hear the conversation's.
 */
export async function publishCall(
  deps: Pick<CallsDeps, "db" | "pubsub">,
  call: CallRow,
  type: "call.started" | "call.updated" | "call.ended",
) {
  if (!deps.pubsub) return;
  const view = await callView(deps.db, call);
  // As `shownSql`.
  if (call.startedByAgentId && !view.participants.some((p) => p.kind === "person")) return;
  await publishChannelEvent(deps.pubsub, { type, channelId: call.channelId, call: view });
  for (const { id: userId } of view.participants.filter((p) => p.guest)) {
    const theirs = await forGuest(deps.db, call, view, { userId, guest: true });
    await publishUserEvent(deps.pubsub, call.orgId, userId, { type, channelId: call.channelId, call: theirs });
  }
  await publishListChanged(deps.pubsub, call.orgId, "calls");
}

const callableKind = (channel: ChannelRow): CallKind => {
  if (channel.kind === "dm") return "dm";
  if (channel.kind === "channel") return "channel";
  throw new ValidationError("Calls happen in channels and direct conversations", "call.not_here");
};

/** Hands back the controls taken from the call, never in the way of leaving or ending it: one that stays ends with its grace. */
async function handBack(
  deps: Pick<CallsDeps, "db" | "pubsub">,
  callId: string,
  left: { userId: string } | { agentId: string } | null,
) {
  // Here and not at the top: it loads most of the engine, which loads this file.
  const { endCallControls } = await import("../browser/handoff");
  await endCallControls(deps, callId, left).catch(() => {});
}

/** The person may talk in this conversation: a call is one more way of posting in it. */
export async function requireCaller(db: Database, userId: string, orgId: string, channelId: string) {
  return mayPost(await requireChannelAccess(db, userId, orgId, channelId));
}

function mayPost<T extends { membership: Membership; workspace: Membership }>(access: T): T {
  const closed = closedRefusal(access.membership.standing);
  if (closed) throw closed;
  if (!can(access.membership, "post")) throw postRefusal(access.workspace);
  return access;
}

/** Refused unless this person may hold a call in this conversation now, as starting one there would be. */
export async function requireCallPlace(
  deps: Pick<CallsDeps, "db" | "voice" | "now">,
  userId: string,
  orgId: string,
  channelId: string,
) {
  callableKind((await requireCaller(deps.db, userId, orgId, channelId)).channel);
  await requireAvailable(deps, orgId);
}

async function loadCall(db: Executor, orgId: string, callId: string): Promise<CallRow> {
  const [call] = await db
    .select()
    .from(calls)
    .where(and(eq(calls.orgId, orgId), eq(calls.id, callId)));
  if (!call) throw noCall();
  return call;
}

const noCall = () => new NotFoundError("Call not found", "call.not_found");
export const notInCall = () => new ForbiddenError("You aren't in this call", "call.not_in");

/** Access to the call's conversation, null for someone who has none. */
async function conversationAccess(db: Database, userId: string, orgId: string, channelId: string) {
  try {
    return await requireChannelAccess(db, userId, orgId, channelId);
  } catch (error) {
    if (error instanceof ForbiddenError || error instanceof NotFoundError) return null;
    throw error;
  }
}

/**
 * The call, for someone who may read its conversation: what it keeps (its words, recap, recordings) is theirs alone. A
 * guest passes only `callHere`, so whatever asks here refuses them.
 */
export async function callFor(deps: Pick<CallsDeps, "db">, userId: string, orgId: string, callId: string) {
  const call = await loadCall(deps.db, orgId, callId);
  const access = await conversationAccess(deps.db, userId, orgId, call.channelId);
  if (!access) throw noCall();
  return { call, ...access };
}

/**
 * The call, for someone who may be in it: whoever may read its conversation, or while it is live a guest brought in
 * (`invitePerson`), who gets the call itself and nothing of the conversation.
 */
export async function callHere(deps: Pick<CallsDeps, "db">, userId: string, orgId: string, callId: string) {
  const { db } = deps;
  const call = await loadCall(db, orgId, callId);
  const access = await conversationAccess(db, userId, orgId, call.channelId);
  if (access) return { call, ...access, guest: false };
  if (call.state !== "live" || !(await isGuest(db, callId, userId))) throw noCall();
  const membership = await requireActiveMembership(db, userId, orgId);
  const [channel] = await db.select().from(channels).where(eq(channels.id, call.channelId));
  if (!channel) throw noCall();
  return { call, channel, membership, workspace: membership, guest: true };
}

/** `callHere`, for someone who may talk there: a call is one more way of posting. */
export const requireCallerHere = async (deps: Pick<CallsDeps, "db">, userId: string, orgId: string, callId: string) =>
  mayPost(await callHere(deps, userId, orgId, callId));

/** `requireCallerHere`, for what only the conversation's own people do: bring someone in, or take an agent out. */
async function requireMemberHere(deps: Pick<CallsDeps, "db">, userId: string, orgId: string, callId: string) {
  const here = await requireCallerHere(deps, userId, orgId, callId);
  if (here.guest) {
    throw new ForbiddenError(
      "Only people in the direct conversation can bring others or change its agents.",
      "call.guest_invite",
    );
  }
  return here;
}

/** Whether this person may be in calls of the workspace at all, whatever the conversation. */
async function mayCall(db: Database, userId: string, orgId: string): Promise<boolean> {
  const membership = await getMembership(db, userId, orgId);
  return membership !== null && !closedRefusal(membership.standing) && can(membership, "post");
}

/**
 * Where what this person asks of an agent in the call is worked on: the call's conversation, or for a guest their own
 * direct conversation with it, so its work reads what the guest may and answers where they can read it.
 */
export async function workChannel(
  deps: Pick<CallsDeps, "db">,
  call: Pick<CallRow, "id" | "orgId" | "channelId">,
  userId: string,
  agentId: string,
): Promise<string> {
  if (!(await isGuest(deps.db, call.id, userId))) return call.channelId;
  return (await openPersonAgentDm(deps.db, call.orgId, userId, agentId)).id;
}

/**
 * Why a guest can't ask anything of this agent, null when they may: the rules of writing to it in a direct conversation,
 * where their work runs. Null for anyone else in the call.
 */
export async function guestRefusal(
  db: Database,
  call: Pick<CallRow, "id" | "orgId">,
  agent: typeof agents.$inferSelect,
  userId: string,
): Promise<ForbiddenError | null> {
  if (!(await isGuest(db, call.id, userId))) return null;
  const membership = await getMembership(db, userId, call.orgId);
  if (!membership) return new ForbiddenError();
  if (!canTalkTo(agent, userId, speakerOf(membership))) return audienceError(db, agent, userId);
  return noDmRefusal(membership, agent);
}

export async function getCall(deps: Pick<CallsDeps, "db">, userId: string, orgId: string, callId: string) {
  const { call, channel, guest } = await callHere(deps, userId, orgId, callId);
  return callViewFor(deps.db, call, { userId, guest }, channel.kind);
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
/** People from outside would hear the agent answer what is said to it here: a person only watches their meeting. */
export const WATCH_ONLY = { audio: false, video: false, screen: false } as const;

async function joinFor(deps: CallsDeps, call: CallRow, userId: string): Promise<CallJoin> {
  return deps.voice.token(call.orgId, call.id, {
    identity: `u:${userId}`,
    name: await personName(deps.db, userId),
    kind: "person",
    publish: (await outsideMeetingOf(deps.db, call)) ? WATCH_ONLY : PERSON_PUBLISH,
  });
}

/** False when nothing changed: `ringing` never takes the place of a ring going on, or of a seat in the call. */
async function setPerson(
  db: Executor,
  call: CallRow,
  userId: string,
  state: "ringing" | "joining" | "left" | "declined" | "missed",
  now: Date,
  invited?: { by: Caller; guest: boolean },
) {
  const by = invited?.by.kind === "person" ? invited.by.id : null;
  const invite = invited ? { invitedByUserId: by, guest: invited.guest } : {};
  const stamps = state === "joining" ? { leftAt: null } : state === "left" ? { leftAt: now } : ({} as object);
  // Rung again, a device that dropped may still come back by itself.
  const settled = state === "ringing" || state === "missed" ? {} : { dropped: false };
  // A guest's Leave has no `leftAt` (`unlessGuest`), and its session may still be going: rung again, the seat
  // keeps when they left.
  const { state: was, leftAt, updatedAt } = callParticipants;
  const left =
    state === "ringing" ? { leftAt: sql`coalesce(${leftAt}, case when ${was} = 'left' then ${updatedAt} end)` } : {};
  const set = await db
    .insert(callParticipants)
    .values({
      orgId: call.orgId,
      callId: call.id,
      kind: "person",
      userId,
      state,
      updatedAt: now,
      ...invite,
      ...stamps,
    })
    .onConflictDoUpdate({
      target: [callParticipants.callId, callParticipants.userId],
      targetWhere: sql`${callParticipants.kind} = 'person'`,
      set: { state, updatedAt: now, ...invite, ...stamps, ...left, ...settled },
      setWhere: state === "ringing" ? notInArray(was, ["ringing", "joining", "in"]) : undefined,
    })
    .returning({ id: callParticipants.id });
  return set.length > 0;
}

/**
 * This device is joining: the person is on their way until the media server seats it. One device per person in a
 * call, the newest: its `open` takes the seat and the older device is told `media_replaced` ("moved"). A person already
 * in stays in meanwhile: letting the older session go here instead made that device rejoin with a token of its own,
 * which let the newer one go in turn, and the two took the seat from each other until one dropped out of the call.
 * The stamp moves either way, so a leave the media server stamped before this join doesn't take them out.
 *
 * A guest comes in only once every agent there has forgotten the conversation, except back from a short drop: one who
 * pressed Leave was taken for gone by the people who went on talking. `asGuest`: only that lets them in, so once taken
 * out they get no seat.
 */
async function takeSeat(deps: CallsDeps, call: CallRow, userId: string, now: Date, asGuest = false) {
  const theirs = and(eq(callParticipants.callId, call.id), eq(callParticipants.userId, userId));
  const [row] = await deps.db
    .select({
      state: callParticipants.state,
      guest: callParticipants.guest,
      joinedAt: callParticipants.joinedAt,
      leftAt: callParticipants.leftAt,
      dropped: callParticipants.dropped,
      updatedAt: callParticipants.updatedAt,
    })
    .from(callParticipants)
    .where(theirs);
  if (asGuest && !row?.guest) throw noCall();
  if (row?.state === "in") {
    await deps.db.update(callParticipants).set({ updatedAt: now }).where(theirs);
    return;
  }
  // Seated before the agents are told: from here on core gives them nothing of the conversation, so none of it can come
  // in behind their forgetting.
  if (!row?.guest) {
    await setPerson(deps.db, call, userId, "joining", now);
    return;
  }
  const seated = await deps.db
    .update(callParticipants)
    .set({ state: "joining", leftAt: null, dropped: false, updatedAt: now })
    .where(and(theirs, eq(callParticipants.guest, true)))
    .returning({ id: callParticipants.id });
  if (seated.length === 0) throw noCall();
  if (row.joinedAt && justDropped(row, now)) return;
  try {
    await agentsForget(deps, call, now);
  } catch {
    // A device of theirs may have opened its session on this seat already. One that can't be let go may still hear: they
    // are as they were, but as one who just left, so the agents stay guarded, and with no seat it ends by itself.
    // No drop: another device of theirs taking the seat meanwhile makes the agents forget too.
    const out = await letGo(deps, call, userId, null).catch(() => null);
    const { state, joinedAt, leftAt, dropped, updatedAt } = row;
    const back = out
      ? { state, joinedAt, leftAt, updatedAt }
      : state === "left"
        ? { state, joinedAt, leftAt: null, updatedAt: now }
        : { state, joinedAt, leftAt: now, updatedAt };
    await deps.db
      .update(callParticipants)
      .set({ ...back, dropped })
      .where(
        and(
          theirs,
          // Not one being taken out meanwhile.
          eq(callParticipants.guest, true),
          out
            ? and(eq(callParticipants.state, "left"), eq(callParticipants.updatedAt, out.at))
            : inArray(callParticipants.state, ["in", "joining"]),
        ),
      );
    throw callUnavailable();
  }
  // Taken out while the agents were told.
  if (!(await isGuest(deps.db, call.id, userId))) throw noCall();
}

/**
 * Out by a drop a moment ago, so back without anyone letting them in. A guest who pressed Leave, or never arrived, has
 * no `leftAt` (`unlessGuest`).
 */
const justDropped = (seat: { state: string; leftAt: Date | null }, now: Date) =>
  seat.state === "left" && seat.leftAt !== null && now.getTime() - seat.leftAt.getTime() < REJOIN_GRACE_MS;

/** A seat's `leftAt`: `at`, or null for a guest whose going is no drop, so the agents forget when they come back. */
const unlessGuest = (noDrop: SQL, at: Date) =>
  sql<Date | null>`case when ${callParticipants.guest} and ${noDrop} then null else ${at.toISOString()}::timestamptz end`;

/**
 * Lets go the media session of someone who may not have it: taken out with no right to the conversation, or a guest who
 * holds no seat (the agents haven't forgotten for them). `true`: they are to get no seat from it.
 */
export async function turnedAway(
  deps: Pick<CallsDeps, "db" | "voice" | "now">,
  call: CallRow,
  userId: string,
  { evenDropped = false } = {},
): Promise<boolean> {
  const [seat] = await deps.db
    .select({ state: callParticipants.state, guest: callParticipants.guest, leftAt: callParticipants.leftAt })
    .from(callParticipants)
    .where(and(eq(callParticipants.callId, call.id), eq(callParticipants.userId, userId)));
  // No row: the meeting's own session, nobody of the workspace.
  if (!seat) return false;
  const stays = seat.guest
    ? seat.state === "in" || seat.state === "joining" || (!evenDropped && justDropped(seat, nowOf(deps)))
    : (await conversationAccess(deps.db, userId, call.orgId, call.channelId)) !== null;
  if (stays) return false;
  await deps.voice.removePerson(call.orgId, call.id, `u:${userId}`).catch(() => {});
  return true;
}

/** A guest is coming in: every agent in the call forgets what it heard, read and was doing. Throws when one may not have. */
async function agentsForget(deps: CallsDeps, call: CallRow, now: Date) {
  // First: with none, a guest's seat guards nothing.
  await deps.db.update(calls).set({ freshAt: now }).where(eq(calls.id, call.id));
  if (!(await voiceConfig(deps)).guests) throw callUnavailable();
  const here = await deps.db
    .select({ agentId: callParticipants.agentId })
    .from(callParticipants)
    .where(
      and(
        eq(callParticipants.callId, call.id),
        eq(callParticipants.kind, "agent"),
        inArray(callParticipants.state, ["in", "joining"]),
      ),
    );
  await Promise.all(
    here.map(({ agentId }) => agentId && deps.voice.agentNow(call.orgId, call.id, agentId, { fresh: true })),
  );
}

/**
 * The media server seated one of this person's devices (its `open` was answered): they are in, whatever events from
 * it are still on their way. Its `participant` event comes only when the person had no session there yet, so a
 * device taking the seat from their other one would otherwise stay `joining` until the sweep marked them gone.
 * Only from `joining`: an `open` answered after the person left must not put them back, and a real rejoin takes the
 * seat again first. Someone in already only has their seat's stamp moved: what was heard of them before it is old.
 * One taken out while it opened is let go and refused.
 */
export async function personSeated(
  deps: Pick<CallsDeps, "db" | "pubsub" | "now" | "wake" | "voice">,
  call: CallRow,
  userId: string,
) {
  const now = nowOf(deps);
  const seated = await deps.db
    .update(callParticipants)
    .set({ state: "in", joinedAt: keepsFirstJoin(now), leftAt: null, updatedAt: now })
    .where(
      and(
        eq(callParticipants.callId, call.id),
        eq(callParticipants.userId, userId),
        eq(callParticipants.state, "joining"),
      ),
    )
    .returning({ id: callParticipants.id });
  if (!seated.length) {
    const already = await deps.db
      .update(callParticipants)
      .set({ updatedAt: now })
      .where(
        and(
          eq(callParticipants.callId, call.id),
          eq(callParticipants.userId, userId),
          eq(callParticipants.state, "in"),
        ),
      )
      .returning({ id: callParticipants.id });
    // Being taken out reads as a drop until the media server has let them go, and this session may be a newer one.
    if (!already.length && (await turnedAway(deps, call, userId, { evenDropped: true }))) throw notInCall();
    return;
  }
  await deps.db.update(calls).set({ lastActivityAt: now }).where(eq(calls.id, call.id));
  await publishCall(deps, call, "call.updated");
  await bringInvited(deps, call, userId);
  await lookAtAis(deps, call);
}

/** A person is in a call: the agents a calendar event invites to it come now, not with the next minute's job. */
export async function bringInvited(
  deps: Pick<CallsDeps, "db" | "now" | "wake">,
  call: Pick<CallRow, "id" | "orgId" | "channelId">,
  userId: string,
) {
  const [event] = await deps.db
    .select({ id: calendarEvents.id })
    .from(calendarEvents)
    .where(and(eq(calendarEvents.channelId, call.channelId), calendarEvents.call, isNull(calendarEvents.deletedAt)))
    .limit(1);
  if (!event) return;
  await enqueue(deps.db, {
    orgId: call.orgId,
    kind: CALENDAR_JOINS_JOB,
    payload: { callId: call.id },
    dedupeKey: `${CALENDAR_JOINS_JOB}:${call.id}:${userId}:${nowOf(deps).getTime()}`,
  });
  deps.wake?.();
}

/** Someone came into the call: whether its agents can answer them is looked at, and their computers are wanted. */
export async function lookAtAis(deps: Pick<CallsDeps, "db" | "wake">, call: Pick<CallRow, "id" | "orgId">) {
  await enqueue(deps.db, {
    orgId: call.orgId,
    kind: CALL_AI_JOB,
    payload: { callId: call.id },
    dedupeKey: `${CALL_AI_JOB}:${call.id}:${crypto.randomUUID()}`,
  });
  deps.wake?.();
}

/**
 * Starts the conversation's call, or joins the one going on: at most one live call per conversation. A new call in a
 * DM rings the other people in it, and invites the agent of a DM with an agent. A guest of the live one joins it from
 * its conversation's address too, as older apps ask, and never starts one there.
 */
export async function startOrJoinCall(
  deps: CallsDeps,
  userId: string,
  orgId: string,
  channelId: string,
): Promise<{ call: CallView; join: CallJoin }> {
  const { db } = deps;
  const [invited] = await db
    .select({ id: calls.id })
    .from(calls)
    .innerJoin(callParticipants, eq(callParticipants.callId, calls.id))
    .where(
      and(
        eq(calls.orgId, orgId),
        eq(calls.channelId, channelId),
        eq(calls.state, "live"),
        eq(callParticipants.userId, userId),
        eq(callParticipants.guest, true),
      ),
    );
  if (invited) {
    const join = await callToken(deps, userId, orgId, invited.id);
    return { call: await getCall(deps, userId, orgId, invited.id), join };
  }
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
  const dmAgent = dmAgentId && (await requireAgentCaller(deps, channel, membership, userId, dmAgentId));
  const now = nowOf(deps);
  let [call] = await db
    .select()
    .from(calls)
    .where(and(eq(calls.channelId, channelId), eq(calls.state, "live")));
  let started = false;
  let called = false;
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
      await ring(deps, call, channel, other, { kind: "person", id: userId });
    }
    if (dmAgent) called = await seatAgent(deps, call, dmAgent.id, userId);
  }
  const [fresh] = await db.select().from(calls).where(eq(calls.id, call.id));
  const current = fresh ?? call;
  await publishCall(deps, current, started ? "call.started" : "call.updated");
  const view = await callView(db, current, channel.kind);
  // The agent rings with this answer; the voice service takes it meanwhile, so the person's own join never waits on
  // that. Only now: one it can't take ends the call, which people must have heard start.
  if (called && dmAgent)
    void voiceAgent(deps, current, dmAgent, userId)
      .catch(() => {})
      .then(async () => {
        const later = await loadCall(db, orgId, current.id);
        if (later.state === "live") await publishCall(deps, later, "call.updated");
      })
      .catch(() => {});
  return { call: view, join };
}

/** A picture's address longer than this (one kept inside it) would take an event past what the pub/sub carries. */
const IMAGE_URL_MAX = 2000;

/** The rings of this person `where` picks, in the workspaces they are a member of. `live`: the call goes on and still rings them. */
async function ringsOf(db: Executor, userId: string, where: SQL | undefined) {
  const rows = await db
    .select({
      id: notifications.id,
      orgId: notifications.orgId,
      orgName: organizations.name,
      prefs: organizationMembers.noticePrefs,
      source: notifications.source,
      reason: sql<CallRingEndedEvent["reason"] | null>`${notifications.latest}->>'reason'`,
      createdAt: notifications.createdAt,
      fromId: sql<string | null>`${notifications.actors}->0->>'id'`,
      fromAgent: agents.id,
      fromName: sql<string | null>`coalesce(${users.name}, ${agents.name})`,
      fromImage: users.image,
      fromLook: agents.appearance,
      line: sql<string | null>`${notifications.latest}->>'text'`,
      live: sql<boolean>`exists (select 1 from call_participants p join calls c on c.id = p.call_id and c.state = 'live'
        where p.org_id = ${notifications.orgId} and p.call_id = (${notifications.source}->>'callId')::uuid and p.user_id = ${userId} and p.state = 'ringing')`,
    })
    .from(notifications)
    .innerJoin(
      organizationMembers,
      and(eq(organizationMembers.orgId, notifications.orgId), eq(organizationMembers.userId, notifications.userId)),
    )
    .innerJoin(organizations, eq(organizations.id, notifications.orgId))
    .leftJoin(users, eq(users.id, sql`${notifications.actors}->0->>'id'`))
    .leftJoin(
      agents,
      and(
        eq(agents.orgId, notifications.orgId),
        eq(
          agents.id,
          sql`case when ${notifications.actors}->0->>'type' = 'agent' then (${notifications.actors}->0->>'id')::uuid end`,
        ),
      ),
    )
    .where(and(eq(notifications.userId, userId), eq(notifications.kind, "call_incoming"), where));
  return rows.map((r) => {
    const { callId, channelId, dmId } = r.source as { callId: string; channelId?: string; dmId?: string };
    const image = r.fromImage && r.fromImage.length <= IMAGE_URL_MAX ? r.fromImage : null;
    const ring: CallRing = {
      ringId: r.id,
      callId,
      orgId: r.orgId,
      orgName: r.orgName,
      ...(channelId ? { channelId } : {}),
      // Only a direct call has guests, whose ring names no conversation.
      kind: channelId && !dmId ? "channel" : "dm",
      from: {
        kind: r.fromAgent ? "agent" : "person",
        id: r.fromId ?? "",
        name: r.fromName ?? "",
        image,
        ...(r.fromLook ? { appearance: r.fromLook } : {}),
      },
      ...(r.line ? { reason: r.line } : {}),
      endsAt: new Date(r.createdAt.getTime() + RING_MS).toISOString(),
    };
    const alert = noticeOn(noticePrefsOf(r.prefs), { kind: "call_incoming", waiting: true });
    return { ring, live: r.live, reason: r.reason, alert };
  });
}

/**
 * What rings this person now, in any workspace of theirs. With `ringId`, also how that ring ended: null while it goes
 * on. One that isn't theirs, or whose workspace they left, is `ended`.
 */
export async function callsRinging(
  deps: Pick<CallsDeps, "db" | "now">,
  userId: string,
  ringId?: string,
): Promise<{ rings: CallRing[]; over: CallRingEndedEvent["reason"] | null }> {
  const now = nowOf(deps);
  const open = and(isNull(notifications.doneAt), gt(notifications.createdAt, new Date(now.getTime() - RING_MS)));
  const rings = (await ringsOf(deps.db, userId, open)).filter((r) => r.live).map((r) => r.ring);
  if (!ringId || rings.some((r) => r.ringId === ringId)) return { rings, over: null };
  const [asked] = await ringsOf(deps.db, userId, eq(notifications.id, ringId));
  if (!asked) return { rings, over: "ended" };
  // Past its time with nothing written yet: the timer that marks it missed is on its way.
  return { rings, over: asked.reason ?? (asked.ring.endsAt <= now.toISOString() ? "missed" : null) };
}

/** `line`: why, for whoever is called: on the ring, its push, and the missed call's. */
export async function ring(
  deps: CallsDeps,
  call: CallRow,
  channel: ChannelRow,
  userId: string,
  from: Caller,
  guest = false,
  line?: string,
) {
  const now = nowOf(deps);
  // Invited twice at once, one ring: in the call or rung already, they are left as they are.
  if (!(await setPerson(deps.db, call, userId, "ringing", now, { by: from, guest }))) return;
  // One timer per ring: a person rung again (after a decline or a miss) gets a fresh one, and the old one finds a
  // newer ring than its own and leaves it be.
  await enqueue(deps.db, {
    orgId: call.orgId,
    kind: CALL_RING_TIMEOUT_JOB,
    payload: { callId: call.id, userId, ringAt: now.toISOString() },
    dedupeKey: `${CALL_RING_TIMEOUT_JOB}:${call.id}:${userId}:${now.getTime()}`,
    runAt: new Date(now.getTime() + RING_MS),
  });
  // Written before anyone is told: its id names the ring. Stamped as the seat is, so it ends when the timer runs.
  const [row] = await notify(
    { ...deps, now: () => now },
    {
      orgId: call.orgId,
      userIds: [userId],
      kind: "call_incoming",
      // Per ring: the key of an earlier ring of this person (declined or missed, so done) would swallow this one and
      // its push, as a non-merging kind notifies once per key.
      groupKey: `call:${call.id}:${now.getTime()}`,
      waiting: true,
      actor: actorOf(from),
      ...(line ? { latest: { text: line } } : {}),
      // A guest's opens the call alone: the conversation isn't theirs.
      source: guest
        ? { callId: call.id }
        : { callId: call.id, channelId: channel.id, dmId: channel.kind === "dm" ? channel.id : undefined },
    },
  ).catch(() => []);
  const [rung] = row ? await ringsOf(deps.db, userId, eq(notifications.id, row.id)).catch(() => []) : [];
  // The call ended before the row was written, and whoever ended it found no ring to stop.
  if (rung && !rung.live) {
    // Nor, when the seat came last, one to end: its timer would tell of a missed call nobody was shown.
    await deps.db
      .update(callParticipants)
      .set({ state: "missed" })
      .where(
        and(
          eq(callParticipants.callId, call.id),
          eq(callParticipants.userId, userId),
          eq(callParticipants.state, "ringing"),
        ),
      );
    return stopRinging(deps, call, userId, "ended");
  }
  if (rung) {
    const { ring, alert } = rung;
    await publishPersonEvent(deps.pubsub, userId, { type: "call.ring", ...ring, alert } satisfies CallRingEvent);
  }
  await publishUserEvent(deps.pubsub, call.orgId, userId, {
    type: "call.ringing",
    callId: call.id,
    channelId: call.channelId,
    kind: channel.kind === "dm" ? "dm" : "channel",
    from,
  } satisfies CallRingingEvent);
  // Last: workers woken before the push was queued would leave it for their next turn.
  deps.wake?.();
}

const actorOf = (from: Caller) => ({
  type: from.kind === "agent" ? ("agent" as const) : ("user" as const),
  id: from.id,
});

/** Who rang this seat: who invited them, else who started the call. */
const callerOf = (call: CallRow, invitedBy: string | null): Caller | null => {
  const userId = invitedBy ?? call.startedByUserId;
  if (userId) return { kind: "person", id: userId };
  return call.startedByAgentId ? { kind: "agent", id: call.startedByAgentId } : null;
};

/** The rings of a call whose end nobody has written yet. */
const openRings = (call: CallRow) =>
  and(
    eq(notifications.orgId, call.orgId),
    eq(notifications.kind, "call_incoming"),
    like(notifications.groupKey, `call:${call.id}%`),
    sql`${notifications.latest}->>'reason' is null`,
    // Put away in Activity by hand, it still rings on their devices.
    or(isNull(notifications.doneAt), and(notifications.doneByUser, isNotNull(notifications.doneAt))),
  );

/**
 * The ring stops on every device of this person, or the call itself when they are taken out, and its inbox row goes.
 * Runs on every join too, so `call.ring_over` is said only for a ring that was going: the first end written on its row.
 */
async function stopRinging(
  deps: Pick<CallsDeps, "db" | "pubsub" | "wake">,
  call: CallRow,
  userId: string,
  reason: CallRingEndedEvent["reason"],
) {
  await publishUserEvent(deps.pubsub, call.orgId, userId, {
    type: "call.ring_ended",
    callId: call.id,
    channelId: call.channelId,
    reason,
  });
  const over = await deps.db
    .update(notifications)
    .set({ latest: sql`${notifications.latest} || ${JSON.stringify({ reason })}::jsonb` })
    .where(and(openRings(call), eq(notifications.userId, userId)))
    .returning({ ringId: notifications.id })
    .catch(() => []);
  for (const { ringId } of over) {
    await publishPersonEvent(deps.pubsub, userId, {
      type: "call.ring_over",
      ringId,
      callId: call.id,
      orgId: call.orgId,
      reason,
    } satisfies CallRingOverEvent);
  }
  await resolveNotifications(deps, call.orgId, {
    // Every ring of this call, and rows keyed `call:<id>` alone from before rings had keys of their own.
    groupKeyPrefix: `call:${call.id}`,
    userIds: [userId],
    kind: "call_incoming",
  }).catch(() => 0);
  // One whose time ran out has stopped on the phones by itself.
  if (reason === "missed") return;
  // Phones hear of it after the row is done, so no push of the ring is made behind this one.
  for (const { ringId } of over) {
    if (await enqueueRingOver(deps.db, call.orgId, userId, ringId).catch(() => false)) deps.wake?.();
  }
}

export async function callToken(deps: CallsDeps, userId: string, orgId: string, callId: string) {
  const here = await callHere(deps, userId, orgId, callId);
  const { call } = here;
  if (call.state !== "live") throw new ConflictError("This call has ended", "call.ended");
  mayPost(here);
  await requireAvailable(deps, orgId);
  await takeSeat(deps, call, userId, nowOf(deps), here.guest);
  await stopRinging(deps, call, userId, "answered");
  await publishCall(deps, call, "call.updated");
  return joinFor(deps, call, userId);
}

/** People in the call now (their apps connected, or on their way). Agents never count: a call is its people's. */
async function peopleIn(db: Executor, callId: string, now: Date, graceMs = JOIN_GRACE_MS) {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(callParticipants)
    .where(and(eq(callParticipants.callId, callId), eq(callParticipants.kind, "person"), present(now, graceMs)));
  return Number(row?.n ?? 0);
}

/**
 * `ago`: a leave told again as its first word had no answer, this many milliseconds after it. A seat taken since is
 * another device's of theirs, or this one's back: it stays, with its media.
 */
export async function leaveCall(deps: CallsDeps, userId: string, orgId: string, callId: string, ago?: number) {
  const { call } = await callHere(deps, userId, orgId, callId);
  if (call.state !== "live") return;
  const seatedBy = ago === undefined ? undefined : new Date(nowOf(deps).getTime() - ago);
  if (seatedBy) {
    const [seat] = await deps.db
      .select({ updatedAt: callParticipants.updatedAt })
      .from(callParticipants)
      .where(and(eq(callParticipants.callId, call.id), eq(callParticipants.userId, userId)));
    if (!seat || seat.updatedAt > seatedBy) return;
  }
  // Their devices leave the media server too (`sfu` calls), named: it refuses a person with no name. Not awaited: the
  // leave never waits on the voice service, and the call's end or the service's 30 s presence window closes the session
  // anyway.
  const name = await personName(deps.db, userId);
  void deps.voice
    .media(call.orgId, call.id, {
      identity: `u:${userId}`,
      name,
      publish: PERSON_PUBLISH,
      request: { op: "close" },
    })
    .catch(() => null);
  await personLeft(deps, call, userId, "left", seatedBy);
}

/**
 * A person left (their app, or the voice service saw them go): the call ends with its last person, unless they only
 * dropped; then the sweep ends it once `REJOIN_GRACE_MS` passes with nobody back. `seatedBy`: only if they took no
 * seat after it.
 */
export async function personLeft(
  deps: CallsDeps,
  call: CallRow,
  userId: string,
  how: "left" | "dropped" = "left",
  seatedBy?: Date,
) {
  const now = nowOf(deps);
  const left = await deps.db
    .update(callParticipants)
    .set({
      state: "left",
      leftAt:
        how === "left" ? unlessGuest(sql`true`, now) : unlessGuest(sql`${callParticipants.state} = 'joining'`, now),
      // The media server's word that comes after a Leave or a removal makes neither a drop.
      dropped: how === "dropped" && sql`(${callParticipants.dropped} or ${callParticipants.state} <> 'left')`,
      updatedAt: now,
      ...NO_MEDIA,
    })
    .where(
      and(
        eq(callParticipants.callId, call.id),
        eq(callParticipants.userId, userId),
        // Left already, by a removal under way or a drop: the stamp keeps `letGo` from putting them back, and a guest's
        // Leave makes theirs no drop. The media server's word that comes after a Leave changes nothing.
        how === "left"
          ? inArray(callParticipants.state, ["in", "joining", "left"])
          : sql`(${callParticipants.state} in ('in', 'joining') or (${callParticipants.state} = 'left' and ${callParticipants.leftAt} is not null))`,
        seatedBy ? sql`${callParticipants.updatedAt} <= ${seatedBy.toISOString()}::timestamptz` : undefined,
      ),
    )
    .returning({ id: callParticipants.id });
  if (seatedBy && left.length === 0) return;
  if (how === "left") await handBack(deps, call.id, { userId });
  if (how === "left" && ((await peopleIn(deps.db, call.id, now)) === 0 || (await nobodyArriving(deps, call, now))))
    await endEmpty(deps, call);
  else await publishCall(deps, call, "call.updated");
}

/** Ends a call its people left. An outside meeting goes on: they only watched it. */
async function endEmpty(deps: CallsDeps, call: CallRow) {
  if (await outsideMeetingOf(deps.db, call)) await publishCall(deps, call, "call.updated");
  else await endCall(deps, call.id, "empty");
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
  const { call, channel } = await callHere(deps, userId, orgId, callId);
  const declined = await deps.db
    .update(callParticipants)
    .set({ state: "declined", dropped: false, updatedAt: nowOf(deps) })
    .where(
      and(
        eq(callParticipants.callId, call.id),
        eq(callParticipants.userId, userId),
        eq(callParticipants.state, "ringing"),
      ),
    )
    .returning({ id: callParticipants.id });
  // Answered on another device a moment before, or over: whoever moved the seat says how the ring ended.
  if (declined.length === 0) return;
  await stopRinging(deps, call, userId, "declined");
  if (call.state !== "live") return;
  await endIfNobodyLeftToAnswer(deps, call, channel);
}

/**
 * A direct call whose other side said no or never answered: nobody is left to talk to, nor an agent brought in. One an
 * agent started is its people's alone: the agent never waits in it by itself.
 */
async function endIfNobodyLeftToAnswer(deps: CallsDeps, call: CallRow, channel: Pick<ChannelRow, "kind">) {
  if (channel.kind !== "dm") return publishCall(deps, call, "call.updated");
  const byAgent = call.startedByAgentId !== null;
  const waiting = await deps.db
    .select({ id: callParticipants.id })
    .from(callParticipants)
    .where(
      and(
        eq(callParticipants.callId, call.id),
        byAgent
          ? eq(callParticipants.state, "ringing")
          : sql`(${callParticipants.state} = 'ringing' or (${callParticipants.kind} = 'agent' and ${callParticipants.state} in ('joining', 'in')))`,
      ),
    );
  if (waiting.length === 0 && (await peopleIn(deps.db, call.id, nowOf(deps))) <= (byAgent ? 0 : 1))
    await endEmpty(deps, call);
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
    .returning({ invitedBy: callParticipants.invitedByUserId, guest: callParticipants.guest });
  const [seat] = missed;
  if (!seat) return;
  await stopRinging(deps, call, userId, "missed");
  await notifyMissed(deps, call, userId, callerOf(call, seat.invitedBy), seat.guest);
  deps.wake?.();
  if (call.state !== "live") return;
  const [channel] = await deps.db.select().from(channels).where(eq(channels.id, call.channelId));
  if (channel) await endIfNobodyLeftToAnswer(deps, call, channel);
}

/** The missed call opens its conversation. A guest's opens the one they have with who called them, if any. */
async function notifyMissed(deps: CallsDeps, call: CallRow, userId: string, from: Caller | null, guest: boolean) {
  const [channel] = guest
    ? await peopleDmOf(deps.db, call.orgId, userId, from?.id ?? "")
    : await deps.db
        .select({ id: channels.id, kind: channels.kind })
        .from(channels)
        .where(eq(channels.id, call.channelId));
  await notify(deps, {
    orgId: call.orgId,
    userIds: [userId],
    kind: "call_missed",
    groupKey: `call_missed:${call.id}`,
    actor: from && actorOf(from),
    ...(from?.kind === "agent" && call.agentRing
      ? { latest: { text: await agentRingLine(deps.db, call.agentRing) } }
      : {}),
    source: { callId: call.id, channelId: channel?.id, dmId: channel?.kind === "dm" ? channel.id : undefined },
  }).catch(() => []);
}

const NO_MEDIA = { micOn: null, cameraOn: null, screenOn: null, screenBy: null };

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
  // A screen that went off is nobody's anymore, but one someone stopped stays so; one not on yet keeps why it was asked
  // to show.
  const screenBy = sql`case when ${callParticipants.screenOn} and ${media.screenOn}::boolean is not true and coalesce(${callParticipants.screenBy} not in ('stopped', 'empty'), true) then null else ${callParticipants.screenBy} end`;
  const changed = await db
    .update(callParticipants)
    .set({ ...media, screenBy })
    .where(same)
    .returning({ id: callParticipants.id });
  return changed.length > 0;
}

/**
 * Why an agent's screen shows in the call (`call_participants.screen_by`). `work` never replaces another reason, and
 * `null` (its work is over) clears only `work`. `empty`: asked for, with nothing on its desktop to show, so it went off
 * until something is there. `asked`: someone asked for this now, the one thing that undoes a stop.
 * False, with nothing changed: a stop holds, so the screen stays off.
 */
export async function setScreenBy(
  db: Executor,
  callId: string,
  agentId: string,
  by: "ask" | "work" | "stopped" | "empty" | null,
  asked = by === "stopped",
): Promise<boolean> {
  const now = callParticipants.screenBy;
  const value =
    by === "work"
      ? sql`case when coalesce(${now}, 'empty') = 'empty' and ${callParticipants.screenOn} is not true then 'work' else ${now} end`
      : by === null
        ? sql`nullif(${now}, 'work')`
        : by;
  const set = await db
    .update(callParticipants)
    .set({ screenBy: value })
    .where(
      and(
        eq(callParticipants.callId, callId),
        eq(callParticipants.agentId, agentId),
        asked ? undefined : sql`${now} is distinct from 'stopped'`,
      ),
    )
    .returning({ id: callParticipants.id });
  return set.length > 0;
}

/** Whether someone asked for the agent's screen to stay off in the call. */
export async function screenStopped(db: Executor, callId: string, agentId: string): Promise<boolean> {
  const [seat] = await db
    .select({ screenBy: callParticipants.screenBy })
    .from(callParticipants)
    .where(and(eq(callParticipants.callId, callId), eq(callParticipants.agentId, agentId)));
  return seat?.screenBy === "stopped";
}

/** My microphone, camera and screen in a live call, as my device says them. */
export async function callMedia(deps: CallsDeps, userId: string, orgId: string, callId: string, media: CallMediaView) {
  const { call } = await callHere(deps, userId, orgId, callId);
  if (call.state !== "live") return;
  if (await setCallMedia(deps.db, call.id, { kind: "person", id: userId }, media)) {
    await publishCall(deps, call, "call.updated");
  }
}

/** Someone spoke or said they are still there: the idle end starts over. */
export async function callActivity(deps: CallsDeps, userId: string, orgId: string, callId: string) {
  const { call } = await callHere(deps, userId, orgId, callId);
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
export async function requireAgentCaller(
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
  // Paused by an admin, it would sit there and answer nobody.
  await assertAgentsOn(db, channel.orgId);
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

/**
 * The right hand as people outside meet it: as every workspace starts with it. Its row's name, look and voice may be the
 * workspace's own, and say something of it.
 */
export const outsideLodi = () => ({
  name: RIGHT_HAND_DEFAULTS.name,
  role: RIGHT_HAND_AUTO.role,
  appearance: RIGHT_HAND_DEFAULTS.appearance,
  look: "calm" as const,
});

/** The room of an outside meeting: the one the right hand starts with, whatever this workspace changed it to. */
export function outsideCamera() {
  const { name, role } = outsideLodi();
  const [scene] = defaultCameraScenes([{ id: name, role }]);
  const meta = cameraSceneMeta(scene) as NonNullable<ReturnType<typeof cameraSceneMeta>>;
  return { scene: meta.id, name: meta.name, line: meta.line };
}

/** How the right hand joins an outside meeting, whatever its row says: with no voice taken, the service picks its own. */
const outsideJoin = () => {
  const { name, role, look } = outsideLodi();
  return {
    name,
    role,
    look,
    pace: "normal" as const,
    voiceId: null,
    voiceSource: "auto" as const,
    voiceHint: isFeminineName(name) ? ("feminine" as const) : ("masculine" as const),
    takenVoiceIds: [],
    outside: true as const,
  };
};

/**
 * Brings an agent into the call: the voice service answers whether it is in, or joins in a moment. One in it already,
 * or on its way, is left as it is.
 */
async function bringAgent(
  deps: CallsDeps,
  call: CallRow,
  channel: ChannelRow,
  membership: Membership,
  userId: string,
  agentId: string,
  firstOnly: boolean,
) {
  const outside = await outsideMeetingOf(deps.db, call);
  if (outside && outside.agentId !== agentId) {
    throw new ConflictError("Only Lodi joins outside meetings.", "meeting.one_agent");
  }
  const agent = await requireAgentCaller(deps, channel, membership, userId, agentId);
  if (await seatAgent(deps, call, agentId, userId, firstOnly))
    await voiceAgent(deps, call, agent, userId, outside !== null);
}

/** The agent's seat, `joining`; false when it is in the call already, or on its way (`firstOnly`: or was ever in it). */
export async function seatAgent(
  deps: CallsDeps,
  call: CallRow,
  agentId: string,
  userId: string,
  firstOnly = false,
): Promise<boolean> {
  const { db } = deps;
  const now = nowOf(deps);
  const brought = await db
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
      // Called again after it left: it has yet to pick up.
      set: { state: "joining", invitedByUserId: userId, updatedAt: now, joinedAt: null, leftAt: null, ai: null },
      setWhere: firstOnly ? sql`false` : sql`not ${present(now, JOIN_GRACE_MS)}`,
    })
    .returning({ id: callParticipants.id });
  if (brought.length === 0) return false;
  await db.update(calls).set({ hadAgent: true }).where(eq(calls.id, call.id));
  await lookAtAis(deps, call);
  return true;
}

/** The voice service takes a seated agent, as people `outside` know it in their meeting; one it doesn't take leaves its seat. */
export async function voiceAgent(
  deps: CallsDeps,
  call: CallRow,
  agent: typeof agents.$inferSelect,
  userId: string,
  outside = false,
) {
  const { db } = deps;
  const agentId = agent.id;
  const now = nowOf(deps);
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
      pace: agent.callPace,
      locale,
      ...(outside ? outsideJoin() : {}),
    })
    .catch(async (error) => {
      // Never a tile left ringing for an agent the service never took.
      await agentGone(deps, call, agentId, nowOf(deps));
      throw error;
    });
  // A first voice, or an automatic one the service picked again; a person's choice stays.
  if (!outside && answer.voiceId && answer.voiceId !== agent.voiceId && agent.voiceSource !== "chosen") {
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
      voice: answer.voice,
      // Still joining says nothing new: the agent's own arrival may have been told before this answer.
      ...(answer.state === "joined" ? { state: "in" as const, joinedAt: keepsFirstJoin(now) } : {}),
      updatedAt: now,
    })
    .where(
      and(
        eq(callParticipants.callId, call.id),
        eq(callParticipants.agentId, agentId),
        // Taken out, or the call over, while the service answered.
        inArray(callParticipants.state, ["joining", "in"]),
      ),
    );
}

/** `firstOnly`: one that was in the call and left, or was taken out, isn't brought back. */
export async function inviteAgent(
  deps: CallsDeps,
  userId: string,
  orgId: string,
  callId: string,
  agentId: string,
  { firstOnly = false }: { firstOnly?: boolean } = {},
) {
  const { call, channel, membership } = await requireMemberHere(deps, userId, orgId, callId);
  if (call.state !== "live") throw new ConflictError("This call has ended", "call.ended");
  await requireAvailable(deps, orgId);
  await bringAgent(deps, call, channel, membership, userId, agentId, firstOnly);
  await publishCall(deps, call, "call.updated");
  return callView(deps.db, call, channel.kind);
}

/**
 * Rings a person into the call, on every device of theirs: the same ring as a DM's. Only someone who may be in the
 * conversation: in a channel, who reads it, or whom the caller may add to it (added first). In a DM, its own people, and
 * anyone else of the workspace as a guest of the live call, who gets nothing of the conversation. Someone in the call
 * already is left as they are; someone who declined or missed it is rung again.
 */
export async function invitePerson(deps: CallsDeps, userId: string, orgId: string, callId: string, personId: string) {
  const { call, channel } = await requireMemberHere(deps, userId, orgId, callId);
  if (call.state !== "live") throw new ConflictError("This call has ended", "call.ended");
  await requireAvailable(deps, orgId);
  if (personId === userId) throw new ValidationError("You are in this call already", "call.person_self");
  const name = await personName(deps.db, personId);
  const guest = channel.kind === "dm" && !dmPeople(channel.dmKey).includes(personId);
  if (guest) {
    if (!(await voiceConfig(deps)).guests || (await outsideMeetingOf(deps.db, call))) {
      throw new ForbiddenError("Only the people of this conversation join its call", "call.person_not_here");
    }
    if (!(await mayCall(deps.db, personId, orgId))) {
      throw new ForbiddenError(`${name || "This person"} can't join calls in this workspace.`, "call.person_may_not", {
        name,
      });
    }
  } else if (channel.kind === "dm") {
    // Its own people may always be rung.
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
  await ring(deps, call, channel, personId, { kind: "person", id: userId }, guest);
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
  const { call, channel, membership } = await requireMemberHere(deps, userId, orgId, callId);
  const [agent] = await deps.db
    .select()
    .from(agents)
    .where(and(eq(agents.orgId, orgId), eq(agents.id, agentId)));
  if (!agent) throw new NotFoundError("Agent not found", "agent.not_found");
  if (!canTalkTo(agent, userId, speakerOf(membership))) throw await audienceError(deps.db, agent, userId);
  // Its seat first: the voice service then reports it gone, which reads as nobody picking up while it was called.
  await agentLeft(deps, call.id, agentId, nowOf(deps));
  if (call.state === "live") await deps.voice.removeAgent(orgId, call.id, agentId);
  // An outside meeting's call is that agent there: someone took it out, it didn't drop.
  if ((await outsideMeetingOf(deps.db, call))?.agentId === agentId) await endCall(deps, call.id, "empty");
  else await publishCall(deps, call, "call.updated");
  return callView(deps.db, call, channel.kind);
}

/** The agent in a live call, for someone who may talk to it there (as `removeAgent` checks). */
async function requireAgentInCall(deps: CallsDeps, userId: string, orgId: string, callId: string, agentId: string) {
  const { call, channel, membership, guest } = await requireCallerHere(deps, userId, orgId, callId);
  if (call.state !== "live") throw new ConflictError("This call has ended", "call.ended");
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
  return { call, channel, guest };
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
  const { call, channel, guest } = await requireAgentInCall(deps, userId, orgId, callId, agentId);
  await deps.voice.quietAgent(orgId, call.id, agentId, quiet);
  return callViewFor(deps.db, call, { userId, guest }, channel.kind);
}

/** A live call, for who manages the workspace's people (owners and admins), or anyone of the conversation over its guest. */
async function requireHost(
  deps: CallsDeps,
  userId: string,
  orgId: string,
  callId: string,
  refused: ForbiddenError,
  overGuest?: string,
) {
  const { call, channel, membership, guest } = await callHere(deps, userId, orgId, callId);
  const theirGuest = !guest && overGuest !== undefined && (await isGuest(deps.db, call.id, overGuest));
  if (!theirGuest && !can(membership, "manage_members")) throw refused;
  if (call.state !== "live") throw new ConflictError("This call has ended", "call.ended");
  return { call, channel, guest };
}

/**
 * Takes a person out of the call: their app is disconnected. Only who manages the workspace's people (owners and
 * admins) may, and never themselves (that is Leave). A guest, anyone of the conversation may take out, still ringing
 * included, and they come back only if brought in again.
 *
 * A guest stays one until the media server has let them go, so the agents are given nothing of the conversation
 * meanwhile. Only ringing, they have no session to wait for.
 */
export async function removePerson(deps: CallsDeps, userId: string, orgId: string, callId: string, personId: string) {
  const refused = new ForbiddenError("Only owners and admins can take someone out of a call", "call.remove_forbidden");
  const { call, channel, guest } = await requireHost(deps, userId, orgId, callId, refused, personId);
  if (personId === userId) throw new ValidationError("Leave the call instead", "call.remove_self");
  const theirs = and(eq(callParticipants.callId, call.id), eq(callParticipants.userId, personId));
  const uninvite = async (set: Partial<typeof callParticipants.$inferInsert>, where: SQL) => {
    const done = await deps.db
      .update(callParticipants)
      .set({ ...set, guest: false })
      .where(and(theirs, eq(callParticipants.guest, true), where))
      .returning({ id: callParticipants.id });
    return done.length > 0;
  };
  // Again for a guest who took a seat while the media server let the last one go.
  do {
    const now = nowOf(deps);
    const rang = await uninvite({ state: "left", leftAt: now, updatedAt: now }, eq(callParticipants.state, "ringing"));
    // Before the voice service is asked, which may take seconds to answer.
    if (rang) await stopRinging(deps, call, personId, "removed");
    const out = await letGo(deps, call, personId).catch((error) => {
      if (!rang) throw error;
    });
    // Before a guest's seat goes: from then on the call answers their app that there is none, as after its end.
    if (out?.seated || (await isGuest(deps.db, call.id, personId))) await stopRinging(deps, call, personId, "removed");
    // Stamped after the media server's answer: what it says late of a session from before it seats nobody.
    if (!rang)
      await uninvite({ updatedAt: nowOf(deps) }, notInArray(callParticipants.state, ["in", "joining", "ringing"]));
  } while (await isGuest(deps.db, call.id, personId));
  await personLeft(deps, call, personId);
  return callViewFor(deps.db, call, { userId, guest }, channel.kind);
}

/**
 * The media server lets a person's session go. Their seat is marked left before that: the media server tells the app only
 * that it was let go, the same as when the person's newer device takes the seat, and the app reads which from the call.
 * When it fails they are still there: their seat is as it was, and everyone sees it. Returns when, and whether they had one.
 */
async function letGo(deps: CallsDeps, call: CallRow, userId: string, leftAt?: null) {
  const { db } = deps;
  const theirs = and(eq(callParticipants.callId, call.id), eq(callParticipants.userId, userId));
  const now = nowOf(deps);
  const was = await db.transaction(async (tx) => {
    const [seat] = await tx
      .select({
        state: callParticipants.state,
        guest: callParticipants.guest,
        leftAt: callParticipants.leftAt,
        updatedAt: callParticipants.updatedAt,
      })
      .from(callParticipants)
      .where(and(theirs, inArray(callParticipants.state, ["in", "joining"])))
      .for("update");
    if (seat)
      await tx
        .update(callParticipants)
        .set({ state: "left", leftAt: leftAt === null ? null : now, updatedAt: now })
        .where(theirs);
    return seat;
  });
  try {
    await deps.voice.removePerson(call.orgId, call.id, `u:${userId}`);
  } catch (error) {
    if (was) {
      const { guest, ...seat } = was;
      const back = await db
        .update(callParticipants)
        .set(seat)
        .where(
          and(
            theirs,
            eq(callParticipants.guest, guest),
            eq(callParticipants.state, "left"),
            eq(callParticipants.updatedAt, now),
            sql`${callParticipants.callId} in (select id from calls where state = 'live')`,
          ),
        )
        .returning({ id: callParticipants.id });
      if (back.length) await publishCall(deps, call, "call.updated");
    }
    throw error;
  }
  return { at: now, seated: was !== undefined };
}

/** Turns someone's microphone off for everyone in the call (owners and admins); they turn it back on themselves. */
export async function mutePerson(deps: CallsDeps, userId: string, orgId: string, callId: string, personId: string) {
  const refused = new ForbiddenError("Only owners and admins can turn off someone's microphone", "call.mute_forbidden");
  const { call, channel, guest } = await requireHost(deps, userId, orgId, callId, refused);
  await deps.voice.mutePerson(orgId, call.id, `u:${personId}`);
  return callViewFor(deps.db, call, { userId, guest }, channel.kind);
}

/**
 * The voice service let the agent go, or never took it. One that was never in didn't pick up: it missed the call, and a
 * direct call with nobody else ends, as when a person doesn't answer.
 */
export async function agentGone(deps: CallsDeps, call: CallRow, agentId: string, now: Date) {
  const state = await agentLeft(deps, call.id, agentId, now, true);
  if (!state || call.state !== "live") return;
  if (call.startedByAgentId === agentId) {
    // Gone from its own call before its first words: whoever is there, or answers, would find nobody.
    const [fresh] = await deps.db.select({ ring: calls.agentRing }).from(calls).where(eq(calls.id, call.id));
    if (fresh?.ring && !fresh.ring.saidAt) return endEmpty(deps, call);
  }
  if (state !== "missed") return;
  const [channel] = await deps.db.select({ kind: channels.kind }).from(channels).where(eq(channels.id, call.channelId));
  if (channel) await endIfNobodyLeftToAnswer(deps, call, channel);
}

export async function agentLeft(
  deps: Pick<CallsDeps, "db" | "pubsub">,
  callId: string,
  agentId: string,
  now: Date,
  gaveUp = false,
) {
  const { db } = deps;
  const [seat] = await db
    .update(callParticipants)
    .set({
      state: gaveUp ? sql`case when ${callParticipants.joinedAt} is null then 'missed' else 'left' end` : "left",
      leftAt: now,
      updatedAt: now,
      ...NO_MEDIA,
    })
    .where(
      and(
        eq(callParticipants.callId, callId),
        eq(callParticipants.agentId, agentId),
        inArray(callParticipants.state, ["joining", "in"]),
      ),
    )
    .returning({ state: callParticipants.state });
  await db
    .update(calls)
    .set({ stageAgentId: null, stageFileId: null })
    .where(and(eq(calls.id, callId), eq(calls.stageAgentId, agentId)));
  await handBack(deps, callId, { agentId });
  return seat?.state;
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
      .returning({
        userId: callParticipants.userId,
        invitedBy: callParticipants.invitedByUserId,
        guest: callParticipants.guest,
      });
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
    // A savepoint: a line that can't be written never keeps the call from ending.
    const line =
      reason === "deleted"
        ? null
        : await tx
            .transaction((inner) => (call.agentRing ? leaveAgentWords(inner, call) : writeMissedLine(inner, call)))
            .catch(() => null);
    return { call, missed, line };
  });
  if (!ended) return false;
  // Before anything that may wait on the voice service: their devices would ring on for a call that is over.
  for (const m of ended.missed) {
    if (!m.userId) continue;
    await stopRinging(deps, ended.call, m.userId, "ended");
    await notifyMissed(deps as CallsDeps, ended.call, m.userId, callerOf(ended.call, m.invitedBy), m.guest).catch(
      () => {},
    );
  }
  // And of who pressed Answer and isn't in yet: a guest's join waits on the voice service, and may never end the ring.
  const answering = await db
    .selectDistinct({ userId: notifications.userId })
    .from(notifications)
    .where(
      and(
        openRings(ended.call),
        inArray(
          notifications.userId,
          db.select({ id: callParticipants.userId }).from(callParticipants).where(eq(callParticipants.callId, callId)),
        ),
      ),
    )
    .catch(() => []);
  for (const { userId } of answering) await stopRinging(deps, ended.call, userId, "ended");
  if (ended.line) await publishMessageCreated(deps.pubsub, ended.line).catch(() => {});
  await handBack(deps, callId, null);
  deps.wake?.();
  // The recap's card shows at once, "writing", before the room closes and its last words come in.
  if (ended.call.hadAgent) await openCallRecap(deps, callId).catch(() => null);
  await deps.voice.endCall(ended.call.orgId, callId).catch(() => "gone");
  await publishCall(deps, ended.call, "call.ended");
  return true;
}

/** The live calls in the conversations this person reads, and those they are a guest in, for the sidebar's rosters. */
export async function liveCalls(deps: Pick<CallsDeps, "db">, userId: string, orgId: string): Promise<CallView[]> {
  const live = await deps.db
    .select({ call: calls, kind: channels.kind })
    .from(calls)
    .innerJoin(channels, eq(channels.id, calls.channelId))
    .where(and(eq(calls.orgId, orgId), eq(calls.state, "live"), shownSql));
  if (live.length === 0) return [];
  const readable = await readableChannelIds(
    deps.db,
    orgId,
    userId,
    live.map((l) => l.call.channelId),
  );
  const out: CallView[] = [];
  for (const l of live) {
    const guest = !readable.has(l.call.channelId);
    if (!guest || (await isGuest(deps.db, l.call.id, userId)))
      out.push(await callViewFor(deps.db, l.call, { userId, guest }, l.kind));
  }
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
    .where(
      and(
        eq(calls.orgId, orgId),
        eq(calls.state, "live"),
        shownSql,
        inArray(callParticipants.state, ["in", "joining"]),
        // An agent still being called hasn't picked up.
        sql`not (${callParticipants.kind} = 'agent' and ${callParticipants.state} = 'joining' and ${callParticipants.joinedAt} is null)`,
      ),
    );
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
    .set({ state: "left", leftAt: unlessGuest(sql`true`, at), dropped: true, updatedAt: at, ...NO_MEDIA })
    .where(
      and(
        eq(callParticipants.kind, "person"),
        eq(callParticipants.state, "joining"),
        sql`${callParticipants.updatedAt} <= ${new Date(now - JOIN_GRACE_MS).toISOString()}::timestamptz`,
        sql`${callParticipants.callId} in (select id from calls where state = 'live')`,
      ),
    )
    .returning({ callId: callParticipants.callId });
  const unanswered = await deps.db
    .select({ call: calls, agentId: callParticipants.agentId })
    .from(callParticipants)
    .innerJoin(calls, eq(calls.id, callParticipants.callId))
    .where(
      and(
        eq(calls.state, "live"),
        eq(callParticipants.kind, "agent"),
        eq(callParticipants.state, "joining"),
        isNull(callParticipants.joinedAt),
        sql`${callParticipants.updatedAt} <= ${new Date(now - AGENT_RING_MS).toISOString()}::timestamptz`,
        // An outside meeting has its own ends (`sweepMeetings`).
        sql`not exists (select 1 from call_meetings m where m.org_id = ${calls.orgId} and m.call_id = ${calls.id})`,
      ),
    );
  for (const { call, agentId } of unanswered) {
    if (!agentId) continue;
    await agentGone(deps, call, agentId, at);
    await deps.voice.removeAgent(call.orgId, call.id, agentId).catch(() => {});
  }
  const rows = await deps.db
    .select({
      call: calls,
      people: sql<number>`(select count(*)::int from call_participants p
        where p.call_id = calls.id and p.kind = 'person' and p.state in ('in', 'joining'))`,
      // An agent's own call, still ringing whom it called; the timer that ends the ring ends it.
      rings: sql<boolean>`${calls.startedByAgentId} is not null and exists (select 1 from call_participants p
        where p.call_id = calls.id and p.state = 'ringing'
          and p.updated_at > ${new Date(now - RING_MS - EMPTY_GRACE_MS).toISOString()}::timestamptz)`,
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
    if (people === 0 && !row.rings && quietMs > EMPTY_GRACE_MS && goneMs > REJOIN_GRACE_MS) reason = "empty";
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
