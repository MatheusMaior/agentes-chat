import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo } from "react";
import { type RecentRow, recentConversations } from "../lib/recent";
import { useApi } from "./context";
import { keys } from "./keys";
import {
  conversationKept,
  messagesQuery,
  openConversationIds,
  RECENT_PREFETCH,
  readNews,
  rememberWorkspace,
  useChannels,
  useDms,
} from "./queries";
import type { Channel, DirectMessage } from "./types";

/** How many conversations are kept ready to open: about the first two screens of a phone's list. */
export const AHEAD_COUNT = 12;
/** News waits this long before it is read (ms): three lines posted in a row are one read. */
export const AHEAD_GATHER_MS = 250;
/** One conversation is read again at most this often (ms), however much is said in it. */
export const AHEAD_AGAIN_MS = 8000;
/** Reads on their way at once. */
const AHEAD_AT_ONCE = 2;

/** When a conversation was last read ahead, and up to which message (`RecentRow.lastId`). */
type AheadRead = { lastId: string | null; at: number };

/**
 * The conversation to read ahead next, and in how long (0: now); null when every one of them is ready. `here`: ready
 * already, its page holding the message its row names, or kept current by a screen that has it open. One read up to
 * that very message and still without it (the read failed) waits for the next one: its opening reads it anyway.
 */
export function nextAhead(
  rows: readonly RecentRow[],
  { here, reads, now }: { here: (row: RecentRow) => boolean; reads: ReadonlyMap<string, AheadRead>; now: number },
): { row: RecentRow; wait: number } | null {
  let next: { row: RecentRow; wait: number } | null = null;
  for (const row of rows) {
    const read = reads.get(row.id);
    if (read?.lastId === row.lastId || here(row)) continue;
    const wait = read ? Math.max(0, read.at + AHEAD_AGAIN_MS - now) : 0;
    if (wait === 0) return { row, wait };
    if (!next || wait < next.wait) next = { row, wait };
  }
  return next;
}

export interface AheadWork {
  here: (row: RecentRow) => boolean;
  /** Takes the copy kept on the device into the cache; whether there was one it hadn't taken yet. */
  saved: (channelId: string) => boolean;
  read: (channelId: string) => Promise<unknown>;
  /** Runs what it is handed at a moment when nothing moves under the finger; returns what calls it off. */
  whenFree: (run: () => void) => () => void;
}

/** Reads the conversations of the rows it is told of (`follow`) ahead of their opening, in `nextAhead`'s order. */
export function createReadAhead({ here, saved, read, whenFree }: AheadWork) {
  const reads = new Map<string, AheadRead>();
  let rows: readonly RecentRow[] = [];
  let going = 0;
  let next: { due: number; cancel: () => void } | null = null;
  const look = () => nextAhead(rows, { here, reads, now: Date.now() });

  /** The next start, in `least` ms or more. One due sooner stays: more news never puts a read off. */
  function plan(least: number) {
    const found = going < AHEAD_AT_ONCE ? look() : null;
    if (!found) return;
    const wait = Math.max(least, found.wait);
    const due = Date.now() + wait;
    if (next && next.due <= due) return;
    next?.cancel();
    let free: (() => void) | undefined;
    const timer = setTimeout(() => {
      free = whenFree(() => {
        next = null;
        start();
      });
    }, wait);
    next = {
      due,
      cancel: () => {
        clearTimeout(timer);
        free?.();
      },
    };
  }

  function start() {
    const found = look();
    // The copy on the device takes a moment of its own (it is parsed). What it lacks, if anything, is read after.
    if (found?.wait === 0 && !saved(found.row.id)) {
      const { id, lastId } = found.row;
      reads.set(id, { lastId, at: Date.now() });
      going++;
      const over = () => {
        going--;
        plan(0);
      };
      read(id).then(over, over);
    }
    plan(0);
  }

  return {
    follow(now: readonly RecentRow[]) {
      rows = now;
      plan(AHEAD_GATHER_MS);
    },
    stop() {
      rows = [];
      next?.cancel();
      next = null;
    },
  };
}

const NO_ROWS: readonly RecentRow[] = [];

/**
 * Keeps the conversations most likely to be opened next ready to open, for a phone, where no pointer rests on a row
 * before the tap: at first, and again each time something is said in one of them, its page is read before it is
 * opened (`readNews`). Without this a conversation with news slid in empty and its words came all at once in the
 * middle of the slide.
 */
export function useReadAhead(orgId: string, { saved, whenFree }: Pick<AheadWork, "saved" | "whenFree">) {
  const api = useApi();
  const qc = useQueryClient();
  const channels = useChannels(orgId).data;
  const dms = useDms(orgId).data;
  const rows = useMemo(
    () => (channels && dms ? recentConversations(channels, dms, AHEAD_COUNT) : NO_ROWS),
    [channels, dms],
  );
  const ahead = useMemo(
    () =>
      createReadAhead({
        here: ({ id, lastId }) =>
          openConversationIds(qc, orgId).includes(id) || conversationKept(qc, orgId, id, lastId, true),
        saved,
        read: (id) => readNews(qc, api, orgId, id),
        whenFree,
      }),
    [qc, api, orgId, saved, whenFree],
  );
  useEffect(() => ahead.follow(rows), [ahead, rows]);
  useEffect(() => () => ahead.stop(), [ahead]);
}

/**
 * Once the lists arrive, reads the unread and most recent conversations, once per organization: opening them is then
 * instant. For the web, where a pointer rests on a row before the click and reads the rest (`useReadAhead` is the
 * phone's). `whenFree` waits for a page in view: a tab nobody looks at reads none of them.
 */
export function usePrefetchRecent(orgId: string, whenFree: AheadWork["whenFree"], count = RECENT_PREFETCH) {
  const api = useApi();
  const qc = useQueryClient();
  const channels = useChannels(orgId);
  const dms = useDms(orgId);
  const ready = Boolean(channels.data && dms.data);
  // The workspace this app shows: what a catch-up after the socket was away reads first (`catchUpWorkspace`).
  useEffect(() => rememberWorkspace(qc, api, orgId), [qc, api, orgId]);
  useEffect(() => {
    if (!ready) return;
    const ahead = createReadAhead({
      // A conversation already kept up to the message its row names opens at once without a read here.
      here: ({ id, lastId }) => conversationKept(qc, orgId, id, lastId),
      saved: () => false,
      read: (id) => qc.prefetchQuery(messagesQuery(api, orgId, id)),
      whenFree,
    });
    // The rows as they are once in view: a tab may be opened, or load a new version, hours before anyone looks at it.
    const off = whenFree(() =>
      ahead.follow(
        recentConversations(
          qc.getQueryData<Channel[]>(keys.channels(orgId)) ?? [],
          qc.getQueryData<DirectMessage[]>(keys.dms(orgId)) ?? [],
          count,
        ),
      ),
    );
    return () => {
      off();
      ahead.stop();
    };
  }, [ready, orgId, count, api, qc, whenFree]);
}
