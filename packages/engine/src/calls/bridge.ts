import { and, desc, eq, inArray, isNull, schema, sql } from "@agenteschat/db";
import { serverText } from "@agenteschat/i18n";
import { isLiveKind } from "@agenteschat/live";
import type { ModelMessage } from "@agenteschat/providers";
import { modelInfo } from "@agenteschat/providers";
import { CAMERA_SCENES } from "@agenteschat/ui/camera/catalog";
import { plainLine } from "@agenteschat/ui/markdown";
import { type ArtifactDeps, createFileArtifact } from "../artifacts";
import { findMember, plainName } from "../chat-tools";
import { isConfidential, stubOf } from "../confidential";
import { nowLine, zoneOf } from "../context";
import { deliverNotice, publishDelivery } from "../delivery";
import { ConflictError, ForbiddenError, NotFoundError } from "../errors";
import { type CallMediaEvent, type CallRoomPushEvent, publishMessageCreated, publishUserEvent } from "../events";
import { clockOf, firstName } from "../format";
import type { ModelGateway, ServerModel } from "../gateway";
import type { Judge } from "../judge";
import { readableBody } from "../message-preview";
import { insertMessage, messageView } from "../messages";
import { enqueue } from "../outbox";
import { personLocale } from "../requester";
import { toolMachineId } from "../right-hand-seats";
import { accountInUse, assertCanWork } from "../standing";
import {
  agentLeft,
  CALL_RECAP_JOB,
  CALL_SAY_JOB,
  type CallsDeps,
  callRoomTitle,
  endCall,
  inviteAgent,
  invitePerson,
  personLeft,
  publishCall,
  setCallMedia,
} from "./calls";
import { agentCamera, officeLinks } from "./camera";
import { applyRecordingEvent, liveRecordingOf, startRecording, stopRecording } from "./recordings";
import type { CallRoomEvent, VoiceEvent } from "./types";
import {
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
  callParticipants,
  callUtterances,
  channels,
  channelMembers,
  artifacts,
  agents,
  agentQuestions,
  users,
  organizations,
  organizationMembers,
  messages,
  outbox,
} = schema;

export interface BridgeDeps extends CallsDeps {
  gateway: Pick<ModelGateway, "complete" | "recordExternalUsage">;
  /** The workspace's small, fast model for spoken answers; null: none it can call. */
  replyModel: (orgId: string) => Promise<string | null>;
  /** This server's own model for calls (`VOICE_REPLY_*`): the spoken answers and the recap, ahead of the workspace's. */
  serverModel?: ServerModel;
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
        await agentLeft(db, call.id, event.agentId, now);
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
      // An `sfu` call's media list: passed on to the people in it, never stored.
      if ("list" in event) {
        const push: CallMediaEvent = { type: "call.media", callId: call.id, list: event.list };
        for (const userId of await peopleInCall(deps, call.id)) {
          await publishUserEvent(deps.pubsub, call.orgId, userId, push);
        }
        return false;
      }
      // What a seat's microphone, camera and screen do now.
      const who = identityOf(event.identity);
      if (!who) return false;
      const { micOn, cameraOn, screenOn } = event;
      return setCallMedia(db, call.id, who, { micOn, cameraOn, screenOn });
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
      const rows = event.items.flatMap((item) => {
        const who = identityOf(item.speaker);
        if (!who || !(who.kind === "person" ? people : team).has(who.id) || !item.text.trim()) return [];
        return [
          {
            orgId: call.orgId,
            callId: call.id,
            speaker: item.speaker,
            userId: who.kind === "person" ? who.id : null,
            agentId: who.kind === "agent" ? who.id : null,
            startMs: item.startMs,
            endMs: Math.max(item.startMs, item.endMs),
            text: item.text.trim(),
            lang: item.lang,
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
 * on to each person in the call and never stored. An event from anyone but an agent in the call is dropped.
 */
export async function relayRoomEvents(deps: BridgeDeps, callId: string, events: CallRoomEvent[]) {
  // ponytail: one roster read per batch (the service batches every 30 ms); cache it per call if it shows in the load.
  const [call] = await deps.db
    .select({ orgId: calls.orgId, state: calls.state })
    .from(calls)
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
async function liveCallWith(deps: Pick<CallsDeps, "db">, callId: string, agentId: string) {
  const [call] = await deps.db.select().from(calls).where(eq(calls.id, callId));
  if (!call) throw new NotFoundError("Call not found", "call.not_found");
  if (call.state !== "live") throw new ConflictError("This call has ended", "call.ended");
  const [p] = await deps.db
    .select({ state: callParticipants.state })
    .from(callParticipants)
    .where(and(eq(callParticipants.callId, callId), eq(callParticipants.agentId, agentId)));
  if (!p || (p.state !== "in" && p.state !== "joining")) {
    throw new ForbiddenError("This agent isn't in the call", "call.agent_not_in");
  }
  const [agent] = await deps.db
    .select()
    .from(agents)
    .where(and(eq(agents.orgId, call.orgId), eq(agents.id, agentId)));
  if (!agent) throw new NotFoundError("Agent not found", "agent.not_found");
  return { call, agent };
}

const CONTEXT_TEXT = 20_000;
/** The workspace's names the call's hearing leans toward, so a name said aloud is written as the name. */
const HEARING_NAMES = 200;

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
  const [people, team] = await Promise.all([
    db
      .select({ name: users.name })
      .from(organizationMembers)
      .innerJoin(users, eq(users.id, organizationMembers.userId))
      .where(and(eq(organizationMembers.orgId, call.orgId), accountInUse))
      .orderBy(sql`${organizationMembers.lastSeenAt} desc nulls last`)
      .limit(HEARING_NAMES),
    db
      .select({ name: agents.name })
      .from(agents)
      .where(and(eq(agents.orgId, call.orgId), isNull(agents.archivedAt), isNull(agents.deletedAt)))
      .orderBy(desc(agents.updatedAt))
      .limit(HEARING_NAMES),
  ]);
  const names = [
    ...present.map((p) => p.person ?? p.agent ?? ""),
    ...team.map((a) => a.name),
    ...people.map((p) => p.name),
  ]
    .map((n) => n.trim().slice(0, 200))
    .filter(Boolean);
  const camera = await agentCamera(db, call.orgId, agentId);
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
      // The room its camera shows, so it knows where people see it.
      ...(camera ? { camera } : {}),
      // Another agent in the call with a link in common sits in its shared office, when both rooms are offices.
      officeWith: officeLinks(agent, Boolean(inChannel)),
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

/**
 * An agent's spoken answer, through the Model Gateway on the server's model for calls, else the workspace's small
 * model: recorded as `voice` usage with the workspace and the agent, never held to the agent's budget. `onDelta` gets
 * the words as they come. `notes`: what changes from turn to turn (why it speaks now, what its work is doing), read
 * after the conversation so the system and the transcript before it stay one cached prefix through the call.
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
    /** The person whose turn this answers (`u:<userId>`): "now" is in their zone, else the workspace's. */
    speaker?: string;
    signal?: AbortSignal;
  },
  onDelta: (text: string) => void,
) {
  const { call } = await liveCallWith(deps, input.callId, input.agentId);
  const screen = input.screen ? await screenSeen(deps, call, input.screen) : null;
  const stage = await stageNote(deps, call, input.agentId);
  const speaker = input.speaker?.startsWith("u:") ? input.speaker.slice(2) : null;
  // Every turn, after the cached conversation: the date, weekday and time stay right however long the call runs.
  const now = nowLine(await zoneOf(deps.db, call.orgId, speaker), null, null);
  const notes = [input.notes, stage, now].filter(Boolean).join("\n\n");
  // Next turn sends this same conversation with the reply and new words after it: a cache point on its end.
  const spoken: ModelMessage[] = input.messages.map((m, i, all) =>
    i < all.length - 1
      ? m
      : {
          role: m.role,
          content: [
            { type: "text" as const, text: m.content, cache: true },
            ...(notes ? [{ type: "text" as const, text: notes }] : []),
          ],
        },
  );
  // The workspace's standing is checked by the gateway; an agent on hold is checked here.
  await assertCanWork(deps.db, call.orgId, input.agentId);
  const server = deps.serverModel;
  const model = server?.model ?? (await deps.replyModel(call.orgId));
  if (!model) throw new ConflictError("This workspace has no model to answer with", "call.no_model");
  const result = await deps.gateway.complete({
    orgId: call.orgId,
    agentId: input.agentId,
    kind: "voice",
    model,
    ...(server ? { server } : {}),
    // A spoken answer starts speaking only once thinking ends: the least the model allows.
    effort: "none",
    system: input.system,
    messages: screen ? withScreen(spoken, screen) : spoken,
    // On every answer, screen or not: tools lead the cached prefix, so a share starting or ending keeps the cache.
    tools: [SCREEN_TOOL],
    maxTokens: input.maxTokens,
    onDelta,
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
  "You are in this call with them, as yourself: your tools and what you know here are all yours, as in any conversation. Do what they asked now. When you finish, your reply here is spoken aloud in the call in your voice: write its first lines the way you would say them, in their language, one to three short sentences with the answer itself (the number, the name, what you found), with no headings, lists, links or emoji in them. Only when the answer needs a link, a table or details, put them after a blank line: they stay in the call's chat, and your spoken lines say so in a few words. Don't post in other conversations unless they asked for that. If you can't do it, say why in one sentence.";

/** How many of the call's last lines the brief carries, so the run knows what "that" and "him" are. */
const CALL_ASK_LINES = 12;

/** The call's last lines, oldest first, with who said each. */
async function lastCallLines(db: CallsDeps["db"], callId: string) {
  const rows = await db
    .select({ startMs: callUtterances.startMs, text: callUtterances.text, person: users.name, agent: agents.name })
    .from(callUtterances)
    .leftJoin(users, eq(users.id, callUtterances.userId))
    .leftJoin(agents, eq(agents.id, callUtterances.agentId))
    .where(eq(callUtterances.callId, callId))
    .orderBy(desc(callUtterances.startMs))
    .limit(CALL_ASK_LINES);
  return rows
    .reverse()
    .map((l) => `[${clockOf(l.startMs / 1000)}] ${l.person ?? l.agent ?? "Someone"}: ${plainLine(l.text, 400)}`);
}

/**
 * How a screen reaches the spoken answer: a picture goes to every model as a tool's result, so the call's latest frame
 * comes as the result of this look, just after the last words said. The model is told not to call it itself.
 */
export const SCREEN_TOOL = {
  name: "look_at_shared_screen",
  description:
    "The call shows you the screen a person shares, as this tool's result, after their last words. Never call it yourself: the newest picture is already there.",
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
 * The talk with the screen's picture as a look's result after the last thing a person said. Everything up to those
 * words stays as the next turn sends it, so the cache point on them still matches next turn.
 */
export function withScreen(messages: ModelMessage[], screen: VoiceScreen & { name: string }): ModelMessage[] {
  if (messages.at(-1)?.role !== "user") return messages;
  const id = "call_screen";
  return [
    ...messages,
    { role: "assistant", content: [{ type: "tool_use", id, name: SCREEN_TOOL.name, input: {} }] },
    {
      role: "user",
      content: [
        {
          type: "tool_result",
          toolUseId: id,
          content: `What ${screen.name} shares on screen in the call, now. Talk about it only when it helps.`,
          images: [{ mediaType: screen.mediaType, data: screen.data }],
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
  return { messageId: delivered.message.id };
}

export type VoiceControlAction = "record" | "stop_recording" | "invite";

/**
 * A call control an agent moves when someone in the call asks it to: start or stop the recording, or ring someone into
 * the call. It acts as the person who asked (`speaker`), with that person's permissions, so an agent never does in a
 * call what the person couldn't do there themselves; everyone is told the agent did it. Starting a recording that is
 * already on, or stopping one that is off, is done already.
 */
export async function voiceControl(
  deps: BridgeDeps,
  input: { callId: string; agentId: string; speaker: string; action: VoiceControlAction; name?: string | undefined },
) {
  const { call } = await liveCallWith(deps, input.callId, input.agentId);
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
  const target = await callInvitee(deps.db, call.orgId, input.name ?? "");
  if (target.kind === "agent") await inviteAgent(deps, who.id, call.orgId, call.id, target.id);
  else await invitePerson(deps, who.id, call.orgId, call.id, target.id);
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

/** An agent's short written answer in the call's conversation (at the voice cap, or while it joins). */
export async function voiceChat(deps: BridgeDeps, input: { callId: string; agentId: string; text: string }) {
  const { call, agent } = await liveCallWith(deps, input.callId, input.agentId);
  const m = await insertMessage(deps.db, {
    orgId: call.orgId,
    channelId: call.channelId,
    author: { type: "agent", agentId: agent.id, runId: null, hop: 1, stretchId: null },
    body: input.text,
    meta: { spoken: { callId: call.id, agentId: agent.id } },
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
 * is told once.
 */
export async function spokenRunEnded(
  db: CallsDeps["db"],
  run: { id: string; orgId: string; agentId: string; triggerMessageId: string },
  status: SpokenEnd = "done",
  pause?: string,
) {
  const [m] = await db
    .select({
      authorAgentId: messages.authorAgentId,
      notice: sql<{
        kind?: unknown;
        refs?: { callId?: unknown; personId?: unknown };
      } | null>`${messages.meta}->'notice'`,
    })
    .from(messages)
    .where(and(eq(messages.id, run.triggerMessageId), eq(messages.orgId, run.orgId)));
  const callId = m?.notice?.kind === "call_ask" ? m.notice.refs?.callId : undefined;
  if (typeof callId !== "string" || m?.authorAgentId !== run.agentId) return false;
  const personId = m.notice?.refs?.personId;
  await enqueue(db, {
    orgId: run.orgId,
    kind: CALL_SAY_JOB,
    payload: {
      callId,
      agentId: run.agentId,
      runId: run.id,
      status,
      ...(typeof personId === "string" ? { personId } : {}),
    },
    dedupeKey: `${CALL_SAY_JOB}:${run.id}${status === "done" ? "" : `:${status}`}${pause ? `:${pause}` : ""}`,
    maxAttempts: 3,
  });
  return true;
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
 * The `call.say` job: what the call hears from a run in the agent's voice now (a voice it changed during the run
 * included), if the call and the agent are still there. Done: its answer. Stopped on a question: the question, answered in the chat. Waiting
 * on an approval or something else from them, or failed: a line saying so, in the language of who asked. Canceled:
 * nothing, someone stopped it. Every one of them ends the agent's work there.
 */
export async function sayRunAnswer(
  deps: CallsDeps,
  input: { callId: string; agentId: string; runId: string; status?: SpokenEnd; personId?: string | null },
) {
  const { db } = deps;
  const [call] = await db.select().from(calls).where(eq(calls.id, input.callId));
  if (call?.state !== "live") return;
  const [p] = await db
    .select({ state: callParticipants.state, voiceId: agents.voiceId })
    .from(callParticipants)
    .innerJoin(agents, eq(agents.id, callParticipants.agentId))
    .where(and(eq(callParticipants.callId, call.id), eq(callParticipants.agentId, input.agentId)));
  if (p?.state !== "in") return;
  const status = input.status ?? "done";
  const line = async (key: string, vars?: Record<string, string>) =>
    serverText(await personLocale(db, input.personId ?? null), `call.spoken.${key}`, vars);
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
    text = asked ? await line("question", { question: spokenPart(asked.text, {}) }) : await line("input");
  } else if (status === "waiting_approval") text = await line("approval");
  else if (status === "failed") text = await line("failed");
  await deps.voice.say(call.orgId, call.id, input.agentId, text, p.voiceId);
}
