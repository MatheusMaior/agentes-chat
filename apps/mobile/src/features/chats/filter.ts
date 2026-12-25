import { type ConversationRow, hasUnreadMark, LIST_FIRST, moreRows } from "./logic";

/*
 * Which conversations the home's list shows, chosen by the words over it (`ListFilters`). Pure.
 */

/** All of them, the ones with something I haven't read, or the ones where something waits on me. */
export const LIST_FILTERS = ["all", "unread", "waiting"] as const;
export type ListFilter = (typeof LIST_FILTERS)[number];

/** What a screen's address says of it: all of them, for any other word. */
export const asListFilter = (word: unknown): ListFilter => LIST_FILTERS.find((filter) => filter === word) ?? "all";

/** Whether something in a conversation waits on me (`waitsOnMe`, read with what the screen knows). */
type Waits = (row: ConversationRow) => boolean;

/** The rows a filter keeps, in their order: unread as a row shows it, by its bold name or by a number (`hasUnreadMark`). */
export const filterRows = (rows: readonly ConversationRow[], filter: ListFilter, waits: Waits): ConversationRow[] =>
  filter === "unread" ? rows.filter(hasUnreadMark) : filter === "waiting" ? rows.filter(waits) : [...rows];

/** The conversations "Mark everything as read" reads: every one that looks unread. */
export const unreadIds = (rows: readonly ConversationRow[]): string[] =>
  rows.filter(hasUnreadMark).flatMap((row) => ("channelId" in row && row.channelId ? [row.channelId] : []));

/** How many conversations each filter keeps, said beside its word; none beside the whole list's. */
export const filterCounts = (rows: readonly ConversationRow[], waits: Waits): Record<ListFilter, number> => ({
  all: 0,
  unread: rows.filter(hasUnreadMark).length,
  waiting: rows.filter(waits).length,
});

/** What the list is showing: whose it is (a workspace's), which conversations, and how many rows each choice holds. */
export interface ListView {
  of: string;
  filter: ListFilter;
  held: Record<ListFilter, number>;
}

/** A workspace's list as it opens: all of the conversations, from the first rows. */
export const wholeList = (of: string): ListView => ({
  of,
  filter: "all",
  held: { all: LIST_FIRST, unread: LIST_FIRST, waiting: LIST_FIRST },
});

/**
 * Another word chosen: its conversations, from the first rows. The ones on screen until they come (`listed`) keep
 * theirs, and so do they when a quick finger is back on their word before that. The whole list always keeps its own:
 * it stays drawn while some of its conversations stand in its place.
 */
export const showing = (view: ListView, filter: ListFilter, listed: ListFilter): ListView =>
  view.filter === filter
    ? view
    : {
        ...view,
        filter,
        held: filter === listed || filter === "all" ? view.held : { ...view.held, [filter]: LIST_FIRST },
      };

/** The end of a choice's rows came near: some more of them. */
export function showingMore(view: ListView, filter: ListFilter): ListView {
  const held = moreRows(view.held[filter]);
  return held === view.held[filter] ? view : { ...view, held: { ...view.held, [filter]: held } };
}
