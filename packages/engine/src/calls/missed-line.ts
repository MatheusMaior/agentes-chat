import { and, type Executor, eq, gte, isNull, schema, sql } from "@agenteschat/db";
import { serverText } from "@agenteschat/i18n";
import { splitAtRule } from "../format";
import { insertMessageWithRuns, type MessageView, messageView } from "../messages";
import { pushStrings } from "../push/messages";
import { personLocale } from "../requester";
import { personName } from "./calls";
import type { AgentCallMark, CallMissedLine } from "./types";

const { agents, calls, callParticipants, channels, messages, users } = schema;

type AgentRing = schema.AgentRing;

/**
 * As a direct call ends, one line in its conversation when the person it rang never came in: nobody's words, stored as
 * the caller's only because a message has an author. Written at the end and not at the miss, so someone who answers
 * later in the same call never has one; between two people the miss is what ends the call. It stands where the ring was
 * missed, before what was written since. Nobody declined, no guest (the conversation isn't theirs) and no channel's call
 * leaves one.
 *
 * The notice keeps it from every unread count, preview, search and notification (`QUIET_NOTICES`). It has no `text`:
 * apps from before this kind draw a notice they don't know as "Notice for …", and one with no text as its body.
 */
export async function writeMissedLine(
  db: Executor,
  call: Pick<typeof calls.$inferSelect, "id" | "orgId" | "channelId" | "startedByUserId">,
): Promise<MessageView | null> {
  const [missed] = await db
    .select({
      id: users.id,
      name: users.name,
      from: callParticipants.invitedByUserId,
      at: callParticipants.updatedAt,
    })
    .from(callParticipants)
    .innerJoin(users, eq(users.id, callParticipants.userId))
    .innerJoin(channels, and(eq(channels.id, call.channelId), eq(channels.kind, "dm")))
    .where(
      and(
        eq(callParticipants.callId, call.id),
        eq(callParticipants.state, "missed"),
        eq(callParticipants.guest, false),
        isNull(callParticipants.joinedAt),
      ),
    );
  const from = missed?.from ?? call.startedByUserId;
  if (!missed || !from) return null;
  const line: CallMissedLine = {
    v: 1,
    callId: call.id,
    from: { kind: "person", id: from, name: await personName(db, from) },
    to: { kind: "person", id: missed.id, name: missed.name },
  };
  const { message } = await insertMessageWithRuns(
    db,
    {
      orgId: call.orgId,
      channelId: call.channelId,
      author: { type: "person", userId: from },
      body: serverText(await personLocale(db, missed.id), "chat.body.call_missed"),
      origin: "system",
      createdAt: missed.at,
      meta: { bodyCode: "call_missed", callMissed: line, notice: { kind: "call_missed" } },
    },
    { startRuns: false, deliver: false, handled: true },
  );
  return messageView(message);
}

/** Why an agent calls someone, in their language: said to be urgent, for whoever asked it to, or just why. */
export async function agentRingLine(db: Executor, ring: Pick<AgentRing, "personId" | "askedBy" | "reason" | "words">) {
  const { personId, askedBy, reason, words } = ring;
  if (askedBy === personId || (!askedBy && words)) return reason;
  const strings = pushStrings(await personLocale(db, personId));
  if (!askedBy) return strings.callUrgent(reason);
  const by = await personName(db, askedBy);
  return by ? `${strings.onBehalfOf(by)}: ${reason}` : reason;
}

/**
 * What an agent called to say, written in its conversation with that person instead. `missed`: how its ring ended, which
 * told them already, so the message notifies nobody (`quietForPeople`); with no ring it does, as any an agent sends them.
 * Null: the same work wrote the same there before.
 */
export async function writeAgentWords(
  db: Executor,
  at: { orgId: string; channelId: string; agentId: string },
  ring: Pick<AgentRing, "message" | "meta" | "runId">,
  missed?: CallMissedLine,
): Promise<MessageView | null> {
  const body = splitAtRule(ring.message).filter(Boolean).join("\n\n");
  const [before] = await db
    .select({ id: messages.id })
    .from(messages)
    .where(
      and(
        eq(messages.orgId, at.orgId),
        eq(messages.channelId, at.channelId),
        eq(messages.agentRunId, ring.runId),
        eq(messages.body, body),
      ),
    )
    .limit(1);
  if (before) return null;
  const { message } = await insertMessageWithRuns(
    db,
    {
      orgId: at.orgId,
      channelId: at.channelId,
      author: { type: "agent", agentId: at.agentId, runId: ring.runId, hop: 1 },
      body,
      meta: { ...ring.meta, ...(missed ? { callMissed: missed } : {}) },
    },
    { startRuns: false, deliver: false, handled: true },
  );
  return messageView(message);
}

/** What its message, recap or line says of a call an agent placed: nothing on any other call's. */
export const agentCallMeta = (
  call: Pick<typeof calls.$inferSelect, "id" | "agentRing">,
): { agentCall?: AgentCallMark } =>
  call.agentRing
    ? {
        agentCall: {
          callId: call.id,
          personId: call.agentRing.personId,
          reason: call.agentRing.reason,
          ...(call.agentRing.closedAt ? { closed: true } : {}),
        },
      }
    : {};

/** As a call an agent started ends without its first words given to it: they are left in the conversation, once. */
export async function leaveAgentWords(
  db: Executor,
  call: Pick<typeof calls.$inferSelect, "id" | "orgId" | "channelId" | "startedByAgentId" | "agentRing">,
): Promise<MessageView | null> {
  const { agentRing: ring, startedByAgentId: agentId } = call;
  if (!ring || ring.saidAt || !agentId) return null;
  const to = await rungPerson(db, call);
  const how = !to?.joinedAt && (to?.state === "missed" || to?.state === "declined") ? to.state : null;
  return writeAgentWords(
    db,
    { ...call, agentId },
    how ? { ...ring, meta: { ...ring.meta, ...agentCallMeta(call) } } : ring,
    how && to
      ? { ...(await agentLine(db, call, to.name, how)), ...(ring.words ? { words: ring.words } : {}) }
      : undefined,
  );
}

type AgentPlaced = Pick<
  typeof calls.$inferSelect,
  "id" | "orgId" | "channelId" | "startedByAgentId" | "agentRing" | "startedAt" | "endedAt"
>;

/** The seat of whom an agent's call rang, with their name; undefined: it never rang. */
async function rungPerson(db: Executor, call: Pick<AgentPlaced, "id" | "agentRing">) {
  const [to] = await db
    .select({ name: users.name, state: callParticipants.state, joinedAt: callParticipants.joinedAt })
    .from(callParticipants)
    .innerJoin(users, eq(users.id, callParticipants.userId))
    .where(and(eq(callParticipants.callId, call.id), eq(callParticipants.userId, call.agentRing?.personId ?? "")));
  return to;
}

/** The line of a call an agent placed: who called whom, how its ring ended, and why it called. */
async function agentLine(
  db: Executor,
  call: Pick<AgentPlaced, "id" | "startedByAgentId" | "agentRing">,
  name: string,
  how: NonNullable<CallMissedLine["how"]>,
): Promise<CallMissedLine> {
  const agentId = call.startedByAgentId ?? "";
  const ring = call.agentRing as AgentRing;
  const [agent] = await db.select({ name: agents.name }).from(agents).where(eq(agents.id, agentId));
  return {
    v: 1,
    callId: call.id,
    from: { kind: "agent", id: agentId, name: agent?.name ?? "" },
    to: { kind: "person", id: ring.personId, name },
    how,
    reason: await agentRingLine(db, ring),
  };
}

/**
 * A call an agent placed that was answered and has no recap (too little was said): one quiet line where it ended, with
 * why it called, so the person can still say "Don't call me for this". Nobody's words, as a missed call's
 * (`writeMissedLine`). Null: it rang nobody, nobody came, or its line is there.
 */
export async function writeAnsweredLine(db: Executor, call: AgentPlaced): Promise<MessageView | null> {
  const { agentRing: ring, startedByAgentId: agentId } = call;
  if (!ring?.rungAt || !agentId) return null;
  const to = await rungPerson(db, call);
  if (!to?.joinedAt) return null;
  const [before] = await db
    .select({ id: messages.id })
    .from(messages)
    .where(
      and(
        eq(messages.orgId, call.orgId),
        eq(messages.channelId, call.channelId),
        gte(messages.createdAt, call.startedAt),
        sql`${messages.meta}->'agentCall'->>'callId' = ${call.id}`,
      ),
    )
    .limit(1);
  if (before) return null;
  const line = await agentLine(db, call, to.name, "answered");
  const locale = await personLocale(db, ring.personId);
  const { message } = await insertMessageWithRuns(
    db,
    {
      orgId: call.orgId,
      channelId: call.channelId,
      author: { type: "agent", agentId, runId: null, hop: 1, stretchId: null },
      // What an app from before this line shows, as the agent's message.
      body: serverText(locale, "call.missed.why", {
        said: serverText(locale, "chat.body.call_answered"),
        reason: line.reason ?? "",
      }),
      origin: "system",
      ...(call.endedAt ? { createdAt: call.endedAt } : {}),
      meta: { bodyCode: "call_answered", callMissed: line, notice: { kind: "call_answered" }, ...agentCallMeta(call) },
    },
    { startRuns: false, deliver: false, handled: true },
  );
  return messageView(message);
}
