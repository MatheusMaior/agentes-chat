import { and, eq, or, schema, sql } from "@agenteschat/db";
import { getAgent } from "./agents";
import {
  ACCESS_COLUMNS,
  type AgentOwnerFields,
  agentManagerIds,
  agentOwnerIds,
  ownsOrManagesAgent,
  reachesAgent,
  refusalBesidesAudience,
} from "./audience";
import { recordAudit } from "./audit";
import { requireChannelAccess } from "./channels";
import { createAgentRuns, eligibleChannelAgents } from "./dispatch";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "./errors";
import { publishRouted, publishUserEvent } from "./events";
import { wakeForRuns } from "./machine-wake";
import { getMessage } from "./messages";
import { type NotificationDeps, notify, resolveNotifications } from "./notifications";
import { requirePermission } from "./organizations";

const { agentTalkAsks, agents } = schema;

/**
 * "Pedir para falar": a person whose message named an agent that doesn't answer them asks whoever looks after it, from
 * that message. `once` runs the agent on that message alone, without widening who talks to it. `always` follows the
 * decider adding the person to its "Quem pode falar" (the apps save that first, with its questions). `denied` keeps it
 * quiet. Only the person and who may decide ever see an ask: a person's reach is theirs to see.
 */
export type TalkDecision = "once" | "always" | "denied";
export type TalkAskStatus = "pending" | TalkDecision;

export interface TalkAskView {
  id: string;
  agentId: string;
  channelId: string;
  messageId: string;
  requesterUserId: string;
  status: TalkAskStatus;
  decidedByUserId: string | null;
  /** Who it was sent to (the agent's owner, else who manages it): only on the requester's own asks. */
  sentTo: string[];
  /** The viewer may decide it here. */
  canDecide: boolean;
  createdAt: string;
}

/** The inbox row of one ask, on each person it was sent to. */
export const talkAskGroup = (id: string) => `talk-ask:${id}`;

/** The user event that has the apps read a conversation's asks again: only its people, never the ask itself. */
export const TALK_ASK_EVENT = "talk_ask.changed";

/** Whom an ask goes to: the agent's owner (or who holds its owner role), else who manages it. */
async function sentToOf(deps: NotificationDeps, orgId: string, agent: AgentOwnerFields & { id: string }) {
  const owners = await agentOwnerIds(deps.db, orgId, agent);
  return owners.length > 0 ? owners : agentManagerIds(deps.db, orgId, agent.id);
}

/** Everyone who may decide (its owners and who manages it) and the person who asked: their apps read the asks again. */
async function tell(
  deps: NotificationDeps,
  orgId: string,
  ask: { agentId: string; channelId: string; requesterUserId: string },
) {
  const [agent] = await deps.db
    .select({ ownerUserId: agents.ownerUserId, ownerRoleId: agents.ownerRoleId })
    .from(agents)
    .where(and(eq(agents.orgId, orgId), eq(agents.id, ask.agentId)));
  const ids = new Set([ask.requesterUserId, ...(await agentManagerIds(deps.db, orgId, ask.agentId))]);
  if (agent) for (const id of await agentOwnerIds(deps.db, orgId, agent)) ids.add(id);
  for (const userId of ids)
    await publishUserEvent(deps.pubsub, orgId, userId, { type: TALK_ASK_EVENT, channelId: ask.channelId });
}

/** Widening its audience wouldn't let them in here: their roles or this channel's exceptions say no. */
async function refuseBesidesAudience(
  db: NotificationDeps["db"],
  agent: { id: string; orgId: string; name: string },
  userId: string,
  channelId: string,
  talkCode: "talk_ask.not_audience" | "talk_ask.kept_out",
) {
  if (await refusalBesidesAudience(db, agent, { userId, channelId }))
    throw new ConflictError("Their roles or this channel keep them from calling agents", talkCode);
}

type Row = typeof agentTalkAsks.$inferSelect;

const viewOf = (r: Row, extra: { sentTo?: string[]; canDecide?: boolean } = {}): TalkAskView => ({
  id: r.id,
  agentId: r.agentId,
  channelId: r.channelId,
  messageId: r.messageId,
  requesterUserId: r.requesterUserId,
  status: r.status as TalkAskStatus,
  decidedByUserId: r.decidedByUserId,
  sentTo: extra.sentTo ?? [],
  canDecide: extra.canDecide ?? false,
  createdAt: r.createdAt.toISOString(),
});

/**
 * The person asks to talk to `agentId`, which their message `messageId` named. Refused: not their message
 * (`talk_ask.not_yours`), it named no such agent, the agent answers them already (`talk_ask.talks`), something other
 * than its audience keeps them out (their roles or this channel's exceptions: `talk_ask.not_audience`; never its
 * plan, whose owner the run asks), it isn't in the conversation (`talk_ask.not_here`), or nobody looks after it
 * (`talk_ask.nobody`). Asking again returns the same ask.
 */
export async function askToTalk(
  deps: NotificationDeps,
  userId: string,
  orgId: string,
  input: { messageId: string; agentId: string },
): Promise<TalkAskView> {
  const message = await getMessage(deps.db, orgId, input.messageId);
  if (!message || message.deletedAt) throw new NotFoundError("Message not found");
  await requireChannelAccess(deps.db, userId, orgId, message.channelId);
  if (message.authorUserId !== userId)
    throw new ForbiddenError("Only who wrote the message asks", "talk_ask.not_yours");
  if (!message.mentionedAgentIds.includes(input.agentId))
    throw new ValidationError("The message doesn't name that agent");
  const agent = await getAgent(deps.db, orgId, input.agentId);
  if (!agent || agent.archivedAt) throw new NotFoundError("Agent not found");
  // Only an agent of this conversation would answer here at all: one outside it isn't a matter of who it talks to.
  if ((await eligibleChannelAgents(deps.db, orgId, message.channelId, [agent.id])).length === 0)
    throw new ConflictError(`${agent.name} isn't in this conversation`, "talk_ask.not_here");
  if (await reachesAgent(deps.db, orgId, agent.id, userId, { plan: false }))
    throw new ConflictError(`${agent.name} already answers you`, "talk_ask.talks");
  await refuseBesidesAudience(deps.db, agent, userId, message.channelId, "talk_ask.not_audience");
  const sentTo = await sentToOf(deps, orgId, agent);
  if (sentTo.length === 0) throw new ConflictError(`Nobody looks after ${agent.name}`, "talk_ask.nobody");
  const [created] = await deps.db
    .insert(agentTalkAsks)
    .values({
      orgId,
      agentId: agent.id,
      channelId: message.channelId,
      messageId: message.id,
      requesterUserId: userId,
    })
    .onConflictDoNothing()
    .returning();
  const row =
    created ??
    (
      await deps.db
        .select()
        .from(agentTalkAsks)
        .where(and(eq(agentTalkAsks.messageId, message.id), eq(agentTalkAsks.agentId, agent.id)))
    )[0];
  if (!row) throw new NotFoundError("Ask not found");
  if (created) {
    await notify(deps, {
      orgId,
      userIds: sentTo,
      kind: "talk_request",
      groupKey: talkAskGroup(row.id),
      waiting: true,
      actor: { type: "user", id: userId },
      source: {
        channelId: message.channelId,
        ...(message.threadId ? { threadId: message.threadId } : {}),
        messageId: message.id,
        agentId: agent.id,
        label: agent.name,
        requestId: row.id,
      },
    }).catch(() => []);
    await recordAudit(deps.db, {
      orgId,
      actor: { type: "person", id: userId },
      action: "agent.talk_asked",
      target: { type: "agent", id: agent.id },
      channelId: message.channelId,
      details: { askId: row.id, messageId: message.id },
    });
    await tell(deps, orgId, row);
  }
  return viewOf(row, { sentTo });
}

/**
 * Who owns or manages the agent decides an ask (`ownsOrManagesAgent`): `once` and `always` start the agent's run on the
 * person's message, `always` only once its "Quem pode falar" takes them (`talk_ask.not_added`), and neither while their
 * roles or this channel's exceptions keep them out (`talk_ask.kept_out`); its plan's owner is asked by the run.
 * Decided once (`talk_ask.decided`); the inbox rows of everyone it was sent to close.
 */
export async function decideTalkAsk(
  deps: NotificationDeps,
  userId: string,
  orgId: string,
  askId: string,
  decision: TalkDecision,
): Promise<TalkAskView> {
  const membership = await requirePermission(deps.db, userId, orgId, "read");
  const [ask] = await deps.db
    .select()
    .from(agentTalkAsks)
    .where(and(eq(agentTalkAsks.orgId, orgId), eq(agentTalkAsks.id, askId)));
  if (!ask) throw new NotFoundError("Ask not found");
  const agent = await getAgent(deps.db, orgId, ask.agentId);
  if (!agent || agent.archivedAt) throw new NotFoundError("Agent not found");
  if (!ownsOrManagesAgent(agent, userId, membership))
    throw new ForbiddenError(`Only who looks after ${agent.name} decides`, "talk_ask.not_decider");
  if (ask.status !== "pending") throw new ConflictError("Someone already decided this", "talk_ask.decided");
  if (decision === "always" && !(await reachesAgent(deps.db, orgId, agent.id, ask.requesterUserId, { plan: false })))
    throw new ConflictError("Add them to who talks to the agent first", "talk_ask.not_added");
  const message = decision === "denied" ? null : await getMessage(deps.db, orgId, ask.messageId);
  if (decision !== "denied" && (!message || message.deletedAt)) throw new NotFoundError("Message not found");
  if (message && (await eligibleChannelAgents(deps.db, orgId, message.channelId, [agent.id])).length === 0)
    throw new ConflictError(`${agent.name} isn't in this conversation`, "talk_ask.not_here");
  // The channel's exceptions or roles may have changed since the ask: they still win over the decider, who is
  // told about the requester (`talk_ask.kept_out`), not about themselves.
  if (message) await refuseBesidesAudience(deps.db, agent, ask.requesterUserId, message.channelId, "talk_ask.kept_out");
  const result = await deps.db.transaction(async (tx) => {
    const [row] = await tx
      .update(agentTalkAsks)
      .set({ status: decision, decidedByUserId: userId, decidedAt: new Date() })
      .where(and(eq(agentTalkAsks.id, ask.id), eq(agentTalkAsks.status, "pending")))
      .returning();
    if (!row) return null;
    // `once`: the requester stays outside its audience, so the run answers there and reaches them nowhere else.
    const runs = message ? await createAgentRuns(tx, message, [agent.id], "mention") : [];
    await recordAudit(tx, {
      orgId,
      actor: { type: "person", id: userId },
      action: "agent.talk_decided",
      target: { type: "agent", id: agent.id },
      channelId: ask.channelId,
      onBehalfOfUserId: ask.requesterUserId,
      details: { askId: ask.id, decision },
    });
    return { row, runs };
  });
  if (!result) throw new ConflictError("Someone already decided this", "talk_ask.decided");
  if (message && result.runs.length > 0) {
    void wakeForRuns(deps.db, orgId, message.id, result.runs);
    await publishRouted(deps.pubsub, message, { strategy: "mention", seenBy: [agent.id], runs: result.runs });
  }
  await resolveNotifications(deps, orgId, { groupKey: talkAskGroup(ask.id), kind: "talk_request" }).catch(() => 0);
  await tell(deps, orgId, ask);
  return viewOf(result.row);
}

/**
 * The asks of a conversation this person sees: their own (with whom each went to), and the ones still waiting that
 * they may decide.
 */
export async function talkAsksIn(
  deps: NotificationDeps,
  userId: string,
  orgId: string,
  channelId: string,
): Promise<TalkAskView[]> {
  const { workspace } = await requireChannelAccess(deps.db, userId, orgId, channelId);
  const rows = await deps.db
    .select({ ask: agentTalkAsks, agent: { id: agents.id, ...ACCESS_COLUMNS } })
    .from(agentTalkAsks)
    .innerJoin(agents, and(eq(agents.orgId, agentTalkAsks.orgId), eq(agents.id, agentTalkAsks.agentId)))
    .where(
      and(
        eq(agentTalkAsks.orgId, orgId),
        eq(agentTalkAsks.channelId, channelId),
        or(eq(agentTalkAsks.requesterUserId, userId), eq(agentTalkAsks.status, "pending")),
      ),
    )
    .orderBy(sql`${agentTalkAsks.createdAt}`);
  const sentTo = new Map<string, string[]>();
  const out: TalkAskView[] = [];
  for (const { ask, agent } of rows) {
    if (ask.requesterUserId === userId) {
      if (!sentTo.has(agent.id)) sentTo.set(agent.id, await sentToOf(deps, orgId, agent));
      out.push(viewOf(ask, { sentTo: sentTo.get(agent.id) }));
    } else if (ownsOrManagesAgent(agent, userId, workspace)) out.push(viewOf(ask, { canDecide: true }));
  }
  return out;
}
