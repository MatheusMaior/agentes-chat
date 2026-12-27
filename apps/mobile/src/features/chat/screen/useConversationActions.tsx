import {
  ApiError,
  cardsInto,
  catchUpLatestTo,
  type Message,
  type MessagePin,
  type ReplyRef,
  readThreadBackTo,
  type SearchHit,
  type useApi,
  useSetWorkThread,
} from "@agenteschat/client";
import { canTalk } from "@agenteschat/client/lib/audience";
import { DEFAULT_TEXT_SIZE } from "@agenteschat/client/lib/chat-look";
import { errorText } from "@agenteschat/client/lib/errors";
import type { WorkMove } from "@agenteschat/client/lib/long-work";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigation } from "expo-router";
import { type ComponentProps, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { useTranslation } from "react-i18next";
import type { useToast } from "@/ui";
import { router } from "@/ui/navigation";
import { useChatOpener } from "../../chats/split";
import { chatHref, consultationHref } from "../../links/logic";
import { ConversationSearch } from "../../search/ConversationSearch";
import { hitTarget } from "../../search/logic";
import { Face, OpensAgent } from "../../shared/Face";
import { ChannelTile } from "../../shared/parts";
import type { useSheet } from "../../shared/SheetHost";
import { usePresenceWord } from "../../status/hooks";
import { PersonStatusCard } from "../../status/StatusCard";
import { ConversationSwitcher } from "../ConversationSwitcher";
import { ReactionPicker } from "../hold/ReactionPicker";
import { mayBeCut, pinTarget, textOf } from "../logic";
import { channelMembersHrefs } from "../members";
import { PinsSheet } from "../PinsSheet";
import { ReturnsSheet } from "../Returns";
import { SelectTextSheet } from "../SelectTextSheet";
import { ChannelOptions, type ChannelOptionsOf, ThreadOptions, type ThreadOptionsOf } from "../sheets";
import { workHref } from "../WorkLine";
import { useLatest } from "./hooks";
import type { Row } from "./rows";
import type { ChatData } from "./useChatData";
import type { FollowEnd } from "./useFollowEnd";
import { HereReturns } from "./work-line";

/** Going to a message: the page read around it (the server's largest). */
const SEEK_PAGE = 200;
/** How long the message gone to stays lit. */
const FLASH_MS = 1600;

/**
 * The conversation's actions and sheets: a message's menu, going to a message (a pin, a quote, a return, a search hit),
 * the pins, the returns, the search, who is in the channel, the options and the conversation switcher.
 */
export function useConversationActions({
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
}: {
  channelId: string;
  threadId: string | null;
  focusId: string | null;
  /**
   * `focusId` is where the conversation was being read on the other display (ADR 0212): gone to at once, at the top of
   * the view, not lit, and quietly given up when it can't be reached.
   */
  quietFocus: boolean;
  /** The list is mounted (a moment after the screen, `ChatScreen`'s `listUp`): a message found is scrolled to then. */
  listUp: boolean;
  orgId: string;
  api: ReturnType<typeof useApi>;
  t: ReturnType<typeof useTranslation>["t"];
  toast: ReturnType<typeof useToast>;
  sheet: ReturnType<typeof useSheet>;
  info: ChatData["thread"]["data"];
  title: string;
  subtitle: string | undefined;
  personDm: string | null;
  leavePlace: () => void;
  /** A passage into the field as a quote of the message it comes from (`useChatSend`'s `quoteText`). */
  quoteText: (passage: string, messageId: string) => void;
  openNewMission: (goal?: string, homeThreadId?: string | null) => void;
  openRemind: (input?: { text?: string; message?: Message }) => void;
  follow: Pick<FollowEnd, "aimAt" | "letGo" | "listRef" | "movement" | "openedMessages" | "shownRows" | "toEnd">;
  data: Pick<
    ChatData,
    | "channel"
    | "coding"
    | "dm"
    | "dmAgent"
    | "dmAgentId"
    | "isThread"
    | "keepShown"
    | "member"
    | "mission"
    | "org"
    | "rowLook"
    | "showAround"
    | "thread"
    | "threadMessages"
    | "top"
  >;
}) {
  const qc = useQueryClient();
  const { aimAt, letGo, listRef, movement, openedMessages, shownRows, toEnd } = follow;
  const {
    channel,
    dm,
    dmAgent,
    dmAgentId,
    isThread,
    keepShown,
    member,
    mission,
    org,
    rowLook: { style, text },
    showAround,
    thread,
    threadMessages,
    top,
  } = data;
  // ── Holding a message, swiping it ──
  // "Responder" quotes the message above the field, in the conversation or the thread (the server keeps the quote in
  // the same place), wherever I can write.
  const canMission = !mission && (Boolean(dm) || Boolean(channel));
  const canReply =
    member &&
    !org?.deletion &&
    (!isThread || thread.data?.state !== "archived") &&
    channel?.can?.post !== false &&
    (!dmAgent || canTalk(dmAgent));
  // What a held message's menu works with (`HoldMenu`, built once a row is held, ADR 0310). What it calls keeps its
  // identity, reading the screen as it is when called.
  const onMission = useLatest((goal: string, rootId: string) => openNewMission(goal, rootId));
  const onRemind = useLatest((message: Message) => openRemind({ message }));
  const navigation = useNavigation();
  const moveWork = useSetWorkThread(orgId, channelId);
  // The work goes on in the other place, and the screen follows it there unless the person left meanwhile.
  const onMoveWork = useLatest(async (change: WorkMove) => {
    if (moveWork.isPending) return;
    try {
      const { work } = await moveWork.mutateAsync(change);
      if (!navigation.isFocused()) return;
      if (work.threadId) router.push(workHref(work));
      else router.dismissTo(workHref(work));
    } catch (error) {
      toast({ title: errorText(t, error), icon: "x" });
    }
  });
  // "Select text": its words in a sheet, to select as anywhere else; the system's menu over the passage quotes it,
  // where I can write, once the sheet is gone (the field takes the focus).
  const onSelectText = useLatest((m: Message) =>
    sheet.open(
      <SelectTextSheet
        message={m}
        look={{ style, text: text ?? textOf(style, DEFAULT_TEXT_SIZE) }}
        onClose={() => sheet.close()}
        onQuote={canReply ? (passage) => sheet.close(() => quoteText(passage, m.id)) : undefined}
      />,
    ),
  );
  // "+" beside the quick reactions: every other emoji, in a sheet over the conversation.
  const onMoreReactions = useLatest((m: Message) => sheet.open(<ReactionPicker message={m} />));

  // ── Pins ──
  const rowsRef = useRef<Row[]>([]);
  // Going to a message (a pin, `?m=`): found among the rows, or the page around it read from the server at any
  // distance; then scrolled to and lit for a moment.
  const [seek, setSeek] = useState<string | null>(focusId);
  const quietSeek = useRef(quietFocus ? focusId : null);
  const [flashId, setFlashId] = useState<string | null>(null);
  // The target whose page was asked for, and whether it came.
  const [around, setAround] = useState<{ id: string; done: boolean } | null>(null);
  // The message last gone to, and whether it came: a page asked for on the way to another one lands, or fails, with
  // nothing.
  const goingTo = useRef({ id: seek, landed: false });
  if (seek) goingTo.current = { id: seek, landed: false };
  else goingTo.current.landed = true;
  const seekReady = isThread ? threadMessages.isSuccess && !threadMessages.isPlaceholderData : top.isSuccess;
  const seekRefreshing = isThread ? threadMessages.isFetching : top.isFetching;
  useEffect(() => {
    if (!seek || !seekReady) return;
    const index = shownRows.findIndex((r) => r.kind === "message" && r.message.id === seek);
    if (index >= 0) {
      if (!listUp) return;
      setSeek(null);
      // Found in a saved copy being read again: its rows stay, or the message would leave with them.
      if (!isThread && seekRefreshing) keepShown();
      letGo();
      if (quietSeek.current === seek) {
        quietSeek.current = null;
        void listRef.current?.scrollToIndex({ index, animated: false, ...aimAt(index, 0, "start") });
        return;
      }
      // Whole: what was looked for may be past its cut.
      const row = shownRows[index];
      if (row?.kind === "message" && mayBeCut(row.message) && !openedMessages.has(seek)) openedMessages.open(seek);
      void listRef.current?.scrollToIndex({ index, ...movement, ...aimAt(index, 0.4, "start") });
      setFlashId(seek);
      return;
    }
    const left = () => goingTo.current.id !== seek;
    const missing = (error?: unknown) => {
      if (left() || goingTo.current.landed) return;
      setSeek(null);
      if (quietSeek.current === seek) {
        quietSeek.current = null;
        // The app's own landing: back at the end, out of the page read around its target.
        toEnd();
        return;
      }
      // A page that didn't come says so: the message may well be there.
      const gone = error === undefined || (error instanceof ApiError && error.status === 404);
      toast({ title: gone ? t("channel.jumpMissing") : t("common.loadFailed"), icon: "x" });
    };
    // A page read around it that still doesn't show it: deleted or not visible.
    if (around?.id === seek && around.done) {
      // A cached page refreshing may still bring it.
      if (!seekRefreshing) missing();
      return;
    }
    if (around?.id === seek) return;
    // A thread holds all of its thread: a message of the conversation outside it (a long work's report, posted where
    // it was asked) opens in the conversation, at it, and only one there is nowhere says it is gone.
    if (threadId) {
      if (seekRefreshing) return;
      setAround({ id: seek, done: false });
      readThreadBackTo(qc, api, orgId, channelId, threadId, seek)
        .then((read) => (read ? null : api.chat.messages(orgId, channelId, { around: seek, limit: 1 })))
        .then((page) => {
          if (left()) return;
          setAround({ id: seek, done: true });
          // Older in this thread than what it opened with: here now, and lit above.
          if (!page) return;
          if (!page.some((m) => m.id === seek)) return missing();
          setSeek(null);
          router.push(chatHref(channelId, null, seek));
        })
        .catch(missing);
      return;
    }
    setAround({ id: seek, done: false });
    api.chat
      .messages(orgId, channelId, { around: seek, limit: SEEK_PAGE, onCards: cardsInto(qc, orgId) })
      .then(async (page) => {
        await catchUpLatestTo(
          qc,
          orgId,
          channelId,
          page.find((m) => m.id === seek),
        );
        if (left()) return;
        showAround(page);
        setAround({ id: seek, done: true });
      })
      .catch(missing);
  }, [
    seek,
    seekReady,
    listUp,
    seekRefreshing,
    shownRows,
    isThread,
    threadId,
    around,
    api,
    qc,
    orgId,
    channelId,
    showAround,
    keepShown,
    letGo,
    movement,
    aimAt,
    t,
    toast,
    listRef,
    openedMessages,
    toEnd,
  ]);
  useEffect(() => {
    if (!flashId) return;
    const timer = setTimeout(() => setFlashId(null), FLASH_MS);
    return () => clearTimeout(timer);
  }, [flashId]);
  const onQuote = useCallback(
    (reply: ReplyRef) => {
      // A thread's reply isn't a row of the conversation: it is on the thread's screen.
      if (!isThread && reply.threadId) {
        router.push(chatHref(channelId, reply.threadId, reply.messageId));
        return;
      }
      setAround(null);
      setSeek(reply.messageId);
    },
    [isThread, channelId],
  );
  const goToPin = (pin: MessagePin) => {
    sheet.close();
    const target = pinTarget(pin, threadId);
    if (target.kind === "open") {
      router.push(chatHref(channelId, target.threadId, target.messageId));
      return;
    }
    setAround(null);
    setSeek(target.messageId);
  };
  // From the conversation's options, the next page of that sheet.
  const openPins = () => sheet.push(<PinsSheet channelId={channelId} threadId={threadId} onPick={goToPin} />);
  // The returns agents set here (ADR 0037 addendum): the dock's line at rest (`HereReturns`, which reads them), the
  // sheet behind it; a row goes to the reply that said it.
  // The app's own landing (an unread thread's root): its target may be a row the conversation never draws (an
  // agent-only notice roots the thread its answer goes to), so not finding it is no news to the person.
  const seekQuietly = useCallback((messageId: string) => {
    quietSeek.current = messageId;
    setAround(null);
    setSeek(messageId);
  }, []);
  const goToReturn = (messageId: string) => {
    sheet.close();
    setAround(null);
    setSeek(messageId);
  };
  const openReturns = useLatest(() =>
    sheet.open(<ReturnsSheet channelId={channelId} threadId={threadId} onPick={goToReturn} />),
  );
  // The working line's own, the same from one redraw of the conversation to the next: it redraws with the work.
  const returnLine = useMemo(
    () => <HereReturns channelId={channelId} threadId={threadId} onOpen={openReturns} />,
    [channelId, threadId, openReturns],
  );
  const seeConsult = useCallback((id: string) => router.push(consultationHref(id, channelId)), [channelId]);
  const openBrowserLine = useCallback(() => toEnd(), [toEnd]);
  // "Buscar nesta conversa" (as the web's header search): on the timeline, not in a thread.
  const searchPlace = isThread
    ? null
    : dm
      ? { id: channelId, name: dm.with.name, dm: true }
      : channel
        ? { id: channelId, name: channel.name }
        : null;
  const goToHit = (hit: SearchHit) => {
    sheet.close();
    const target = hitTarget(hit, channelId);
    if (target.kind === "open") {
      router.push(target.href);
      return;
    }
    setAround(null);
    setSeek(target.messageId);
  };
  const openSearch = () =>
    searchPlace ? sheet.push(<ConversationSearch place={searchPlace} onPick={goToHit} />) : undefined;
  // "Ver resultado" on a work's line: its report, when this conversation shows it. Its place is the list's, by its key:
  // counted in the rows, it fell one short under the "Novas" line (a row of the list's own).
  const jumpToMessage = useCallback(
    (messageId: string) => {
      const key = rowsRef.current.find((r) => r.kind === "message" && r.message.id === messageId)?.key;
      const index = key === undefined ? undefined : listRef.current?.getState().indexByKey(key);
      if (index === undefined) return false;
      letGo();
      void listRef.current?.scrollToIndex({ index, ...movement, ...aimAt(index, 0.4, "start") });
      return true;
    },
    [aimAt, letGo, listRef, movement],
  );
  // Who is in the channel: managing it is a screen pushed over the conversation (its place kept for the way back).
  const openMembers = () => {
    if (!channel) return;
    leavePlace();
    router.push(channelMembersHrefs.list(channelId));
  };

  // What the conversation's options are about: its sheet ("…" on Android and in a pane, the pill of a thread or of a
  // person's DM) and the system's menu "…" opens from iOS's bar (`ChatHeader`) list the same rows from it
  // (`useThreadOptionRows`, `useChannelOptionRows`).
  const options: ConversationOptionsOf =
    info && isThread
      ? {
          kind: "thread",
          thread: info,
          coding: data.coding,
          readOnly: !canReply,
          mission,
          onMission: () => openNewMission("", info.id),
          onPins: openPins,
        }
      : {
          kind: "conversation",
          channelId,
          agentId: dmAgentId,
          onPins: openPins,
          onMembers:
            channel && !dm
              ? () => {
                  sheet.close();
                  openMembers();
                }
              : undefined,
          onSearch: dm && searchPlace ? openSearch : undefined,
        };
  const openOptions = () =>
    options.kind === "thread"
      ? sheet.open(
          <ThreadOptions
            thread={options.thread}
            coding={options.coding}
            readOnly={options.readOnly}
            mission={options.mission}
            onMission={options.onMission}
            onPins={options.onPins}
          />,
        )
      : sheet.open(
          <ConversationOptions
            person={personDm}
            subtitle={subtitle}
            channelId={channelId}
            title={title}
            leading={
              dm ? (
                <OpensAgent agentId={dm.with.id}>
                  <Face who={{ type: dm.with.type, id: dm.with.id }} size={36} live={false} />
                </OpensAgent>
              ) : (
                <ChannelTile channelId={channelId} />
              )
            }
            agentId={dmAgentId}
            about={personDm ? <PersonStatusCard userId={personDm} /> : undefined}
            onPins={openPins}
            onMembers={options.onMembers}
            onSearch={options.onSearch}
          />,
        );
  const opener = useChatOpener();
  // Holding the pill: "Trocar de conversa". The pick swaps the conversation in place (the route's params; the
  // screen is keyed by them), not a new screen sliding in: the slide made the header's pill jump at its end.
  // The swap waits for the sheet to be gone (it lives in this screen, which the swap remounts): `sheet.close` says when.
  // The params merge, so the message this one opened at (`m`, from a notification) goes too: kept, the next
  // conversation paged back through its history looking for it, then said it couldn't reach it.
  const onHoldPill = useLatest(() => {
    sheet.open(
      <ConversationSwitcher
        channelId={channelId}
        onPick={(id) => {
          if (id === channelId) sheet.close();
          // Beside the list (ADR 0212) the pick opens in the split's pane, which draws this screen afresh.
          else if (opener) sheet.close(() => opener.open({ channelId: id, threadId: null }));
          else sheet.close(() => router.setParams({ channelId: id, thread: "", handoff: "", m: "" }));
        }}
      />,
    );
  });
  return {
    canMission,
    canReply,
    flashId,
    goToPin,
    jumpToMessage,
    onHoldPill,
    onMission,
    onMoreReactions,
    onMoveWork,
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
  };
}

export type ConversationActions = ReturnType<typeof useConversationActions>;

/** A conversation's options (`openOptions`, iOS's "…" menu): a thread's or a mission's, else its channel's or DM's. */
export type ConversationOptionsOf =
  | ({ kind: "thread" } & ThreadOptionsOf)
  | ({ kind: "conversation" } & ChannelOptionsOf);

/**
 * The conversation's options (`ChannelOptions`), with how the person of a DM appears under its name (`person`), read
 * here: in the conversation, the workspace's presence drew it all again with each change.
 */
function ConversationOptions({
  person,
  subtitle,
  ...options
}: Omit<ComponentProps<typeof ChannelOptions>, "subtitle"> & { person: string | null; subtitle: string | undefined }) {
  const word = usePresenceWord(person ? { type: "person", id: person } : null) ?? subtitle;
  return <ChannelOptions {...options} {...(word ? { subtitle: word } : {})} />;
}
