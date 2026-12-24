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
  notInArray,
  or,
  schema,
  sql,
} from "@agenteschat/db";
import { serverText } from "@agenteschat/i18n";
import { isLiveKind } from "@agenteschat/live";
import type { ContentBlock, ModelMessage } from "@agenteschat/providers";
import { modelInfo, modelProvider } from "@agenteschat/providers";
import { CAMERA_SCENES } from "@agenteschat/ui/camera/catalog";
import { plainLine } from "@agenteschat/ui/markdown";
import { type ArtifactDeps, createFileArtifact } from "../artifacts";
import { cancelRun } from "../cancel";
import { findMember, plainName } from "../chat-tools";
import { isConfidential, stubOf } from "../confidential";
import { nowLine, zoneOf } from "../context";
import { deliverNotice, publishDelivery } from "../delivery";
import { ConflictError, ForbiddenError, NotFoundError } from "../errors";
import {
  type CallMediaEvent,
  type CallRoomPushEvent,
  publishMessageCreated,
  publishRecorderEvent,
  publishUserEvent,
} from "../events";
import { clockOf, firstName } from "../format";
import type { ModelGateway, ServerModel } from "../gateway";
import type { Judge } from "../judge";
import { readableBody } from "../message-preview";
import { insertMessage, messageView } from "../messages";
import { callAskOf } from "../notices";
import { enqueue } from "../outbox";
import { personLocale } from "../requester";
import { toolMachineId } from "../right-hand-seats";
import { ACTIVE_RUN_STATUSES } from "../run-inbox";
import { NO_AI } from "../runs";
import { accountInUse, assertCanWork } from "../standing";
import { tellSurfaceMeeting } from "../surfaces/deliveries";
import {
  agentLeft,
  CALL_RECAP_JOB,
  CALL_SAY_JOB,
  type CallsDeps,
  callRoomTitle,
  endCall,
  inviteAgent,
  invitePerson,
  JOIN_GRACE_MS,
  meetingIdentity,
  outsideMeetingOf,
  personLeft,
  present,
  publishCall,
  screenStopped,
  setCallMedia,
  setScreenBy,
} from "./calls";
import { agentCamera, officeLinks } from "./camera";
import { controlNote, waitsForHandBack } from "./control";
import type { MeetingSettings } from "./meetings";
import { forgetCallRun, pausedWork } from "./now";
import { markedLine } from "./recap";
import { applyRecordingEvent, liveRecordingOf, startRecording, stopRecording } from "./recordings";
import {
  CALL_SCREEN_EMPTY_NOTE,
  CALL_SCREEN_OFF_NOTE,
  callScreenOff,
  callScreenOffJob,
  callScreenShows,
  otherWork,
  showAskedScreen,
} from "./tools";
import type { CallRoomEvent, VoiceEvent } from "./types";
import { callWorkWait, callWorkWaits, ownZone, runWaitNow, waitLine, waitNote } from "./waits";
import {
  parseAside,
  parseWho,
  WHO_KIND,
  WHO_MAX_TOKENS,
  WHO_SYSTEM,
  WHO_TIMEOUT_MS,
  type WhoInput,
  type WhoModel,
  whoAnswer,
  whoPrompt,
  whoQuestion,
} from "./who";

const {
  calls,
  callMeetings,
  callParticipants,
  callRecordings,
  callUtterances,
  channels,
  channelMembers,
  artifacts,
  agents,
  agentQuestions,
  agentRuns,
  users,
  organizations,
  organizationMembers,
  messages,
  outbox,
  connectorConnections,
} = schema;

export interface BridgeDeps extends CallsDeps {
  gateway: Pick<ModelGateway, "complete" | "recordExternalUsage">;
  /** The workspace's small, fast model for spoken answers; null: none it can call. */
  replyModel: (orgId: string) => Promise<string | null>;
  /** This server's own model for calls (`VOICE_REPLY_*`): the spoken answers and the recap, ahead of the workspace's. */
  serverModel?: ServerModel;
  /** This server's own model for the spoken answers alone (`VOICE_TALK_MODEL`), ahead of `serverModel`. */
  talkModel?: ServerModel;
  /** Where a person's shared screen handed over with work is kept, as a file in the call's conversation. */
  files?: ArtifactDeps;
  /** The router's judge: who answers each person's turn when `whoModel` is `router`. */
  judge?: Pick<Judge, "ask">;
  /** Which model decides who answers each person's turn (`voiceWho`, `VOICE_WHO_MODEL`); absent: `reply`. */
  whoModel?: WhoModel;
}

/**
 * The latest picture of a screen a person shares in the call, sampled by the voice service. Never stored for a
 * spoken answer; kept as a file only when its own sharer hands work over (`voiceHandoff`).
 */
export type VoiceScreen = { speaker: string; mediaType: "image/png" | "image/jpeg"; data: string };

/** Everything calls need on the server: the routes, the bridge and the jobs. */
export interface CallsEngine extends BridgeDeps {
  /** What outside meetings need; absent: this server sends nobody to one. */
  meetings?: MeetingSettings;
  /** The workspace's summary model, for the recap; null: none it can call. */
  recapModel: (orgId: string) => Promise<string | null>;
}

type CallRow = typeof calls.$inferSelect;

const nowOf = (deps: Pick<CallsDeps, "now">) => deps.now?.() ?? new Date();

/** `u:<id>` or `a:<id>` as its kind and id; null for anything else. */
export function identityOf(identity: string): { kind: "person" | "agent"; id: string } | null {
  if (identity.startsWith("u:") && identity.length > 2) return { kind: "person", id: identity.slice(2) };
  if (identity.startsWith("a:") && identity.length > 2) return { kind: "agent", id: identity.slice(2) };
  return null;
}

/** The first day of next month (UTC), when a capped workspace's voice comes back. */
export const voiceBackOn = (now: Date) =>
  new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString().slice(0, 10);

/**
 * What the voice service reports (`POST /api/voice/v1/events`), in order. Every event is safe twice: a phrase is
 * keyed by its speaker and start, a state is taken only when it is not older than the one stored, and an ended call
 * stays ended.
 */
export async function applyVoiceEvents(deps: BridgeDeps, events: VoiceEvent[]) {
  const touched = new Map<string, CallRow>();
  for (const event of events) {
    const [call] = await deps.db.select().from(calls).where(eq(calls.id, event.callId));
    if (!call) continue;
    const changed = await applyOne(deps, call, event);
    if (changed && call.state === "live") touched.set(call.id, call);
  }
  for (const call of touched.values()) {
    const [now] = await deps.db.select().from(calls).where(eq(calls.id, call.id));
    if (now?.state === "live") await publishCall(deps, now, "call.updated");
  }
}

async function applyOne(deps: BridgeDeps, call: CallRow, event: VoiceEvent): Promise<boolean> {
  const { db } = deps;
  const now = nowOf(deps);
  switch (event.type) {
    case "participant": {
      const who = identityOf(event.identity);
      if (who?.kind !== "person" || call.state !== "live") return false;
      const at = new Date(event.at);
      const stamp = Number.isNaN(at.getTime()) ? now : at;
      if (!event.joined) {
        const [row] = await db
          .select({ updatedAt: callParticipants.updatedAt })
          .from(callParticipants)
          .where(and(eq(callParticipants.callId, call.id), eq(callParticipants.userId, who.id)));
        if (!row || row.updatedAt > stamp) return false;
        await personLeft(deps, call, who.id, "dropped");
        return false;
      }
      const joined = await db
        .update(callParticipants)
        .set({ state: "in", joinedAt: stamp, leftAt: null, updatedAt: stamp })
        .where(
          and(
            eq(callParticipants.callId, call.id),
            eq(callParticipants.userId, who.id),
            // The media server stamps whole seconds: a device that connects within its join's second still arrives.
            sql`(${callParticipants.state} = 'joining' or ${callParticipants.updatedAt} <= ${stamp.toISOString()}::timestamptz)`,
          ),
        )
        .returning({ id: callParticipants.id });
      if (joined.length) await db.update(calls).set({ lastActivityAt: now }).where(eq(calls.id, call.id));
      return joined.length > 0;
    }
    case "agent_state": {
      if (event.state === "left") {
        await agentLeft(deps, call.id, event.agentId, now);
        return true;
      }
      if (call.state !== "live") return false;
      const firstCap = await db.transaction(async (tx) => {
        await tx.select({ id: calls.id }).from(calls).where(eq(calls.id, call.id)).for("update");
        const [before] = await tx
          .select({ n: sql<number>`count(*)::int` })
          .from(callParticipants)
          .where(and(eq(callParticipants.callId, call.id), eq(callParticipants.voice, "capped")));
        const updated = await tx
          .update(callParticipants)
          .set({
            state: event.state === "joined" ? "in" : "joining",
            voice: event.voice,
            ...(event.state === "joined" ? { joinedAt: now } : {}),
            updatedAt: now,
          })
          .where(
            and(
              eq(callParticipants.callId, call.id),
              eq(callParticipants.agentId, event.agentId),
              inArray(callParticipants.state, ["joining", "in"]),
            ),
          )
          .returning({ id: callParticipants.id });
        return updated.length > 0 && event.voice === "capped" && Number(before?.n ?? 0) === 0;
      });
      if (firstCap) await postCappedLine(deps, call);
      return true;
    }
    case "media": {
      if (call.state !== "live") return false;
      // An `sfu` call's media list: passed on to the people in it and its hidden view (a recording's, an outside
      // meeting's page), never stored.
      if ("list" in event) {
        const push: CallMediaEvent = { type: "call.media", callId: call.id, list: event.list };
        for (const userId of await peopleInCall(deps, call.id)) {
          await publishUserEvent(deps.pubsub, call.orgId, userId, push);
        }
        if ((await liveRecordingOf(db, call.id)) || (await outsideMeetingOf(db, call))) {
          await publishRecorderEvent(deps.pubsub, call.id, push);
        }
        return false;
      }
      // What a seat's microphone, camera and screen do now.
      const who = identityOf(event.identity);
      if (!who) return false;
      const { micOn, cameraOn, screenOn } = event;
      const changed = await setCallMedia(db, call.id, who, { micOn, cameraOn, screenOn });
      if (who.kind === "agent" && screenOn !== null) {
        // A screen on already is told again: now someone asked for it.
        if (event.screenAsked) {
          const told = await setScreenBy(db, call.id, who.id, screenOn ? "ask" : "stopped", true);
          // Opening a browser takes seconds, and the service waits on this answer. An outside meeting is shown what a
          // person allowed (`showInMeeting`), never this agent's own computer.
          if (screenOn && !(await outsideMeetingOf(db, call))) void showAskedScreen(deps, call, who.id).catch(() => {});
          return told;
        }
        // Its work turned it on as someone was asking it off: the stop wins.
        if (screenOn && changed && (await screenStopped(db, call.id, who.id)))
          await deps.voice.shareAgent(call.orgId, call.id, who.id, false).catch(() => {});
      }
      return changed;
    }
    case "activity": {
      if (call.state !== "live") return false;
      await db
        .update(calls)
        .set({ lastActivityAt: sql`greatest(${calls.lastActivityAt}, ${now.toISOString()}::timestamptz)` })
        .where(eq(calls.id, call.id));
      return false;
    }
    case "utterances": {
      const present = await db
        .select({ userId: callParticipants.userId, agentId: callParticipants.agentId })
        .from(callParticipants)
        .where(eq(callParticipants.callId, call.id));
      const people = new Set(present.flatMap((p) => (p.userId ? [p.userId] : [])));
      const team = new Set(present.flatMap((p) => (p.agentId ? [p.agentId] : [])));
      // Everyone in an outside meeting speaks as one member with no row among the participants.
      const meeting = await outsideMeetingOf(db, call);
      const guest = meeting && meetingIdentity(meeting.id).slice(2);
      const rows = event.items.flatMap((item) => {
        const who = identityOf(item.speaker);
        const hand = item.mark === "hand" || item.mark === "hand_down";
        const there = who?.id === guest || (who?.kind === "person" ? people : team).has(who?.id ?? "");
        if (!who || !there || (!hand && !item.text.trim())) return [];
        return [
          {
            orgId: call.orgId,
            callId: call.id,
            speaker: item.speaker,
            userId: who.kind === "person" && who.id !== guest ? who.id : null,
            agentId: who.kind === "agent" ? who.id : null,
            startMs: item.startMs,
            endMs: Math.max(item.startMs, item.endMs),
            text: hand ? "" : item.text.trim(),
            lang: item.lang,
            mark: item.mark ?? null,
          },
        ];
      });
      if (rows.length) await db.insert(callUtterances).values(rows).onConflictDoNothing();
      return false;
    }
    case "transcript_closed": {
      // Every word is in: the recap goes now instead of after its wait.
      await db
        .update(outbox)
        .set({ nextAttemptAt: now })
        .where(and(eq(outbox.dedupeKey, `${CALL_RECAP_JOB}:${call.id}`), eq(outbox.status, "pending")));
      deps.wake?.();
      return false;
    }
    case "room_finished":
      await endCall(deps, call.id, "service");
      return false;
    case "recording":
      await applyRecordingEvent(deps, event);
      return false;
    case "speech": {
      // What an agent's speech cost on a hosted voice, a row per agent, call and model every few seconds: kind
      // `voice`, as its spoken answers, characters as input tokens. An agent no longer in the workspace is left out.
      const [inCall] = await db
        .select({ id: callParticipants.id })
        .from(callParticipants)
        .innerJoin(agents, and(eq(agents.id, callParticipants.agentId), eq(agents.orgId, call.orgId)))
        .where(and(eq(callParticipants.callId, call.id), eq(callParticipants.agentId, event.agentId)));
      await deps.gateway.recordExternalUsage({
        id: event.id,
        orgId: call.orgId,
        agentId: inCall ? event.agentId : null,
        kind: "voice",
        provider: event.provider,
        model: event.model,
        inputTokens: event.characters,
        outputTokens: 0,
        costNanoUsd: event.costNanoUsd,
      });
      return false;
    }
  }
}

/** The people in the call or on their way into it: the only ones its live pushes reach. */
async function peopleInCall(deps: Pick<CallsDeps, "db">, callId: string) {
  const rows = await deps.db
    .select({ userId: callParticipants.userId })
    .from(callParticipants)
    .where(and(eq(callParticipants.callId, callId), inArray(callParticipants.state, ["in", "joining"])));
  return rows.flatMap((r) => (r.userId ? [r.userId] : []));
}

/**
 * What the agents in a call show live (`POST /api/voice/v1/room`): faces, captions and what they are doing, passed
 * on to each person in the call and to its hidden view (a recording's, an outside meeting's page), and never stored. An event from anyone but an agent in
 * the call is dropped.
 */
export async function relayRoomEvents(deps: BridgeDeps, callId: string, events: CallRoomEvent[]) {
  // ponytail: one roster read per batch (the service batches every 30 ms); cache it per call if it shows in the load.
  const [call] = await deps.db
    .select({ orgId: calls.orgId, state: calls.state, recordingId: callRecordings.id, meetingId: callMeetings.id })
    .from(calls)
    .leftJoin(callMeetings, and(eq(callMeetings.orgId, calls.orgId), eq(callMeetings.callId, calls.id)))
    .leftJoin(
      callRecordings,
      and(eq(callRecordings.callId, calls.id), inArray(callRecordings.state, ["starting", "recording"])),
    )
    .where(eq(calls.id, callId));
  if (call?.state !== "live") return;
  const rows = await deps.db
    .select({ userId: callParticipants.userId, agentId: callParticipants.agentId })
    .from(callParticipants)
    .where(and(eq(callParticipants.callId, callId), inArray(callParticipants.state, ["in", "joining"])));
  const agentsIn = new Set(rows.flatMap((r) => (r.agentId ? [`a:${r.agentId}`] : [])));
  const kept = events.filter((e) => agentsIn.has(e.from));
  if (!kept.length) return;
  const push: CallRoomPushEvent = { type: "call.room", callId, events: kept };
  for (const r of rows) {
    if (r.userId) await publishUserEvent(deps.pubsub, call.orgId, r.userId, push);
  }
  if (call.recordingId || call.meetingId) await publishRecorderEvent(deps.pubsub, callId, push);
}

/** The right hand's one line in a call whose workspace used its voice time for the month. */
async function postCappedLine(deps: BridgeDeps, call: CallRow) {
  const { db } = deps;
  const [lodi] = await db
    .select({ id: agents.id })
    .from(agents)
    .where(and(eq(agents.orgId, call.orgId), eq(agents.builtin, "right_hand"), isNull(agents.archivedAt)));
  if (!lodi) return;
  const bodyParams = { date: voiceBackOn(nowOf(deps)) };
  const locale = await personLocale(db, call.startedByUserId);
  const m = await insertMessage(db, {
    orgId: call.orgId,
    channelId: call.channelId,
    author: { type: "agent", agentId: lodi.id, runId: null, hop: 1, stretchId: null },
    body: serverText(locale, "chat.body.call_voice_capped", bodyParams),
    meta: { bodyCode: "call_voice_capped", bodyParams },
    origin: "system",
  });
  if (deps.pubsub) await publishMessageCreated(deps.pubsub, messageView(m));
}

/** The call, live, with this agent in it (joined or joining): what every agent call of the bridge needs. */
async function liveCallWith(deps: Pick<CallsDeps, "db">, callId: string, agentId: string, afterwards = false) {
  const [call] = await deps.db.select().from(calls).where(eq(calls.id, callId));
  if (!call) throw new NotFoundError("Call not found", "call.not_found");
  if (call.state !== "live" && !afterwards) throw new ConflictError("This call has ended", "call.ended");
  const [p] = await deps.db
    .select({
      state: callParticipants.state,
      screenBy: callParticipants.screenBy,
      screenOn: callParticipants.screenOn,
    })
    .from(callParticipants)
    .where(and(eq(callParticipants.callId, callId), eq(callParticipants.agentId, agentId)));
  if (!p || (p.state !== "in" && p.state !== "joining" && !(afterwards && p.state === "left"))) {
    throw new ForbiddenError("This agent isn't in the call", "call.agent_not_in");
  }
  const [agent] = await deps.db
    .select()
    .from(agents)
    .where(and(eq(agents.orgId, call.orgId), eq(agents.id, agentId)));
  if (!agent) throw new NotFoundError("Agent not found", "agent.not_found");
  return { call, agent, seat: p };
}

const CONTEXT_TEXT = 20_000;
/** The workspace's names the call's hearing leans toward, so a name said aloud is written as the name. */
const HEARING_NAMES = 200;
/**
 * Products and models people name in calls about their work, which speech recognition writes as common words ("Claude"
 * as "Cloud"): hearing leans toward them and the recap spells them so. Few on purpose: each one more weakens the rest.
 */
export const CALL_PRODUCT_WORDS = [
  "agentes.chat",
  "Claude",
  "Claude Code",
  "Haiku",
  "Sonnet",
  "Opus",
  "Fable",
  "Codex",
  "ChatGPT",
  "Gemini",
  "Grok",
  "GitHub",
];

/**
 * What a call's hearing and recap lean toward beyond who is in it: the workspace's name, the services it connected,
 * the products people name at work, then its agents and people (the most recently active first).
 */
export async function callVocabulary(db: Database, orgId: string): Promise<string[]> {
  const [people, team, org, services] = await Promise.all([
    db
      .select({ name: users.name })
      .from(organizationMembers)
      .innerJoin(users, eq(users.id, organizationMembers.userId))
      .where(and(eq(organizationMembers.orgId, orgId), accountInUse))
      .orderBy(sql`${organizationMembers.lastSeenAt} desc nulls last`)
      .limit(HEARING_NAMES),
    db
      .select({ name: agents.name })
      .from(agents)
      .where(and(eq(agents.orgId, orgId), isNull(agents.archivedAt), isNull(agents.deletedAt)))
      .orderBy(desc(agents.updatedAt))
      .limit(HEARING_NAMES),
    db.select({ name: organizations.name }).from(organizations).where(eq(organizations.id, orgId)),
    db
      .selectDistinct({ name: connectorConnections.label })
      .from(connectorConnections)
      .where(and(eq(connectorConnections.orgId, orgId), isNull(connectorConnections.machineId)))
      .limit(50),
  ]);
  // The few fixed words first: a cut to a length keeps them and drops the least active people.
  const named = [...org, ...services].map((r) => r.name);
  const words = [...named, ...CALL_PRODUCT_WORDS, ...[...team, ...people].map((r) => r.name)];
  return [...new Set(words.map((w) => w.trim().slice(0, 200)))].filter(Boolean);
}

/** What an agent needs to speak in the call: who it is, the workspace, who is there and what was just written. */
export async function voiceContext(deps: BridgeDeps, callId: string, agentId: string) {
  const { db } = deps;
  const { call, agent } = await liveCallWith(deps, callId, agentId);
  const [channel] = await db.select().from(channels).where(eq(channels.id, call.channelId));
  const [org] = await db
    .select({ name: organizations.name, context: organizations.context })
    .from(organizations)
    .where(eq(organizations.id, call.orgId));
  const present = await db
    .select({
      kind: callParticipants.kind,
      userId: callParticipants.userId,
      agentId: callParticipants.agentId,
      person: users.name,
      agent: agents.name,
    })
    .from(callParticipants)
    .leftJoin(users, eq(users.id, callParticipants.userId))
    .leftJoin(agents, eq(agents.id, callParticipants.agentId))
    .where(and(eq(callParticipants.callId, callId), inArray(callParticipants.state, ["in", "joining"])));
  const recent = await db
    .select({
      authorUserId: messages.authorUserId,
      authorAgentId: messages.authorAgentId,
      body: messages.body,
      meta: messages.meta,
      createdAt: messages.createdAt,
    })
    .from(messages)
    .where(and(eq(messages.channelId, call.channelId), isNull(messages.threadId), isNull(messages.deletedAt)))
    .orderBy(desc(messages.createdAt))
    .limit(20);
  const names = [
    ...present.map((p) => (p.person ?? p.agent ?? "").trim().slice(0, 200)),
    ...(await callVocabulary(db, call.orgId)),
  ].filter(Boolean);
  const camera = await agentCamera(db, call.orgId, agentId);
  const workWaits = await callWorkWait(db, call, agentId);
  const [inChannel] = await db
    .select({ id: channelMembers.id })
    .from(channelMembers)
    .where(and(eq(channelMembers.channelId, call.channelId), eq(channelMembers.agentId, agentId)));
  return {
    call: {
      orgId: call.orgId,
      channelId: call.channelId,
      kind: channel?.kind === "dm" ? ("dm" as const) : ("channel" as const),
      title: channel ? (await callRoomTitle(db, channel)).slice(0, 200) : "",
      /** Filmed now: the talker says so when asked (everyone in the call was told). */
      recording: (await liveRecordingOf(db, call.id))?.state === "recording",
    },
    agent: {
      name: agent.name.slice(0, 200),
      role: agent.role.slice(0, 500),
      persona: agent.instructions.slice(0, CONTEXT_TEXT),
      // It may show its computer's screen in the call when asked (the apps show its live view on its tile).
      computer: (await toolMachineId(db, agent)) !== null,
      screen: await callScreenShows({ db, orgId: call.orgId, agentId, channelId: call.channelId }),
      // The room its camera shows, so it knows where people see it.
      ...(camera ? { camera } : {}),
      // Another agent in the call with a link in common sits in its shared office, when both rooms are offices.
      officeWith: officeLinks(agent, Boolean(inChannel)),
      // Work asked in this call that can't go on now, and until when. Every spoken answer's notes say it too.
      ...(workWaits ? { workWaits } : {}),
    },
    org: { name: (org?.name ?? "").slice(0, 200), context: (org?.context ?? "").slice(0, CONTEXT_TEXT) },
    // Every room it may move to in the call when someone asks.
    cameraRooms: CAMERA_SCENES.map(({ id, name, line, kind }) => ({ id, name, line, office: kind === "offices" })),
    roster: present.map((p) => ({
      identity: p.kind === "person" ? `u:${p.userId}` : `a:${p.agentId}`,
      name: (p.person ?? p.agent ?? "").slice(0, 200),
      kind: p.kind,
    })),
    names: [...new Set(names)].slice(0, HEARING_NAMES),
    recentChat: recent.reverse().flatMap((row) => {
      // A confidential message is read whole only in its own thread (ADR 0190): a call hears its stub.
      const m = stubOf({ ...row, meta: (row.meta ?? {}) as Record<string, unknown> });
      const identity = m.authorUserId ? `u:${m.authorUserId}` : m.authorAgentId ? `a:${m.authorAgentId}` : null;
      const text = plainLine(readableBody(m.body, m.meta), 4000);
      return identity && text ? [{ identity, text, at: m.createdAt.toISOString() }] : [];
    }),
  };
}

/** Claude's cache looks this many blocks back from each cache point for one an earlier request wrote. */
const CACHE_LOOKBACK = 20;

/**
 * The call's conversation as blocks, a cache point on its end: the next turn sends it again with new words after it.
 * `lines` (Claude): a block per line, since one speaker's run of lines grows into the same message and a longer block is
 * a new one to the cache; the second cache point finds the last turn's end behind more than `CACHE_LOOKBACK` new lines.
 * Claude reads a message's blocks as one text. The other adapters put blank lines between them or send each as a message
 * of its own, and those providers cache by the text alone: they get each message whole.
 */
export function spokenMessages(messages: { role: "user" | "assistant"; content: string }[], lines: boolean) {
  const spoken = messages.map(({ role, content }) => ({
    role,
    // Trimmed: a block of blanks alone is refused.
    content: (lines ? content.trimStart().split(/(?=\n\S)/) : [content]).map(
      (text): ContentBlock & { type: "text" } => ({ type: "text", text }),
    ),
  }));
  const blocks = spoken.flatMap((m) => m.content);
  for (const at of lines ? [1, 1 + CACHE_LOOKBACK] : [1]) {
    const block = blocks.at(-at);
    if (block) block.cache = true;
  }
  return spoken;
}

/** Output tokens of a spoken answer on `talkModel`: what it thinks first counts too, so the caller's cap would cut it. */
export const VOICE_TALK_MAX_TOKENS = 800;

/**
 * An agent's spoken answer, through the Model Gateway on the server's model for spoken answers or for calls, else the
 * workspace's small model: recorded as `voice` usage with the workspace and the agent, never held to the agent's
 * budget. `onDelta` gets the words as they come. `notes`: what changes from turn to turn (why it speaks now, what its
 * work is doing), read after the conversation so the system and the transcript before it stay one cached prefix through
 * the call.
 */
export async function voiceReply(
  deps: BridgeDeps,
  input: {
    callId: string;
    agentId: string;
    system: string;
    messages: { role: "user" | "assistant"; content: string }[];
    notes?: string;
    maxTokens: number;
    screen?: VoiceScreen;
    /** The speaker's camera as they started speaking (`speaker` is theirs): only an answer to them sees it. */
    camera?: VoiceScreen;
    /** The person whose turn this answers (`u:<userId>`): "now" is in their zone, else the workspace's. */
    speaker?: string;
    signal?: AbortSignal;
  },
  onDelta: (text: string, screen: boolean) => void,
) {
  const { call, seat } = await liveCallWith(deps, input.callId, input.agentId);
  const screen = input.screen ? await screenSeen(deps, call, input.screen) : null;
  const camera =
    input.camera && input.camera.speaker === input.speaker ? await screenSeen(deps, call, input.camera) : null;
  const speaker = input.speaker?.startsWith("u:") ? input.speaker.slice(2) : null;
  const [outside, stage, control, off, zone, wait] = await Promise.all([
    outsideMeetingOf(deps.db, call),
    stageNote(deps, call, input.agentId),
    controlNote(deps.db, call.id, input.agentId),
    callScreenOff({ db: deps.db, orgId: call.orgId, agentId: input.agentId, channelId: call.channelId }),
    zoneOf(deps.db, call.orgId, speaker),
    callWorkWait(deps.db, call, input.agentId),
    // The workspace's standing is checked by the gateway; an agent on hold is checked here.
    assertCanWork(deps.db, call.orgId, input.agentId),
  ]);
  const screenOff =
    off?.why === "permission" || off?.why === "switch"
      ? CALL_SCREEN_OFF_NOTE[off.why]
      : seat.screenBy === "empty" && !seat.screenOn
        ? CALL_SCREEN_EMPTY_NOTE
        : null;
  // Every turn, after the cached conversation: the date, weekday and time stay right however long the call runs.
  const now = nowLine(zone, null, null);
  const waits = wait && waitNote(wait, await ownZone(deps.db, call.orgId, speaker));
  // None of the workspace's own state where people from outside hear the answer: who is on its computers, its limits.
  const inside = outside ? [] : [stage, control, screenOff, waits];
  const notes = [input.notes, ...inside, now].filter(Boolean).join("\n\n");
  const server = deps.talkModel ?? deps.serverModel;
  const model = server?.model ?? (await deps.replyModel(call.orgId));
  if (!model) throw new ConflictError("This workspace has no model to answer with", "call.no_model");
  const spoken = spokenMessages(
    input.messages,
    server ? server.endpoint.style === "anthropic" : modelProvider(model) === "anthropic",
  );
  if (notes) spoken.at(-1)?.content.push({ type: "text", text: notes });
  const result = await deps.gateway.complete({
    orgId: call.orgId,
    agentId: input.agentId,
    kind: "voice",
    model,
    ...(server ? { server } : {}),
    // A spoken answer starts speaking only once thinking ends: the least the model allows.
    effort: "none",
    system: input.system,
    messages: withScreen(spoken, screen, camera),
    // On every answer, screen or not: tools lead the cached prefix, so a share starting or ending keeps the cache.
    tools: [SCREEN_TOOL],
    maxTokens: deps.talkModel ? VOICE_TALK_MAX_TOKENS : input.maxTokens,
    onDelta: (text) => onDelta(text, off === null && !outside),
    ...(input.signal ? { signal: input.signal } : {}),
  });
  return { costNanoUsd: result.costNanoUsd, usageRecordId: result.usageRecordId };
}

const STAGE_WORD = { spreadsheet: "spreadsheet", slides: "presentation", canvas: "canvas", document: "document" };

/**
 * What everyone in the call sees on its stage, for the talker's notes: the agent working in it may ask whether they
 * see it, as someone sharing a screen would; another agent knows what the room is looking at.
 */
export async function stageNote(
  deps: Pick<CallsDeps, "db">,
  call: typeof calls.$inferSelect,
  agentId: string,
): Promise<string | null> {
  if (!call.stageAgentId || !call.stageFileId) return null;
  // People from outside hear every answer: a file's title is the workspace's own.
  if (await outsideMeetingOf(deps.db, call)) return null;
  const [row] = await deps.db
    .select({ title: artifacts.title, kind: artifacts.kind, agent: agents.name, state: callParticipants.state })
    .from(artifacts)
    .innerJoin(agents, eq(agents.id, call.stageAgentId))
    .innerJoin(
      callParticipants,
      and(eq(callParticipants.callId, call.id), eq(callParticipants.agentId, call.stageAgentId)),
    )
    .where(and(eq(artifacts.id, call.stageFileId), eq(artifacts.orgId, call.orgId), isNull(artifacts.deletedAt)));
  if (row?.state !== "in" || !isLiveKind(row.kind)) return null;
  const what = `${STAGE_WORD[row.kind]} "${plainLine(row.title, 200)}"`;
  return call.stageAgentId === agentId
    ? `On the call's screen now: your ${what}, live. Everyone in the call watches it follow your cursor as you work, no screen shared. You may ask whether they see it, and talk them through what you change.`
    : `On the call's screen now: ${plainLine(row.agent, 200)}'s ${what}, live, which everyone in the call is watching.`;
}

/** What the agent's run reads with work asked out loud: it is the same agent, in a conversation people hear. */
export const CALL_ASK_GUIDANCE =
  "You are in this call with them, as yourself: your tools and what you know here are all yours, as in any conversation. Do what they asked now. When you finish, your reply here is spoken aloud in the call in your voice: write it the way you would say it, in their language, one or two short sentences with the answer itself (the number, the name, what you found), with no headings, lists, links or emoji. That is the whole answer: leave out what they didn't ask for, they ask when they want more. Nothing goes to the call's chat unless they asked you to write or send something there, or the answer is a link, a list or code, which can't be said: then write a line with only --- after your spoken lines and, under it, exactly what goes in the chat, as short as it can be, and your spoken lines say it is there in a few words. Never post progress or what you are doing there. Don't post in other conversations unless they asked for that. If you can't do it, say why in one sentence.";

/** How many of the call's last lines the brief carries, so the run knows what "that" and "him" are. */
const CALL_ASK_LINES = 12;

/** The call's last lines, oldest first, with who said each. Hands up and down have no words, so they take no slot. */
async function lastCallLines(db: CallsDeps["db"], callId: string) {
  const rows = await db
    .select({
      startMs: callUtterances.startMs,
      text: callUtterances.text,
      mark: callUtterances.mark,
      person: users.name,
      agent: agents.name,
    })
    .from(callUtterances)
    .leftJoin(users, eq(users.id, callUtterances.userId))
    .leftJoin(agents, eq(agents.id, callUtterances.agentId))
    .where(
      and(
        eq(callUtterances.callId, callId),
        or(isNull(callUtterances.mark), notInArray(callUtterances.mark, ["hand", "hand_down"])),
      ),
    )
    .orderBy(desc(callUtterances.startMs))
    .limit(CALL_ASK_LINES);
  return rows
    .reverse()
    .map(
      (l) =>
        `[${clockOf(l.startMs / 1000)}] ${l.person ?? l.agent ?? "Someone"}: ${markedLine({ text: plainLine(l.text, 400), mark: l.mark })}`,
    );
}

/**
 * How a screen reaches the spoken answer: a picture goes to every model as a tool's result, so the call's latest frame
 * comes as the result of this look, just after the last words said. The model is told not to call it itself.
 */
export const SCREEN_TOOL = {
  name: "look_at_shared_screen",
  description:
    "The call shows you the screen a person shares, and the camera of whom you answer as they started speaking, as this tool's result, after their last words. Never call it yourself: the newest pictures are already there.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
};

/** The sharer's name for the picture's caption; null when that person isn't in this call (the picture is dropped). */
async function screenSeen(deps: Pick<CallsDeps, "db">, call: CallRow, screen: VoiceScreen) {
  const who = identityOf(screen.speaker);
  if (who?.kind !== "person") return null;
  const [row] = await deps.db
    .select({ name: users.name })
    .from(callParticipants)
    .innerJoin(users, eq(users.id, callParticipants.userId))
    .where(and(eq(callParticipants.callId, call.id), eq(callParticipants.userId, who.id)));
  return row ? { ...screen, name: row.name } : null;
}

/**
 * The talk with the screen's picture, and the speaker's camera, as a look's result after the last thing a person said.
 * Everything up to those words stays as the next turn sends it, so the cache point on them still matches next turn.
 */
export function withScreen(
  messages: ModelMessage[],
  screen: (VoiceScreen & { name: string }) | null,
  camera: (VoiceScreen & { name: string }) | null = null,
): ModelMessage[] {
  if (messages.at(-1)?.role !== "user" || (!screen && !camera)) return messages;
  const id = "call_screen";
  const said = [
    screen ? `What ${screen.name} shares on screen in the call, now.` : null,
    camera ? `${camera.name}'s camera as they started speaking${screen ? " (the last picture)" : ""}.` : null,
    "Talk about it only when it helps.",
  ];
  return [
    ...messages,
    { role: "assistant", content: [{ type: "tool_use", id, name: SCREEN_TOOL.name, input: {} }] },
    {
      role: "user",
      content: [
        {
          type: "tool_result",
          toolUseId: id,
          content: said.filter(Boolean).join(" "),
          images: [screen, camera].flatMap((p) => (p ? [{ mediaType: p.mediaType, data: p.data }] : [])),
        },
      ],
    },
  ];
}

/**
 * Who answers a person's turn (`who.ts`), by the model `whoModel` names: the calls' reply model (the server's
 * `VOICE_REPLY_*` one, else the workspace's small model) through the Model Gateway, or the router's calibrated judge.
 * Either is recorded as `router` usage with the workspace and `agentId` (the agent the service expects to answer),
 * within the workspace's standing. No answer within `WHO_TIMEOUT_MS` is a conflict, and nobody answers the turn.
 * `signal`: the service gave up on the answer (it hung up), so the model call stops and bills no more.
 */
export async function voiceWho(
  deps: BridgeDeps,
  input: WhoInput & { callId: string; agentId: string; signal?: AbortSignal },
) {
  const { call } = await liveCallWith(deps, input.callId, input.agentId);
  // No key, a timeout, the platform cap: expected, and answered as a conflict, not logged as a server error.
  const failed = (error: unknown): never => {
    throw new ConflictError(`No answer on who answers: ${(error as Error)?.message ?? error}`, "call.who_failed");
  };
  if ((deps.whoModel ?? "reply") === "reply") {
    const server = deps.serverModel;
    const model = server?.model ?? (await deps.replyModel(call.orgId));
    if (!model) throw new ConflictError("This workspace has no model to decide with", "call.who_off");
    const { call: roster, turn, keys } = whoPrompt(input);
    const result = await deps.gateway
      .complete({
        orgId: call.orgId,
        agentId: input.agentId,
        kind: "router",
        model,
        ...(server ? { server } : {}),
        effort: "none",
        system: WHO_SYSTEM,
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: roster, cache: true },
              { type: "text", text: turn },
            ],
          },
        ],
        // A workspace model that can't turn thinking off thinks before the JSON: room for that, as the judge has.
        maxTokens: server || modelInfo(model)?.leastThinking === "off" ? WHO_MAX_TOKENS : 2048,
        signal: input.signal
          ? AbortSignal.any([AbortSignal.timeout(WHO_TIMEOUT_MS), input.signal])
          : AbortSignal.timeout(WHO_TIMEOUT_MS),
      })
      .catch(failed);
    const answer = parseWho(result.text, keys);
    if (parseAside(result.text)) return { answer: [], aside: true, reason: "reply aside" };
    return { answer, reason: `reply ${answer.length}` };
  }
  if (!deps.judge) throw new ConflictError("No judge for calls on this server", "call.who_off");
  const { state, questions, keys } = whoQuestion(input);
  const answers = await deps.judge
    .ask({
      orgId: call.orgId,
      agentId: input.agentId,
      kind: WHO_KIND,
      state,
      questions,
      calibrated: true,
      timeoutMs: WHO_TIMEOUT_MS,
    })
    .catch(failed);
  return whoAnswer(
    answers.to,
    keys,
    input.agents.map((a) => a.agentId),
  );
}

/**
 * Real work asked for out loud: the agent's own normal run in the call's conversation (its budget, tools and
 * approvals), woken by a notice only it reads, on behalf of the person who said it. Nobody's words are posted as anyone
 * else's. When that run ends its answer is spoken (`spokenRunEnded`). `text`: what the person said; `task`: what the
 * voice took it to mean; `screen`: the screen shared in the call as they said it.
 */
export async function voiceHandoff(
  deps: BridgeDeps,
  input: {
    callId: string;
    agentId: string;
    speaker: string;
    text: string;
    task?: string | undefined;
    screen?: VoiceScreen | undefined;
  },
) {
  const { call, agent } = await liveCallWith(deps, input.callId, input.agentId);
  await refuseInMeeting(deps, call);
  const who = identityOf(input.speaker);
  if (who?.kind !== "person") throw new ForbiddenError("Only a person hands work over", "call.speaker");
  const [p] = await deps.db
    .select({ name: users.name })
    .from(callParticipants)
    .innerJoin(users, eq(users.id, callParticipants.userId))
    .where(and(eq(callParticipants.callId, call.id), eq(callParticipants.userId, who.id)));
  if (!p) throw new ForbiddenError("That person isn't in the call", "call.speaker");
  const words = input.text.trim();
  const lines = await lastCallLines(deps.db, call.id);
  const text = [
    `${p.name} asked you this out loud just now: "${words}"`,
    input.task?.trim() ? `What to do: ${input.task.trim()}` : null,
    lines.length ? `What was said in the call before it (newest last):\n${lines.join("\n")}` : null,
    CALL_ASK_GUIDANCE,
  ]
    .filter(Boolean)
    .join("\n\n");
  // Only the speaker's own shared screen goes with their work: their file, which the run reads with the ask and its
  // reply carries, so they see it and may delete it.
  const screen =
    input.screen?.speaker === input.speaker && deps.files
      ? await createFileArtifact(deps.files, { type: "person", userId: who.id }, call.orgId, {
          title: SCREEN_FILE,
          name: input.screen.mediaType === "image/png" ? `${SCREEN_FILE}.png` : `${SCREEN_FILE}.jpg`,
          bytes: Buffer.from(input.screen.data, "base64"),
          contentType: input.screen.mediaType,
          channelId: call.channelId,
        })
      : null;
  const delivered = await deps.db.transaction((tx) =>
    deliverNotice(tx, {
      orgId: call.orgId,
      agentId: agent.id,
      channelId: call.channelId,
      threadId: null,
      hop: 0,
      stretchId: null,
      notice: {
        kind: "call_ask",
        from: p.name,
        text,
        refs: { personId: who.id, callId: call.id, words: words.slice(0, 300) },
      },
      // Its answer goes in the conversation itself, never in a thread under a line people don't see.
      after: { threadRootId: call.id, replyInThread: false },
      ...(screen ? { files: [{ id: screen.id, version: screen.shownVersion, title: screen.title }] } : {}),
    }),
  );
  await publishDelivery(deps.pubsub, delivered);
  // It joined work of the agent's that is parked already: nothing else would say why nothing happens.
  if (delivered.runs.length === 0) {
    const [held] = await deps.db
      .select({ id: agentRuns.id })
      .from(agentRuns)
      .where(
        and(
          eq(agentRuns.orgId, call.orgId),
          eq(agentRuns.channelId, call.channelId),
          eq(agentRuns.agentId, agent.id),
          eq(agentRuns.status, "waiting_input"),
          sql`${delivered.message.id}::uuid = any(${agentRuns.pendingMessageIds})`,
        ),
      );
    // The work is taken either way: failing here would have it handed over twice.
    if (held && (await callWorkWaits(deps.db, held.id, nowOf(deps)).catch(() => false))) deps.wake?.();
  }
  return { messageId: delivered.message.id };
}

/**
 * In an outside meeting nothing said aloud moves a control or starts work. Checked before anything of the ask is looked
 * up: a name found and one not found answering differently would tell a stranger who works here.
 */
async function refuseInMeeting(deps: Pick<CallsDeps, "db">, call: CallRow) {
  if (await outsideMeetingOf(deps.db, call)) {
    throw new ForbiddenError("Nothing said in an outside meeting moves anything here.", "meeting.no_controls");
  }
}

export type VoiceControlAction = "record" | "stop_recording" | "invite" | "stop_work";

/**
 * A call control an agent moves when someone in the call asks it to: start or stop the recording, ring someone into
 * the call, or stop the agent's own work for the call. It acts as the person who asked (`speaker`), with that person's
 * permissions, so an agent never does in a call what the person couldn't do there themselves; everyone is told the agent
 * did it. Starting a recording that is already on, or stopping one that is off or work that isn't there, is done already.
 */
export async function voiceControl(
  deps: BridgeDeps,
  input: { callId: string; agentId: string; speaker: string; action: VoiceControlAction; name?: string | undefined },
) {
  const { call } = await liveCallWith(deps, input.callId, input.agentId);
  await refuseInMeeting(deps, call);
  const who = identityOf(input.speaker);
  if (who?.kind !== "person") throw new ForbiddenError("Only a person's ask moves the call's controls", "call.speaker");
  if (input.action === "record") {
    const options = { captions: true, theme: "dark", agentId: input.agentId } as const;
    await startRecording(deps, who.id, call.orgId, call.id, options).catch((error) => {
      if (!(error instanceof ConflictError && error.code === "recording.already")) throw error;
    });
    return;
  }
  if (input.action === "stop_recording") {
    const live = await liveRecordingOf(deps.db, call.id);
    if (live) await stopRecording(deps, who.id, call.orgId, call.id, live.id, input.agentId);
    return;
  }
  if (input.action === "stop_work") return stopCallWork(deps, call, input.agentId, who.id);
  await inviteByName(deps, who.id, call, input.name ?? "");
}

/**
 * Rings or brings in whoever `said` names, as `userId` and with their permissions. Someone in the call already is said
 * back as such: an agent that says it is calling them would leave people waiting.
 */
export async function inviteByName(deps: CallsDeps, userId: string, call: { orgId: string; id: string }, said: string) {
  const target = await callInvitee(deps.db, call.orgId, said);
  const [there] = await deps.db
    .select({ id: callParticipants.id })
    .from(callParticipants)
    .where(
      and(
        eq(callParticipants.callId, call.id),
        eq(target.kind === "agent" ? callParticipants.agentId : callParticipants.userId, target.id),
        present(deps.now?.() ?? new Date(), JOIN_GRACE_MS),
      ),
    );
  if (there) throw new ConflictError(`${target.name} is already in this call`, "call.already_in");
  if (target.kind === "agent") await inviteAgent(deps, userId, call.orgId, call.id, target.id);
  else await invitePerson(deps, userId, call.orgId, call.id, target.id);
  return target;
}

/**
 * Stops the agent's runs that work asked out loud in this call started, as `userId` would from the app: theirs, and
 * anyone's when they may stop that agent (`cancelRun`). What they asked and it hasn't read goes too, or the stop would
 * hand it on to a run of its own. Refused only when nothing of it was theirs to stop.
 */
async function stopCallWork(deps: BridgeDeps, call: CallRow, agentId: string, userId: string) {
  const { db } = deps;
  const askedHere = and(
    eq(messages.orgId, call.orgId),
    eq(messages.channelId, call.channelId),
    gte(messages.createdAt, call.startedAt),
    eq(messages.authorAgentId, agentId),
    sql`${messages.meta}->'notice'->>'kind' = 'call_ask'`,
    sql`${messages.meta}->'notice'->'refs'->>'callId' = ${call.id}`,
  );
  const active = and(
    eq(agentRuns.orgId, call.orgId),
    eq(agentRuns.agentId, agentId),
    eq(agentRuns.channelId, call.channelId),
    inArray(agentRuns.status, [...ACTIVE_RUN_STATUSES]),
  );
  const unread = db
    .select({ id: messages.id })
    .from(messages)
    .where(and(askedHere, sql`${messages.meta}->'notice'->'refs'->>'personId' = ${userId}`));
  await db
    .update(agentRuns)
    .set({
      pendingMessageIds: sql`array(select p from unnest(${agentRuns.pendingMessageIds}) with ordinality u(p, n)
        where p not in (${unread}) order by n)`,
    })
    .where(and(active, sql`cardinality(${agentRuns.pendingMessageIds}) > 0`));
  const runs = await db
    .select()
    .from(agentRuns)
    .where(
      and(active, inArray(agentRuns.triggerMessageId, db.select({ id: messages.id }).from(messages).where(askedHere))),
    );
  let stopped = 0;
  let refused: unknown = null;
  for (const run of runs) {
    try {
      // The agent stops at their word, so it isn't told it was stopped.
      await cancelRun(deps, userId, call.orgId, run.id, { tell: false, chain: true });
    } catch (error) {
      if (error instanceof ForbiddenError) refused = error;
      // It ended meanwhile: nothing left of it to stop.
      else if (!(error instanceof ConflictError && error.code === "run_finished")) throw error;
      continue;
    }
    stopped++;
    // One waiting or queued has no worker to say it ended: the call stops showing it works, and its screen goes.
    await spokenRunEnded(db, run, "canceled");
  }
  deps.wake?.();
  if (refused && !stopped) throw refused;
}

/**
 * Whom a name said aloud stands for in the workspace: a person as `findMember` finds them (other spellings of a heard
 * name too), or an agent by its name, @handle or first name. A whole name or handle wins over a first name; nobody, or
 * more than one, is said back as such.
 */
export async function callInvitee(db: BridgeDeps["db"], orgId: string, said: string) {
  const name = plainName(said);
  if (!name) throw new NotFoundError("Say whom to invite", "call.invitee_not_found");
  const [people, team] = await Promise.all([
    findMember({ db, orgId }, said),
    db
      .select({ id: agents.id, name: agents.name, handle: agents.handle })
      .from(agents)
      .where(and(eq(agents.orgId, orgId), isNull(agents.archivedAt), isNull(agents.deletedAt))),
  ]);
  const all = [
    ...people.map((p) => ({ kind: "person" as const, id: p.userId, name: p.name, handle: p.handle })),
    ...team
      .filter((a) => [a.name, a.handle, firstName(a.name)].some((n) => plainName(n) === name))
      .map((a) => ({ kind: "agent" as const, id: a.id, name: a.name, handle: a.handle })),
  ];
  const whole = all.filter((x) => plainName(x.name) === name || (x.handle && plainName(x.handle) === name));
  const found = whole.length ? whole : all;
  const [only] = found;
  if (found.length === 1 && only) return only;
  if (found.length > 1)
    throw new ConflictError(
      `More than one here is called ${said.trim()}: say their full name`,
      "call.invitee_ambiguous",
    );
  throw new NotFoundError(`Nobody here is called ${said.trim()}`, "call.invitee_not_found");
}

/** The name of a shared screen's picture handed over with work said out loud. */
const SCREEN_FILE = "shared-screen";

/**
 * An agent's short written answer in the call's conversation (at the voice cap, or while it joins), or an answer kept
 * out of the chat that the call didn't say (`saidWhole`): that one comes as the agent leaves or the call ends too.
 */
export async function voiceChat(deps: BridgeDeps, input: { callId: string; agentId: string; text: string }) {
  const { call, agent } = await liveCallWith(deps, input.callId, input.agentId, true);
  const m = await insertMessage(deps.db, {
    orgId: call.orgId,
    channelId: call.channelId,
    author: { type: "agent", agentId: agent.id, runId: null, hop: 1, stretchId: null },
    body: input.text,
    meta: {
      spoken: { callId: call.id, agentId: agent.id },
      ...((await outsideMeetingOf(deps.db, call)) ? { readOutside: true } : {}),
    },
    origin: "system",
  });
  if (deps.pubsub) await publishMessageCreated(deps.pubsub, messageView(m));
  return { messageId: m.id };
}

/** How a run ended or stopped on a person that tells the call: an answer to speak, or a line saying why it stopped. */
export type SpokenEnd = "done" | "failed" | "canceled" | "waiting_approval" | "waiting_input";

/**
 * A run just ended or stopped on a person: when work asked out loud in a call woke it (its trigger is a `call_ask`
 * notice), the call hears its answer or why it stopped, and the agent there stops showing it works. One read of that
 * one message by id per run, never per message. `pause`: what it waits on (a run pauses more than once), so each pause
 * is told once. `unsaid`: its answer when the run kept it out of the chat (`saidWhole`): the call says it, or it is
 * posted after all where the call can't.
 */
export async function spokenRunEnded(
  db: CallsDeps["db"],
  run: { id: string; orgId: string; agentId: string; triggerMessageId: string },
  status: SpokenEnd = "done",
  pause?: string,
  unsaid?: string | null,
) {
  // Here too, not only once the call hears it: that job may run in another process than the run did.
  forgetCallRun(run.id);
  const [m] = await db
    .select({ authorAgentId: messages.authorAgentId, meta: messages.meta })
    .from(messages)
    .where(and(eq(messages.id, run.triggerMessageId), eq(messages.orgId, run.orgId)));
  const ask = callAskOf(m?.meta);
  if (!ask || m?.authorAgentId !== run.agentId) return false;
  await enqueue(db, {
    orgId: run.orgId,
    kind: CALL_SAY_JOB,
    payload: {
      callId: ask.callId,
      agentId: run.agentId,
      runId: run.id,
      status,
      ...(ask.personId ? { personId: ask.personId } : {}),
      ...(unsaid && status === "done" ? { text: unsaid } : {}),
    },
    dedupeKey: `${CALL_SAY_JOB}:${run.id}${status === "done" ? "" : `:${status}`}${pause ? `:${pause}` : ""}`,
    maxAttempts: 3,
  });
  return true;
}

/** Whether the call can say an agent's answer now: it is live, and the agent is in it. */
export async function callHears(db: Executor, callId: string, agentId: string) {
  const [p] = await db
    .select({ state: callParticipants.state })
    .from(callParticipants)
    .innerJoin(calls, eq(calls.id, callParticipants.callId))
    .where(and(eq(callParticipants.callId, callId), eq(callParticipants.agentId, agentId), eq(calls.state, "live")));
  return p?.state === "in";
}

const SAY_CHARS = 1500;

/**
 * What of a run's answer is said out loud: its lines before the first list, table, code or heading, without bare
 * links (those stay in the chat). An answer that starts with one of them is said as it is.
 */
export function spokenPart(body: string, meta: Record<string, unknown>) {
  const text = readableBody(body, meta);
  const lead: string[] = [];
  for (const paragraph of text.split(/\n\s*\n/)) {
    if (/^\s*(?:[-*+>|#]|\d+[.)]\s|```)/.test(paragraph)) break;
    lead.push(paragraph);
  }
  return plainLine((lead.length ? lead.join("\n\n") : text).replace(/https?:\/\/\S+/g, ""), SAY_CHARS);
}

/**
 * A call ask's answer said whole out loud: its every word is in its spoken lines (no detail after them, no list, table
 * or link), short enough to say, and nothing of it is confidential. Such an answer stays out of the call's chat: people
 * heard it, and the chat is for what can't be said.
 */
export function saidWhole(body: string, meta: Record<string, unknown>) {
  if (isConfidential(meta)) return false;
  const text = readableBody(body, meta);
  return text.length <= SAY_CHARS && spokenPart(body, meta) === plainLine(text);
}

/**
 * Where a call ask's answer goes: `say` out loud (null: the job reads it from the posted message), `post` in the call's
 * chat ("": nothing). The lines before a line of only `---` (`CALL_ASK_GUIDANCE`) are for the voice and what is under it
 * for the chat; with no such line, an answer said whole (`saidWhole`) is only said. All of it is posted when the call
 * can't say those lines or they are confidential, and `keep` posts one with no `---` too (it carries what people must
 * see: files, receipts, a run that stopped short). What the voice then fails to say is posted by the `call.say` job or
 * the voice service. In an outside meeting all of it is posted, for who sent the agent there to read what was said: they
 * need not be in it. `unanswered` (what stopped the run, not an answer) is never said there.
 */
export async function callAnswer(
  db: Executor,
  input: {
    callId: string;
    agentId: string;
    text: string;
    confidential: boolean;
    keep: boolean;
    unanswered?: boolean;
  },
): Promise<{ say: string | null; post: string }> {
  const line = /^[ \t]*-{3,}[ \t]*$/m.exec(input.text);
  // A `---` inside a code block is the code's own.
  const cut = line && !input.text.slice(0, line.index).includes("```") ? line : null;
  const said = input.text.slice(0, cut?.index).trim();
  const chat = cut ? input.text.slice(cut.index + cut[0].length).trim() : "";
  const post = [said, chat].filter(Boolean).join("\n\n");
  if (await outsideCall(db, input.callId))
    return { say: input.confidential || input.unanswered ? null : spokenPart(said, {}) || null, post };
  const spoken = said && saidWhole(said, {}) && !input.confidential && (chat || !input.keep);
  if (spoken && (await callHears(db, input.callId, input.agentId))) return { say: said, post: chat };
  return { say: null, post };
}

/** The outside meeting a call is, by the call's id alone; null for any other call. */
async function outsideCall(db: Executor, callId: string) {
  const [call] = await db.select({ id: calls.id, orgId: calls.orgId }).from(calls).where(eq(calls.id, callId));
  return call ? outsideMeetingOf(db, call) : null;
}

/**
 * The `call.say` job: what the call hears from a run in the agent's voice now (a voice it changed during the run
 * included), if the call and the agent are still there. Done: its answer. Stopped on a question: the question, answered in the chat. Waiting
 * on an approval or something else from them, or failed: a line saying so, in the language of who asked. Canceled:
 * nothing, someone stopped it. Every one of them ends the agent's work there. `parked` (`call.wait`): what its work
 * waits on and until when, unless it went on meanwhile; the agent stops showing it works until it does. People in an
 * outside meeting hear an answer and nothing else: what a run waits on or why it failed is for who sent it there, in
 * the conversation it was sent from.
 */
export async function sayRunAnswer(
  deps: CallsDeps,
  input: {
    callId: string;
    agentId: string;
    runId: string;
    status?: SpokenEnd | "parked";
    personId?: string | null;
    /** Its answer, kept out of the chat (`saidWhole`): posted there after all when the call can't say it. */
    text?: string;
  },
) {
  const { db } = deps;
  const [call] = await db.select().from(calls).where(eq(calls.id, input.callId));
  const [p] = call
    ? await db
        .select({ state: callParticipants.state, voiceId: agents.voiceId })
        .from(callParticipants)
        .innerJoin(agents, eq(agents.id, callParticipants.agentId))
        .where(and(eq(callParticipants.callId, call.id), eq(callParticipants.agentId, input.agentId)))
    : [];
  const status = input.status ?? "done";
  const asker = input.personId ? { askedBy: `u:${input.personId}` } : {};
  const meeting = call && (await outsideMeetingOf(db, call));
  if (meeting) {
    if (status === "parked") return tellSenderOfWait(deps, call, meeting.byUserId, input.runId);
    const words = status === "done" && input.text?.trim();
    // `null`: the voice it has there, never the one this workspace gave it.
    if (words && call.state === "live" && p?.state === "in" && meeting.state === "in")
      await deps.voice.say(call.orgId, call.id, input.agentId, words, null);
    return;
  }
  // Its work for the call is over: its screen leaves its tile a moment later, said or not (a failed `say` included).
  if (
    call?.state === "live" &&
    p?.state === "in" &&
    (status === "done" || status === "failed" || status === "canceled")
  )
    await enqueue(
      db,
      callScreenOffJob({ orgId: call.orgId, callId: call.id, agentId: input.agentId, runId: input.runId }, nowOf(deps)),
    );
  const wait = status === "parked" ? await runWaitNow(db, input.runId, nowOf(deps)) : null;
  // It went on meanwhile: the step the call hears of it stands.
  if (status === "parked" && !wait) return;
  // Nothing of it is under way anymore, unless other work of its in the call is. The page stays: it is still open.
  forgetCallRun(input.runId);
  if (call?.state === "live" && p?.state === "in") {
    const step = (await otherWork(db, { ...call, ...input }, call.id)) ? {} : { step: null };
    const paused = await pausedWork(db, call, { id: input.runId, agentId: input.agentId });
    void deps.voice.agentNow(call.orgId, call.id, input.agentId, { ...step, paused }).catch(() => {});
  }
  const unsaid = input.text?.trim();
  if (unsaid && call) {
    if (call.state === "live" && p?.state === "in") {
      const said = await deps.voice
        .say(call.orgId, call.id, input.agentId, unsaid, p.voiceId, { unposted: true, ...asker })
        .then(() => true)
        .catch(() => false);
      if (said) return;
    }
    await postUnsaid(deps, call, input.agentId, input.runId, unsaid);
    return;
  }
  if (call?.state !== "live" || p?.state !== "in") return;
  const person = input.personId ?? null;
  const localeOf = async () => personLocale(db, person, await spokenLang(db, call.id, person));
  const line = async (key: string, vars?: Record<string, string>) =>
    serverText(await localeOf(), `call.spoken.${key}`, vars);
  let text = "";
  if (status === "done") {
    const [answer] = await db
      .select({ body: messages.body, meta: messages.meta })
      .from(messages)
      .where(and(eq(messages.agentRunId, input.runId), isNull(messages.deletedAt)))
      .orderBy(desc(messages.createdAt))
      .limit(1);
    const meta = (answer?.meta ?? {}) as Record<string, unknown>;
    // Never said out loud: a confidential answer (ADR 0190) is read only in its own thread.
    if (answer && !isConfidential(meta)) text = spokenPart(answer.body, meta);
  } else if (status === "waiting_input") {
    // Its question in its own words; a location, a key or a decision it waits on is said by the line.
    const [asked] = await db
      .select({ text: agentQuestions.text })
      .from(agentQuestions)
      .where(
        and(
          eq(agentQuestions.runId, input.runId),
          eq(agentQuestions.status, "open"),
          eq(agentQuestions.kind, "question"),
        ),
      )
      .orderBy(desc(agentQuestions.createdAt))
      .limit(1);
    if (asked) text = await line("question", { question: spokenPart(asked.text, {}) });
    // Nothing for them in the chat while someone in the call has its computer: it goes on once that is handed back.
    else if (!(await waitsForHandBack(db, call.id, input.runId))) text = await line("input");
  } else if (status === "waiting_approval") text = await line("approval");
  else if (status === "failed") {
    const [run] = await db.select({ error: agentRuns.error }).from(agentRuns).where(eq(agentRuns.id, input.runId));
    // Asked again it would fail the same way: its card in the chat is the way out.
    text = await line(run?.error === NO_AI ? "noAi" : "failed");
  } else if (wait) text = waitLine(await localeOf(), wait, await ownZone(db, call.orgId, person), nowOf(deps));
  await deps.voice.say(call.orgId, call.id, input.agentId, text, p.voiceId, asker);
}

/** What work asked in an outside meeting waits on, to who sent the agent there: the conversation in the app shows it. */
async function tellSenderOfWait(
  deps: CallsDeps,
  call: typeof calls.$inferSelect,
  userId: string | null,
  runId: string,
) {
  const now = nowOf(deps);
  const wait = userId && (await runWaitNow(deps.db, runId, now));
  if (!wait) return;
  const zone = await ownZone(deps.db, call.orgId, userId);
  const at = { orgId: call.orgId, channelId: call.channelId, userId };
  await tellSurfaceMeeting(deps, at, (locale) => waitLine(locale, wait, zone, now));
}

/** The language a person speaks in a call: the one most of their last lines are in, which need not be their app's. */
async function spokenLang(db: Executor, callId: string, userId: string | null) {
  if (!userId) return null;
  const last = await db
    .select({ lang: callUtterances.lang })
    .from(callUtterances)
    .where(and(eq(callUtterances.callId, callId), eq(callUtterances.userId, userId), isNotNull(callUtterances.lang)))
    .orderBy(desc(callUtterances.startMs))
    .limit(5);
  const times = (lang: string | null) => last.filter((l) => l.lang === lang).length;
  return last.reduce<string | null>((best, l) => (times(l.lang) > times(best) ? l.lang : best), null);
}

/**
 * An answer kept out of the chat that the call couldn't say (it ended, the agent left, its voice service refused):
 * posted where it was asked, as the run's reply, so nothing it found is lost.
 */
async function postUnsaid(
  deps: Pick<CallsDeps, "db" | "pubsub">,
  call: typeof calls.$inferSelect,
  agentId: string,
  runId: string,
  text: string,
) {
  const m = await insertMessage(deps.db, {
    orgId: call.orgId,
    channelId: call.channelId,
    author: { type: "agent", agentId, runId, hop: 1 },
    body: text,
    meta: {},
    origin: "agent",
  });
  await publishMessageCreated(deps.pubsub, messageView(m));
  return m;
}
