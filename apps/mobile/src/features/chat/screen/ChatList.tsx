import { type MessagePin, PAGE_AHEAD_SCREENS } from "@agenteschat/client";
import { screenAboveEnd } from "@agenteschat/client/lib/chat";
import { unreadThreadRootId } from "@agenteschat/client/lib/chat-look";
import { issueTakenOf } from "@agenteschat/client/lib/issues";
import { isEventLine } from "@agenteschat/client/lib/notices";
import { ConversationSeat } from "@agenteschat/client/lib/seat-context";
import { KeyboardAwareLegendList } from "@legendapp/list/keyboard";
import type { LegendListRef, OnViewableItemsChanged } from "@legendapp/list/react-native";
import {
  type ComponentProps,
  type ComponentRef,
  memo,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ActivityIndicator,
  Dimensions,
  Platform,
  Text as RNText,
  type ScrollEvent,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";
import { KeyboardEvents, type useReanimatedKeyboardAnimation } from "react-native-keyboard-controller";
import Animated, {
  Easing,
  type SharedValue,
  useAnimatedRef,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { frameClock } from "@/agent/clock";
import { useStillWhileScrolling } from "@/agent/live";
import { StickerStageContext } from "@/agent/StickerCanvas";
import { chatOpenShown } from "@/lib/perf";
import { chatShown, markChatOpening, noteChatOpening, noteChatOpeningValue, PERF_BENCH } from "@/lib/perf-bench";
import { useScreenReaderOn } from "@/lib/screen-reader";
import { Text } from "@/ui";
import { chatScrollAnchor } from "@/ui/EdgeBlur";
import { ListGlide, useListGlide } from "@/ui/list-glide";
import { SPACE } from "@/ui/rhythm";
import { os } from "@/ui/Text";
import { weightOn, weights } from "@/ui/type-scale";
import { AgentSetupIntro } from "../../agents/setup/SetupCard";
import { BrowserCard, BrowserRunCard } from "../../browser/BrowserCard";
import { CodeOrigin } from "../../coding/Origin";
import { SessionLogo } from "../../coding/session/SessionLogo";
import { ImageMaking } from "../../files/ImageMaking";
import { FileOrigin } from "../../live-files/talk/AboutLine";
import { QueueWaitRow } from "../../queue/parts";
import { RightHandIntro } from "../../right-hand/Intro";
import { type Directory, useColors, type useWhen } from "../../shared/hooks";
import { agentLook } from "../../shared/logic";
import { RetryLine } from "../../shared/TeamSkyEmpty";
import type { AskStore } from "../ask-store";
import { useAskWatch } from "../asks";
import { usePullPastEnd } from "../ChatPeek";
import { OpenedMessagesContext } from "../ClippedMessage";
import { ConsultPairRow } from "../ConsultGroup";
import { DATE_PILL_IDLE_MS, DatePill } from "../DatePill";
import { composerLift } from "../dock-height";
import { EventLine } from "../EventLine";
import type { HoldList } from "../hold/logic";
import { windowBox } from "../hold/useMessageHold";
import { IssueTakenLine } from "../issue-work";
import { createLineFace } from "../line-leaves";
import type { ListEnd } from "../list-end";
import { dayInView, isPage, PAGE_DAY, PAGE_X } from "../logic";
import { RowLookContext, useIsPage, useRhythm } from "../look";
import { MessageRow } from "../MessageRow";
import { stickerRowsOnScreen } from "../media";
import { holdWhileOpening } from "../opening-hold";
import { PinnedLines } from "../PinsSheet";
import { peekAgentOf } from "../peek";
import { useRowMyHandle, useRowNamesComputers } from "../row-data";
import { useRowEnv } from "../row-env";
import { prepareRows } from "../row-text";
import {
  afterLayout,
  appendedKeys,
  clampedOpeningEnd,
  followAtEnd,
  isFling,
  listRevealMs,
  passRoom,
  readFromTop,
  STICK_TO_END_THRESHOLD,
  scrollMotion,
  whenAtEnd,
} from "../scroll";
import { StoppedRunsContext, StopsMovedOnContext } from "../stopped-runs";
import { SwipeTimeFrame } from "../swipe-time";
import { JumpToMessageContext } from "../WorkLine";
import { ChatMessage, type RowHands } from "./ChatMessage";
import { ENTER, UNDER_BAR_FADE } from "./constants";
import { createValueStore, useLatest, useValueOf, type ValueStore } from "./hooks";
import { type ListBox, placingEnd, REACH_LAST, REACH_SETTLED, reachOf, showsBar, whenIdle } from "./reach";
import {
  asksOverEnd,
  DIVIDER_KEY,
  dividerInPlace,
  openingDivider,
  openingRowSize,
  type Row,
  rowKey,
  rowType,
  STICKER_VIEW,
  tailKeyOf,
  unreadKey,
} from "./rows";
import type { ChatData } from "./useChatData";
import type { ChatRows, useRowReceipts } from "./useChatRows";
import type { ConversationActions } from "./useConversationActions";
import type { FollowEnd } from "./useFollowEnd";
import type { KeepPlace } from "./useKeepPlace";
import {
  FooterAwayContext,
  type LineEnd,
  LineEndContext,
  WORK_FOOTER,
  type WorkLine,
  WorkLineContext,
} from "./work-line";

/** A row the list takes to the top of the room (a long reply's start, the "Novas" line) sits this far under the bar. */
const BAND_GAP = 8;
/** The row above the oldest loaded message while older ones exist: one height whether it waits, loads or is empty. */
const OLDER_ROW = 44;
/** A time line's extra air above and under it (bubbles: "Today 15:35"). */
const TIME_LINE_AIR = 6;
/**
 * The agent peeking past the conversation's end (`ChatPeek`) where the list reports a pull there: iOS bounces past its
 * end; Android's list stops at it (its stretch is drawn, never in the offset).
 */
const PEEK = Platform.OS === "ios";
// No observer of a cached page needs its placement during a push. The list paints itself, and the
// screen reads its real placement when it lands, together with everything else that waited for the slide.
const WAITING_FOR_SLIDE = createValueStore(false);
/** The list shows by itself after this even if it never said it was placed (ms). */
const SHOW_LIST_MS = 700;
/**
 * And after this where it is still laying out its rows or on its way to the "Novas" line by then: a slow phone. Shown
 * sooner, it stood empty, or jumped to the line under the person's eyes. Its skeleton stands until then.
 */
const SHOW_LIST_LATE_MS = 2500;
/**
 * How long the words kept here wait for what came since (ms), as the page starts to slide: in by then, the conversation
 * opens at the "Novas" line. Past it they show, and what is new comes in under them.
 */
const NEWS_WAIT_MS = 120;
/**
 * How long the threads' links and the agents' questions (rows the list waits for, `rowsComplete`) may hold the
 * conversation once its messages are in (ms): past it, it shows and a late one grows its row.
 */
const ROWS_WAIT_MS = 200;
/**
 * While the list moves, how far up the person reads is read at most this often (ms), and once more after it stops: a
 * read of the list's state builds its whole report, and a scroll sends an event every frame.
 */
const FAR_CHECK_MS = 100;
/** A row growing this much in one go (points) is a card opening or loading, not a reply's next line. */
const GREW_AT_ONCE = 48;
/** The list's own glide to its end is over by then (ms). */
const GLIDE_OVER_MS = 350;

/**
 * The conversation's list, drawn again only when what it is handed changes: the screen redraws for someone typing, a
 * presence, an agent's step, and the list (a large component) was drawn again with each. Typed as the list itself: a
 * memo keeps its props but not its item type.
 */
const ConversationList = memo(KeyboardAwareLegendList) as unknown as typeof KeyboardAwareLegendList;

type RowReceipts = ReturnType<typeof useRowReceipts>;

/**
 * Where the list opens and when it shows, the waiting requests it measures, the agent peeking past its end and a long
 * message read from its top. On the conversation itself, as before: these effects run where they always did, after
 * the place keeping and the list's ref.
 */
export function useListPlacement({
  focusId,
  meId,
  asks,
  keyboardAt,
  keyboardMoves,
  settled,
  cachedSlide,
  hasPin,
  headerHeight,
  lift,
  showList,
  empty,
  rowsRef,
  seekQuietly,
  rowData,
  follow,
  data,
}: {
  focusId: string | null;
  meId: string | null;
  asks: AskStore;
  keyboardAt: ReturnType<typeof useReanimatedKeyboardAnimation>;
  keyboardMoves: ListEnd["keyboardMoves"];
  settled: boolean;
  cachedSlide: boolean;
  hasPin: boolean;
  headerHeight: number;
  lift: number;
  showList: boolean;
  /** It came with nothing in it: there is no list to place. */
  empty: boolean;
  rowsRef: ConversationActions["rowsRef"];
  seekQuietly: ConversationActions["seekQuietly"];
  rowData: Pick<ChatRows, "rows" | "rowsComplete" | "rowsCompleteRef" | "shownMessages">;
  follow: Pick<
    FollowEnd,
    | "aimed"
    | "atEndRef"
    | "band"
    | "dock"
    | "dragging"
    | "far"
    | "glide"
    | "gliding"
    | "letGo"
    | "listRef"
    | "movement"
    | "openedAt"
    | "openFrom"
    | "openingKey"
    | "readHold"
    | "releaseAtEnd"
    | "roomNow"
    | "rowKeys"
    | "scrollRows"
    | "setAtEnd"
    | "setPlacedDivider"
    | "setReadHold"
    | "shownRows"
    | "toReadRef"
    | "touched"
    | "unreadAtOpening"
  >;
  data: Pick<ChatData, "channel" | "channelThreads" | "dm" | "dmAgentId" | "list" | "rowLook" | "top">;
}) {
  // Measuring builds only: the opening is timed from the list's first render (`perf-bench`).
  useState(noteChatOpening);
  const { rows, rowsComplete, rowsCompleteRef, shownMessages } = rowData;
  const {
    aimed,
    atEndRef,
    band,
    dock,
    dragging,
    far,
    letGo,
    listRef,
    movement,
    glide,
    gliding,
    openedAt,
    openFrom,
    openingKey,
    readHold,
    releaseAtEnd,
    roomNow,
    rowKeys,
    scrollRows,
    setAtEnd,
    setPlacedDivider,
    setReadHold,
    shownRows,
    toReadRef,
    touched,
    unreadAtOpening,
  } = follow;
  const { channel, channelThreads, dm, dmAgentId, list, rowLook, top } = data;
  // ── Requests out of view ──
  // A waiting request shows while 40 points of its card do in the list's band: below the floating header (a pinned
  // card already holds that room) and above the composer, which rides the keyboard less `lift` (its dock's offset).
  // Nothing is out of view before the list is in its place (`inPlace`), so the line above the composer never flashes.
  const listFrame = useRef<ComponentRef<typeof View>>(null);
  const [listPlaced] = useState(() => createValueStore(false));
  const inPlace = useRef(false);
  const askInsets = useCallback(() => {
    // The list goes after the keyboard, a few frames late: a look on the way measured a card where it was against a
    // field already elsewhere, and the line over the field came and went.
    if (!inPlace.current || keyboardMoves()) return null;
    const keyboard = composerLift(keyboardAt.height.get(), keyboardAt.progress.get(), lift);
    return { top: hasPin ? 0 : headerHeight, bottom: dock.get() + keyboard };
  }, [hasPin, headerHeight, lift, dock, keyboardAt, keyboardMoves]);
  // A row with no card yet is out of view unless it is on the screen (its card comes in a moment). The rows the list
  // reaches far past the screen mount a few per frame (`patches/@legendapp%2Flist@3.9.2.patch`): one of them still
  // waiting to mount is out of view, never taken for one about to show its card.
  const askDrawn = useCallback(
    (messageId: string) => {
      const state = listRef.current?.getState();
      const key = rowsRef.current.find((r) => r.kind === "message" && r.message.id === messageId)?.key;
      const index = state && key !== undefined ? state.indexByKey(key) : undefined;
      return state !== undefined && index !== undefined && index >= state.start && index <= state.end;
    },
    [listRef, rowsRef],
  );
  const { watch: watchList, lookNow } = useAskWatch(asks, {
    frame: () => listFrame.current,
    scrolls: () => {
      const list = listRef.current;
      const content = list?.getNativeScrollRef()?.getInnerViewRef();
      return list && content ? { content, at: list.getState().scroll } : null;
    },
    insets: askInsets,
    drawn: askDrawn,
    going: () => gliding.current || (listRef.current?.getState().isGlidingToEnd ?? false),
  });
  // A glide's time is over, or the keyboard rests: one more look, with nothing under way.
  useEffect(() => {
    if (glide === 0) watchList();
  }, [glide, watchList]);
  useEffect(() => {
    const rests = (["keyboardDidShow", "keyboardDidHide"] as const).map((at) =>
      KeyboardEvents.addListener(at, () => watchList()),
    );
    return () => {
      for (const rest of rests) rest.remove();
    };
  }, [watchList]);
  const farAt = useRef(0);
  const farTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const checkFar = useCallback(() => {
    farAt.current = Date.now();
    const state = listRef.current?.getState();
    if (state) far.set(screenAboveEnd(state.distanceFromEnd, state.scrollLength));
  }, [far, listRef]);
  const restoreOpeningEnd = useLatest(() => {
    if (dragging.current || readHold || focusId || openFrom !== null) return;
    const list = listRef.current;
    if (list && clampedOpeningEnd(list.getState(), dock.get(), aimed.current))
      void list.scrollToEnd({ animated: false });
  });
  // How far up the person reads, at most every `FAR_CHECK_MS` while the list moves, and where it stops (the last
  // event's look waits for its turn).
  const onListScroll = useCallback(
    ({ nativeEvent }: ScrollEvent) => {
      // The native content size excludes the composer's inset. Check the list's own end after
      // it has consumed this scroll event. A drag or a new destination cancels the correction.
      if (
        Platform.OS === "android" &&
        aimed.current === 0 &&
        Math.abs(
          nativeEvent.contentOffset.y -
            Math.max(0, nativeEvent.contentSize.height - nativeEvent.layoutMeasurement.height),
        ) < 1
      )
        afterLayout(aimed, restoreOpeningEnd);
      watchList();
      const wait = farAt.current + FAR_CHECK_MS - Date.now();
      if (wait <= 0) {
        checkFar();
        return;
      }
      farTimer.current ??= setTimeout(() => {
        farTimer.current = null;
        checkFar();
      }, wait);
    },
    [watchList, checkFar, aimed, restoreOpeningEnd],
  );
  useEffect(
    () => () => {
      if (farTimer.current !== null) clearTimeout(farTimer.current);
    },
    [],
  );
  // The conversation's agent peeks up from behind the dock as the person pulls past the last message (`ChatPeek`), read
  // from the list's scroll view on the UI thread: the keyboard's list lends it through `refScrollView`, next to its own.
  const listScroll = useAnimatedRef<Animated.ScrollView>();
  const peekAgentId = useMemo(() => (PEEK ? peekAgentOf(dmAgentId, shownMessages) : null), [dmAgentId, shownMessages]);
  const pull = usePullPastEnd(listScroll, peekAgentId !== null && settled);

  // The list shows once it sits where it opens, at the end or at the "Novas" line: no frame of it placing itself ever
  // shows. From a little opacity, not none, so the glass inside rows keeps drawing.
  const listShown = useSharedValue(0.05);
  const listFade = useAnimatedStyle(() => ({ opacity: listShown.value }));
  const committedAt = useRef(0);
  useLayoutEffect(() => {
    committedAt.current = Date.now();
  }, []);
  // Read at placement, even if it took another frame to reach the end.
  const revealDuration = useLatest(() => listRevealMs(movement, Date.now() - committedAt.current));
  // Until then the conversation's skeleton stands where the messages will, and gives way to them as they fade in
  // (`ChatSkeleton`, by `listShown`).
  const placed = useValueOf(cachedSlide ? WAITING_FOR_SLIDE : listPlaced);
  // An empty one is there at once: held, the right hand's hello was over before anything moved.
  useEffect(() => (empty ? undefined : holdWhileOpening(listPlaced, frameClock.holdIdle)), [empty, listPlaced]);
  // Opening at the latest message (no "Novas" line to open at, no message asked for): set once the lists say so.
  const opensAtEnd = useRef(false);
  // At its "Novas" line, all that came since fits but for a few points (`releaseAtEnd`): it opens at its end too.
  const fitsAtEnd = useRef(false);
  // Where the person left off is settled: nothing unread, its line is here, or the fresh page came without one.
  const atReadDone = useRef(false);
  // On its way to that line (`openAtLine`).
  const goingToLine = useRef(false);
  const revealing = useRef(false);
  const revealList = useCallback(() => {
    if (revealing.current) return;
    revealing.current = true;
    if (PERF_BENCH) markChatOpening("reveal");
    const show = () => {
      const duration = revealDuration();
      listShown.value = duration ? withTiming(1, { duration, easing: Easing.out(Easing.cubic) }) : 1;
      listPlaced.set(true);
      inPlace.current = true;
      watchList();
      chatOpenShown();
      // Measuring builds only: how long it took to show, and a scripted scroll when a bench link asked (`perf-bench`).
      if (PERF_BENCH) chatShown(listRef.current);
    };
    // Placed already, at the "Novas" line or at a message asked for. With what came since still on its way, the words
    // here show at their end, where the line will be.
    if (!opensAtEnd.current && atReadDone.current) {
      show();
      return;
    }
    // Opening at its latest message, it shows only once it sits at its end (nearly every opening finds it there):
    // nothing of it moves under the person's eyes. Measuring builds note how far from it it was (`perf-bench`).
    let looks = 0;
    const atEnd = (there: () => void) =>
      whenAtEnd({
        gap: () => {
          // What is new came in these very frames: the list goes to its line, no longer to its end.
          if (goingToLine.current) return 0;
          const gap = listRef.current?.getState().distanceFromEnd;
          if (PERF_BENCH) noteChatOpeningValue(`endGap${looks++}`, gap);
          return gap;
        },
        go: () => void listRef.current?.scrollToEnd({ animated: false }),
        there,
      });
    atEnd(() => {
      // A request out of view there brings its pill over the field, and the pill takes room from the list: both before
      // anything shows, or the conversation opened and moved up a moment later. One foreseen has its room already.
      inPlace.current = true;
      const foreseen = asks.getAway();
      lookNow();
      if (asks.getAway() !== foreseen) requestAnimationFrame(() => atEnd(show));
      else show();
    });
  }, [asks, listShown, listPlaced, watchList, lookNow, listRef, revealDuration]);
  // Shown by `SHOW_LIST_MS` whatever happened (measuring builds say so: `perf-bench`).
  const revealLate = useCallback(() => {
    if (PERF_BENCH && !revealing.current) markChatOpening("revealLate");
    revealList();
  }, [revealList]);
  const listReady = useRef(false);
  useEffect(() => {
    if (!showList) return;
    let timer = setTimeout(() => {
      if (listReady.current && !goingToLine.current) revealLate();
      else timer = setTimeout(revealLate, SHOW_LIST_LATE_MS - SHOW_LIST_MS);
    }, SHOW_LIST_MS);
    return () => clearTimeout(timer);
  }, [showList, revealLate]);

  // Whether the list follows the end (its own intent: kept through a drag's momentum and while a scroll to the end
  // lands, released by reading up, rearmed back near the end): the "new messages" button shows otherwise.
  useEffect(() => {
    if (!showList) return;
    const state = listRef.current?.getState();
    if (!state) return;
    // A list opening at "Novas" updates this once it lands. Before that the button never flashes on open.
    setAtEnd(true);
    return state.listen("isFollowingEnd", setAtEnd);
  }, [showList, listRef, setAtEnd]);

  // On a cached page, have the list measure the screen at "Novas" directly. Mounting the end first and
  // then scrolling back measured two sets of rows before revealing either. Leave late pages to openAtLine.
  const initial = useRef<ReturnType<typeof openingDivider> | undefined>(undefined);
  if (showList && initial.current === undefined)
    initial.current = openingDivider(shownRows, readHold ? openingKey : null, band.current.top + BAND_GAP);
  const openingLine = initial.current ?? null;
  opensAtEnd.current = (openFrom === null || fitsAtEnd.current) && !focusId;
  // A request sure to be out of view at that end (`asksOverEnd`) has its pill over the field, and the pill its room,
  // before the list first places itself. Found only by the look at the placed list (`revealList`), it sent the list to
  // its end a second time with the conversation still hidden.
  const foresee = useLatest(() => {
    if (inPlace.current || !asks.hasWaiting()) return;
    // The whole display, never less than this list has: what stands over the end there does here.
    const { width, height, fontScale } = Dimensions.get("screen");
    const room = height - (hasPin ? 0 : headerHeight) - dock.get();
    asks.setHidden(asksOverEnd(asks.waiting(), shownRows, { room, width, fontScale, meId, look: rowLook }));
  });
  useLayoutEffect(() => {
    if (!showList || openFrom !== null || focusId) return;
    foresee();
    return asks.watch(foresee);
  }, [showList, openFrom, focusId, asks, foresee]);
  // The list laid out (`onReady`) shows only once where it opens is settled: placed at its end and taken to the line
  // after, it showed its end and then jumped. `SHOW_LIST_LATE_MS` still shows it whatever happens.
  const checkInitialLine = useRef<(() => void) | null>(null);
  const newsWaitOver = useRef(false);
  // The rows' own reads (`rowsComplete`) hold it no longer than `ROWS_WAIT_MS` once the messages are in.
  const rowsWaitOver = useRef(false);
  const revealOpened = useCallback(() => {
    if (
      listReady.current &&
      (atReadDone.current || newsWaitOver.current) &&
      !goingToLine.current &&
      (rowsCompleteRef.current || rowsWaitOver.current)
    )
      revealList();
  }, [revealList, rowsCompleteRef]);
  const onListReady = useCallback(() => {
    listReady.current = true;
    if (PERF_BENCH) markChatOpening("ready");
    checkInitialLine.current?.();
    checkInitialLine.current = null;
    // On a cold Android link the fallback can reveal the list before it starts following the end.
    // Recheck the inset now that its first scroll and the list's own placement have both run.
    if (Platform.OS === "android" && listPlaced.get() && aimed.current === 0) afterLayout(aimed, restoreOpeningEnd);
    revealOpened();
  }, [aimed, listPlaced, restoreOpeningEnd, revealOpened]);
  // Someone at work where nobody wrote yet: a list with no row never says it is ready, and there is nothing to place.
  const noRows = showList && shownRows.length === 0;
  useEffect(() => {
    if (!noRows) return;
    listReady.current = true;
    revealOpened();
  }, [noRows, revealOpened]);
  useEffect(() => {
    if (!rowsComplete) return;
    if (PERF_BENCH) markChatOpening("rowsComplete");
    revealOpened();
  }, [rowsComplete, revealOpened]);
  const knowsWhereToOpen = openFrom !== undefined;
  useEffect(() => {
    if (!showList || !knowsWhereToOpen) return;
    const timer = setTimeout(() => {
      newsWaitOver.current = true;
      if (PERF_BENCH) markChatOpening("newsWaitOver");
      revealOpened();
    }, NEWS_WAIT_MS);
    return () => clearTimeout(timer);
  }, [showList, knowsWhereToOpen, revealOpened]);
  useEffect(() => {
    if (!showList || rowsComplete) return;
    const timer = setTimeout(() => {
      rowsWaitOver.current = true;
      if (PERF_BENCH) markChatOpening("rowsWaitOver");
      revealOpened();
    }, ROWS_WAIT_MS);
    return () => clearTimeout(timer);
  }, [showList, rowsComplete, revealOpened]);
  // Opened at its end, it stays there while its rows finish drawing, until the person touches it or a row comes in: a
  // reply's buttons grow their row once their task or computer loads, and the list's gliding follow left the end under
  // a row that grew that much at once (a task's whole title, on Android). A frame on, once the list has placed the
  // grown row, and at once while still hidden. Not with a screen reader, which moves the list with no touch.
  const reader = useScreenReaderOn();
  const settling = useRef(true);
  useEffect(() => {
    if (!showList || reader) return;
    const state = listRef.current?.getState();
    if (!state) return;
    return state.listen("totalSize", () => {
      if (!revealing.current || !opensAtEnd.current || !settling.current || touched.get()) return;
      afterLayout(aimed, () => {
        if (touched.get() || (listRef.current?.getState().distanceFromEnd ?? 0) < 1) return;
        void listRef.current?.scrollToEnd(listPlaced.get() ? movement : scrollMotion(true));
      });
    });
  }, [showList, reader, listRef, touched, aimed, listPlaced, movement]);
  // A row that grew much at once at the end (a coding session's card loading, or asking) leaves that same follow short,
  // its answers under the dock: once the glide is over the end comes back, unless the person or the screen moved the
  // list meanwhile.
  const heldNow = useRef(readHold);
  heldNow.current = readHold;
  useEffect(() => {
    if (!showList || reader) return;
    const state = listRef.current?.getState();
    if (!state) return;
    let size: number | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = state.listen("totalSize", (now) => {
      const grew = size === null ? 0 : now - size;
      size = now;
      if (grew < GREW_AT_ONCE || !listPlaced.get() || !atEndRef.current) return;
      const target = aimed.current;
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (target !== aimed.current || heldNow.current || dragging.current) return;
        if ((listRef.current?.getState().distanceFromEnd ?? 0) >= 1) void listRef.current?.scrollToEnd(movement);
      }, GLIDE_OVER_MS);
    });
    return () => {
      stop();
      clearTimeout(timer);
    };
  }, [showList, reader, listRef, listPlaced, atEndRef, aimed, dragging, movement]);
  // The line at the top of the room under the bar, what came since right under it (sent to the top as is, it landed
  // under the bar, the line and the first new message hidden): with no glide before the conversation shows, gliding
  // once it does. The list stops following its end there, as when reading a long message from its top. The line is a
  // row this same render puts in: the list has it a frame or two on.
  const openAtLine = useCallback(
    (key: string) =>
      new Promise<void>((landed) => {
        letGo();
        setReadHold(true);
        const target = aimed.current;
        let frames = 0;
        const go = () => {
          if (aimed.current !== target) return landed();
          const list = listRef.current;
          const line = list?.getState().indexByKey(DIVIDER_KEY);
          if (list && line === undefined && ++frames < 4) {
            requestAnimationFrame(go);
            return;
          }
          const index = line ?? list?.getState().indexByKey(key);
          if (!list || index === undefined) {
            landed();
            return;
          }
          const viewOffset = band.current.top + BAND_GAP;
          const animated = listPlaced.get() && movement.animated;
          void list.scrollToIndex({ index, animated, viewPosition: 0, viewOffset }).finally(landed);
        };
        if (openingLine && key === openingKey) {
          const check = () => {
            if (aimed.current !== target) return landed();
            const state = listRef.current?.getState();
            const placed = state && dividerInPlace(openingLine, key, band.current.top + BAND_GAP, state);
            if (PERF_BENCH) noteChatOpeningValue("initialLine", placed ? 1 : 0);
            if (!placed) return go();
            setAtEnd(state.isFollowingEnd || state.isAtEnd);
            landed();
          };
          if (listReady.current) check();
          else checkInitialLine.current = check;
        } else {
          // After the render that turns following off, so the end doesn't pull it back down.
          requestAnimationFrame(go);
        }
      }),
    [aimed, letGo, band, listPlaced, listRef, movement, openingKey, openingLine, setAtEnd, setReadHold],
  );
  useEffect(() => {
    if (atReadDone.current || openFrom === undefined) return;
    if (openFrom === null) {
      atReadDone.current = true;
      if (PERF_BENCH) markChatOpening("atRead");
      revealOpened();
      return;
    }
    if (!showList || !top.data || rows.length === 0) return;
    const key = unreadKey(rows, list, openFrom, meId);
    // A page kept from an earlier visit has none of them: wait for the fresh one.
    atReadDone.current = Boolean(key) || !top.isFetching;
    if (PERF_BENCH && atReadDone.current) markChatOpening("atRead");
    if (!key) {
      if (openingKey && atReadDone.current) {
        setPlacedDivider(null);
        setReadHold(false);
      }
      revealOpened();
      return;
    }
    setPlacedDivider(key);
    // It showed without the line and is already in the person's hands: what came joins it as anything said while it is
    // open, under the line.
    if (listPlaced.get() && touched.get()) return;
    goingToLine.current = true;
    void openAtLine(key).then(() => {
      goingToLine.current = false;
      if (PERF_BENCH) markChatOpening("atLine");
      // All that came since fits above the dock: it opens at its end, and follows it. Left the few points short of it
      // where its line stood, it went there by itself a second later, as the rows above were measured.
      if (releaseAtEnd()) {
        fitsAtEnd.current = true;
        opensAtEnd.current = true;
        const short = (listRef.current?.getState().distanceFromEnd ?? 0) >= 1;
        if (short && listPlaced.get()) void listRef.current?.scrollToEnd(movement);
      }
      revealOpened();
    });
  }, [
    openFrom,
    openingKey,
    showList,
    top.data,
    top.isFetching,
    rows,
    list,
    meId,
    listPlaced,
    listRef,
    movement,
    openAtLine,
    releaseAtEnd,
    revealOpened,
    setPlacedDivider,
    setReadHold,
    touched,
  ]);

  // Opened with something unread that isn't at its end: a reply in a thread, one link under its root in the latest
  // page. That root comes into view, flashed, instead of an end with nothing new (as on the web). Once, with what
  // was unread on opening; never over a message the screen was asked to open at, nor when asked for its end.
  const openedUnread = useRef<{ count: number; at: string | null | undefined } | undefined>(undefined);
  if (openedUnread.current === undefined && (channel || dm))
    openedUnread.current = {
      count: unreadAtOpening,
      at: channel?.lastReadAt ?? dm?.lastReadAt,
    };
  const threadLanded = useRef(false);
  useEffect(() => {
    const opened = openedUnread.current;
    // The messages and the threads as the server has them now: lists kept from an earlier visit know nothing new.
    if (threadLanded.current || !opened || !showList || !top.isSuccess || top.isFetching) return;
    if (opened.count > 0 && (!channelThreads.isSuccess || channelThreads.isFetching)) return;
    threadLanded.current = true;
    if (opened.count === 0) return;
    const root = unreadThreadRootId(
      // The latest page alone: older pages kept from an earlier visit would let a long-read root qualify.
      (top.data ?? []).filter((m) => !m.threadId),
      // A thread made from a range has no root in the conversation (its marker stands there).
      (channelThreads.data?.threads ?? []).filter((x) => !x.context),
      opened.at,
      meId,
    );
    // It may already show and be in the person's hands: they stay where they are.
    if (!root || (listPlaced.get() && touched.get())) return;
    settling.current = false;
    seekQuietly(root);
  }, [
    showList,
    top.isSuccess,
    top.isFetching,
    channelThreads.isSuccess,
    channelThreads.isFetching,
    channelThreads.data,
    top.data,
    meId,
    listPlaced,
    seekQuietly,
    touched,
  ]);

  // ── Reading from the top ──
  // A message someone else wrote (an agent's reply, also while it streams, or a teammate's) taller than the room
  // between the bar and the box lands once with its first line under the bar, as on the web (`readingLanding`),
  // and the list stops following the end, so it reads top to bottom. Reaching the end, sending or the pill
  // follow again. Rows there when the conversation opens, and one arriving while the person reads above, never
  // move it, nor do the ones the server's fresh answer brings in just after it opens, written while the person was
  // away (`readFromTop`).
  const landedRef = useRef(new Set<string>());
  const readPrevRef = useRef<string[]>([]);
  useEffect(() => {
    const appended = appendedKeys(readPrevRef.current, rowKeys);
    readPrevRef.current = rowKeys;
    if (appended.length > 0) settling.current = false;
    if (appended.length === 0 || dragging.current) return;
    // Your own message goes to the end as always; what was waiting to be read before it no longer jumps.
    const next = readFromTop(scrollRows.slice(-appended.length), landedRef.current, openedAt.current);
    if (next !== undefined) toReadRef.current = next;
  }, [rowKeys, scrollRows, toReadRef, openedAt, dragging]);
  // Taller than the room it shows in (under the bar, over the dock and the keyboard). The list says the new size before
  // it measures the row (an estimate): a row not measured yet waits for its own size, never taken for a tall one.
  const checkReading = useCallback(() => {
    const key = toReadRef.current;
    if (!key) return;
    const room = roomNow();
    if (!room) return;
    const index = room.state.indexByKey(key);
    if (index === undefined) return;
    // Typed as always known; it is the measured size, and a row not measured yet has none.
    const size: number | undefined = room.state.sizeAtIndex(index);
    if (size === undefined || size <= room.height - BAND_GAP) return;
    toReadRef.current = null;
    landedRef.current.add(key);
    if (!atEndRef.current) return;
    setReadHold(true);
    // After the render that turns following off, so the end doesn't pull it back down.
    afterLayout(aimed, () => {
      const current = listRef.current?.getState().indexByKey(key);
      if (current === undefined) return;
      const viewOffset = band.current.top + BAND_GAP;
      void listRef.current?.scrollToIndex({ index: current, ...movement, viewPosition: 0, viewOffset });
    });
  }, [aimed, roomNow, atEndRef, band, listRef, movement, setReadHold, toReadRef]);
  useEffect(() => {
    if (!showList) return;
    const state = listRef.current?.getState();
    if (!state) return;
    return state.listen("totalSize", checkReading);
  }, [showList, checkReading, listRef]);
  // A reply is judged against the room it landed in. One that fit with the keyboard down is never judged again over
  // the keyboard: a row changing size while the person types pulled the conversation up to that old reply's first line.
  useEffect(() => {
    const shown = KeyboardEvents.addListener("keyboardWillShow", () => {
      toReadRef.current = null;
    });
    return () => shown.remove();
  }, [toReadRef]);
  // Rows growing or shrinking (a reply streaming, a card opening) move the waiting requests' cards and the live rows.
  useEffect(() => {
    if (!showList) return;
    const state = listRef.current?.getState();
    if (!state) return;
    return state.listen("totalSize", watchList);
  }, [showList, watchList, listRef]);

  return {
    isPlaced: listPlaced.get,
    listFade,
    listFrame,
    listScroll,
    listShown,
    onListReady,
    onListScroll,
    openingLine,
    peekAgentId,
    placed,
    pull,
    watchList,
  };
}

export type ListPlacement = ReturnType<typeof useListPlacement>;

/**
 * The conversation's list in its frame: the rows, their contexts, the floating date, and the list's reach, which grows
 * once it shows and the push has ended. Drawn with the conversation; its reach, growing, redraws it alone.
 */
export function ChatList({
  openingSize,
  openingLine,
  when,
  dir,
  meId,
  canMission,
  canReply,
  flashId,
  channelId,
  orgId,
  connectInline,
  hands,
  offerAt,
  consultFolds,
  isFresh,
  isThread,
  linkThreads,
  replying,
  quiet,
  rhythm,
  seenBy,
  seenId,
  walled,
  markAt,
  receipt,
  receiptId,
  receipts,
  atStart,
  startCover,
  headerHeight,
  keyboardDragSettled,
  keyboardDragStarted,
  dmAgent,
  fetchOlder,
  loadingOlder,
  olderFailed,
  rightHand,
  setupIntro,
  waveFrom,
  dragging,
  takeOver,
  movement,
  glide,
  releaseAtEnd,
  openPinsHere,
  goToPinHere,
  pins,
  stickers,
  focused,
  placed,
  settled,
  listFade,
  listFrame,
  watchList,
  rightHandId,
  dm,
  thread,
  jumpToMessage,
  rowLook,
  stoppedRuns,
  stopsMoved,
  openedMessages,
  workLine,
  timePull,
  timePan,
  attachList,
  listRef,
  listScroll,
  shownRows,
  readHold,
  far,
  gap,
  freeze,
  onListReady,
  loadOlder,
  loadNewer,
  onListScroll,
  lift,
  listEnd,
  listFloor,
  listPad,
  hasPin,
  topEdge,
}: Pick<
  ChatData,
  | "isThread"
  | "linkThreads"
  | "replying"
  | "quiet"
  | "rhythm"
  | "seenBy"
  | "seenId"
  | "walled"
  | "dmAgent"
  | "fetchOlder"
  | "loadingOlder"
  | "olderFailed"
  | "rightHand"
  | "setupIntro"
  | "waveFrom"
  | "rightHandId"
  | "dm"
  | "thread"
  | "rowLook"
  | "focused"
  | "gap"
  | "loadOlder"
  | "loadNewer"
> &
  Pick<ChatRows, "consultFolds" | "stoppedRuns" | "stopsMoved"> &
  Pick<
    FollowEnd,
    | "isFresh"
    | "dragging"
    | "movement"
    | "glide"
    | "releaseAtEnd"
    | "listRef"
    | "openedMessages"
    | "timePull"
    | "timePan"
    | "shownRows"
    | "readHold"
    | "far"
  > &
  Pick<KeepPlace, "stickers" | "freeze" | "takeOver"> &
  Pick<ConversationActions, "canMission" | "canReply" | "flashId" | "jumpToMessage"> &
  Pick<
    ListPlacement,
    "placed" | "listFade" | "listFrame" | "watchList" | "listScroll" | "onListReady" | "onListScroll" | "openingLine"
  > &
  Pick<RowReceipts, "markAt" | "receipt" | "receiptId" | "receipts"> & {
    when: ReturnType<typeof useWhen>;
    dir: Directory;
    meId: string | null;
    channelId: string;
    orgId: string;
    connectInline: boolean;
    hands: RowHands;
    offerAt: string | null;
    atStart: boolean;
    /** At its start, before the pins: a personal workspace's group conversation's cover (`GroupCover`, ADR 0159). */
    startCover?: ReactNode;
    headerHeight: number;
    keyboardDragStarted: () => void;
    keyboardDragSettled: () => void;
    openPinsHere: () => void;
    goToPinHere: (pin: MessagePin) => void;
    pins: MessagePin[];
    settled: boolean;
    workLine: WorkLine | null;
    openingSize: ListBox | null;
    attachList: (list: LegendListRef | null) => void;
    lift: number;
    listEnd: SharedValue<number>;
    listFloor: SharedValue<number>;
    listPad: ComponentProps<typeof ConversationList>["contentContainerStyle"];
    hasPin: boolean;
    /** What lies over the conversation under its floating day: the soft edge under the header (`EdgeBlur`). */
    topEdge?: ReactNode;
  }) {
  // Measuring builds only: the list's own first render, one of the opening's moments, and the end of the task that
  // drew its first rows with it (placing itself, the list draws and measures them before that task ends: `perf-bench`).
  useState(() => {
    if (!PERF_BENCH) return;
    markChatOpening("list");
    setTimeout(() => markChatOpening("listTask"), 0);
  });
  const { t, language, fontScale } = useRowEnv();
  const [estimatedItemSize] = useState(() =>
    openingRowSize(shownRows, openingSize, fontScale, rowLook, openingLine?.index),
  );
  if (PERF_BENCH) noteChatOpeningValue("estimatedItemSize", estimatedItemSize);
  const c = useColors();
  // Once placed, the list draws a screen's height of rows past each edge of what shows (half again more ahead of the
  // scroll): a row mounts and measures itself out of sight, never under the person's eyes as they fling. While it
  // opens, only `OPEN_DRAW_DISTANCE`: opening at its end, the list takes its whole reach at once, and two screens of
  // rows were drawn before the first showed. It grows there a step at a time once the push has ended (`reachStep`).
  // Taken at once as it was placed, the list's next pass, often the first scroll, mounted two screens of rows: the list
  // reads a new reach only on its next pass, and our patch (`patches/@legendapp%2Flist@3.9.2.patch`) makes it reach
  // the rows a moment later through its own widening, so each step mounts its rows in that idle moment. The list widens
  // by itself only up to the reach it is given, as soon as it is placed (the push still running): the steps that wait
  // for the push's end and an idle moment stay ours.
  const { height: windowHeight } = useWindowDimensions();
  // The list's reach once it shows and the push has ended: one step per idle moment up to a screen's height
  // (`reachOf`). A drag before it is there takes it there at once (`onDragStart`), so a fling never outruns the rows.
  const [reachStep, setReachStep] = useState(0);
  // Resting at its end as it opens, the conversation measures the rows its reach takes in just after the push, on both
  // systems. Keep the last bubble still as those estimates become real sizes, also where it opened at the "Novas" line
  // with all that is new in sight: followed with a glide, it drifted by their difference a second after it showed. Only
  // remember its key.
  const last = shownRows.at(-1)?.key;
  const [firstEnd] = useState(last);
  const lastStep = firstEnd === undefined ? REACH_LAST : REACH_SETTLED;
  const placing = placingEnd(reachStep, firstEnd, last, glide);
  useEffect(() => {
    if (!placed || !settled || reachStep >= lastStep) return;
    return whenIdle(() => setReachStep((step) => Math.min(lastStep, step + 1)));
  }, [placed, settled, reachStep, lastStep]);
  // Only warm the rows around the reader, after the push or a drag has finished. A fling cancels the idle work
  // scheduled by the end of its drag before it can run.
  const names = useRowNamesComputers();
  const myHandle = useRowMyHandle();
  const firstVisible = useRef<number | undefined>(undefined);
  const cancelPreparation = useRef<(() => void) | undefined>(undefined);
  const pausePreparation = useCallback(() => {
    cancelPreparation.current?.();
    cancelPreparation.current = undefined;
  }, []);
  const prepare = useCallback(() => {
    pausePreparation();
    if (!placed || !settled || !focused || dragging.current) return;
    cancelPreparation.current = prepareRows(
      shownRows,
      { t, language, names, myHandle },
      whenIdle,
      () => firstVisible.current,
    );
  }, [pausePreparation, placed, settled, focused, dragging, shownRows, t, language, names, myHandle]);
  const resumePreparation = useLatest(prepare);
  useEffect(() => {
    prepare();
    return pausePreparation;
  }, [prepare, pausePreparation]);
  // The floating date: the day at the top of what is in view, shown while the person drags or flings the list. Read by
  // the pill alone (`DayPill`): a day reaching the top drew the whole conversation again.
  const [topDay] = useState(() => createValueStore<string | null>(null));
  const dayShown = useSharedValue(0);
  const dayTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const hideDay = useCallback(() => {
    clearTimeout(dayTimer.current);
    dayTimer.current = setTimeout(() => {
      dayShown.value = withTiming(0, { duration: 300 });
    }, DATE_PILL_IDLE_MS);
  }, [dayShown]);
  const showDay = useCallback(() => {
    clearTimeout(dayTimer.current);
    dayShown.value = withTiming(1, { duration: 120 });
  }, [dayShown]);
  useEffect(() => () => clearTimeout(dayTimer.current), []);
  const onViewable = useCallback<NonNullable<OnViewableItemsChanged<Row>>>(
    ({ viewableItems }) => {
      if (viewableItems.length) {
        let first = Infinity;
        for (const row of viewableItems) first = Math.min(first, row.index);
        firstVisible.current = first;
      }
      stickers.setOnScreen(stickerRowsOnScreen(viewableItems));
      topDay.set(dayInView(viewableItems, topDay.get()));
    },
    [stickers, topDay],
  );
  const page = isPage(rowLook.style);
  // A day's line in the list: faint words, or over a background a glass plate they read on (as the floating date's).
  const dayLine = useCallback(
    (words: string, { at = false, day }: { at?: boolean; day?: string } = {}) => {
      // A time line (`at`): regular weight, with a little more air above and under it. On a page every one of them
      // heads what follows: the most air on it, less under it, the day itself in semibold.
      const room = page
        ? { marginTop: PAGE_DAY.above, marginBottom: PAGE_DAY.under - rhythm.turn }
        : { marginTop: rhythm.turn + (at ? TIME_LINE_AIR : 0), marginBottom: at ? TIME_LINE_AIR : 0 };
      const said = page && day ? <DayWords words={words} day={day} /> : words;
      return walled ? (
        <View style={[styles.dayPlate, room, { backgroundColor: c.glass, borderColor: c.line2 }]}>
          <Text variant="footnote" tone="muted" style={[styles.dayOn, at && styles.dayAt]}>
            {said}
          </Text>
        </View>
      ) : (
        <Text variant="footnote" tone={page ? "muted" : "faint"} style={[styles.day, room, at && styles.dayAt]}>
          {said}
        </Text>
      );
    },
    [walled, page, rhythm.turn, c.glass, c.line2],
  );
  // The browser's and the picture's rows: one style object while the inset and the rhythm hold.
  const cardRow = useMemo(
    () => [{ paddingLeft: quiet, paddingRight: page ? PAGE_X : SPACE[4], marginTop: rhythm.turn }],
    [quiet, page, rhythm.turn],
  );
  // Mine at the end of a page: only that row says its time and who saw it, so only it is told.
  const tailKey = useMemo(() => (page ? tailKeyOf(shownRows) : null), [page, shownRows]);
  // The working line after the last row, as it leaves (`WorkFooter`).
  const lineEnd = useMemo<LineEnd>(
    () => ({
      face: createLineFace(),
      length: () => listRef.current?.getState().contentLength ?? 0,
      onRows: (run) => listRef.current?.getState().listen("totalSize", run) ?? (() => {}),
      pass: (room, there) => {
        if (dragging.current) {
          there();
          return () => {};
        }
        return passRoom(room, {
          over: () => listRef.current?.getState().scroll,
          gap: () => listRef.current?.getState().distanceFromEnd,
          go: () => {
            const at = listRef.current?.getState();
            if (at) listScroll.current?.scrollTo({ y: at.scroll + at.distanceFromEnd - room, animated: true });
          },
          there,
        });
      },
    }),
    [listRef, listScroll, dragging],
  );
  // On a page that names who speaks, a reply starts with the face its working line had, in the same place.
  const sameFace = page && rowLook.faces && rowLook.names;
  // Where the rows go under the bar: into the page's colour, or cut there where nothing of the kind is over them.
  const edge = useLatest(async () => {
    const frame = await windowBox(listFrame.current);
    return frame && { at: frame.y + (hasPin ? 0 : headerHeight), reach: topEdge && !walled ? UNDER_BAR_FADE : 0 };
  });
  const toEnd = useLatest(() => {
    const at = listRef.current?.getState();
    const holds = at && (at.isFollowingEnd || at.isAtEnd) && followAtEnd(movement, readHold, gap, placing) !== false;
    return holds ? at.distanceFromEnd : null;
  });
  const held = useMemo<HoldList>(() => ({ edge, toEnd }), [edge, toEnd]);
  const listGlide = useListGlide(listScroll);

  const renderItem = useCallback(
    ({ item }: { item: Row }) => {
      switch (item.kind) {
        case "day": {
          const day = when.day(item.iso);
          return item.at
            ? dayLine(t("mobile.chat.dayAt", { day, time: when.time(item.iso) }), { at: true, day })
            : dayLine(day);
        }
        case "marker":
          return dayLine(item.text);
        case "origin":
          return <FileOrigin artifactId={item.artifactId} kind={item.fileKind} />;
        case "codeOrigin":
          return <CodeOrigin sessionId={item.sessionId} />;
        case "codingRequest":
          return <MessageRow message={item.message} grouped={false} meId={meId} readOnly inThread />;
        case "codingProgress":
          return (
            <View style={[cardRow, styles.codingProgress]} accessibilityLiveRegion="polite">
              <SessionLogo app={item.app} />
              <Text variant="footnote" tone="muted" style={{ flexShrink: 1 }}>
                {item.text}
              </Text>
            </View>
          );
        case "wait":
          return <QueueWaitRow channelId={channelId} wait={item.wait} />;
        case "unseen":
          return <UnseenLine />;
        case "browser": {
          return (
            <Animated.View entering={isFresh(item.key) ? ENTER : undefined} style={cardRow}>
              {item.run ? (
                <BrowserRunCard run={item.run} />
              ) : item.handoff ? (
                <BrowserCard agentId={item.handoff.agentId} handoff={item.handoff} />
              ) : (
                <BrowserCard agentId={item.captcha.agentId} runId={item.captcha.runId} />
              )}
            </Animated.View>
          );
        }
        case "image":
          return (
            <Animated.View entering={isFresh(item.key) ? ENTER : undefined} style={cardRow}>
              <ImageMaking color={agentLook(dir.agentById.get(item.run.agentId)).color} />
            </Animated.View>
          );
        case "message":
          // A consulted agent's words no message of its asker quotes: its question's pair row in their place.
          if (item.standIn)
            return (
              <View style={{ marginTop: item.afterLine ? rhythm.part : rhythm.turn }}>
                <ConsultPairRow
                  askerId={item.standIn.agentId}
                  channelId={item.message.channelId}
                  items={[item.standIn]}
                />
              </View>
            );
          // What reached an agent's conversation (a routine's report, another agent's answer) and a routine
          // that ran in the background: quiet lines, never a person's or the agent's own voice.
          if (isEventLine(item.message.meta))
            return (
              <EventLine
                message={item.message}
                fold={consultFolds.get(item.message.id)}
                talk={item.talk}
                gap={item.afterLine ? rhythm.part : rhythm.turn}
                canWrite={canReply}
              />
            );
          // An agent took an issue made from this conversation: one quiet line, not a voice.
          if (issueTakenOf(item.message.meta))
            return <IssueTakenLine message={item.message} gap={item.afterLine ? rhythm.part : rhythm.turn} />;
          // Handed only what is its own (the rest is the same for every row): a receipt or a lit row redraws one row.
          return (
            <ChatMessage
              item={item}
              fresh={
                isFresh(item.key) && !(sameFace && !item.grouped && lineEnd.face.has(item.message.author.id ?? null))
              }
              lit={item.message.id === flashId}
              isThread={isThread}
              meId={meId}
              canReply={canReply}
              canMission={canMission}
              thread={isThread ? undefined : linkThreads.get(item.message.id)}
              replying={replying.get(item.message.id)?.join(",")}
              menuThread={linkThreads.get(item.message.threadId ?? item.message.id)}
              aboveThread={
                item.above && !isThread ? linkThreads.has(item.above.id) || replying.has(item.above.id) : false
              }
              markReceipt={item.message.id === markAt ? receipt : undefined}
              seenBy={item.message.id === seenId ? seenBy : undefined}
              tail={item.key === tailKey}
              fanReceipt={receipts[item.message.id]}
              line={item.message.id === receiptId}
              lineReceipt={item.message.id === receiptId ? receipt : undefined}
              connectInline={connectInline}
              offer={item.message.id === offerAt}
              list={held}
              hands={hands}
            />
          );
      }
    },
    [
      t,
      when,
      rhythm,
      cardRow,
      meId,
      isThread,
      channelId,
      isFresh,
      sameFace,
      lineEnd,
      receiptId,
      receipt,
      markAt,
      seenId,
      seenBy,
      tailKey,
      connectInline,
      consultFolds,
      flashId,
      receipts,
      canReply,
      canMission,
      linkThreads,
      replying,
      offerAt,
      held,
      hands,
      dir,
      dayLine,
    ],
  );

  // The rows' version for the list: it draws its mounted rows again only when this number moves, which it does when
  // what they are handed beyond their message changes (`renderItem`'s dependencies: a thread's link loading after it,
  // a receipt, the lit row), never with an agent's step.
  const rowsVersion = useVersionOf(renderItem);

  // ── The list's own props ──
  // The list is drawn again only when what it is handed changes (`ConversationList`): someone typing, a presence, an
  // agent's step redraw the screen many times a minute and leave it alone. So nothing it is handed is made anew there.
  const listIndicator = useMemo(() => ({ top: headerHeight }), [headerHeight]);
  // The idle faces hold still while the conversation moves (their frames share the thread that places its rows); an
  // agent at work keeps moving, its face and its aura.
  const still = useStillWhileScrolling();
  const onDragStart = useCallback(() => {
    dragging.current = true;
    setReachStep(lastStep);
    still.hold();
    showDay();
    takeOver();
    pausePreparation();
    // The keys may follow the finger now: the list keeps its room until the move that ends the drag.
    keyboardDragStarted();
  }, [showDay, still, keyboardDragStarted, dragging, takeOver, pausePreparation, lastStep]);
  const letGoAt = useRef(Number.NEGATIVE_INFINITY);
  const onGlide = useCallback(() => {
    still.hold();
    pausePreparation();
    if (!isFling(performance.now(), letGoAt.current)) return;
    showDay();
    dragging.current = true;
  }, [showDay, still, dragging, pausePreparation]);
  const onScrollSettled = useCallback(() => {
    still.settle();
    releaseAtEnd();
    hideDay();
    dragging.current = false;
    keyboardDragSettled();
    resumePreparation();
  }, [releaseAtEnd, hideDay, still, dragging, keyboardDragSettled, resumePreparation]);
  const onDragEnd = useCallback(() => {
    letGoAt.current = performance.now();
    onScrollSettled();
  }, [onScrollSettled]);
  // A push can detach the list during a fling without delivering its final scroll event. Release the shared
  // animation clock and the keyboard here too. Coming back should resume preparation at the same reading position.
  useEffect(() => {
    if (focused) return;
    still.settle();
    clearTimeout(dayTimer.current);
    dayShown.value = 0;
    if (dragging.current) {
      dragging.current = false;
      keyboardDragSettled();
    }
  }, [focused, still, dragging, keyboardDragSettled, dayShown]);
  // Before the conversation's start: the older pages' row (a spinner while one loads, the way to ask again when one
  // didn't). At its start, once it is loaded: the pinned messages (pulling down past the first message reveals them),
  // then the right hand's greeting or a new agent's checklist.
  const listHeader = useMemo(
    () => (
      <>
        {chatScrollAnchor}
        {!atStart ? (
          <OlderRow loading={loadingOlder} failed={olderFailed} onRetry={fetchOlder} />
        ) : startCover || pins.length > 0 || (dmAgent && (rightHand || setupIntro)) ? (
          <>
            {startCover ?? null}
            {pins.length > 0 ? <PinnedLines pins={pins} onOpen={openPinsHere} onPick={goToPinHere} /> : null}
            {dmAgent && rightHand ? (
              <RightHandIntro agent={dmAgent} channelId={channelId} waveFrom={waveFrom} />
            ) : dmAgent && setupIntro ? (
              <AgentSetupIntro agent={dmAgent} channelId={channelId} />
            ) : null}
          </>
        ) : (
          // The older pages' row keeps its room once the start is reached: taking it out moved every message up as the
          // last page came in.
          <View style={styles.older} />
        )}
      </>
    ),
    [
      atStart,
      startCover,
      loadingOlder,
      olderFailed,
      fetchOlder,
      pins,
      dmAgent,
      rightHand,
      setupIntro,
      channelId,
      openPinsHere,
      goToPinHere,
      waveFrom,
    ],
  );
  return (
    <Animated.View style={[styles.grow, listFade]}>
      {/* The list's frame, where the waiting requests' cards are measured from (never flattened away). */}
      <View ref={listFrame} collapsable={false} style={styles.grow} onLayout={watchList}>
        {/* The right hand's cards here show the place its work in this conversation is on. */}
        <ConversationSeat
          orgId={orgId}
          channelId={channelId}
          rightHandId={rightHandId}
          dm={Boolean(dm) || thread.data?.channelKind === "dm"}
        >
          <StickerStageContext.Provider value={stickers}>
            <JumpToMessageContext.Provider value={jumpToMessage}>
              <RowLookContext.Provider value={rowLook}>
                <StoppedRunsContext.Provider value={stoppedRuns}>
                  <StopsMovedOnContext.Provider value={stopsMoved}>
                    <OpenedMessagesContext.Provider value={openedMessages}>
                      <WorkLineContext.Provider value={workLine}>
                        <FooterAwayContext.Provider value={far}>
                          <LineEndContext.Provider value={lineEnd}>
                            <SwipeTimeFrame pull={timePull} gesture={timePan}>
                              <ListGlide.Provider value={listGlide}>
                                <ConversationList
                                  ref={attachList}
                                  refScrollView={listScroll}
                                  style={styles.grow}
                                  data={shownRows}
                                  keyExtractor={rowKey}
                                  getItemType={rowType}
                                  renderItem={renderItem}
                                  // The list redraws mounted rows only when this changes (`rowsVersion`).
                                  extraData={rowsVersion}
                                  estimatedItemSize={estimatedItemSize}
                                  // Start with the viewport we already measured. Placement still waits for onReady
                                  // and the read position, so the list never shows the estimated scroll offset.
                                  {...(openingSize ? { showImmediately: true, estimatedListSize: openingSize } : {})}
                                  drawDistance={reachOf(reachStep, windowHeight)}
                                  // Start at the unread line when it is known. Short conversations still sit at the bottom.
                                  {...(openingLine
                                    ? { initialScrollIndex: openingLine }
                                    : { initialScrollAtEnd: true })}
                                  alignItemsAtEnd
                                  // New messages, a reply growing word by word and the working line (the footer,
                                  // whose size the list follows too) keep the end in view, but only while the
                                  // person is near it, and never while newer messages wait to load under one
                                  // opened far up (`gap`).
                                  maintainScrollAtEnd={followAtEnd(movement, readHold, gap, placing)}
                                  maintainScrollAtEndThreshold={STICK_TO_END_THRESHOLD}
                                  // Older pages above and rows changing size keep what is on screen still.
                                  maintainVisibleContentPosition
                                  // Our own insets, never the system's (the keyboard library's advice for chat
                                  // lists): the bar's room is the content's top padding, the indicator kept below
                                  // the bar.
                                  contentInsetAdjustmentBehavior="never"
                                  automaticallyAdjustContentInsets={false}
                                  scrollIndicatorInsets={listIndicator}
                                  showsVerticalScrollIndicator={showsBar(Platform.OS, reachStep)}
                                  // Still while a sheet or the agent's computer covers the conversation.
                                  freeze={freeze}
                                  onReady={onListReady}
                                  onStartReached={loadOlder}
                                  onEndReached={gap ? loadNewer : undefined}
                                  // A look at the waiting requests' cards and the live rows, once a frame and only
                                  // while there is one.
                                  onScroll={onListScroll}
                                  onViewableItemsChanged={onViewable}
                                  viewabilityConfig={STICKER_VIEW}
                                  onScrollBeginDrag={onDragStart}
                                  onScrollEndDrag={onDragEnd}
                                  onMomentumScrollBegin={onGlide}
                                  onMomentumScrollEnd={onScrollSettled}
                                  onStartReachedThreshold={PAGE_AHEAD_SCREENS}
                                  onEndReachedThreshold={PAGE_AHEAD_SCREENS}
                                  keyboardDismissMode="interactive"
                                  keyboardShouldPersistTaps="handled"
                                  keyboardOffset={lift}
                                  // The dock's height (the connection, a request out of view, the reply bar) and
                                  // the keyboard move the conversation only at its end. Above it nothing moves:
                                  // with the library's default the words being read shifted each time the dock
                                  // changed, under the person's finger.
                                  keyboardLiftBehavior="whenAtEnd"
                                  contentInsetEndAdjustment={listEnd}
                                  // The most of the room a change goes in under, when it must move nothing by itself.
                                  blankSpace={listFloor}
                                  contentContainerStyle={listPad}
                                  ListHeaderComponent={listHeader}
                                  ListFooterComponent={WORK_FOOTER}
                                />
                              </ListGlide.Provider>
                            </SwipeTimeFrame>
                          </LineEndContext.Provider>
                        </FooterAwayContext.Provider>
                      </WorkLineContext.Provider>
                    </OpenedMessagesContext.Provider>
                  </StopsMovedOnContext.Provider>
                </StoppedRunsContext.Provider>
              </RowLookContext.Provider>
            </JumpToMessageContext.Provider>
          </StickerStageContext.Provider>
        </ConversationSeat>
        {topEdge ?? null}
        <DayPill day={topDay} shown={dayShown} top={hasPin ? 8 : headerHeight + 8} />
      </View>
    </Animated.View>
  );
}

/**
 * Above the oldest loaded message while older ones exist: a small spinner while a page loads, and when one didn't come,
 * what happened with "Try again" (`RetryLine`). Waiting or loading it keeps one height, so a page starting to load
 * never moves the conversation.
 */
function OlderRow({ loading, failed, onRetry }: { loading: boolean; failed: boolean; onRetry: () => void }) {
  const { t } = useRowEnv();
  const c = useColors();
  if (failed && !loading) return <RetryLine onRetry={onRetry} />;
  return (
    <View style={styles.older}>
      {loading ? (
        <ActivityIndicator size="small" color={c.muted} accessibilityLabel={t("common.loadingMessages")} />
      ) : null}
    </View>
  );
}

/** A day and what follows it on a page's line ("Today 15:35"): the day in semibold, the time after it as it is. */
function DayWords({ words, day }: { words: string; day: string }) {
  const at = words.indexOf(day);
  if (at < 0) return <>{words}</>;
  return (
    <>
      {words.slice(0, at)}
      <RNText style={styles.dayName}>{day}</RNText>
      {words.slice(at + day.length)}
    </>
  );
}

/** "Novas": before the first message that arrived while the person read above, until they leave the conversation. */
const UnseenLine = memo(function UnseenLine() {
  const { t } = useRowEnv();
  const rhythm = useRhythm();
  const page = useIsPage();
  const c = useColors();
  return (
    <View
      style={[styles.unseen, { marginTop: rhythm.turn, marginHorizontal: page ? PAGE_X : SPACE[4] }]}
      accessibilityRole="text"
    >
      <Text variant="caption" style={[styles.unseenText, { color: c.agent }]}>
        {t("mobile.chat.unseen.divider")}
      </Text>
      <View style={[styles.unseenRule, { backgroundColor: c.agent }]} />
    </View>
  );
});

/** A number that moves each time `value` is another one (by identity): what a list compares to redraw its rows. */
function useVersionOf(value: unknown): number {
  const seen = useRef({ value, version: 0 });
  if (seen.current.value !== value) seen.current = { value, version: seen.current.version + 1 };
  return seen.current.version;
}

/** The floating date (`DatePill`) with the day at the top of the list, which it reads itself. */
function DayPill({ day, ...pill }: Omit<ComponentProps<typeof DatePill>, "day"> & { day: ValueStore<string | null> }) {
  return <DatePill day={useValueOf(day)} {...pill} />;
}

const styles = StyleSheet.create({
  // Under the agent's words, like a card on its message.
  codingProgress: { flexDirection: "row", alignItems: "center", gap: SPACE[2] },
  grow: { flex: 1 },
  day: { alignSelf: "center", textAlign: "center", fontWeight: "600" },
  dayAt: { fontWeight: "400" },
  // Raw text inside the line's own: Material's medium on Android, which the kit's text says for itself only.
  dayName: { fontWeight: weightOn(os, weights.semibold) },
  // A day's line over a background: a small glass plate (as the design's).
  dayPlate: {
    alignSelf: "center",
    paddingHorizontal: 11,
    paddingVertical: 5,
    borderRadius: 11,
    borderWidth: StyleSheet.hairlineWidth,
  },
  dayOn: { textAlign: "center", fontWeight: "600" },
  older: { height: OLDER_ROW, alignItems: "center", justifyContent: "center" },
  unseen: { flexDirection: "row", alignItems: "center", gap: 10 },
  unseenText: { fontWeight: "700" },
  unseenRule: { flex: 1, height: StyleSheet.hairlineWidth * 2, opacity: 0.45 },
});
