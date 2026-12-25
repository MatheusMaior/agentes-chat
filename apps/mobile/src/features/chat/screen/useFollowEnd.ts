import type { Message } from "@agenteschat/client";
import { leapsToEnd } from "@agenteschat/client/lib/chat";
import { opensAtLastRead } from "@agenteschat/client/lib/chat-look";
import { useConversationWaits } from "@agenteschat/client/lib/conversation-waits";
import { mentionsReader } from "@agenteschat/client/lib/everyone";
import { visibleRequestIds } from "@agenteschat/client/lib/long-work";
import { answerIds, shownWhole } from "@agenteschat/client/lib/message-length";
import { lastPostedId } from "@agenteschat/client/lib/timeline";
import { type ConversationWait, waitingOpen } from "@agenteschat/client/lib/waiting";
import type { LegendListRef } from "@legendapp/list/react-native";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { useReanimatedKeyboardAnimation } from "react-native-keyboard-controller";
import { useSharedValue } from "react-native-reanimated";
import { useReducedMotion } from "@/ui";
import { router } from "@/ui/navigation";
import { notificationHref } from "../../links/logic";
import { type AskStore, asksAtEnd } from "../ask-store";
import type { useAwayAsk } from "../asks";
import type { OpenedMessages } from "../ClippedMessage";
import { composerLift, createDockHeight } from "../dock-height";
import { isPage } from "../logic";
import {
  afterLayout,
  appendedKeys,
  arrivesNow,
  bandAim,
  lastSeenKey,
  scrollMotion,
  scrollRowReader,
  type Unseen,
  unreadOnOpening,
  unseenBelow,
} from "../scroll";
import { useSwipeTimePan } from "../swipe-time";
import { FRESH_MS } from "./constants";
import { createValueStore, useLatest } from "./hooks";
import { type Row, rowKey, unreadKey } from "./rows";
import type { ChatData } from "./useChatData";
import { useShownRows } from "./useChatRows";

/** How close to the end a scroll has to stop for a list held at a long message's start to follow again. */
const READ_RELEASE_PX = 24;

/**
 * Following the conversation's end: the list's ref, where the person reads (at the end, held at a long message's
 * start), what arrived below them, the "Novas" line and the rows that rise in, and the moves to the end and to a
 * request.
 */
export function useFollowEnd({
  channelId,
  threadId,
  orgId,
  meId,
  myHandle,
  focusId,
  openAtEnd,
  keyboardAt,
  asks,
  awayAsk,
  rows,
  data,
}: {
  channelId: string;
  threadId: string | null;
  orgId: string;
  meId: string | null;
  myHandle: string | null;
  focusId: string | null;
  openAtEnd: boolean;
  keyboardAt: ReturnType<typeof useReanimatedKeyboardAnimation>;
  asks: AskStore;
  awayAsk: ReturnType<typeof useAwayAsk>;
  rows: Row[];
  data: Pick<
    ChatData,
    | "atWork"
    | "channel"
    | "dm"
    | "focused"
    | "gap"
    | "isThread"
    | "linkThreads"
    | "list"
    | "org"
    | "peeking"
    | "roster"
    | "rowLook"
    | "thread"
    | "threadMessages"
    | "top"
    | "toLatest"
    | "unlisted"
  >;
}) {
  const { atWork, channel, dm, focused, gap, isThread, linkThreads, list, org, peeking, rowLook } = data;
  const { top, toLatest, unlisted } = data;
  const stillRows = useReducedMotion();
  const movement = scrollMotion(stillRows);
  // ── Following the end ──
  // The list sticks to the end only while the person is near it (Legend List's maintainScrollAtEnd); farther
  // up nothing moves (the scroll is never taken): the round button at the top right counts what arrived below (in
  // red when it mentions me) and goes back to the end, and a "Novas" line marks the first of it.
  const listRef = useRef<LegendListRef>(null);
  // The person dragging the list, a new hold on their place (see "Keeping the place") and the app moving it on
  // purpose (sending, the pill, a pin): each lets go of a held place.
  const dragging = useRef(false);
  const holding = useRef(0);
  const aimed = useRef(0);
  const letGo = useCallback(() => {
    holding.current++;
    aimed.current++;
  }, []);
  // The room the list shows rows in: under the floating bar (a pinned card already holds that room) and over the dock
  // riding the keyboard. Its top and the keyboard's share are set as the screen draws (`band.current`, below), the
  // dock's height as it lays out (`dock`, `useDockFollow`); it is read when the list is aimed, after that.
  const band = useRef({ top: 0, lift: 0 });
  const [dock] = useState(createDockHeight);
  const roomNow = useCallback(() => {
    const state = listRef.current?.getState();
    if (!state) return null;
    const { top, lift } = band.current;
    const keyboard = composerLift(keyboardAt.height.get(), keyboardAt.progress.get(), lift);
    return { state, top, height: state.scrollLength - top - dock.get() - keyboard };
  }, [dock, keyboardAt]);
  /** `scrollToIndex`'s place for a row in that room (`bandAim`): sent to the top, it lands under the bar. */
  const aimAt = useCallback(
    (index: number, viewPosition: number, tall: "start" | "end") => {
      const room = roomNow();
      if (!room) return { viewPosition };
      return bandAim({ viewPosition, size: room.state.sizeAtIndex(index), band: room.height, top: room.top, tall });
    },
    [roomNow],
  );
  const readRow = useMemo(() => scrollRowReader(meId, myHandle), [meId, myHandle]);
  const scrollRows = useMemo(() => rows.map(readRow), [rows, readRow]);
  const [atEnd, setAtEnd] = useState(true);
  const atEndRef = useRef(atEnd);
  atEndRef.current = atEnd;
  // Keep the read point as it was on opening. A notification can arrive before the lists do. A thread,
  // a pin and a push that asks for the latest message never aim at the unread line.
  const unreadAtOpening = unreadOnOpening({
    thread: isThread,
    focus: Boolean(focusId),
    end: openAtEnd,
    unread: channel?.unreadCount ?? dm?.unread ?? 0,
  });
  const readFrom = useRef<{ at: string | null | undefined } | null | undefined>(undefined);
  if (readFrom.current === undefined && (isThread || focusId || openAtEnd || channel || dm || unlisted))
    readFrom.current = opensAtLastRead(org?.chatPrefs, unreadAtOpening)
      ? { at: channel?.lastReadAt ?? dm?.lastReadAt }
      : null;
  const openFrom = readFrom.current;
  // If the phone already holds that message, include the line and stop following the end before mounting
  // the list. Otherwise useListPlacement can still place the line as a fresh page comes in.
  const [openingKey] = useState(() =>
    focused && !peeking && !gap && openFrom && top.data?.length ? unreadKey(rows, list, openFrom, meId) : null,
  );
  // Held at the start of a long message someone else wrote (see "Reading from the top"), or where "Ver mais" opened
  // one: the list doesn't follow the end until the person gets there, sends, or takes the pill.
  const [readHold, setReadHold] = useState(openingKey !== null);
  // Going to the end (a send, the round button): for `GLIDE_MS` the list's own follow of its end glides instead of
  // jumping (`GLIDE`), so a message just sent slides up into view in one motion as the rows and the dock settle under it.
  // A count, so each send starts its own.
  const [glide, setGlide] = useState(0);
  const gliding = useRef(false);
  gliding.current = glide > 0;
  // The person's first touch here, anywhere (a scroll, the box, a message): the day's greeting closes a while after.
  // Outside the screen's state (`ValueStore`): that touch, often the first scroll's, redraws the greeting alone.
  const [touched] = useState(() => createValueStore(false));
  const markTouched = useCallback(() => touched.set(true), [touched]);
  // The person is at the end of what they were reading (they scrolled there, or the list landed there): the list
  // follows again, and the round button, with nothing below to go to, goes. Says whether they are.
  const releaseAtEnd = useCallback(() => {
    const state = listRef.current?.getState();
    const there = Boolean(state && state.distanceFromEnd <= READ_RELEASE_PX);
    if (there) setReadHold(false);
    return there;
  }, []);
  const grows = useCallback(
    (open: boolean) => {
      if (!open) afterLayout(aimed, releaseAtEnd, 2);
      else if (atEndRef.current) setReadHold(true);
    },
    [releaseAtEnd],
  );
  // The messages "Ver mais" opened in place: they stay open while the screen lives (rows unmount off screen), and while
  // the app runs (`shownWhole`), so a screen opened again starts with them.
  const [opened, setOpened] = useState<ReadonlySet<string>>(() => new Set(shownWhole));
  // The newest message and the reader's answer (`answerIds`), or one that mentions them: shown whole however long.
  const answers = useMemo(() => {
    const messages = scrollRows.filter((r) => r.kind === "message");
    const ids = answerIds(messages);
    for (const r of scrollRows) if (r.mentionsMe && r.id) ids.add(r.id);
    return ids;
  }, [scrollRows]);
  // Read as each row draws, not a change of the screen's context: a row joins the answers only as it first draws (the
  // newest, or one after the reader's latest), and stays whole after (`shownWhole`).
  const answer = useLatest((id: string) => answers.has(id));
  const openedMessages = useMemo<OpenedMessages>(
    () => ({
      has: (id) => opened.has(id),
      open: (id) => {
        shownWhole.add(id);
        setOpened((s) => new Set(s).add(id));
        grows(true);
      },
      answer,
      grows,
    }),
    [opened, answer, grows],
  );
  // The last row the person saw at the end, and the message posted last then (one posted since in a place above the
  // last row they saw, `PLACE_KEPT_MS`, is new to them too). Taken as the screen draws while it is at the end: set in
  // an effect after, they drew the whole conversation a second time for every message that landed.
  const latestSeen = lastSeenKey(scrollRows);
  const postedNow = useMemo(() => lastPostedId(list), [list]);
  const seenAt = useRef<{ key: string | null; posted: string | undefined }>({ key: null, posted: undefined });
  if (atEnd) seenAt.current = { key: latestSeen, posted: postedNow };
  const seenKey = seenAt.current.key;
  const seenPostedId = seenAt.current.posted;
  // More than a screen above the end: the round button shows even with nothing new below, and the header's pill
  // closes to the face. Outside the screen's state (`ValueStore`): crossing that line redraws those two alone.
  const [far] = useState(() => createValueStore(false));
  // Who writes now ("Atlas escrevendo"): its reply comes below, whole once posted.
  const writingKey = [...new Set(atWork.filter((r) => r.status === "running").map((r) => `agent:${r.agentId}`))].join(
    " ",
  );
  const unseen: Unseen = useMemo(
    () =>
      atEnd
        ? { messages: 0, firstKey: null, authors: [], working: [], mentionsMe: false }
        : { ...unseenBelow(scrollRows, seenKey, seenPostedId), working: writingKey ? writingKey.split(" ") : [] },
    [atEnd, scrollRows, seenKey, seenPostedId, writingKey],
  );
  // On a page a routine's earlier reports of a day are a line each; in a thread every reply is its own.
  const page = isPage(rowLook.style) && !isThread;
  const reports = useMemo(
    () => (page ? (m: Message) => linkThreads.has(m.id) || mentionsReader(m, myHandle) : null),
    [page, linkThreads, myHandle],
  );
  const { shownRows, setPlacedDivider } = useShownRows({ rows, unseen, focused, openingKey, reports });
  // The waiting requests in view once the list rests at its end, as far as it has measured what stands there.
  const asksThere = useLatest(() => {
    const now = asks.hasWaiting() ? roomNow() : null;
    if (!now) return [];
    const { state } = now;
    const bottomAt = (index: number | undefined) => {
      const top = index === undefined ? undefined : state.positionAtIndex(index);
      const size = index === undefined ? undefined : state.sizeAtIndex(index);
      return top === undefined || size === undefined ? null : top + size;
    };
    const end = bottomAt(shownRows.length - 1);
    if (end === null) return [];
    const bottomOf = (messageId: string) => {
      const key = shownRows.find((r) => r.kind === "message" && r.message.id === messageId)?.key;
      return key === undefined ? null : bottomAt(state.indexByKey(key));
    };
    return asksAtEnd(asks.waiting(), { bottomOf, end, room: now.height });
  });
  // A long message someone else wrote, waiting to be measured and read from its top (see "Reading from the top").
  const toReadRef = useRef<string | null>(null);
  const toEnd = useCallback(() => {
    // Away from the latest page: back to it.
    if (gap) toLatest();
    letGo();
    // Going to the end (a send, the round button) leaves nothing waiting to be read from the top: the room may have
    // shrunk since (the dock grew), and a reply that fit would be taken for a tall one as my message lands.
    toReadRef.current = null;
    setReadHold(false);
    setAtEnd(true);
    if (movement.animated) {
      setGlide((n) => n + 1);
      asks.headFor(asksThere());
    }
    afterLayout(aimed, () => {
      const list = listRef.current;
      const state = list?.getState();
      const target = aimed.current;
      // Far up, a glide would run through every row in the way, each drawn and measured as it passes: it lands a
      // screen above the end first, and only that screen glides.
      if (list && state && movement.animated && leapsToEnd(state.distanceFromEnd, state.scrollLength))
        void list
          .scrollToOffset({ offset: state.scroll + state.distanceFromEnd - state.scrollLength, animated: false })
          // The promise also settles when the scroll is cancelled or replaced: a drag or another jump since wins.
          .then(() => {
            if (aimed.current === target) void list.scrollToEnd(movement);
          });
      else void list?.scrollToEnd(movement);
    });
  }, [letGo, gap, toLatest, movement, asks, asksThere]);

  // "Ver" on the requests' line: the list goes to the request and stays there. It stops following the end, as
  // when reading a long message from its top, so a reply streaming in doesn't pull it back down; reaching the end,
  // sending or the pill follow again. The card ends its message: in the middle of the room, or, a message taller than
  // the room, its end.
  const holdAt = useCallback(
    (messageId: string | undefined) => {
      const key = messageId ? rows.find((r) => r.kind === "message" && r.message.id === messageId)?.key : undefined;
      if (!key) return false;
      letGo();
      setReadHold(true);
      // After the render that turns following off, so the end doesn't pull it back down.
      afterLayout(aimed, () => {
        const index = listRef.current?.getState().indexByKey(key);
        if (index === undefined) return;
        void listRef.current?.scrollToIndex({ index, ...movement, ...aimAt(index, 0.5, "end") })?.then(releaseAtEnd);
      });
      return true;
    },
    [rows, letGo, aimAt, releaseAtEnd, movement],
  );
  // The same function whatever the rows: the line above the composer isn't drawn again by each message.
  const seeAsk = useLatest(() => void holdAt(awayAsk?.ask.messageId));
  // Requests without a loaded card, here or from one of the agents in this conversation.
  const loaded = useMemo(
    () => new Set(rows.flatMap((r) => (r.kind === "message" ? visibleRequestIds(r.message, !!threadId) : []))),
    [rows, threadId],
  );
  const reading = isThread ? data.threadMessages : top;
  const { waitingHere, approvalsAway } = useConversationWaits(orgId, {
    channelId,
    threadId,
    loaded,
    // A new root can already be in the cache when we open the thread at the pending card.
    loading:
      reading.isLoading || reading.isPlaceholderData || (reading.isFetching && !!focusId && !loaded.has(focusId)),
    members: data.roster.data,
    thread: data.thread.data,
    dmAgentId: dm?.with.type === "agent" ? dm.with.id : undefined,
  });
  const waitingFirst = awayAsk ? undefined : waitingHere[0];
  const seeWaiting = useCallback((item: ConversationWait) => {
    const href = notificationHref(waitingOpen(item));
    if (href) router.push(href);
  }, []);

  // Rows that arrive at the bottom while the screen is open rise in; older pages, the first load and what the server
  // sends right after opening (messages written before it opened, `arrivesNow`) don't.
  const prevKeysRef = useRef<string[]>([]);
  const freshRef = useRef(new Map<string, number>());
  const openedAt = useRef(Date.now());
  const rowKeys = useMemo(() => rows.map(rowKey), [rows]);
  useMemo(() => {
    const now = Date.now();
    const appended = appendedKeys(prevKeysRef.current, rowKeys);
    for (let i = rows.length - appended.length; i < rows.length; i++) {
      const row = rows[i];
      if (!row || (row.kind === "message" && !arrivesNow(row.message.createdAt, openedAt.current))) continue;
      freshRef.current.set(row.key, now);
    }
    for (const [key, t0] of freshRef.current) if (now - t0 > FRESH_MS) freshRef.current.delete(key);
  }, [rowKeys, rows]);
  useEffect(() => {
    prevKeysRef.current = rowKeys;
  }, [rowKeys]);
  // The way to every message's time, in every look: a pull to the left (`swipe-time.tsx`).
  const timePull = useSharedValue(0);
  const timePan = useSwipeTimePan(timePull, true, stillRows);
  const isFresh = useCallback(
    (key: string) => {
      const t0 = freshRef.current.get(key);
      return !stillRows && t0 !== undefined && Date.now() - t0 <= FRESH_MS;
    },
    [stillRows],
  );

  return {
    aimAt,
    aimed,
    atEnd,
    atEndRef,
    band,
    dock,
    dragging,
    far,
    glide,
    gliding,
    holding,
    isFresh,
    letGo,
    listRef,
    movement,
    openedAt,
    openedMessages,
    openFrom,
    openingKey,
    postedNow,
    readHold,
    releaseAtEnd,
    roomNow,
    rowKeys,
    scrollRows,
    seeAsk,
    seeWaiting,
    setAtEnd,
    setGlide,
    setPlacedDivider,
    setReadHold,
    shownRows,
    timePan,
    timePull,
    toEnd,
    toReadRef,
    touched,
    markTouched,
    unreadAtOpening,
    unseen,
    waitingFirst,
    waitingHere,
    approvalsAway,
  };
}

export type FollowEnd = ReturnType<typeof useFollowEnd>;
