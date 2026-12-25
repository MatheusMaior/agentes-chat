import { browserHandoffOf, type Message, useChatApproval } from "@agenteschat/client";
import { actionCardOf, agentProposalOf } from "@agenteschat/client/lib/action-cards";
import { asOfNow } from "@agenteschat/client/lib/approval-card";
import { useWaitOrigin } from "@agenteschat/client/lib/conversation-waits";
import { messageProposalCards } from "@agenteschat/client/lib/proposals";
import type { ConversationApproval } from "@agenteschat/client/lib/waiting";
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Platform, StyleSheet, useWindowDimensions, View } from "react-native";
import { GestureDetector, type PanGestureConfig, usePanGesture } from "react-native-gesture-handler";
import { useKeyboardState } from "react-native-keyboard-controller";
import Animated, {
  Easing,
  type SharedValue,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { haptics, Icon, motion, PressScale, Text, useLeaving, useReducedMotion, useTheme } from "@/ui";
import { composerSurface } from "@/ui/field-surface";
import { SPACE, TOUCH } from "@/ui/rhythm";
import { holdFrom } from "@/ui/swipe";
import { os } from "@/ui/Text";
import { OverList } from "@/ui/tap";
import { weights } from "@/ui/type-scale";
import { useFieldGlass } from "@/ui/useFieldSurface";
import { InstructionProposals } from "../agents/InstructionProposalCard";
import { ProposalCard } from "../agents/ProposalCard";
import { HandoffCard } from "../browser/HandoffCard";
import { SettingsProposals } from "../right-hand/SettingsCard";
import { REQUEST_RADIUS } from "../shared/bubble-part";
import { AgentFace } from "../shared/Face";
import { useOrgId } from "../shared/hooks";
import { type InDock, InDockContext, useDockState } from "./ask-dock-parts";
import { secretRequestOf } from "./ask-store";
import { useAskStore } from "./asks";
import { ApprovalAsk, ApprovalInline, QuestionCard } from "./cards";
import { DockPill, PILL_MARK, PillStays } from "./DockPill";
import { type DockMove, dockArmed, dockFolds, dockGrip, dockMove, dockPull, dockRoom } from "./dock-motion";
import { LocationCard } from "./LocationCard";
import { approvalIdOf, questionOf } from "./logic";
import { SecretCard } from "./SecretCard";
import { SecretItemsCard } from "./SecretItemsCard";

/** The card takes a drag this far down: Android's touch slop, so it takes one on its top before its words' scroll does. */
const DRAG = 8;
/** Past the line that folds it, then back over it: the finger feels both (Android's own tick for each). */
const crossed = (armed: boolean) => (armed && Platform.OS !== "android" ? haptics.light() : haptics.selection());

/** A part of the dock on the move (`dockMove`): how far it is from its place, how whole it is and what it says is. */
function useDockMotion(from: { y: number; scale: number; opacity: number; words?: unknown }) {
  const reduced = useReducedMotion();
  const y = useSharedValue(reduced ? 0 : from.y);
  const scale = useSharedValue(reduced ? 1 : from.scale);
  const seen = useSharedValue(from.opacity);
  const said = useSharedValue(from.words && !reduced ? 0 : 1);
  const play = (move: DockMove) => {
    const m = dockMove(move);
    const whole = Number(m.comes);
    if (reduced) {
      y.set(0);
      scale.set(1);
      said.set(1);
      seen.set(withTiming(whole, { duration: 160 }));
      return;
    }
    if (m.comes) {
      y.set(m.y);
      scale.set(m.scale);
      seen.set(m.opacity);
      said.set(m.words ? 0 : 1);
    }
    const easing = Easing.bezier(...m.curve);
    const wait = m.after ?? 0;
    y.set(withDelay(wait, withTiming(m.comes ? 0 : m.y, { duration: m.duration, easing })));
    scale.set(withDelay(wait, withTiming(m.comes ? 1 : m.scale, { duration: m.duration, easing })));
    seen.set(withDelay(wait, withTiming(whole, { duration: m.fade, easing })));
    if (m.words) said.set(withDelay(m.words.after, withTiming(whole, { duration: m.words.takes })));
  };
  return { y, scale, seen, said, play };
}

/** One card of the dock: the one in front, or one on its way out while the next is already there. */
interface Docked {
  key: string;
  node: ReactNode;
}

/**
 * The requests waiting for the person here, one card over the field and as wide as it (ADR 0273, addendum of
 * 2026-12-22; the web's `RequestDock`): the field's own surface, floating 8 over it, the front request whole and, when
 * more wait, the edge of the next one behind it. Its card is the message's own (the same component the row draws,
 * `InDockContext` telling it where it is); the message keeps a stub that brings it forward (`AskStub`). Answered, its
 * key says how it went, the card drops away and the one behind comes forward, its words after the other's are gone; its
 * message then shows it as the record of how it ended.
 *
 * Pulled down (by its grabber, or anywhere on its words while they don't scroll), it folds into a pill over the field
 * that says how many wait; a touch on the pill brings it back, and so does a new request.
 *
 * It never grows past 45% of what the keyboard leaves of the window (`dockRoom`), so the conversation's header stays in
 * sight over it: the card's decision stays, and its words scroll over it (`AskCard`). Empty, it draws nothing and
 * takes no room.
 */
export function AskDock({
  messages,
  approvals,
  onSee,
  own,
  still,
  open,
  onResize,
}: {
  messages: readonly Message[];
  approvals: readonly ConversationApproval[];
  onSee: (item: ConversationApproval) => void;
  /** The agent this conversation is with (a DM's), whose requests need no face of its own. */
  own: string | null;
  /** The conversation isn't on screen yet: a request that already waits just stands there, with nothing to come from. */
  still: boolean;
  /** 1 while a card stands over the field, which opens to the card's sides under it; 0 with none, or folded. */
  open: SharedValue<number>;
  /** The room it takes changed: a card came, left, folded or opened again. */
  onResize: () => void;
}) {
  const store = useAskStore();
  const dock = useDockState(store);
  useLayoutEffect(() => {
    store?.setElsewhere(approvals.map(({ source, review }) => ({ messageId: source.messageId, id: review.id })));
  }, [store, approvals]);
  const reduced = useReducedMotion();
  const byId = useMemo(() => new Map(messages.map((m) => [m.id, m])), [messages]);
  const front = dock.front ? byId.get(dock.front) : undefined;
  // One from another conversation leaves that list as it is decided: it stays here while it says how it went.
  const lastAway = useRef<ConversationApproval | null>(null);
  const waits = front ? undefined : approvals.find((a) => a.source.messageId === dock.front);
  if (waits) lastAway.current = waits;
  const away = front
    ? null
    : (waits ?? (lastAway.current?.source.messageId === dock.front ? lastAway.current : null) ?? null);
  const card: Docked | null = front
    ? { key: front.id, node: <DockedAsks message={front} /> }
    : away
      ? { key: away.review.id, node: <DockedElsewhere item={away} onSee={onSee} /> }
      : null;
  const folded = dock.folded && card !== null;
  const shown = card !== null && !folded;
  useLayoutEffect(() => {
    open.set(reduced || still ? Number(shown) : withTiming(Number(shown), FIELD_OPENS));
  }, [shown, reduced, still, open]);
  // The card that just left is drawn while it goes, over the one that takes its place.
  const leaving = useLeavingCard(card, reduced ? 0 : dockMove("leave").duration);
  const pill = useLeaving(
    folded ? { agentId: front?.author.id ?? away?.review.agentId ?? null, count: dock.entries.length } : null,
    reduced ? 0 : dockMove("unpill").duration,
  );
  // One comes from behind another; with none there, from under the field's line.
  const stood = useRef(false);
  useLayoutEffect(() => {
    stood.current = card !== null;
  });
  const pilled = pill.shown !== null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: said as what stands here changes
  useLayoutEffect(onResize, [onResize, card?.key, folded, pilled]);
  const fold = useCallback(() => store?.fold(true), [store]);
  const hold = useCallback(() => store?.hold(), [store]);
  if (!store || (!card && !leaving && !pill.shown)) return null;
  const cards = [...(leaving ? [{ ...leaving, leaves: true }] : []), ...(card ? [{ ...card, leaves: false }] : [])];
  // The last one leaves from where it stood, the dock's own room under it gone with it.
  const foot = card ? 0 : SPACE[2];
  return (
    <View style={card ? styles.dock : null}>
      {cards.map(({ key, node, leaves }) => (
        <DockCard
          key={key}
          state={leaves ? "leaving" : folded ? "folded" : "front"}
          enters={still ? null : stood.current ? "next" : "arrive"}
          leaves={card ? "pass" : "leave"}
          foot={foot}
          more={dock.entries.length > 1}
          own={own}
          onUse={hold}
          onFold={fold}
        >
          {node}
        </DockCard>
      ))}
      {pill.shown ? (
        <FoldedPill {...pill.shown} leaving={pill.leaving} foot={foot} onPress={() => store.fold(false)} />
      ) : null}
    </View>
  );
}

/** The card that was in front until now, for `ms` after another takes its place or none does. */
function useLeavingCard(card: Docked | null, ms: number): Docked | null {
  const last = useRef<Docked | null>(card);
  const [leaving, setLeaving] = useState<Docked | null>(null);
  const before = last.current;
  const gone = before !== null && before.key !== card?.key ? before : null;
  useLayoutEffect(() => {
    last.current = card;
  });
  const key = card?.key ?? null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: the card that left is read as another takes its place
  useLayoutEffect(() => {
    if (!gone || ms === 0) return;
    setLeaving(gone);
    const timer = setTimeout(() => setLeaving(null), ms);
    return () => clearTimeout(timer);
  }, [key]);
  const drawn = gone && ms > 0 ? gone : leaving;
  return drawn && drawn.key !== key ? drawn : null;
}

/**
 * The edge of the next request, behind the one in front: it comes up a little after the card it stands behind, and goes
 * where that one goes.
 */
function Behind({ on, still }: { on: boolean; still: boolean }) {
  const { colors, fieldEdges } = useTheme();
  const reduced = useReducedMotion();
  const at = useSharedValue(still ? Number(on) : 0);
  useEffect(() => {
    at.set(reduced || still ? Number(on) : withTiming(Number(on), FIELD_OPENS));
  }, [on, reduced, still, at]);
  const style = useAnimatedStyle(() => ({
    opacity: BEHIND_OPACITY * at.get(),
    transform: [{ translateY: SPACE[2] * (1 - at.get()) }],
  }));
  return (
    <Animated.View
      pointerEvents="none"
      style={[styles.behind, composerSurface(colors, fieldEdges, os), style]}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    />
  );
}

/**
 * A request's card over the field: it comes up from under the field's line (`arrive`), or forward from behind the one
 * that left (`next`), or is there from the conversation's first frame (null); it drops away once answered, sinks into
 * the pill as it folds and rises out of it again. Leaving or folded it keeps its place at the dock's foot but takes no
 * room, and folded it stays mounted, so nothing typed in it is lost.
 */
function DockCard({
  state,
  enters,
  leaves,
  foot,
  more,
  own,
  onUse,
  onFold,
  children,
}: {
  state: "front" | "folded" | "leaving";
  enters: "arrive" | "next" | null;
  /** Alone, or another taking its place. */
  leaves: "leave" | "pass";
  /** How far over the dock's foot it leaves from. */
  foot: number;
  /** Another one waits behind it. */
  more: boolean;
  own: string | null;
  /** A finger is on it, or a field of it was entered with none (a screen reader, a keyboard's Tab). */
  onUse: () => void;
  onFold: () => void;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const { colors, fieldEdges } = useTheme();
  const { height: windowHeight } = useWindowDimensions();
  // The keyboard's height while it is up: the card's room changes once as it comes and goes.
  const keyboard = useKeyboardState((k) => (k.isVisible ? k.height : 0));
  const start = enters ? dockMove(enters) : AT_REST;
  const { y, scale, seen, said, play } = useDockMotion(state === "folded" ? { ...start, opacity: 0 } : start);
  const pull = useSharedValue(0);
  const down = useSharedValue(0);
  const from = useSharedValue(0);
  const armed = useSharedValue(false);
  const was = useRef<typeof state | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: played once as its state changes
  useLayoutEffect(() => {
    const before = was.current;
    was.current = state;
    if (before === state) return;
    if (state === "front") {
      pull.set(0);
      const move = before === null ? enters : "unfold";
      if (move) play(move);
    } else if (state === "leaving") play(leaves);
    else if (before !== null) play("fold");
  }, [state]);
  const moving = useAnimatedStyle(() => ({
    opacity: seen.get(),
    transform: [{ translateY: y.get() + pull.get() }, { scale: scale.get() }],
  }));
  const speaking = useAnimatedStyle(() => ({ opacity: said.get() }));

  // How tall the words are and how much of them shows: while they scroll, only the card's top takes the pull.
  const [words, setWords] = useState({ shown: 0, full: 0 });
  const told = useMemo<InDock>(
    () => ({
      own,
      scroll: {
        onLayout: (e) => {
          const shown = Math.round(e.nativeEvent.layout.height);
          setWords((w) => (w.shown === shown ? w : { ...w, shown }));
        },
        onContentSizeChange: (_, h) => {
          const full = Math.round(h);
          setWords((w) => (w.full === full ? w : { ...w, full }));
        },
      },
    }),
    [own],
  );
  const grip = dockGrip(words);
  const config = useMemo((): PanGestureConfig => {
    return {
      enabled: state === "front",
      // Down first: up and sideways stay the words' and the system's.
      activeOffsetY: [-1e6, DRAG],
      failOffsetY: [-DRAG, 1e6],
      failOffsetX: [-16, 16],
      maxPointers: 1,
      // Never from its keys: a finger holding one to approve may drift.
      hitSlop: { top: 0, height: grip },
      onBegin: (e) => {
        "worklet";
        down.set(e.absoluteY);
      },
      onActivate: (e) => {
        "worklet";
        from.set(holdFrom(0, e.absoluteY - down.get(), e.translationY, DRAG));
      },
      onUpdate: (e) => {
        "worklet";
        const by = from.get() + e.translationY;
        pull.set(dockPull(by));
        const now = dockArmed(by, armed.get());
        if (now === armed.get()) return;
        armed.set(now);
        scheduleOnRN(crossed, now);
      },
      onDeactivate: (e) => {
        "worklet";
        const past = armed.get();
        armed.set(false);
        if (e.canceled || !dockFolds(past, e.velocityY)) {
          pull.set(withSpring(0, { ...motion.snap, velocity: e.velocityY }));
          return;
        }
        if (!past) scheduleOnRN(crossed, true);
        scheduleOnRN(onFold);
      },
    };
  }, [state, grip, onFold, pull, down, from, armed]);
  const pan = usePanGesture(config);
  const out = state !== "front";
  return (
    <Animated.View
      pointerEvents={out ? "none" : "auto"}
      accessibilityElementsHidden={out}
      importantForAccessibility={out ? "no-hide-descendants" : "auto"}
      style={[
        styles.moving,
        out ? [styles.out, { bottom: foot }] : null,
        state === "leaving" ? styles.leaving : null,
        moving,
      ]}
    >
      <Behind on={more} still={enters === null} />
      <GestureDetector gesture={pan}>
        <View
          collapsable={false}
          onTouchStart={onUse}
          onFocus={onUse}
          style={[
            styles.card,
            composerSurface(colors, fieldEdges, os),
            { maxHeight: dockRoom(windowHeight, keyboard) },
          ]}
        >
          <Animated.View style={[styles.words, speaking]}>
            <InDockContext.Provider value={told}>
              <OverList.Provider value>{children}</OverList.Provider>
            </InDockContext.Provider>
          </Animated.View>
          {/* The grabber, over the words that scroll under it; pressed, it folds the card too. */}
          <PressScale
            onPress={onFold}
            accessibilityRole="button"
            accessibilityLabel={t("ask.dock.fold")}
            fill={false}
            style={styles.grabber}
            contentStyle={styles.grabberPress}
          >
            <View style={[styles.grabberMark, { backgroundColor: colors.line2 }]} />
          </PressScale>
        </View>
      </GestureDetector>
    </Animated.View>
  );
}

/**
 * Folded: whose request waits (the front one's face) and how many, one pill in the middle over the field, once the card
 * it stands for has gone quiet. As the card comes back out of it (`leaving`) it goes from where it stands, taking none
 * of the dock's room.
 */
function FoldedPill({
  agentId,
  count,
  leaving,
  foot,
  onPress,
}: {
  agentId: string | null;
  count: number;
  leaving: boolean;
  /** How far over the dock's foot it leaves from. */
  foot: number;
  onPress: () => void;
}) {
  const { t } = useTranslation();
  const { reducedMotion } = useTheme();
  const { y, scale, seen, play } = useDockMotion(dockMove("pill"));
  // biome-ignore lint/correctness/useExhaustiveDependencies: played once as it comes, and once as it goes
  useLayoutEffect(() => play(leaving ? "unpill" : "pill"), [leaving]);
  // On glass the pill comes in and goes by itself (`DockPill`), no opacity over it: it comes when its move would start.
  const glass = useFieldGlass();
  const [here, setHere] = useState(!glass || reducedMotion);
  useEffect(() => {
    const timer = setTimeout(() => setHere(true), dockMove("pill").after);
    return () => clearTimeout(timer);
  }, []);
  const style = useAnimatedStyle(() => ({
    opacity: glass ? 1 : seen.get(),
    transform: [{ translateY: y.get() }, { scale: scale.get() }],
  }));
  const words = t("ask.dock.label", { count });
  return (
    <Animated.View
      pointerEvents={leaving ? "none" : "box-none"}
      style={[styles.pillPlace, leaving ? [styles.out, { bottom: foot }] : null, style]}
    >
      <PillStays.Provider value={here && !leaving}>
        <DockPill
          mark={<AgentFace agentId={agentId} size={PILL_MARK} live={false} />}
          label={words}
          hint={t("ask.dock.unfold")}
          toward="up"
          onPress={onPress}
        >
          <Text variant="subhead" tone="ink" numberOfLines={1} style={styles.pillWords}>
            {words}
          </Text>
        </DockPill>
      </PillStays.Provider>
    </Animated.View>
  );
}

/** A request waiting in another conversation (a thread of this one, a task's): its card, and the way to its message. */
function DockedElsewhere({ item, onSee }: { item: ConversationApproval; onSee: (item: ConversationApproval) => void }) {
  // Its own read, not the list's: decided here it leaves that list at once, and its card says how it went first.
  const { approval } = useChatApproval(useOrgId(), item.review.id);
  return (
    <ApprovalAsk
      approval={asOfNow(approval ?? item.review)}
      neutral={item.neutral}
      origin={<ApprovalOrigin item={item} onSee={onSee} />}
    />
  );
}

/** Only the visible card reads its thread's title. The link goes straight to its original message. */
function ApprovalOrigin({ item, onSee }: { item: ConversationApproval; onSee: (item: ConversationApproval) => void }) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const origin = useWaitOrigin(useOrgId(), item, t("threads.dm"));
  const label = item.fromThread ? t("threads.open") : t("ask.bar.see");
  return (
    <PressScale
      fill={false}
      accessibilityRole="link"
      accessibilityLabel={[label, origin].filter(Boolean).join(". ")}
      onPress={() => onSee(item)}
      hitSlop={{ top: SPACE[3], bottom: SPACE[3] }}
      style={styles.origin}
      contentStyle={styles.place}
    >
      {item.fromThread ? <Icon name="reply" size={14} color={colors.muted} /> : null}
      <Text variant="footnote" tone="muted" numberOfLines={1} style={styles.name}>
        {origin || label}
      </Text>
      <Icon name="right" size={12} color={colors.faint} />
    </PressScale>
  );
}

/** A message's waiting request, drawn by the card its row draws (`MessageRow`), here in the dock. */
function DockedAsks({ message: m }: { message: Message }) {
  const meta = m.meta;
  const approvalId = approvalIdOf(meta);
  const question = questionOf(meta);
  const secret = secretRequestOf(meta);
  const handoff = browserHandoffOf(meta);
  // A change the person may make: its question alone (`ChangeInChat` leaves what is settled in the message).
  const card = actionCardOf(meta);
  return (
    <>
      {agentProposalOf(meta) ? <ProposalCard message={m} /> : null}
      {messageProposalCards(meta).length > 0 ? <InstructionProposals message={m} /> : null}
      {card?.kind === "settings_proposal" && !card.delegate ? <SettingsProposals message={m} /> : null}
      {approvalId ? <ApprovalInline approvalId={approvalId} messageId={m.id} /> : null}
      {handoff ? <HandoffCard handoff={handoff} /> : null}
      {question?.kind === "location" ? (
        <LocationCard key={`${question.id}:${question.status}`} question={question} />
      ) : question ? (
        <QuestionCard
          key={`${question.id}:${question.status}`}
          question={question}
          why={typeof meta?.why === "string" ? meta.why : undefined}
        />
      ) : null}
      {secret?.items ? (
        <SecretItemsCard key={`${secret.id}:${secret.status}`} request={secret} />
      ) : secret ? (
        <SecretCard key={secret.id} request={secret} />
      ) : null}
    </>
  );
}

/** A card in its place. */
const AT_REST = { y: 0, scale: 1, opacity: 1 };
/** The field reaching the card's sides as one comes, and the edge of the next one coming up behind it. */
const FIELD_OPENS = { duration: 320, easing: Easing.bezier(...dockMove("arrive").curve) };
const BEHIND_OPACITY = 0.7;
const GRABBER = { width: 32, height: 4, top: 6 };

const styles = StyleSheet.create({
  dock: { marginBottom: SPACE[2] },
  // It grows out of the field's line, so its foot is what stays put.
  moving: { transformOrigin: "bottom" },
  // Leaving or folded: over the dock's foot, taking none of its room.
  out: { position: "absolute", left: 0, right: 0 },
  leaving: { zIndex: 1 },
  card: { borderRadius: REQUEST_RADIUS, borderCurve: "continuous", overflow: "hidden" },
  // Gives way with every view down to the words (`AskCard`), so a tall request scrolls inside its surface.
  words: { flexShrink: 1, minHeight: 0 },
  // The next one's edge: narrower, its top a little over the front one's.
  behind: {
    position: "absolute",
    top: -7,
    left: SPACE[4],
    right: SPACE[4],
    height: TOUCH,
    borderRadius: SPACE[6],
    borderCurve: "continuous",
  },
  // A finger's width in the middle of the card's top, only as tall as the room over the title, which is its own press.
  grabber: { position: "absolute", top: 0, alignSelf: "center" },
  grabberPress: { width: TOUCH * 2, height: SPACE[4], alignItems: "center", paddingTop: GRABBER.top },
  grabberMark: { width: GRABBER.width, height: GRABBER.height, borderRadius: GRABBER.height / 2 },
  pillPlace: { alignItems: "center" },
  pillWords: { fontWeight: weights.medium, flexShrink: 1 },
  origin: { alignSelf: "flex-start", maxWidth: "100%" },
  place: { flexDirection: "row", alignItems: "center", gap: SPACE[1] },
  name: { flexShrink: 1 },
});
