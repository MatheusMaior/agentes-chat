import type { PubSub } from "@agenteschat/adapters";
import { and, type Database, type Executor, eq, gt, inArray, isNull, or, schema, sql } from "@agenteschat/db";
import { unquoted } from "@agenteschat/i18n/everyone";
import { HANDLE_END } from "@agenteschat/tokens/handle-end";
import { asksPerson } from "./app-answers";
import { runAuthorityById } from "./authority";
import { endsAsking, splitLastQuestion } from "./brakes";
import type { requireChannelAccess } from "./channels";
import { deliverNotice, publishDelivery } from "./delivery";
import { firstNames } from "./device-resolve";
import { eligibleChannelAgents } from "./dispatch";
import { personAgentDmKey, requireDmWriter } from "./dms";
import { ConflictError, ForbiddenError } from "./errors";
import { cutTextEnd } from "./format";
import { MEDIA_AFTER_KEY } from "./media";
import { PLACE_KEPT_MS } from "./message-place";
import { isThreadArchived, type Message } from "./messages";
import { OPEN_MISSION_STATUSES } from "./mission-limits";
import { missionOfThread, missionRole } from "./missions";
import { isAgentsTalk } from "./notices";
import { can } from "./organizations";
import { carriesOutside } from "./outside";
import { answerQuestion, QUESTION_TTL_MS } from "./questions";
import { closedRefusal } from "./standing";
import { promptName } from "./surfaces/outside-posts";
import { quotedUntrusted } from "./untrusted";

const { agentQuestions, messages, organizationMembers } = schema;

type Access = Pick<Awaited<ReturnType<typeof requireChannelAccess>>, "channel" | "membership">;

/** How much of the question the notice quotes: its end, where the question is. */
const QUOTE_CHARS = 300;

/** A 👍 in any skin tone: an outside chat sends the person's own. */
export const isThumbsUp = (reaction: string) =>
  reaction === "+1" || reaction.replace(/\p{Emoji_Modifier}|\uFE0F/gu, "") === "👍";

/** What a 👍 started: a run for the person, or the open question card it answers. Finished by `followGoAhead`. */
type GoAhead = Awaited<ReturnType<typeof deliverNotice>> | { questionId: string };

/**
 * A person's 👍 on an agent's question is their yes (ADR 0131): the agent goes on, for that person, as if they had
 * written it, so whatever would refuse or set aside their message there refuses this too. Only for the one the question
 * was put to, while it is still open, and once per question, whoever reacts again: the mark (`meta.goAheadBy`) is
 * written in the transaction that starts the work. An open question card with nothing to pick is answered by it
 * (`questionId`). Never any other card: an approval, a secret, a choice or a mission's card is answered there alone.
 * Null when it is no yes. Call `followGoAhead` after the commit.
 */
export async function goAheadOn(
  tx: Executor,
  message: Message,
  userId: string,
  { channel, membership }: Access,
): Promise<GoAhead | null> {
  const { orgId, channelId, threadId, authorAgentId: agentId, meta } = message;
  // A reminder is the person's own words, given back to them.
  if (message.authorType !== "agent" || !agentId || meta.notice || meta.reminder || isAgentsTalk(meta)) return null;
  const card = typeof meta.questionId === "string" ? await openQuestion(tx, orgId, meta.questionId) : null;
  if (!card) {
    // `bodyCode`: every card the server words itself (a mission's plan or decision), whatever it asks for.
    if (asksPerson(meta) || meta.bodyCode || message.createdAt.getTime() < Date.now() - QUESTION_TTL_MS) return null;
    // What it quotes (a draft, someone's message) asks nothing of its own.
    if (!endsAsking(unquoted(message.body))) return null;
  }
  if (closedRefusal(membership.standing) || !can(membership, "post")) return null;
  const asked = card?.requestedForUserId
    ? [card.requestedForUserId]
    : await askedPeople(tx, message, agentId, userId, channel);
  if (!asked.includes(userId)) return null;
  if (await dmRefused(tx, orgId, { channel, membership })) return null;
  if (threadId && ((await isThreadArchived(tx, orgId, threadId)) || (await outsideMission(tx, message, userId))))
    return null;
  if ((await eligibleChannelAgents(tx, orgId, channelId, [agentId], { requesterUserId: userId })).length === 0)
    return null;
  if (card) return { questionId: card.id };
  if (await answeredSince(tx, message, agentId, asked)) return null;
  const [marked] = await tx
    .update(messages)
    .set({ meta: sql`${messages.meta} || ${JSON.stringify({ goAheadBy: userId })}::jsonb` })
    .where(
      and(
        eq(messages.orgId, orgId),
        eq(messages.id, message.id),
        isNull(messages.deletedAt),
        sql`not (${messages.meta} ? 'goAheadBy')`,
      ),
    )
    .returning({ id: messages.id });
  if (!marked) return null;
  const name = promptName((await firstNames(tx, [userId])).get(userId) ?? "") || "The person";
  return deliverNotice(tx, {
    orgId,
    agentId,
    channelId,
    threadId,
    hop: 0,
    stretchId: null,
    notice: {
      kind: "thumbs_up",
      from: name,
      text: `${name} reacted 👍 to your message ${quotedUntrusted(cutTextEnd(message.body.trim(), QUOTE_CHARS), QUOTE_CHARS)}: their yes to what you proposed there, or only a thanks where you proposed nothing.`,
      refs: { personId: userId, messageId: message.id },
    },
    trigger: channel.kind === "dm" ? "dm" : "mention",
    readOutside: carriesOutside(meta),
    ...(message.agentRunId ? { forRunId: message.agentRunId } : {}),
    // Beside the question: a thread under the notice would hang from a line nobody sees.
    after: { threadRootId: threadId ?? message.id, replyInThread: false },
  });
}

/** After the commit: the work shows up, or the card closes and the run that waits on it goes on. */
export async function followGoAhead(
  deps: { db: Database; pubsub?: PubSub },
  goAhead: GoAhead,
  userId: string,
  orgId: string,
) {
  if (!("questionId" in goAhead)) return publishDelivery(deps.pubsub, goAhead);
  await answerQuestion(deps, userId, orgId, goAhead.questionId, { text: "👍" }).catch((error) => {
    // Answered or expired meanwhile: the reaction stays a reaction.
    if (!(error instanceof ConflictError)) throw error;
  });
}

/** The question card, while it is open and takes words: not one with choices, nor one that asks for a location. */
async function openQuestion(tx: Executor, orgId: string, questionId: string) {
  const [q] = await tx
    .select()
    .from(agentQuestions)
    .where(and(eq(agentQuestions.orgId, orgId), eq(agentQuestions.id, questionId), eq(agentQuestions.status, "open")));
  return q && q.kind !== "location" && !q.choices?.length ? q : null;
}

/** In an open mission's thread only its owner and those who decide make its agent work (ADR 0029). */
async function outsideMission(tx: Executor, { orgId, threadId, authorAgentId }: Message, userId: string) {
  const mission = threadId ? await missionOfThread(tx, orgId, threadId) : null;
  if (!mission || mission.agentId !== authorAgentId) return false;
  if (!OPEN_MISSION_STATUSES.some((s) => s === mission.status)) return false;
  return !["owner", "decide"].includes(await missionRole(tx, mission, userId));
}

/**
 * The people the question was put to: the person of the agent's DM; elsewhere whoever it speaks to by name
 * (`spokenTo`), or, when it speaks to nobody, the person the agent was answering, and the people it names only when
 * nobody is behind it. One that speaks to an agent is that agent's to answer.
 */
async function askedPeople(
  tx: Executor,
  message: Message,
  agentId: string,
  userId: string,
  channel: Access["channel"],
): Promise<string[]> {
  if (channel.kind === "dm" && channel.dmKey === personAgentDmKey(userId, agentId)) return [userId];
  const handles = spokenTo(message.body);
  if (handles.length > 0) {
    if (message.mentionedUserIds.length === 0) return [];
    const people = await tx
      .select({ userId: organizationMembers.userId })
      .from(organizationMembers)
      .where(
        and(
          eq(organizationMembers.orgId, message.orgId),
          inArray(organizationMembers.userId, message.mentionedUserIds),
          inArray(organizationMembers.handle, handles),
        ),
      );
    return people.map((p) => p.userId);
  }
  if (typeof message.meta.forUserId === "string") return [message.meta.forUserId];
  const behind = message.agentRunId
    ? (await runAuthorityById(tx, message.orgId, message.agentRunId)).personId
    : undefined;
  return behind ? [behind] : message.mentionedUserIds;
}

const HANDLE = `@[a-zA-Z0-9][a-zA-Z0-9_-]{1,31}${HANDLE_END}`;
/** "@ana", "@ana @caio", "@ana, @caio" or "@ana and @caio". */
const HANDLES = `${HANDLE}(?:(?:[,，、]? ?|(?: \\p{L}{1,3})? )${HANDLE})*`;
const OPENS_WITH = new RegExp(`^[*_\\s]*(${HANDLES})[*_]*(.*)`, "su");
const CLOSES_WITH = new RegExp(`[,，、] ?[*_]*(${HANDLES})[*_]* ?[?？؟]`, "u");

/**
 * The handles a message that asks speaks to, not the ones it only names ("@caio's report is ready. Shall I publish
 * it?"): what opens or closes its question ("@caio shall I…?", "Shall I…, @caio?"), or else what opens the message
 * before a pause ("@caio, the report…"). With a clause of its own before the question ("@caio approved it, shall I…?")
 * a name can be either, and counts as only named.
 */
export function spokenTo(body: string): string[] {
  const text = unquoted(body).trim();
  const question = splitLastQuestion(text)?.question ?? "";
  const [, first, rest = ""] = OPENS_WITH.exec(question) ?? [];
  const paused = (after: string) => /^\s*(?:[,:，、：;—–-]|\n)/.test(after);
  const opens = first && (paused(rest) || (/^\s/.test(rest) && !/[,:，、：;—–]/.test(rest))) ? first : "";
  const closes = CLOSES_WITH.exec(question)?.[1] ?? "";
  const [, top = "", after = ""] = OPENS_WITH.exec(text) ?? [];
  const said = `${opens} ${closes}`.trim() || (paused(after) ? top : "");
  return (said.match(new RegExp(HANDLE, "g")) ?? []).map((h) => h.slice(1).toLowerCase());
}

const dmRefused = (tx: Executor, orgId: string, { channel, membership }: Access) =>
  requireDmWriter(tx, orgId, membership, channel).then(
    () => false,
    (error) => {
      if (error instanceof ForbiddenError) return true;
      throw error;
    },
  );

/** Whether someone who was asked or the agent posted there since (by id, the order of posting): the talk went on without the 👍. */
async function answeredSince(tx: Executor, message: Message, agentId: string, asked: string[]) {
  const [later] = await tx
    .select({ id: messages.id })
    .from(messages)
    .where(
      and(
        eq(messages.orgId, message.orgId),
        eq(messages.channelId, message.channelId),
        // The thread under a question of the main timeline is about it too.
        message.threadId
          ? eq(messages.threadId, message.threadId)
          : or(isNull(messages.threadId), eq(messages.threadId, message.id)),
        gt(messages.createdAt, new Date(message.createdAt.getTime() - PLACE_KEPT_MS)),
        gt(messages.id, message.id),
        or(inArray(messages.authorUserId, asked), eq(messages.authorAgentId, agentId)),
        isNull(messages.deletedAt),
        sql`not (${messages.meta} ? 'notice')`,
        // Its own sticker or GIF after the question is part of it (`isMediaAfterReply`).
        sql`${messages.meta}->>${MEDIA_AFTER_KEY}::text is null`,
      ),
    )
    .limit(1);
  return Boolean(later);
}
