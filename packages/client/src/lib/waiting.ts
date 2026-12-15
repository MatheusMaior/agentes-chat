import type { AppNotification, NotificationKind, WaitingItem } from "../api/types";

/**
 * What waits on me in this conversation with its card not on the loaded timeline (older than what is loaded, or in
 * one of its threads): the cards that are loaded speak for themselves. In a thread's view, only that thread's.
 */
export function waitingAway(
  items: readonly WaitingItem[] | undefined,
  channelId: string,
  threadId: string | null,
  loaded: ReadonlySet<string>,
): WaitingItem[] {
  return (items ?? []).filter(
    (i) =>
      i.source.channelId === channelId &&
      typeof i.source.messageId === "string" &&
      !loaded.has(i.source.messageId) &&
      (threadId === null || i.source.threadId === threadId),
  );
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
const AT_MESSAGE = new Set<NotificationKind>(["approval", "agent_question", "secret_request"]);

/**
 * A waiting item as "See" on the line above the composer opens it: a request whose card is a message (an approval, a
 * question, a secret) opens at that message, in the thread it is in or in the conversation, as an agent's reply
 * there opens, and not on its kind's own page (an approval's would be the Approvals page, away from the work it
 * belongs to). Anything else opens as its inbox row.
 */
export function waitingOpen(item: WaitingItem): AppNotification {
  const n = waitingNotification(item);
  return item.source.messageId && AT_MESSAGE.has(item.kind) ? { ...n, kind: "agent_reply" } : n;
}
