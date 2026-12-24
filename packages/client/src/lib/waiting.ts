import type { AppNotification, Approval, ChannelMember, NotificationKind, ThreadInfo, WaitingItem } from "../api/types";
import { asOfNow, byAsked } from "./approval-card";

/** A thread involves its own participants, not every agent in the channel behind it. */
export function conversationAgents(
  members: readonly ChannelMember[] | undefined,
  dmAgentId: string | null | undefined,
  thread: Pick<ThreadInfo, "participants" | "rootAuthor" | "worker" | "mission"> | undefined,
) {
  const ids = new Set<string>();
  if (dmAgentId) ids.add(dmAgentId);
  for (const actor of thread ? [thread.rootAuthor, ...thread.participants] : (members ?? []))
    if (actor.type === "agent" && actor.id) ids.add(actor.id);
  if (thread?.worker) ids.add(thread.worker);
  if (thread?.mission) ids.add(thread.mission.agentId);
  return ids;
}

export interface ConversationWait extends WaitingItem {
  /** An actionable request from the reader's own approvals, after checking access to its source. */
  review?: Approval;
  /** A card I can decide but wasn't asked to. Never contributes to my inbox or says "your approval". */
  neutral?: true;
  /** The link goes to another timeline. A null channel name is a DM. */
  fromChannel?: string | null;
  fromThread?: string;
}

/** A dock entry needs both a decision and a message to return to. */
export type ConversationApproval = ConversationWait & { review: Approval; source: { messageId: string } };

interface WaitContext {
  agents: ReadonlySet<string>;
  /** Channels I belong to and my own DMs. Permission to approve alone doesn't grant access to the conversation. */
  channels: ReadonlyMap<string, string | null>;
  approvals?: readonly Approval[];
  now: number;
}

const approvalSource = (a: Approval) => ({
  channelId: a.channelId,
  threadId: a.threadId ?? undefined,
  messageId: a.messageId ?? undefined,
  approvalId: a.id,
});

/**
 * The cards already loaded speak for themselves. Show other requests here first, then those the same agents made
 * elsewhere. Order each group by who was asked (mine first), then by age. One link per card, even for a batch.
 */
export function waitingAway(
  items: readonly WaitingItem[] | undefined,
  channelId: string,
  threadId: string | null,
  loaded: ReadonlySet<string>,
  context?: WaitContext,
): ConversationWait[] {
  const cards = new Map<string, ConversationWait>();
  const local = ({ source }: WaitingItem) =>
    (source.channelId ?? source.dmId) === channelId && (source.threadId ?? null) === threadId;
  // A question next to this composer must not look like it answers a card on another timeline.
  // Once the local question is answered, the other conversation's link can return.
  const answering = items?.some(
    (i) => i.kind === "agent_question" && local(i) && i.source.messageId && loaded.has(i.source.messageId),
  );
  const add = (item: WaitingItem, approval?: Approval, neutral = false) => {
    const { messageId, threadId: root } = item.source;
    const origin = item.source.channelId ?? item.source.dmId;
    if (!messageId || !origin || loaded.has(messageId) || cards.has(messageId)) return;
    const here = local(item);
    if (!here && answering && item.kind === "agent_question") return;
    // A channel still links to its threads. A thread only links to other places for its own agents.
    if (
      !(here || (origin === channelId && !threadId)) &&
      (!context || item.asker?.type !== "agent" || !context.agents.has(item.asker.id) || !BAR_KINDS[item.kind])
    )
      return;
    const channel = context?.channels.get(origin);
    if (channel === undefined && (origin !== channelId || (!here && !root))) return;
    cards.set(messageId, {
      ...item,
      source: { ...item.source, channelId: origin },
      ...(neutral && { neutral: true }),
      // Show a link, never the other timeline's question by the input. A DM and its threads
      // share a channel id, so testing only that id would also leave a return to the DM unnamed.
      ...(!here && { question: "" }),
      ...((origin !== channelId || (!root && (!here || approval))) && { fromChannel: channel }),
      ...(root && root !== threadId && { fromThread: root }),
      ...(approval?.canDecide && approval.messageId === messageId && { review: approval }),
    });
  };
  // A decision can reach the approval cache before the inbox catches up. An older card outside the list still
  // has its inbox row. A card holding several requests stays until the last one that I can decide is resolved.
  const approvals = (context?.approvals ?? []).map((a) => asOfNow(a, context?.now)).sort(byAsked);
  const byId = new Map(approvals.map((a) => [a.id, a]));
  for (const item of items ?? []) {
    const a = item.kind === "approval" && item.source.approvalId ? byId.get(item.source.approvalId) : undefined;
    if (a && a.status !== "pending") continue;
    // A range of messages can move into a thread or back out after the notification was sent.
    add(a?.messageId ? { ...item, source: { ...item.source, ...approvalSource(a) } } : item, a);
  }
  for (const a of approvals) {
    if (!a.canDecide || a.status !== "pending" || !a.messageId) continue;
    add(
      {
        id: a.id,
        kind: "approval",
        asker: { type: "agent", id: a.agentId },
        source: approvalSource(a),
        question: "",
        since: a.createdAt,
      },
      a,
      true,
    );
  }
  const priority = (i: ConversationWait) => (local(i) ? 0 : 2) + (i.neutral ? 1 : 0);
  return [...cards.values()].sort((a, b) => priority(a) - priority(b) || a.since.localeCompare(b.since));
}

/** A waiting item as the inbox row it is a view of, for what opens a notification. */
export const waitingNotification = (item: WaitingItem): AppNotification => ({
  id: item.id,
  kind: item.kind,
  waiting: true,
  actors: item.asker ? [item.asker] : [],
  count: 1,
  source: item.source,
  latest: {},
  readAt: null,
  doneAt: null,
  snoozedUntil: null,
  createdAt: item.since,
  updatedAt: item.since,
});

/** The words the line above the composer has for a request out of view (`ask.bar.*`), by the waiting item's kind. */
export type WaitingBarKind = "approval" | "question" | "secret" | "browser";

const BAR_KINDS: Partial<Record<NotificationKind, WaitingBarKind>> = {
  approval: "approval",
  agent_question: "question",
  secret_request: "secret",
  browser_handoff: "browser",
};

/**
 * What the line above the composer says of a waiting item whose card isn't on screen: who asks and for what ("Sol is
 * waiting for your approval · Post the Reel"), as it says of a card out of view, instead of only counting it. Null
 * when no agent asks or its kind has no such words: the line counts it.
 */
export function waitingBarOf(item: WaitingItem): { kind: WaitingBarKind; agentId: string; what: string } | null {
  const kind = BAR_KINDS[item.kind];
  if (!kind || item.asker?.type !== "agent") return null;
  return { kind, agentId: item.asker.id, what: item.question.replace(/\s+/g, " ").trim() };
}

/** The kinds whose card is a message of the conversation: "See" opens that message, never the kind's own page. */
const AT_MESSAGE = new Set<NotificationKind>(["approval", "agent_question", "secret_request", "change_request"]);

/**
 * A waiting item as "See" on the line above the composer opens it: a request whose card is a message (an approval, a
 * question, a secret, a change to apply) opens at that message, in the thread it is in or in the conversation, as an
 * agent's reply there opens, and not on its kind's own page (an approval's would be the Approvals page, away from the work it
 * belongs to). Anything else opens as its inbox row.
 */
export function waitingOpen(item: WaitingItem): AppNotification {
  const n = waitingNotification(item);
  return item.source.messageId && AT_MESSAGE.has(item.kind) ? { ...n, kind: "agent_reply" } : n;
}
