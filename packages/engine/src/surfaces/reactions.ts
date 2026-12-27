import { type PubSub, type RateLimiter, retryInSeconds } from "@agenteschat/adapters";
import { and, type Database, desc, eq, gt, isNotNull, isNull, schema, sql } from "@agenteschat/db";
import { addReaction, isValidReaction, normalizeReaction, removeReaction } from "../context/feedback";
import { personAgentDmKey } from "../dms";
import { ConflictError, NotFoundError, TooManyError } from "../errors";
import { getMessage, type Message, sentWithClientId } from "../messages";
import { getMembership } from "../organizations";
import { lodiFor } from "../right-hand-proactive";
import { surfaceOn } from "./config";
import { surfaceClientId } from "./inbound";
import { activeLinkOf, requireSenderLink } from "./links";

/**
 * Reactions both ways between the outside chat surface and the app (ADR 0187 §14). In: a linked person's reaction
 * in the chat lands as their own reaction on the core message it was on. Out: an agent's reaction to a person's own
 * message from the surface is a `reaction` delivery, so the person sees it on their message there.
 */

const { messages, messageReactions, surfaceDeliveries, channels } = schema;

/**
 * The chat accepts a reaction only while the person's conversation is open there, which it counts from their last
 * message: an hour short of a day, as the service's own window, so core never queues one it would refuse.
 */
export const SURFACE_REACTION_WINDOW_MS = 23 * 3_600_000;
const REACTIONS_PER_MINUTE = { limit: 30, windowMs: 60_000 };

const EMOJI_OF: Record<string, string> = { "+1": "👍", "-1": "👎" };

export interface SurfaceReactionInput {
  externalId: string;
  /** The core message the reaction is on, as the service knows it from what it sent and received. */
  messageId?: string;
  /** In place of `messageId`, for the person's own message: the id it was posted with, as `POST /messages`'s. */
  inboundId?: string;
  /** The emoji now, or null when the person took their reaction away. */
  emoji: string | null;
  /** The emoji this sender's reaction on the message had before, as last passed here: taken away first. */
  replaces?: string | null;
}

/**
 * A linked person's reaction in the chat, on a message of their DM with the right hand in the workspace their link
 * answers in. Through `addReaction` and `removeReaction`, so membership, access and realtime are the app's own.
 * `dropped`, with nothing changed, for a message not in that DM or gone, and for an emoji the app can't store.
 */
export async function reactFromSurface(
  deps: { db: Database; pubsub?: PubSub; rateLimiter: RateLimiter },
  input: SurfaceReactionInput,
): Promise<{ status: "applied" | "dropped"; userId: string; linkId: string; orgId: string }> {
  const { db, pubsub } = deps;
  const surface = surfaceOn();
  if (!surface) throw new NotFoundError("This sender is not linked", "surface.unlinked");
  const link = await requireSenderLink(db, input.externalId);
  const { userId } = link;
  const orgId = link.orgId;
  if (!orgId || !(await getMembership(db, userId, orgId))) {
    throw new ConflictError("The person is not in this workspace", "surface.no_workspace");
  }
  const lodi = await lodiFor(db, orgId, userId);
  if (!lodi)
    throw new ConflictError("The assistant of this workspace can't talk to this person", "surface.no_assistant");
  const taken = await deps.rateLimiter.consume(`surface:react:${userId}`, REACTIONS_PER_MINUTE);
  if (!taken.allowed) {
    throw new TooManyError("Too many reactions from this person", "surface.rate_limited", {
      retryIn: retryInSeconds(taken.resetAt),
      window: "minute",
    });
  }
  const done = (status: "applied" | "dropped") => ({ status, userId, linkId: link.id, orgId });
  const message = input.inboundId
    ? await sentWithClientId(db, orgId, userId, surfaceClientId(surface.id, input.inboundId)).catch(() => null)
    : input.messageId
      ? await getMessage(db, orgId, input.messageId)
      : null;
  const [dm] = await db
    .select({ id: channels.id })
    .from(channels)
    .where(and(eq(channels.orgId, orgId), eq(channels.dmKey, personAgentDmKey(userId, lodi.id))));
  if (!message || message.deletedAt || !dm || message.channelId !== dm.id) return done("dropped");
  const next = input.emoji ? normalizeReaction(input.emoji) : null;
  const before = input.replaces ? normalizeReaction(input.replaces) : null;
  // The chat no longer shows the one before, whatever comes next.
  if (before && before !== next && isValidReaction(before)) {
    await removeReaction(db, userId, orgId, message.id, before, pubsub);
  }
  if (next === null) return done("applied");
  if (!isValidReaction(next)) return done("dropped");
  await addReaction(db, userId, orgId, message.id, next, pubsub, { goAhead: true });
  return done("applied");
}

/**
 * Called when an agent reacts: a `reaction` delivery when the message is the person's own from the surface, on the
 * link that is still theirs, while they are a member and their conversation there is open
 * (`SURFACE_REACTION_WINDOW_MS`). False, with nothing written, otherwise.
 */
export async function queueSurfaceReaction(
  db: Database,
  orgId: string,
  message: Pick<Message, "id" | "createdAt" | "channelId" | "authorType" | "authorUserId" | "meta">,
): Promise<boolean> {
  if (!surfaceOn()) return false;
  const via = message.meta.via as { kind?: unknown; linkId?: unknown } | undefined;
  const userId = message.authorUserId;
  if (message.authorType !== "person" || !userId || via?.kind !== "surface") return false;
  const link = await activeLinkOf(db, userId);
  // A link that answers in another workspace now: the reaction is the app's alone, told there as any other.
  if (!link || link.id !== via.linkId || link.orgId !== orgId || !(await getMembership(db, userId, orgId))) {
    return false;
  }
  const now = Date.now();
  const [open] = await db
    .select({ id: messages.id })
    .from(messages)
    .where(
      and(
        eq(messages.orgId, orgId),
        eq(messages.channelId, message.channelId),
        eq(messages.authorUserId, userId),
        isNull(messages.deletedAt),
        // Also bounds the read to the months the partitioned table may hold it in (ADR 0009).
        gt(messages.createdAt, new Date(now - SURFACE_REACTION_WINDOW_MS)),
        sql`${messages.meta} -> 'via' ->> 'kind' = 'surface'`,
        sql`${messages.meta} -> 'via' ->> 'linkId' = ${link.id}`,
      ),
    )
    .limit(1);
  if (!open) return false;
  // A row for every reaction, even with one open: an open row may already be listed and on its way with the one
  // before. Each listing reads the reaction as it is then, so a second row only sends the same emoji again.
  await db.insert(surfaceDeliveries).values({
    orgId,
    linkId: link.id,
    kind: "reaction",
    messageId: message.id,
    messageCreatedAt: message.createdAt,
  });
  return true;
}

/**
 * The emoji the surface shows for the agents on a message: the latest an agent gave, since the chat holds one
 * reaction per sender and every agent speaks there as one account. Null when none is left.
 */
export async function surfaceReactionOn(db: Database, orgId: string, messageId: string): Promise<string | null> {
  const [row] = await db
    .select({ reaction: messageReactions.reaction })
    .from(messageReactions)
    .where(
      and(
        eq(messageReactions.orgId, orgId),
        eq(messageReactions.messageId, messageId),
        isNotNull(messageReactions.agentId),
      ),
    )
    .orderBy(desc(messageReactions.createdAt))
    .limit(1);
  return row ? (EMOJI_OF[row.reaction] ?? row.reaction) : null;
}
