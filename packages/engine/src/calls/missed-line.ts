import { and, type Executor, eq, isNull, schema } from "@agenteschat/db";
import { serverText } from "@agenteschat/i18n";
import { insertMessageWithRuns, type MessageView, messageView } from "../messages";
import { personLocale } from "../requester";
import { personName } from "./calls";
import type { CallMissedLine } from "./types";

const { calls, callParticipants, channels, users } = schema;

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
