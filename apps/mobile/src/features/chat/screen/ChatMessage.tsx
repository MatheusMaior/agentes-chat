import type { Message, MessageReceipt, ReplyRef, ThreadInfo } from "@agenteschat/client";
import { runPosition } from "@agenteschat/client/lib/chat";
import { memo, useCallback, useMemo, useState } from "react";
import { View } from "react-native";
import { GestureDetector } from "react-native-gesture-handler";
import Animated, { LayoutAnimationConfig } from "react-native-reanimated";
import { markChatOpening, PERF_BENCH } from "@/lib/perf-bench";
import { PushOfferLine } from "../../push/PushOfferLine";
import { FanStrip } from "../../queue/parts";
import { useColors } from "../../shared/hooks";
import { AgentReceiptLine, EveryoneLine } from "../AgentReceipts";
import { HoldPartsContext } from "../hold/store";
import { useMessageHold } from "../hold/useMessageHold";
import { MessageRow } from "../MessageRow";
import { useRowDirectory } from "../row-data";
import { SwipeReply } from "../SwipeReply";
import { useSelectingThis } from "../selecting";
import type { MessageActionsContext } from "../sheets";
import { ENTER } from "./constants";
import type { MessageItem } from "./rows";

/** What every message row of the conversation is handed alike: callbacks that keep their identity. */
export interface RowHands {
  onReply: (m: Message) => void;
  /** "Select text" in its menu: its words open in place, to copy or quote a passage of them. */
  onSelectText: (m: Message) => void;
  onMission: (goal: string, threadId: string) => void;
  onRemind: (m: Message) => void;
  /** "+" beside a held message's quick reactions: every other emoji (`ReactionPicker`). */
  onMoreReactions: (m: Message) => void;
  onRetry: (m: Message) => void;
  onDiscard: (m: Message) => void;
  onQuote: (reply: ReplyRef) => void;
  onResend: (m: Message) => Promise<unknown> | undefined;
  onOfferDone: () => void;
}

/**
 * A message's row with what stands around it: the swipe that answers it, the hold that lifts it with its reactions
 * and its actions (ADR 0310), and under it the strip of the agents it called, its receipt's line and the
 * notifications' offer. Kept as it was unless what is its own changes: a receipt arriving, a thread's link or the lit
 * row redraw that one row, never every row on screen. Its actions are built only once it is held (`HoldMenu`). A row
 * mounted again as it scrolls back into view plays nothing in again (`skipEntering`); what shows up on it later still
 * comes in.
 */
export const ChatMessage = memo(function ChatMessage({
  item,
  fresh,
  lit,
  isThread,
  meId,
  canReply,
  canMission,
  thread,
  replying,
  menuThread,
  aboveThread,
  markReceipt,
  seenBy,
  fanReceipt,
  line,
  lineReceipt,
  connectInline,
  offer,
  hands,
}: {
  item: MessageItem;
  /** Just arrived at the bottom: it rises in, an agent's reply too (it shows whole, once, with nothing to replace). */
  fresh: boolean;
  /** The message gone to, lit for a moment. */
  lit: boolean;
  isThread: boolean;
  meId: string | null;
  canReply: boolean;
  canMission: boolean;
  /** The thread it starts, a link under it in the conversation. */
  thread: ThreadInfo | undefined;
  /** The agents replying in the thread under it before it has a link, comma-joined (`replyingUnder`). */
  replying: string | undefined;
  /** The thread its menu works with: the one it starts or the one it is in. */
  menuThread: ThreadInfo | undefined;
  aboveThread: boolean;
  /** The agents' receipt its mark shows, on the row that wears it. */
  markReceipt: MessageReceipt | undefined;
  seenBy: string | undefined;
  /** The receipt of an agent's message that called several agents, or of a mention of everyone. */
  fanReceipt: MessageReceipt | undefined;
  /** Its receipt's line under it (the one message that has it), with that receipt. */
  line: boolean;
  lineReceipt: MessageReceipt | undefined;
  connectInline: boolean;
  /** The notifications' offer under it. */
  offer: boolean;
  hands: RowHands;
}) {
  const m = item.message;
  // Measuring builds only: when the opening's first message row drew (`perf-bench`).
  if (PERF_BENCH) markChatOpening("firstRow");
  const c = useColors();
  const dir = useRowDirectory();
  const { onReply, onSelectText, onMission, onRemind, onMoreReactions } = hands;
  // Its words open to select (`SelectingWords`): no swipe or menu of its own while the handles move over them.
  const selecting = useSelectingThis(m.id);
  const reply = useCallback(() => onReply(m), [onReply, m]);
  const menu = useMemo<MessageActionsContext>(
    () => ({
      message: m,
      canMission,
      inThread: isThread,
      thread: menuThread,
      onMission,
      onRemind,
      onReply: canReply ? onReply : undefined,
      onSelectText: canReply ? onSelectText : undefined,
      onMoreReactions: m.local ? undefined : onMoreReactions,
    }),
    [m, canMission, isThread, menuThread, onMission, onRemind, canReply, onReply, onSelectText, onMoreReactions],
  );
  // Held still, it lifts over the conversation (ADR 0310). Not while its words are open to select: the handles take
  // the finger. A message still on its way is held too: its menu holds what works before the server has it.
  const hold = useMessageHold({ context: menu, mine: m.author.id === meId, enabled: !selecting });
  const row = (
    <MessageRow
      message={m}
      grouped={item.grouped}
      run={runPosition(item.grouped, item.continued ?? false)}
      above={item.above}
      aboveThread={aboveThread}
      works={item.works}
      before={item.before}
      elsewhere={item.elsewhere}
      meId={meId}
      thread={thread}
      replying={replying}
      inThread={isThread}
      {...(hold.open ? { onLongPress: hold.open } : {})}
      onRetry={hands.onRetry}
      onDiscard={hands.onDiscard}
      onQuote={hands.onQuote}
      receipt={markReceipt}
      seenBy={seenBy}
    />
  );
  const parts = (
    <>
      {/* Swipe right to answer it (a quote above the field), once a finger that moved has failed the hold; hold it to
          lift it with its reactions and its actions. A message still on its way can't be swiped, and its menu offers
          only copying its words; the same views stand around it either way, so it isn't drawn again when it turns
          sent. The hold draws the plain view around the row (the row can be a fragment: a pair row, a quote). */}
      <SwipeReply enabled={canReply && !m.local && !selecting} onReply={reply} waitFor={hold.gesture}>
        <GestureDetector gesture={hold.gesture}>
          <Animated.View style={hold.style}>
            <View ref={hold.rowRef} collapsable={false}>
              <HoldPartsContext.Provider value={hold.parts}>{row}</HoldPartsContext.Provider>
            </View>
          </Animated.View>
        </GestureDetector>
      </SwipeReply>
      <LayoutAnimationConfig skipEntering>
        {m.author.type === "agent" && m.mentionedAgentIds.length > 1 ? (
          <FanStrip message={m} receipt={fanReceipt} />
        ) : null}
        {m.meta?.everyoneShape ? <EveryoneLine message={m} receipt={fanReceipt} mine={m.author.id === meId} /> : null}
        {line ? (
          <AgentReceiptLine
            message={m}
            receipt={lineReceipt}
            mine={m.author.id === meId}
            connectInline={connectInline}
            onRetry={hands.onResend}
          />
        ) : null}
        {offer ? <PushOfferLine agent={dir.nameOf(m.author)} onDone={hands.onOfferDone} /> : null}
      </LayoutAnimationConfig>
    </>
  );
  const litStyle = lit ? { backgroundColor: c.sunken } : undefined;
  // My own words are there at once, whole (as every chat app's): only someone else's rise in. Only a row that mounts
  // fresh is an animated view, for its whole life (a view that changed kind would mount the row again): the rows a
  // scroll mounts, nearly all of them, are plain views.
  const [risesIn] = useState(() => fresh && m.author.id !== meId);
  return risesIn ? (
    <Animated.View entering={ENTER} style={litStyle}>
      {parts}
    </Animated.View>
  ) : (
    <View style={litStyle}>{parts}</View>
  );
});
