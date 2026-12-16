import { and, desc, eq, inArray, isNull, schema, sql } from "@agenteschat/db";
import { serverText } from "@agenteschat/i18n";
import { plainLine } from "@agenteschat/ui/markdown";
import { isConfidential, stubOf } from "../confidential";
import { ConflictError, ForbiddenError, NotFoundError } from "../errors";
import { publishMessageCreated } from "../events";
import type { ModelGateway, ServerModel } from "../gateway";
import { readableBody } from "../message-preview";
import { insertMessage, messageView, postPersonMessage } from "../messages";
import { enqueue } from "../outbox";
import { personLocale } from "../requester";
import { assertCanWork } from "../standing";
import {
  agentLeft,
  CALL_RECAP_JOB,
  CALL_SAY_JOB,
  type CallsDeps,
  callRoomTitle,
  endCall,
  personLeft,
  publishCall,
} from "./calls";
import type { VoiceEvent } from "./types";

const { calls, callParticipants, callUtterances, channels, agents, users, organizations, messages, outbox } = schema;

export interface BridgeDeps extends CallsDeps {
  gateway: Pick<ModelGateway, "complete" | "recordExternalUsage">;
  /** The workspace's small, fast model for spoken answers; null: none it can call. */
  replyModel: (orgId: string) => Promise<string | null>;
  /** This server's own model for calls (`VOICE_REPLY_*`): the spoken answers and the recap, ahead of the workspace's. */
  serverModel?: ServerModel;
}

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
            sql`${callParticipants.updatedAt} <= ${stamp.toISOString()}::timestamptz`,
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
  return {
    call: {
      orgId: call.orgId,
      channelId: call.channelId,
      kind: channel?.kind === "dm" ? ("dm" as const) : ("channel" as const),
      title: channel ? (await callRoomTitle(db, channel)).slice(0, 200) : "",
    },
    agent: {
      name: agent.name.slice(0, 200),
      role: agent.role.slice(0, 500),
      persona: agent.instructions.slice(0, CONTEXT_TEXT),
    },
    org: { name: (org?.name ?? "").slice(0, 200), context: (org?.context ?? "").slice(0, CONTEXT_TEXT) },
    roster: present.map((p) => ({
      identity: p.kind === "person" ? `u:${p.userId}` : `a:${p.agentId}`,
      name: (p.person ?? p.agent ?? "").slice(0, 200),
      kind: p.kind,
    })),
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
    signal?: AbortSignal;
  },
  onDelta: (text: string) => void,
) {
  const { call } = await liveCallWith(deps, input.callId, input.agentId);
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
    // Next turn sends this same conversation with the reply and new words after it: a cache point on its end.
    messages: input.messages.map((m, i, all) =>
      i < all.length - 1
        ? m
        : {
            role: m.role,
            content: [
              { type: "text" as const, text: m.content, cache: true },
              ...(input.notes ? [{ type: "text" as const, text: input.notes }] : []),
            ],
          },
    ),
    maxTokens: input.maxTokens,
    onDelta,
    ...(input.signal ? { signal: input.signal } : {}),
  });
  return { costNanoUsd: result.costNanoUsd, usageRecordId: result.usageRecordId };
}

/**
 * Real work asked for out loud: posted in the call's conversation as the person who said it, naming the agent, so
 * the agent's normal run takes it (its budget, tools and approvals). When that run ends its answer is spoken
 * (`spokenRunEnded`).
 */
export async function voiceHandoff(
  deps: BridgeDeps,
  input: { callId: string; agentId: string; speaker: string; text: string },
) {
  const { call, agent } = await liveCallWith(deps, input.callId, input.agentId);
  const who = identityOf(input.speaker);
  if (who?.kind !== "person") throw new ForbiddenError("Only a person hands work over", "call.speaker");
  const [p] = await deps.db
    .select({ id: callParticipants.id })
    .from(callParticipants)
    .where(and(eq(callParticipants.callId, call.id), eq(callParticipants.userId, who.id)));
  if (!p) throw new ForbiddenError("That person isn't in the call", "call.speaker");
  const posted = await postPersonMessage({ db: deps.db, pubsub: deps.pubsub }, who.id, call.orgId, call.channelId, {
    body: `@${agent.handle} ${input.text}`,
    meta: { spoken: { callId: call.id, agentId: agent.id } },
  });
  return { messageId: posted.id };
}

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

/**
 * A run just finished: when its trigger message was work handed over in a call, its answer gets spoken there. One
 * read of that one message by id per finished run, never per message.
 */
export async function spokenRunEnded(
  db: CallsDeps["db"],
  run: { id: string; orgId: string; agentId: string; triggerMessageId: string },
) {
  const [m] = await db
    .select({ spoken: sql<{ callId?: unknown; agentId?: unknown } | null>`${messages.meta}->'spoken'` })
    .from(messages)
    .where(and(eq(messages.id, run.triggerMessageId), eq(messages.orgId, run.orgId)));
  const spoken = m?.spoken;
  if (!spoken || typeof spoken.callId !== "string" || spoken.agentId !== run.agentId) return false;
  await enqueue(db, {
    orgId: run.orgId,
    kind: CALL_SAY_JOB,
    payload: { callId: spoken.callId, agentId: run.agentId, runId: run.id },
    dedupeKey: `${CALL_SAY_JOB}:${run.id}`,
    maxAttempts: 3,
  });
  return true;
}

const SAY_CHARS = 1500;

/** The `call.say` job: the run's last answer, spoken in the call if the call and the agent are still there. */
export async function sayRunAnswer(deps: CallsDeps, input: { callId: string; agentId: string; runId: string }) {
  const { db } = deps;
  const [call] = await db.select().from(calls).where(eq(calls.id, input.callId));
  if (call?.state !== "live") return;
  const [p] = await db
    .select({ state: callParticipants.state })
    .from(callParticipants)
    .where(and(eq(callParticipants.callId, call.id), eq(callParticipants.agentId, input.agentId)));
  if (p?.state !== "in") return;
  const [answer] = await db
    .select({ body: messages.body, meta: messages.meta })
    .from(messages)
    .where(and(eq(messages.agentRunId, input.runId), isNull(messages.deletedAt)))
    .orderBy(desc(messages.createdAt))
    .limit(1);
  const meta = (answer?.meta ?? {}) as Record<string, unknown>;
  // Never said out loud: a confidential answer (ADR 0190) is read only in its own thread.
  const text = answer && !isConfidential(meta) ? plainLine(readableBody(answer.body, meta), SAY_CHARS) : "";
  if (text) await deps.voice.say(call.orgId, call.id, input.agentId, text);
}
