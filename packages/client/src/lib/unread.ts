import type { Channel, DirectMessage } from "../api/types";
import { hiddenDm } from "./audience";

/** A channel looks unread (the pill, its name in full ink): something new I haven't muted. */
export const looksUnread = (c: Pick<Channel, "isMember" | "unreadCount" | "muted">) =>
  c.isMember && !c.muted && (c.unreadCount ?? 0) > 0;

/**
 * The number on the tab's title and the phone's icon: what the numbered marks add up to, unread DM messages
 * (people and agents, but not `hiddenAgents`, whose rows aren't shown) plus mentions of me in channels (muted ones
 * too, like their mark).
 */
export function unreadTotal(
  channels: readonly Pick<Channel, "isMember" | "mentionCount">[],
  dms: readonly Pick<DirectMessage, "unread" | "with">[],
  hiddenAgents?: ReadonlySet<string>,
): number {
  let total = 0;
  for (const d of dms) if (!hiddenDm(d, hiddenAgents)) total += Math.max(0, d.unread);
  for (const c of channels) if (c.isMember) total += Math.max(0, c.mentionCount ?? 0);
  return total;
}

/**
 * The conversation's newest message is someone else's, so "Marcar como não lida" has something to mark. `mine` when the
 * server said it (a DM's line), else by its author.
 */
export const othersWroteLast = (
  last: { authorType: string; authorId?: string | null; mine?: boolean } | null | undefined,
  meId: string,
) => !!last && !(last.mine ?? (last.authorType === "person" && last.authorId === meId));

const COUNTED = /^\(\d+\+?\) /;

/** The most unread messages a channel's row counts (`MAX_CHANNEL_UNREAD` in packages/engine/src/channels.ts). */
export const MAX_CHANNEL_UNREAD = 100;

/** A count as a badge shows it: "99+" past 99. */
export const badgeCount = (n: number) => (n > 99 ? "99+" : String(n));

/**
 * A title with the total in front, "(3) agentes.chat" (99+ past 99). `mine` is the prefix this put on last time:
 * only that comes off, so a title that arrives with its own count (the Notifications page's) keeps it, untouched.
 */
export function titledWithUnread(title: string, total: number, mine = ""): { title: string; prefix: string } {
  const bare = mine && title.startsWith(mine) ? title.slice(mine.length) : title;
  if (COUNTED.test(bare)) return { title: bare, prefix: "" };
  const prefix = total > 0 ? `(${badgeCount(total)}) ` : "";
  return { title: prefix + bare, prefix };
}

/**
 * The Threads entry's marks (`GET …/unread-threads`): threads I follow with an unread reply (a dot), and threads that
 * wait on me (a red count). A server older than `waiting` counts none waiting.
 */
export interface UnreadThreads {
  count: number;
  waiting: number;
}

export const unreadThreadsOf = (body: { count?: unknown; waiting?: unknown }): UnreadThreads => ({
  count: Number(body.count ?? 0),
  waiting: Number(body.waiting ?? 0),
});

/** A row's or a list's view's extent, top to bottom, in one coordinate space (the window's, or the list's content). */
export interface Span {
  top: number;
  bottom: number;
}

/**
 * The unread rows wholly out of a list's view, the closest each way: the hint at that edge shows while there is one
 * (web sidebar, phone's Conversas). A row with any part in view is in view.
 */
export function unreadOutOfView<T extends Span>(rows: readonly T[], view: Span): { above: T | null; below: T | null } {
  let above: T | null = null;
  let below: T | null = null;
  for (const r of rows) {
    if (r.bottom <= view.top) {
      if (!above || r.top > above.top) above = r;
    } else if (r.top >= view.bottom && (!below || r.top < below.top)) {
      below = r;
    }
  }
  return { above, below };
}

/**
 * How far to scroll a list (positive: down) to bring `row` wholly into view with a row's height of room between it and
 * the edge it comes through, clear of that edge's fade and hint. Zero when it is already that far in.
 */
export function scrollToReveal(row: Span, view: Span): number {
  const room = row.bottom - row.top;
  if (row.bottom > view.bottom - room) return row.bottom + room - view.bottom;
  if (row.top < view.top + room) return row.top - room - view.top;
  return 0;
}
