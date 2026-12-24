import { isMediaKind, type Message, useAiStatus, useApi, useCodeSession } from "@agenteschat/client";
import { dockRequestsOf } from "@agenteschat/client/lib/chat-look";
import { questionWorkTitle, workIsOver, worksBelow } from "@agenteschat/client/lib/long-work";
import { pinsIn } from "@agenteschat/client/lib/pins";
import { CodeConversation } from "@agenteschat/client/lib/work-context";
import type { LegendListRef } from "@legendapp/list/react-native";
import { useQueryClient } from "@tanstack/react-query";
import { LinearGradient } from "expo-linear-gradient";
import { HeaderHeightContext } from "expo-router/react-navigation";
import {
  type ComponentRef,
  startTransition,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { Dimensions, type LayoutChangeEvent, Platform, ScrollView, StyleSheet, View } from "react-native";
import { useReanimatedKeyboardAnimation } from "react-native-keyboard-controller";
import { useAnimatedStyle, useDerivedValue, useSharedValue } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { startChatOpen } from "@/lib/perf";
import { markChatOpening, markChatOpeningAfter, noteChatScreen, PERF_BENCH } from "@/lib/perf-bench";
import { holdOpenConversation } from "@/lib/push";
import { hydrateSavedChat } from "@/lib/snapshot";
import { useOrg } from "@/providers/org";
import { usePush } from "@/providers/push";
import { EmptyState, useToast } from "@/ui";
import { COMPOSER_FIELD, createComposerFloat } from "@/ui/Composer";
import { ChatEdgeScope, EdgeBlur } from "@/ui/EdgeBlur";
import { usePane } from "@/ui/pane";
import { ToastAnchorInView } from "@/ui/Toast";
import { AgentSetupIntro } from "../agents/setup/SetupCard";
import { OpenHandoffProvider } from "../browser/open";
import { useCallStrip } from "../calls/entry";
import { CodePlanCard } from "../coding/PlanCard";
import { messageTalkFile, openFileTalkOf } from "../live-files/talk/hooks";
import { MissionCardView } from "../missions/cards";
import { isOpenMission } from "../missions/logic";
import { RightHandIntro } from "../right-hand/Intro";
import { TeamFlight } from "../right-hand/TeamFlight";
import { FirstUse } from "../shared/FirstUse";
import { useColors, useDirectory, useMeId, useMyHandle, useOrgId, useWhen } from "../shared/hooks";
import { FocusLive } from "../shared/parts";
import { SheetHostProvider, useSheet } from "../shared/SheetHost";
import { MAX_PENDING } from "./AttachmentStrip";
import { AskStore } from "./ask-store";
import { AskProbes, AskStoreProvider, useAwayAsk } from "./asks";
import { AttachPanel } from "./attach/AttachPanel";
import { ChannelHello } from "./ChannelHello";
import { ChatSkeleton } from "./ChatSkeleton";
import { ChatWallpaper, WallpaperBand } from "./ChatWallpaper";
import { takeComposerRequest, useComposerRequest } from "./composer-request";
import { LIST_END_AIR, openingDockHeight, rememberDockHeight } from "./dock-height";
import { FirstDay } from "./FirstDay";
import { GroupCover, useGroupConversation } from "./GroupCover";
import { useListEnd } from "./list-end";
import { replyTalkFile } from "./logic";
import { endsOnNoAiCard, noAiBanner } from "./no-ai-banner";
import { placeKey, placeMessage, takeHandedPlace, useReadingPlace } from "./reading-place";
import { ConversationRowData } from "./row-data";
import { ChatDock } from "./screen/ChatDock";
import { ChatHeader, useChatTitle } from "./screen/ChatHeader";
import { ChatList, useListPlacement } from "./screen/ChatList";
import type { RowHands } from "./screen/ChatMessage";
import { DOCK_SIDE, JUMP_END } from "./screen/constants";
import { useLatest, useTurnEndTap } from "./screen/hooks";
import { useSettled } from "./screen/opening";
import { ChannelGreeting, DockGestureArea, DockRoom, OpeningMark, ReadMark } from "./screen/parts";
import { firstListFrame, initialListFrame } from "./screen/reach";
import { threadPageLoading } from "./screen/rows";
import { useChatData } from "./screen/useChatData";
import { useChatRows, useRowReceipts } from "./screen/useChatRows";
import { useChatSend } from "./screen/useChatSend";
import { useConversationActions } from "./screen/useConversationActions";
import { useFollowEnd } from "./screen/useFollowEnd";
import { useKeepPlace } from "./screen/useKeepPlace";
import { headerFade, LIST_TOP_GAP, nameDropOf } from "./screen/who-logic";
import { HereReturns, type WorkLine } from "./screen/work-line";
import { afterLayout } from "./scroll";
import { ThreadLanding, useMarkThreadOpen } from "./thread-open";
import { withOpacity } from "./turn";
import { WorkingRunsContext } from "./WorkLine";

/** How far from its end a list that follows it may rest (rounding) before it is taken there. */
const END_SLACK = 2;
/** The composer's safe-area padding hides behind the open keyboard; this much stays between them. */
const KEYBOARD_GAP = 8;
/**
 * At rest (no keyboard) the capsule floats this much narrower on each side, and opens to `DOCK_SIDE` with the keyboard,
 * frame by frame on its progress (so dragging the keyboard down closes it back too).
 */
const DOCK_REST = 16;
/** The composer's box over its field (`ChatDock`'s `composer`): part of the gap from the list's end to the field. */
const DOCK_TOP = 6;
/** The dock with a one-line field and nothing over it, above its bottom padding: the box's top and the field. */
const DOCK_LINE = DOCK_TOP + COMPOSER_FIELD;
/** The notifications line was shown and answered here: it doesn't come back on this screen. */
const OFFER_DONE = "done";
/** Even if a layout never reaches us, let the list measure itself after this long (ms). */
const LIST_UP_MAX_MS = 120;
/**
 * The native Android bar has its own space above the list. In a split pane the bar still floats over
 * its own band. On iOS the conversation fades under the clear header.
 */
const OPAQUE_BAR = Platform.OS === "android";
const ANDROID = Platform.OS === "android";

/** The window's size: what an iPhone's pushed conversation fills, its bar clear over it. */
const windowSize = () => {
  const { width, height } = Dimensions.get("window");
  return { width, height };
};

/**
 * A conversation: a channel, a DM, a thread or a mission's thread (`threadId`). `handoffId`: a request
 * for help a push or the inbox opened it for (its card opens in place, in control). A file's conversation (ADR 0208)
 * is one of these, pushed over the file at its root.
 */
export function ChatScreen({
  channelId,
  threadId,
  handoffId,
  focusId,
  openAtEnd = false,
  pushed = false,
}: {
  channelId: string;
  threadId?: string | null;
  handoffId?: string | null;
  /** Open at this message: paged in, scrolled to and lit for a moment (a pin). */
  focusId?: string | null;
  /** Open at the latest message, never at the "Novas" line or an unread thread's root (a tapped push). */
  openAtEnd?: boolean;
  /** A full-screen iPhone push, excluding native previews and in-place launches. */
  pushed?: boolean;
}) {
  // The screen's first render starts the opening's timing (`chatOpenMs`). Measuring builds only: it starts the opening's
  // moments too, and its first commit is one of them, as are the end of the task that made it (its views handed to the
  // system: the push can start) and the next frame.
  useState(() => {
    startChatOpen();
    noteChatScreen(channelId);
  });
  // Synchronously hydrate this chat's tier-2 snapshot before children read queries (covers deep links & notifications).
  const orgId = useOrgId();
  useMemo(() => hydrateSavedChat(orgId, channelId), [orgId, channelId]);
  useLayoutEffect(() => {
    if (!PERF_BENCH) return;
    markChatOpening("screenCommit");
    markChatOpeningAfter("taskEnd", "frame");
  }, []);
  // Where the same conversation was being read on the other display (ADR 0212: an iPhone Duo opened or closed), taken
  // once as it opens, when no message was asked for: it opens there, as a pin opens at its message, without the light.
  const [handed] = useState(() =>
    focusId || openAtEnd ? null : takeHandedPlace(placeKey(channelId, threadId ?? null)),
  );
  // A thread's screen: its message stays marked in the conversation under it, and its first rows fade in, in turn.
  useMarkThreadOpen(threadId ?? null);
  // Give UIKit the conversation with its bar. Committing an empty scene first let a slow
  // phone finish the push before React could mount the messages.
  const [sliding] = useState(() => pushed && !threadId && !handoffId && !focusId && !handed && !openAtEnd);
  // Its rows read the agents' questions once for the conversation (`ConversationRowData`), its sheets included.
  return (
    <ThreadLanding on={Boolean(threadId)}>
      <ConversationRowData channelId={channelId}>
        <SheetHostProvider>
          <FocusLive>
            <OpenHandoffProvider handoffId={handoffId ?? null}>
              <Chat
                sliding={sliding}
                channelId={channelId}
                threadId={threadId ?? null}
                focusId={focusId ?? handed}
                quietFocus={!focusId && handed !== null}
                openAtEnd={openAtEnd}
              />
            </OpenHandoffProvider>
          </FocusLive>
        </SheetHostProvider>
      </ConversationRowData>
    </ThreadLanding>
  );
}

function Chat({
  sliding,
  channelId,
  threadId,
  focusId,
  quietFocus,
  openAtEnd,
}: {
  sliding: boolean;
  channelId: string;
  threadId: string | null;
  focusId: string | null;
  /** `focusId` is a place handed from the other display (ADR 0212): gone to without the light. */
  quietFocus: boolean;
  openAtEnd: boolean;
}) {
  const { t, i18n } = useTranslation();
  const orgId = useOrgId();
  const meId = useMeId();
  const myHandle = useMyHandle();
  const api = useApi();
  const dir = useDirectory();
  const c = useColors();
  const toast = useToast();
  const sheet = useSheet();
  const insets = useSafeAreaInsets();
  // Where the keyboard is, as the keyboard library says: the composer rides it, and nothing else writes it.
  const keyboardAt = useReanimatedKeyboardAnimation();
  // The capsule at rest floats narrower and opens to the dock's sides with the keyboard (`DOCK_REST`); the picker over
  // it and the way back to the latest messages (over its last button) move with it.
  const restSide = useDerivedValue(() => DOCK_REST * (1 - keyboardAt.progress.get()));
  const capsuleRest = useAnimatedStyle(() => ({ marginHorizontal: restSide.get() }));
  const floatRest = useAnimatedStyle(() => ({ paddingHorizontal: DOCK_SIDE + restSide.get() }));
  const jumpRest = useAnimatedStyle(() => ({ marginRight: DOCK_SIDE + JUMP_END + restSide.get() }));
  // The working line docked over the field: the field's sides, at rest narrower with it.
  const lineRest = useAnimatedStyle(() => ({ paddingHorizontal: DOCK_SIDE + restSide.get() }));
  const when = useWhen();
  // The requests waiting here and which messages are on screen: the line above the composer says when one
  // waits out of view (waiting beats working).
  // They dock over the composer (`AskDock`), none ever out of view, unless the person keeps them in their messages.
  const dockOn = dockRequestsOf(useOrg().org?.chatPrefs);
  const asks = useMemo(() => new AskStore(dockOn), [dockOn]);
  const outOfView = useAwayAsk(asks);

  const data = useChatData({ channelId, threadId, orgId, meId, api, dir });
  const {
    admin,
    atStart,
    backdrop,
    canStop,
    channel,
    dm,
    dmAgent,
    dmAgentId,
    fetchOlder,
    focused,
    gap,
    isThread,
    join,
    lineStop,
    linkThreads,
    replying,
    list,
    live,
    loadNewer,
    loadOlder,
    loadingOlder,
    member,
    mission,
    notices,
    olderFailed,
    org,
    peeking,
    pinsData,
    planHeld,
    quiet,
    readable,
    rhythm,
    rightHand,
    rightHandId,
    roster,
    rowLook,
    runs,
    seenBy,
    seenId,
    setupIntro,
    stopRun,
    thread,
    threadMessages,
    top,
    walled,
    waveFrom,
    working,
  } = data;
  // Measuring builds only: each part of the screen's first render (`perf-bench`).
  if (PERF_BENCH) markChatOpening("data");
  // The push has ended (or there was none, as in a peek): what the first frame doesn't show mounts from here.
  const settled = useSettled(peeking);
  useEffect(() => {
    if (PERF_BENCH && settled) markChatOpening("pushEnd");
  }, [settled]);
  const pane = usePane();
  // The screen's size: the background and its band under the bar are one picture, cut to the same place. Kept in the
  // screen's state only while there is a background: without one, its layout drew the conversation again for nothing.
  // On an iPhone's own push the screen is the window (its bar clear over it): the background is painted in the first
  // frame from the window's size, and the screen's layout corrects it where that is wrong. Peeked at (a preview of
  // another size), in a pane (ADR 0212) and on Android, it waits for that layout as before.
  const [wallSize, setWallSize] = useState<{ width: number; height: number } | null>(() =>
    walled && Platform.OS === "ios" && !peeking && pane === null ? windowSize() : null,
  );
  const screenSize = useRef<{ width: number; height: number } | null>(null);
  const walledRef = useRef(walled);
  walledRef.current = walled;
  // The full-screen window is already known. A preview or a split pane needs its own measurement.
  const [{ listUp, size: openingSize }, askListUp] = useReducer(
    firstListFrame,
    sliding && !peeking && pane === null,
    (fullPush) => initialListFrame(Platform.OS === "ios", fullPush, windowSize),
  );
  if (PERF_BENCH && listUp) markChatOpening("listUp");
  const fullPageReady = !peeking && pane === null && Boolean((isThread ? threadMessages.data : top.data)?.length);
  useEffect(() => {
    if (listUp) return;
    if (fullPageReady && !screenSize.current) startTransition(() => askListUp(windowSize()));
    const timer = setTimeout(() => askListUp(null), LIST_UP_MAX_MS);
    return () => clearTimeout(timer);
  }, [listUp, fullPageReady]);
  const onScreenLayout = useCallback(
    (e: LayoutChangeEvent) => {
      if (PERF_BENCH) markChatOpening("layout");
      const { width, height } = e.nativeEvent.layout;
      screenSize.current = { width, height };
      if (walledRef.current)
        setWallSize((now) => (now && now.width === width && now.height === height ? now : { width, height }));
      if (!listUp) askListUp({ width, height });
    },
    [listUp],
  );
  useEffect(() => {
    const size = screenSize.current;
    if (walled && size)
      setWallSize((now) => (now && now.width === size.width && now.height === size.height ? now : size));
  }, [walled]);
  const rowData = useChatRows({ channelId, threadId, orgId, t, data });
  const { consultData, consultFolds, lineBase, rows, shownMessages, stoppedRuns, stopsMoved } = rowData;
  const awayAsk = useMemo(() => {
    const workTitle = questionWorkTitle(shownMessages, outOfView?.ask, threadId);
    return workTitle && outOfView ? { ...outOfView, workTitle } : outOfView;
  }, [shownMessages, outOfView, threadId]);
  if (PERF_BENCH) markChatOpening("rows");
  const follow = useFollowEnd({
    channelId,
    threadId,
    orgId,
    meId,
    myHandle,
    focusId,
    openAtEnd,
    keyboardAt,
    awayAsk,
    rows,
    data,
  });
  const {
    aimed,
    atEnd,
    band,
    dock,
    dragging,
    far,
    gliding,
    isFresh,
    listRef,
    movement,
    openedMessages,
    postedNow,
    readHold,
    releaseAtEnd,
    seeAsk,
    seeWaiting,
    shownRows,
    timePan,
    timePull,
    toEnd,
    touched,
    unseen,
    waitingFirst,
    waitingHere,
    approvalsAway,
    markTouched,
  } = follow;
  const { freeze, leavePlace, placeNow, stickers, takeOver } = useKeepPlace({ sheet, follow });
  if (PERF_BENCH) markChatOpening("follow");
  const {
    afterVoice,
    attachFromPanel,
    attachLink,
    canAttach,
    captionBack,
    channelAgents,
    composerAttachments,
    composerBanner,
    composerMedia,
    helloAgent,
    longFromField,
    mentionCard,
    onRecording,
    onReply: quoteReply,
    onResend,
    onRetry,
    onDiscard,
    onSend,
    onType,
    onText,
    onFocusField,
    openNewMission,
    openRemind,
    pending,
    pickFromPanel,
    plusAnchor,
    plusFromField,
    quote,
    quoteInsert,
    quoteText,
    replyAt,
    sendFromField,
    talkable,
    voiceFromField,
    voiceOn,
    voiceAsk,
  } = useChatSend({
    channelId,
    threadId,
    orgId,
    meId,
    api,
    dir,
    t,
    i18n,
    toast,
    sheet,
    toEnd,
    leavePlace,
    data,
  });
  // For a plain file, "Responder" opens its comments (ADR 0199). A reply to work stays in its conversation.
  const qc = useQueryClient();
  const onReply = useCallback(
    (m: Message) => {
      const file = replyTalkFile(isThread, m, () => messageTalkFile(qc, orgId, m));
      if (!file) return quoteReply(m);
      openFileTalkOf(api, qc, orgId, file).catch(() => toast({ title: t("mobile.app.failed"), icon: "x" }));
    },
    [isThread, qc, orgId, api, quoteReply, toast, t],
  );
  // A call on in this DM or voice channel (ADR 0297): over the composer, who is in it and Join.
  const callStrip = useCallStrip(
    channelId,
    !isThread && Boolean(dm || (channel as { voice?: boolean } | undefined)?.voice),
  );
  if (PERF_BENCH) markChatOpening("send");
  // A personal workspace's group conversation (ADR 0159), from a server that lists its agents: its cover at its start,
  // in its greeting while it is empty.
  const group = useGroupConversation(dm || isThread ? null : channel, roster.data);
  const startCover = useMemo(
    () => (group && channel ? <GroupCover name={channel.name} group={group} /> : null),
    [group, channel],
  );
  const { codeId, info, personDm, rootFile, rootTask, subtitle, title } = useChatTitle({
    threadId,
    orgId,
    t,
    dir,
    data,
  });
  const {
    canMission,
    canReply,
    flashId,
    goToPin,
    jumpToMessage,
    onHoldPill,
    onMission,
    onMoreReactions,
    onQuote,
    onRemind,
    onSelectText,
    openBrowserLine,
    openMembers,
    openOptions,
    openPins,
    openReturns,
    openSearch,
    options,
    returnLine,
    rowsRef,
    searchPlace,
    seeConsult,
    seekQuietly,
    setAround,
    setSeek,
  } = useConversationActions({
    channelId,
    threadId,
    focusId,
    quietFocus,
    listUp,
    orgId,
    api,
    t,
    toast,
    sheet,
    info,
    title,
    subtitle,
    personDm,
    leavePlace,
    quoteText,
    openNewMission,
    openRemind,
    follow,
    data,
  });
  if (PERF_BENCH) markChatOpening("actions");
  // "Ler" on the day's greeting: the first message the agents left since the last visit, gone to as a pin's is.
  const readFrom = useCallback(
    (messageId: string) => {
      setAround(null);
      setSeek(messageId);
    },
    [setAround, setSeek],
  );

  const placeholder = isThread
    ? rootTask
      ? // One line on the phone: the tip after "·" in the web's placeholder doesn't fit.
        t("issues.comment")
      : rootFile
        ? // A picture's, a video's or a PDF's (ADR 0208): the shared words, one line as the live files' are.
          t(
            isMediaKind(rootFile.kind)
              ? `files.comments.write.${rootFile.kind}`
              : `mobile.live.talk.placeholder.${rootFile.kind}`,
          )
        : t("mobile.chat.reply")
    : dm
      ? // One line on the phone: the right hand's "nada muda sem você" doesn't fit beside its name.
        t("mobile.chat.messageTo", { name: dm.with.name })
      : t("mobile.chat.messageIn", { channel: channel ? `#${channel.name}` : "" });
  rowsRef.current = rows;
  // Where the person reads, for this conversation opened on the other display (ADR 0212); in a pane, kept as it leaves.
  useReadingPlace(placeKey(channelId, threadId), () => placeMessage(placeNow(), rowsRef.current), pane !== null);
  const pinned = mission && isOpenMission(mission) ? mission : null;
  // A code session's plan stands where an open mission's card does (ADR 0215 §14).
  const codeSession = useCodeSession(orgId, codeId).data;
  const codePlan = codeSession?.plan?.items.length ? codeSession : null;
  const hasPins = useMemo(() => pinsIn(pinsData ?? [], threadId).length > 0, [pinsData, threadId]);

  const { receiptId, receipt, markAt, receipts } = useRowReceipts({
    orgId,
    channelId,
    meId,
    live,
    rowLook,
    rows,
    shownMessages,
  });
  // Above the box: an agent here without an AI, or the whole workspace without one (as on the web).
  const aiStatus = useAiStatus(orgId);
  // The right hand's greeting says it itself (its Connect AI card).
  const banner =
    member && !rightHand && !planHeld && !setupIntro
      ? noAiBanner(aiStatus.data, {
          agentIds: dmAgentId ? [dmAgentId] : channelAgents,
          dmAgentId,
          cardShown: endsOnNoAiCard(shownMessages),
        })
      : null;
  const connectInline = banner === null;
  const loading = isThread ? threadPageLoading(threadMessages, thread.data?.replyCount, focusId) : top.isLoading;

  // ── Asking for notifications where it makes sense ──
  // Right after an agent says it will take a while (a long work it is still on, ADR 0121), once, under that
  // message: "Quer saber quando a Dora terminar?" with Avisar. Only while the app may still ask (the person
  // hasn't answered the system yet), and never twice on this screen.
  const push = usePush();
  const longWorkAt = useMemo(() => {
    for (let i = list.length - 1; i >= 0; i--) {
      const m = list[i];
      if (m && m.author.type === "agent" && m.longWork && !workIsOver(m.longWork)) return m.id;
    }
    return null;
  }, [list]);
  const [offerAt, setOfferAt] = useState<string | null>(null);
  const { markOffered } = push;
  const mayOffer = push.offer.answer && member;
  useEffect(() => {
    if (offerAt || !longWorkAt || !mayOffer) return;
    setOfferAt(longWorkAt);
    // Counted as offered once it shows: the home's own ask waits its turn after this one.
    markOffered();
  }, [offerAt, longWorkAt, mayOffer, markOffered]);

  // What every message row is handed alike (`ChatMessage`), each keeping its identity across the screen's redraws.
  const onOfferDone = useCallback(() => setOfferAt(OFFER_DONE), []);
  const hands = useMemo<RowHands>(
    () => ({
      onReply,
      onSelectText,
      onMission,
      onRemind,
      onMoreReactions,
      onRetry,
      onDiscard,
      onQuote,
      onResend,
      onOfferDone,
    }),
    [onReply, onSelectText, onMission, onRemind, onMoreReactions, onRetry, onDiscard, onQuote, onResend, onOfferDone],
  );

  // Pushes about this conversation stay quiet while it is on screen (no banner, no buzz), and so does the island.
  useEffect(() => {
    if (!focused) return;
    // The release clears it only if it still holds this screen's conversation (the next screen may have
    // taken over before this one's blur).
    return holdOpenConversation({ orgId, channelId, threadId });
  }, [focused, orgId, channelId, threadId]);
  // "Falar com o Theo" from two agents' conversation: "@theo " in this field, once this screen is in view again.
  const composerRequest = useComposerRequest(channelId);
  const prefill = focused ? composerRequest : null;
  // Reply from an album or the picture viewer: its quote over the field, as the message's own Responder.
  const replyRef = useRef(onReply);
  replyRef.current = onReply;
  useEffect(() => {
    if (!prefill) return;
    takeComposerRequest(prefill.at);
    if (prefill.reply) replyRef.current(prefill.reply);
  }, [prefill]);

  // The composer floats over the list's bottom and rides the keyboard (KeyboardStickyView, on the keyboard library's
  // values and nothing else); the list ends where the composer starts (`useListEnd`, below).
  // The "@" picker floats above the box, outside what is measured (`ComposerFloat`): it comes and goes as the person
  // types and the conversation stays where it is. No suggestion pills over the conversation: always there, they read
  // as noise (the owner had them removed).
  const composerRef = useRef<ComponentRef<typeof View>>(null);
  const [composerFloat] = useState(createComposerFloat);
  // The composer's box with the lines over it, as last laid out (the list's bottom inset and the wallpaper use it).
  const boxHeight = useSharedValue(openingDockHeight(Math.max(insets.bottom, 10) + DOCK_LINE));
  // Read while laying out the box: at the conversation's end and following it (not held where the person reads).
  const followingEnd = useRef(true);
  followingEnd.current = atEnd && !readHold;
  // An agent's turn ending in front of the person, at the end: one light tap.
  const followingNow = useCallback(() => followingEnd.current, []);
  useTurnEndTap(runs, list, focused && !peeking, followingNow);
  // Whether the conversation follows its end right now. The screen's `atEnd` is false while the list is still on its
  // way down to a message just sent; the list's own follow (`maintainScrollAtEnd`) is on then, and is what counts.
  const followsEnd = useLatest(() => {
    if (!focused || readHold || dragging.current) return false;
    if (followingEnd.current) return true;
    const state = listRef.current?.getState();
    return !!state && (state.isFollowingEnd || state.isAtEnd);
  });
  const onComposerBoxLayout = (e: LayoutChangeEvent) => {
    const height = e.nativeEvent.layout.height;
    const before = dock.get();
    const grew = before > 0 && height > before + 0.5;
    boxHeight.set(height);
    rememberDockHeight(height);
    // Only what is drawn from it redraws (`DockHeight`); the waiting requests look again at their band's new bottom.
    dock.set(height);
    watchList();
    // The dock grew under the conversation (a request out of view, the reply bar, a taller field) while it follows its
    // end. The libraries cover only part of it: the keyboard's scroll view shifts the list by the grown inset only when
    // it rests at its end, and with the keyboard up the list learns the new inset without following it. A message just
    // sent is still scrolling down when the dock grows, so its last lines stayed under it.
    // Two frames on, once the inset is in (the list's distance counts it), a list left short goes on to the end: one
    // that the scroll view already shifted is at its end and isn't moved twice.
    // While a send glides, the list's own follow takes the grown dock into the same motion.
    if (grew && followsEnd() && !gliding.current)
      afterLayout(
        aimed,
        () => {
          if (dock.get() !== height || gliding.current || !followsEnd()) return;
          const state = listRef.current?.getState();
          if (state && state.distanceFromEnd > END_SLACK) void listRef.current?.scrollToEnd(movement);
        },
        2,
      );
  };
  const bottomPad = Math.max(insets.bottom, 10);
  // Only a floating header needs an inset in the list. The native Android header already laid the
  // entire screen out below it, including the wallpaper and pinned messages.
  // Peeked at from the list (iOS's long press): no bar over it and no composer, so no room for either (no stack's
  // header there to measure: read without `useHeaderHeight`, which throws where there is none).
  const barHeight = useContext(HeaderHeightContext) ?? 0;
  // On iOS's own bar a DM's and a channel's name hangs under the bar (`NamePill`): the conversation starts below it.
  const nameDrop =
    Platform.OS === "ios" && !pane && !isThread && (dm || channel) ? nameDropOf(insets.top, barHeight, !dm) : 0;
  const headerHeight = peeking || (OPAQUE_BAR && pane === null) ? 0 : barHeight + nameDrop;
  const { band: topBand, hold: topHold } = headerFade(headerHeight, insets.top, isThread);
  // Android: the bar's own band, exactly its height, the same over a background, a pinned card or the conversation.
  const barBand =
    OPAQUE_BAR && pane !== null ? (
      <View pointerEvents="none" style={[styles.topFade, { height: headerHeight, backgroundColor: c.chrome }]} />
    ) : null;
  // In a pane whose foot stands above the window's (ADR 0212; Android's tabs end above their bar) the keyboard, rising
  // from the window's edge, covers that much less of the conversation.
  const lift = Math.max(0, bottomPad - KEYBOARD_GAP) + (pane?.below ?? 0);
  // The list ends where the composer starts: the dock's height plus whatever part of the keyboard the composer rides
  // over that the list's own keyboard room missed (a height iOS changed with no notification).
  const {
    end: listEnd,
    dragStarted: keyboardDragStarted,
    dragSettled: keyboardDragSettled,
  } = useListEnd({ keyboard: keyboardAt, box: boxHeight, lift, freeze });
  // The dock's room told to the list as it mounts (Legend List's own chat example, #586): the keyboard's list hears it
  // only through a round trip from the UI thread, which can land after the list said it was placed at its end, and the
  // conversation opened with its last message under the dock.
  const attachList = useCallback(
    (list: LegendListRef | null) => {
      listRef.current = list;
      list?.reportContentInset({ bottom: listEnd.get() });
    },
    [listRef, listEnd],
  );
  // Out of the channel, what was read of it before stays kept here and is no longer shown.
  const showList = readable && !loading && !(rows.length === 0 && runs.length === 0);
  // The list is mounted and has rows: what places it and listens to it starts with it (`listUp`).
  const listShows = showList && listUp;
  // A cached page already has real rows to place. During the native push keep their edge mounted
  // and let the list reveal itself on the UI thread. If it still isn't ready at rest, show the
  // usual progress indicator. A fetch, an explicit destination and a preview keep that path from the start.
  const [startsReady] = useState(() => sliding && fullPageReady && listShows && rowData.rowsComplete);
  const cachedSlide = startsReady && !settled;
  // Who works here, and at rest who comes back when: the conversation's last line, under its last message and
  // scrolling with it (the list's footer, `WORK_FOOTER`), as a reply on its way. Pinned above the composer, it stayed
  // over the words being read and moved the conversation's end each time an agent started or finished. Above the
  // composer only while there is no conversation to end with. At rest (the returns): the composer's edges, and a
  // turn's gap on both sides, above it from the last message, under it to the field; under it, the list's end air and
  // the composer's box give way to that gap.
  const lineInList = useMemo(
    () => ({
      paddingHorizontal: DOCK_SIDE,
      paddingTop: rhythm.turn,
      paddingBottom: 0,
      marginBottom: rhythm.turn - LIST_END_AIR - DOCK_TOP,
    }),
    [rhythm.turn],
  );
  const listReturns = useMemo(
    () => <HereReturns channelId={channelId} threadId={threadId} onOpen={openReturns} style={lineInList} />,
    [channelId, threadId, openReturns, lineInList],
  );
  // Someone at work: the line docks over the field, as wide as it, its columns the field's (`WorkingLine`). A turn's
  // gap above it; under it, the list's end air and the box's top give way, so its own padding (8) is all between it
  // and the field. The box's soft edge starts at its top meanwhile (`DockBox`'s `lead`), so the line reads sharp.
  const lineDocked = useMemo(
    () => [{ paddingTop: rhythm.turn, marginBottom: -(LIST_END_AIR + DOCK_TOP) }, lineRest],
    [rhythm.turn, lineRest],
  );
  // Long work whose card what came after pushed up (ADR 0121): the last line speaks for it, its "Ver" going there.
  const works = useMemo(
    () => worksBelow(t, shownMessages, threadId, runs, (id) => live.working[id]),
    [t, shownMessages, threadId, runs, live.working],
  );
  const workLine = useMemo<WorkLine | null>(
    () =>
      member && showList
        ? {
            runs,
            works,
            onSeeWork: jumpToMessage,
            consults: lineBase,
            consultData,
            onSeeConsult: seeConsult,
            // The agent's browser card is in the conversation, its page always in view: go to it at the end.
            onOpenBrowser: openBrowserLine,
            stop: lineStop,
            rest: listReturns,
            style: lineDocked,
          }
        : null,
    [
      member,
      showList,
      runs,
      works,
      jumpToMessage,
      lineBase,
      consultData,
      seeConsult,
      openBrowserLine,
      lineStop,
      listReturns,
      lineDocked,
    ],
  );
  // The conversation starts below the clear bar by our own padding, on both platforms (the pinned card, when there
  // is one, already holds that room). iOS's automatic inset made keyboard moves land short at the end.
  const hasPin = pinned !== null || codePlan !== null;
  band.current = { top: hasPin ? 0 : headerHeight, lift };
  const listPad = useMemo(
    () => (hasPin ? styles.listPad : [styles.listPad, { paddingTop: headerHeight + LIST_TOP_GAP }]),
    [hasPin, headerHeight],
  );

  const {
    listFade,
    listFrame,
    listScroll,
    onListReady,
    onListScroll,
    openingLine,
    peekAgentId,
    placed,
    pull,
    watchList,
  } = useListPlacement({
    focusId,
    meId,
    asks,
    keyboardAt,
    settled,
    cachedSlide,
    hasPin,
    headerHeight,
    lift,
    showList: listShows,
    rowsRef,
    seekQuietly,
    rowData,
    follow,
    data,
  });
  const openPinsHere = useLatest(openPins);
  const goToPinHere = useLatest(goToPin);
  // The list draws this under its floating day. A thread keeps the page or wallpaper solid behind both
  // lines of its title, including when Reduce Transparency disables the native blur.
  const skeleton = loading || (showList && !placed && !cachedSlide);
  const edgeInList = readable && !loading && listUp && !skeleton;
  // A typing update leaves the native blur and wallpaper alone.
  const topEdge = useMemo(
    () =>
      OPAQUE_BAR ? null : walled && wallSize ? (
        <>
          {isThread ? null : (
            <EdgeBlur edge="top" color={c.bg} hold={topHold} wash={false} style={{ top: 0, height: topBand }} />
          )}
          <WallpaperBand
            wallpaper={backdrop.wallpaper}
            strength={backdrop.strength}
            width={wallSize.width}
            height={wallSize.height}
            band={topBand}
            solid={topHold}
          />
        </>
      ) : isThread ? (
        <LinearGradient
          pointerEvents="none"
          colors={[c.bg, c.bg, withOpacity(c.bg, 0)]}
          locations={[0, topHold, 1]}
          style={[styles.topFade, { height: topBand }]}
        />
      ) : (
        <EdgeBlur edge="top" color={c.bg} hold={topHold} style={{ top: 0, height: topBand }} />
      ),
    [walled, wallSize, isThread, topHold, topBand, c.bg, backdrop.wallpaper, backdrop.strength],
  );
  // Over the conversation, under the header: the soft edge (`topEdge`) while the list doesn't draw it. Not under a
  // pinned bar or card: the list already starts below them, and a header-tall edge there was a dark band over the first
  // messages (the pinned bar's own hairline is the edge). On Android the bar is opaque instead: its own band, exactly
  // its height, over a background too, and no edge under it.
  const underBar = hasPin ? null : OPAQUE_BAR ? barBand : edgeInList ? null : topEdge;
  // A channel greets its members once the list stands: a newcomer under the bar, the first of a day on the composer.
  const greets = channel && !dm && !isThread && member && showList && settled ? channel : null;

  if (PERF_BENCH) markChatOpening("hooks");

  return (
    <CodeConversation.Provider value={codeId !== null}>
      <AskStoreProvider store={asks}>
        <WorkingRunsContext.Provider value={live.working}>
          {/* Measuring builds only: the first layout effect of the screen's commit, and where React reaches each of its
          pieces as it draws them (`perf-bench`). */}
          {PERF_BENCH ? <OpeningMark at="commitStart" commit /> : null}
          {/* Which requests wait here, read with the list (`listUp`): the line above the composer says one waits out of
          view only once the list is placed, so the screen's first frame has nothing to read them for. */}
          {listUp ? <AskProbes messages={shownMessages} /> : null}
          {/* Seen up to the message posted last (`ReadMark`, drawn with the screen). Peeked at from the list (iOS's long
          press preview, `peeking`): nothing is read until it is opened. Mounted after the push (`settled`): marking
          read rewrites the conversation lists, which redraws this screen and the one under it mid-slide. */}
          {settled ? (
            <ReadMark
              orgId={orgId}
              channelId={channelId}
              threadId={threadId}
              member={member}
              postedNow={postedNow}
              peeking={peeking}
              focused={focused}
            />
          ) : null}
          <ChatEdgeScope
            style={[styles.screen, { backgroundColor: c.bg }]}
            onTouchStart={markTouched}
            onLayout={onScreenLayout}
          >
            {PERF_BENCH ? <OpeningMark at="wall" /> : null}
            {walled && wallSize ? (
              <ChatWallpaper
                wallpaper={backdrop.wallpaper}
                strength={backdrop.strength}
                width={wallSize.width}
                height={wallSize.height}
                style={styles.wallpaper}
              />
            ) : null}
            <ChatHeader
              channelId={channelId}
              sliding={sliding && !settled}
              threadId={threadId}
              codeId={codeId}
              title={title}
              subtitle={subtitle}
              info={info}
              isThread={isThread}
              dm={dm}
              dmAgentId={dmAgentId}
              channel={channel}
              roster={roster}
              member={member}
              runs={runs}
              lineBase={lineBase}
              consultData={consultData}
              far={far}
              unseen={unseen}
              focused={focused}
              peeking={peeking}
              searchPlace={searchPlace}
              options={options}
              openOptions={openOptions}
              openMembers={openMembers}
              openSearch={openSearch}
              onHoldPill={onHoldPill}
              leavePlace={leavePlace}
            />
            {hasPin ? (
              // The bar is see-through (the conversation runs under it): an open mission's card starts below it. Pinned
              // messages have no bar here: they wait above the first message, revealed by pulling down (`PinnedLines`).
              // On Android the bar's own band stands behind it, as over the conversation.
              <View style={{ backgroundColor: walled ? "transparent" : c.bg, paddingTop: headerHeight }}>
                {barBand}
                {pinned ? (
                  <View style={styles.pin}>
                    <MissionCardView mission={pinned} pinned />
                  </View>
                ) : codePlan ? (
                  <View style={styles.pin}>
                    <CodePlanCard session={codePlan} />
                  </View>
                ) : null}
              </View>
            ) : null}
            {PERF_BENCH ? <OpeningMark at="body" /> : null}
            <DockGestureArea dock={dock} lift={lift}>
              {loading ? null : (
                <>
                  {/* Mounted before the first message too: a list that appears while the keyboard is already up never
                  hears it open, and its first message landed under it. */}
                  {listUp && readable ? (
                    <ChatList
                      openingLine={openingLine}
                      openingSize={hasPin || peeking || pane !== null ? null : openingSize}
                      focused={focused}
                      when={when}
                      dir={dir}
                      meId={meId}
                      canMission={canMission}
                      canReply={canReply}
                      flashId={flashId}
                      channelId={channelId}
                      threadId={threadId}
                      orgId={orgId}
                      connectInline={connectInline}
                      hands={hands}
                      offerAt={offerAt}
                      consultFolds={consultFolds}
                      isFresh={isFresh}
                      isThread={isThread}
                      linkThreads={linkThreads}
                      replying={replying}
                      quiet={quiet}
                      rhythm={rhythm}
                      seenBy={seenBy}
                      seenId={seenId}
                      walled={walled}
                      markAt={markAt}
                      receipt={receipt}
                      receiptId={receiptId}
                      receipts={receipts}
                      atStart={atStart}
                      startCover={startCover}
                      headerHeight={headerHeight}
                      keyboardDragSettled={keyboardDragSettled}
                      keyboardDragStarted={keyboardDragStarted}
                      dmAgent={dmAgent}
                      fetchOlder={fetchOlder}
                      loadingOlder={loadingOlder}
                      olderFailed={olderFailed}
                      rightHand={rightHand}
                      setupIntro={setupIntro}
                      waveFrom={waveFrom}
                      dragging={dragging}
                      takeOver={takeOver}
                      movement={movement}
                      glide={follow.glide}
                      releaseAtEnd={releaseAtEnd}
                      openPinsHere={openPinsHere}
                      goToPinHere={goToPinHere}
                      hasPins={hasPins}
                      stickers={stickers}
                      placed={placed}
                      settled={settled}
                      listFade={listFade}
                      listFrame={listFrame}
                      watchList={watchList}
                      rightHandId={rightHandId}
                      dm={dm}
                      thread={thread}
                      jumpToMessage={jumpToMessage}
                      rowLook={rowLook}
                      stoppedRuns={stoppedRuns}
                      stopsMoved={stopsMoved}
                      openedMessages={openedMessages}
                      workLine={workLine}
                      timePull={timePull}
                      timePan={timePan}
                      attachList={attachList}
                      listScroll={listScroll}
                      shownRows={shownRows}
                      readHold={readHold}
                      far={far}
                      gap={gap}
                      freeze={freeze}
                      onListReady={onListReady}
                      loadOlder={loadOlder}
                      loadNewer={loadNewer}
                      onListScroll={onListScroll}
                      lift={lift}
                      listEnd={listEnd}
                      listPad={listPad}
                      hasPin={hasPin}
                      topEdge={edgeInList && !hasPin ? topEdge : null}
                    />
                  ) : null}
                  {showList ? null : (
                    // A conversation with nothing yet: the agent's first day or a quiet line, over the empty list, above
                    // the dock (its height read here alone).
                    <DockRoom dock={dock}>
                      {(dockHeight) => {
                        // A DM's intro before its first message (the right hand's greeting, a new agent's checklist): below
                        // the bar, above the box, its buttons answering the first tap while the keyboard is up, the
                        // keyboard going with a drag and its last rows reachable above it.
                        const introScroll = {
                          contentContainerStyle: { paddingTop: headerHeight, paddingBottom: dockHeight },
                          scrollIndicatorInsets: { top: headerHeight, bottom: dockHeight },
                          keyboardShouldPersistTaps: "handled" as const,
                          keyboardDismissMode: "interactive" as const,
                          automaticallyAdjustKeyboardInsets: true,
                        };
                        return (
                          <View style={StyleSheet.absoluteFill}>
                            {!readable ? (
                              // There may be messages: what I'm not in isn't read. The dock holds the way in.
                              <View style={[styles.center, { paddingBottom: dockHeight }]}>
                                <EmptyState
                                  size="panel"
                                  icon="hash"
                                  title={t("channel.notMemberTitle")}
                                  subtitle={t("channel.notMemberText")}
                                />
                              </View>
                            ) : dmAgent && rightHand ? (
                              <ScrollView {...introScroll}>
                                <RightHandIntro agent={dmAgent} channelId={channelId} waveFrom={waveFrom} />
                              </ScrollView>
                            ) : dmAgent && setupIntro ? (
                              <ScrollView {...introScroll}>
                                <AgentSetupIntro agent={dmAgent} channelId={channelId} />
                              </ScrollView>
                            ) : dmAgent && !isThread ? (
                              <FirstDay
                                agent={dmAgent}
                                topInset={headerHeight}
                                bottomInset={dockHeight}
                                keyboardLift={lift}
                                onAsk={onSend}
                                channelId={channelId}
                              />
                            ) : channel && helloAgent && !dm && !isThread ? (
                              <ChannelHello
                                channelId={channelId}
                                channel={channel.name}
                                topic={channel.topic}
                                agents={[helloAgent, ...talkable.filter((a) => a.id !== helloAgent.id)]}
                                members={roster.data ?? []}
                                topInset={headerHeight}
                                bottomInset={dockHeight}
                                keyboardLift={lift}
                                onAsk={onSend}
                                group={group}
                              />
                            ) : (
                              <View style={[styles.center, { paddingBottom: dockHeight }]}>
                                {/* No button: the composer under it is the next step. */}
                                <FirstUse place="chat" size="panel" acts={member && channel?.can?.post !== false} />
                              </View>
                            )}
                          </View>
                        );
                      }}
                    </DockRoom>
                  )}
                </>
              )}
              {/* The messages on their way, or the list still placing itself at its end: their shape, never a blank screen. */}
              {skeleton ? (
                <DockRoom dock={dock}>
                  {(dockHeight) => (
                    <ChatSkeleton
                      look={rowLook}
                      top={hasPin ? 0 : headerHeight}
                      bottom={dockHeight}
                      sliding={Platform.OS === "ios" && !settled}
                    />
                  )}
                </DockRoom>
              ) : null}
              {underBar}
              {greets ? (
                // A newcomer's #general greets them under the bar, as the web's: it drops in, over the list, after the
                // push. The first channel of a day greets on the composer (`greeting`, in the dock).
                <ChannelGreeting
                  place="bar"
                  channelId={channelId}
                  channelName={greets.name}
                  messages={top.data}
                  top={headerHeight + 8}
                  touched={touched}
                />
              ) : null}
              {peeking ? null : (
                <ChatDock
                  lift={lift}
                  peekAgentId={peekAgentId}
                  showList={showList}
                  settled={settled}
                  pull={pull}
                  boxHeight={boxHeight}
                  far={far}
                  atEnd={atEnd}
                  gap={gap}
                  readHold={readHold}
                  unseen={unseen}
                  jumpRest={jumpRest}
                  toEnd={toEnd}
                  floatRest={floatRest}
                  composerFloat={composerFloat}
                  composerRef={composerRef}
                  onComposerBoxLayout={onComposerBoxLayout}
                  bottomPad={bottomPad}
                  walled={walled}
                  wallSize={wallSize}
                  backdrop={backdrop}
                  keyboardAt={keyboardAt}
                  greeting={
                    greets ? (
                      <ChannelGreeting
                        place="dock"
                        channelId={channelId}
                        channelName={greets.name}
                        messages={top.data}
                        touched={touched}
                        onRead={readFrom}
                      />
                    ) : null
                  }
                  banner={banner}
                  org={org}
                  notices={notices}
                  member={member}
                  awayAsk={awayAsk}
                  seeAsk={seeAsk}
                  asking={shownMessages}
                  approvalsAway={approvalsAway}
                  runs={runs}
                  lineBase={lineBase}
                  consultData={consultData}
                  canStop={canStop}
                  stopRun={stopRun}
                  waitingFirst={waitingFirst}
                  waitingHere={waitingHere}
                  seeWaiting={seeWaiting}
                  live={live}
                  meId={meId}
                  threadId={threadId}
                  seeConsult={seeConsult}
                  openBrowserLine={openBrowserLine}
                  lineStop={lineStop}
                  returnLine={returnLine}
                  dmAgent={dmAgent}
                  channel={channel}
                  capsuleRest={capsuleRest}
                  placeholder={placeholder}
                  sendFromField={sendFromField}
                  working={working}
                  plusFromField={plusFromField}
                  plusAnchor={plusAnchor}
                  composerMedia={composerMedia}
                  channelId={channelId}
                  prefill={prefill}
                  captionBack={captionBack}
                  quoteInsert={quoteInsert}
                  replyAt={replyAt}
                  composerBanner={
                    callStrip ? (
                      <>
                        {callStrip}
                        {composerBanner}
                      </>
                    ) : (
                      composerBanner
                    )
                  }
                  composerAttachments={composerAttachments}
                  pending={pending}
                  canAttach={canAttach}
                  longFromField={longFromField}
                  mentionCard={mentionCard}
                  onType={onType}
                  onText={onText}
                  onFocusField={onFocusField}
                  orgId={orgId}
                  dmAgentId={dmAgentId}
                  quote={quote}
                  voiceOn={voiceOn}
                  afterVoice={afterVoice}
                  voiceFromField={voiceFromField}
                  voiceAsk={voiceAsk}
                  onRecording={onRecording}
                  admin={admin}
                  join={join}
                />
              )}
              {/* Android: the snackbar keeps over the composer's box while the conversation is in view, rising with it
                on the keyboard by the dock's own `lift` (a pane's foot in it). The box's height is read here alone,
                so a field growing a line or the working line coming and going never draws the dock again for it. */}
              {ANDROID && !peeking ? (
                <DockRoom dock={dock}>
                  {(height) => <ToastAnchorInView height={Math.round(height)} ridesKeyboard keyboardLift={lift} />}
                </DockRoom>
              ) : null}
            </DockGestureArea>
            <TeamFlight barHeight={headerHeight} />
            {/* The "+"'s panel over the keyboard (iOS): it grows out of the composer's "+". */}
            {peeking ? null : (
              <AttachPanel
                link={attachLink}
                room={MAX_PENDING - pending.length}
                onAdd={attachFromPanel}
                onPick={pickFromPanel}
              />
            )}
            {PERF_BENCH ? <OpeningMark at="renderEnd" /> : null}
          </ChatEdgeScope>
        </WorkingRunsContext.Provider>
      </AskStoreProvider>
    </CodeConversation.Provider>
  );
}

const styles = StyleSheet.create({
  topFade: { position: "absolute", top: 0, left: 0, right: 0 },
  screen: { flex: 1 },
  center: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24 },
  pin: { paddingHorizontal: 12, paddingBottom: 10 },
  wallpaper: { position: "absolute", top: 0, left: 0 },
  // Under the last message, air before the composer (its box adds its own 6).
  listPad: { paddingTop: 8, paddingBottom: LIST_END_AIR },
});
