import { useMarkChannelRead, useMarkThreadRead, useThreadActivity } from "@agenteschat/client";
import { listNames } from "@agenteschat/client/lib/activity";
import { askNow } from "@agenteschat/client/lib/ask-now";
import { isGone } from "@agenteschat/client/lib/errors";
import { type QueryKey, useQueryClient } from "@tanstack/react-query";
import {
  type ComponentProps,
  createContext,
  memo,
  type ReactNode,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useTranslation } from "react-i18next";
import { Platform, ScrollView, StyleSheet, View } from "react-native";
import { KeyboardGestureArea } from "react-native-keyboard-controller";
import Animated, { FadeIn } from "react-native-reanimated";
import { markChatOpening, PERF_BENCH } from "@/lib/perf-bench";
import { useAppActive } from "@/lib/useAppActive";
import {
  Composer,
  type ComposerProps,
  Count,
  EmptyState,
  FADE_IN,
  Icon,
  liquidHere,
  PressScale,
  useLeaving,
  useReducedMotion,
  useTheme,
} from "@/ui";
import { composerGlass } from "@/ui/field-surface";
import { usePane } from "@/ui/pane";
import { LoadFailed } from "../../shared/FirstUse";
import { useDirectory } from "../../shared/hooks";
import { useVoiceComposer } from "../../voice/useVoiceComposer";
import type { VoiceTarget } from "../../voice/useVoiceTake";
import { ChannelWelcome } from "../ChannelWelcome";
import { type DockHeight, jumpRise } from "../dock-height";
import { readMark } from "../logic";
import type { Unseen } from "../scroll";
import { DOCK_SIDE, JUMP, JUMP_AFTER_MS, JUMP_AT, JUMP_END } from "./constants";
import { useValueOf, type ValueStore } from "./hooks";

/** The dock's height where it is drawn (`DockHeight`): what reads it redraws, not the conversation around it. */
const useDockHeight = (dock: DockHeight) => useSyncExternalStore(dock.subscribe, dock.get, dock.get);

/**
 * The keyboard's gesture area around the conversation and its dock, its offset the dock's room above the keys: on
 * Android the keyboard starts following a drag there. No `textInputNativeID`: with it the composer could stay down while
 * the keyboard was up (iOS 26); without it iOS takes no offset (the keyboard follows the finger from its own top edge).
 * The offset is whole points: a fractional one made the overscroll glitch. In a pane whose foot stands above the
 * window's (ADR 0212), `lift` holds that distance too, which is no part of the dock.
 */
export function DockGestureArea({ dock, lift, children }: { dock: DockHeight; lift: number; children: ReactNode }) {
  const height = useDockHeight(dock);
  const below = usePane()?.below ?? 0;
  return (
    <KeyboardGestureArea style={styles.grow} interpolator="ios" offset={Math.round(Math.max(0, height - lift + below))}>
      {children}
    </KeyboardGestureArea>
  );
}

/** What is drawn from the dock's height (an empty conversation's greeting, the skeleton), redrawn alone with it. */
export function DockRoom({ dock, children }: { dock: DockHeight; children: (height: number) => ReactNode }) {
  const height = useDockHeight(dock);
  return <>{children(height)}</>;
}

/**
 * What stands where the messages will, scrolling: under the clear bar and over the dock, its buttons answering the first
 * tap while the keyboard is up, the keyboard going with a drag and the last of it reachable above it.
 */
export const overDock = (top: number, bottom: number) => ({
  contentContainerStyle: { paddingTop: top, paddingBottom: bottom },
  scrollIndicatorInsets: { top, bottom },
  keyboardShouldPersistTaps: "handled" as const,
  keyboardDismissMode: "interactive" as const,
  automaticallyAdjustKeyboardInsets: true,
});

/**
 * In the messages' place when they aren't coming (`useUnanswered`): so it says, with the way to ask for `read` now, or
 * that the conversation is gone.
 */
export function NoAnswer({
  read,
  error,
  top,
  bottom,
}: {
  read: QueryKey;
  error: unknown;
  top: number;
  bottom: number;
}) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const reduced = useReducedMotion();
  const room = overDock(top, bottom);
  const [asking, setAsking] = useState(false);
  const ask = () => {
    setAsking(true);
    void askNow(client, read).then(() => setAsking(false));
  };
  return (
    <Animated.View
      entering={reduced ? undefined : FADE_IN}
      style={StyleSheet.absoluteFill}
      accessibilityLiveRegion="polite"
    >
      <ScrollView {...room} contentContainerStyle={[room.contentContainerStyle, styles.fills]}>
        {isGone(error) ? (
          <EmptyState size="page" icon="chat" title={t("common.gone")} />
        ) : (
          <LoadFailed size="page" busy={asking} onRetry={ask} />
        )}
      </ScrollView>
    </Animated.View>
  );
}

/**
 * Marks the conversation read up to the message posted last, wherever its place: the list's badges (a channel's or a
 * DM's, or a thread's) clear at once. Only in view (`focused`): under another screen, or with the app in the
 * background, what arrives stays unread, and is read once the person is back on it. On its own: its requests' states
 * and the threads' replies redraw it, not the whole conversation (twice for every message that landed).
 */
export const ReadMark = memo(function ReadMark({
  orgId,
  channelId,
  threadId,
  member,
  postedNow,
  peeking,
  focused,
}: {
  orgId: string;
  channelId: string;
  threadId: string | null;
  member: boolean;
  postedNow: string | undefined;
  peeking: boolean;
  focused: boolean;
}) {
  const markRead = useMarkChannelRead(orgId).mutate;
  const markThreadRead = useMarkThreadRead(orgId).mutate;
  const inFront = useAppActive();
  // A reply in one of its threads counts in the conversation's mark and is no message of this list: read again on it.
  const threadReplies = useThreadActivity(orgId, channelId);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a thread's reply marks the conversation read again
  useEffect(() => {
    if (peeking || !focused || !inFront || !member || !postedNow) return;
    const mark = readMark(channelId, threadId);
    if (mark.kind === "thread") markThreadRead(mark.id);
    else markRead(mark.id);
  }, [peeking, focused, inFront, markRead, markThreadRead, channelId, threadId, member, postedNow, threadReplies]);
  return null;
});

/**
 * The conversation's field with its voice messages. On its own so that it redraws for what it shows (the words, a
 * take's clock and wave) and never for the conversation above it: everything it is handed keeps its identity between
 * the conversation's renders.
 */
export const ChatComposer = memo(function ChatComposer({
  orgId,
  channelId,
  threadId,
  agentId,
  replyTo,
  authorId,
  voiceOn,
  onVoiceSent,
  prepareVoice,
  voiceAsk,
  onRecording,
  ...composer
}: Omit<ComposerProps, "voice"> & {
  orgId: string;
  channelId: string;
  threadId: string | null;
  /** The agent this conversation is with, if one (its face listens in the field). */
  agentId: string | null;
  /** The message a voice take answers. */
  replyTo: string | null;
  authorId: string;
  voiceOn: boolean;
  onVoiceSent: () => void;
  /** What goes with a take: the words typed beside it and the files, uploaded (`VoiceTarget.prepare`). */
  prepareVoice: NonNullable<VoiceTarget["prepare"]>;
  /** The first hold where voice doesn't become text yet (`VoiceTarget.ask`). */
  voiceAsk: NonNullable<VoiceTarget["ask"]>;
  /** While a take records: the others see "recording audio…" (throttled by the caller). */
  onRecording: () => void;
}) {
  // Measuring builds only (`perf-bench`): the field's voice is timed apart from the rest of the dock.
  if (PERF_BENCH) markChatOpening("composer");
  const glass = composerGlass(liquidHere, useTheme());
  const voice = useVoiceComposer({
    orgId,
    channelId,
    threadId,
    agentId,
    glass,
    replyTo,
    authorId,
    enabled: voiceOn,
    prepare: prepareVoice,
    ask: voiceAsk,
    afterSend: onVoiceSent,
    onRecording,
  });
  if (PERF_BENCH) markChatOpening("voice");
  return <Composer {...composer} voice={voice} liquid />;
});

const ANDROID = Platform.OS === "android";
/** The slop around the way back's circle (`JUMP`) that makes the 48 a thumb needs. */
const JUMP_SLOP = 4;
const JUMP_IN = FadeIn.duration(160);
/** How long it takes to fade as it goes (ms). */
const JUMP_OUT = 120;
const JUMP_GOES = { transitionProperty: "opacity" as const, transitionDuration: JUMP_OUT };
/** Whether the way back is on its way out (`FarGate`). */
const JumpLeaves = createContext(false);

/**
 * Back to the latest messages: a round button at the bottom right, right above the composer, as on the web.
 * It counts what arrived below, in red when one mentions me; its label says who spoke and who is writing. As it goes it
 * keeps the count it had: at the end nothing is below.
 * On Android its box is that 48 (the circle in its middle, the layout's 40 kept by the margin): a touch outside a
 * view's box never reaches what is inside it there, so slop past the box alone was lost. Its glyph there is Material's
 * 24dp icon.
 */
export function ToLatest({ unseen: below, onPress }: { unseen: Unseen; onPress: () => void }) {
  const leaving = useContext(JumpLeaves);
  const counted = useRef(below);
  if (!leaving) counted.current = below;
  const unseen = counted.current;
  const { t } = useTranslation();
  const dir = useDirectory();
  const { colors, shadows, reducedMotion } = useTheme();
  const nameOf = (who: string) => {
    const at = who.indexOf(":");
    return dir.nameOf({ type: who.slice(0, at), id: who.slice(at + 1) });
  };
  const said = [
    unseen.messages > 0 ? t("mobile.chat.unseen.count", { count: unseen.messages }) : "",
    unseen.authors.length > 0 ? listNames(t, unseen.authors.map(nameOf)) : "",
    unseen.working.length > 0
      ? t("mobile.chat.unseen.working", { names: listNames(t, unseen.working.map(nameOf)) })
      : "",
    unseen.mentionsMe ? t("mobile.chat.unseen.mentionsYou") : "",
  ].filter(Boolean);
  return (
    <Animated.View
      pointerEvents={leaving ? "none" : "box-none"}
      style={[ANDROID ? styles.jumpBox : null, JUMP_GOES, { opacity: leaving ? 0 : 1 }]}
    >
      <Animated.View
        entering={reducedMotion ? undefined : JUMP_IN}
        pointerEvents="box-none"
        style={ANDROID ? styles.jumpInBox : null}
      >
        <PressScale
          to={0.92}
          unstable_pressDelay={0}
          onPress={onPress}
          accessibilityRole="button"
          // A 40-point circle: 4 around it gives the 48 a thumb needs.
          hitSlop={JUMP_SLOP}
          accessibilityLabel={
            said.length > 0 ? t("mobile.chat.toLatestNew", { text: said.join(" · ") }) : t("mobile.chat.toLatest")
          }
          // Raised over the conversation, as the field under it.
          style={[styles.jump, { backgroundColor: colors.raised, boxShadow: `${shadows.e2}, ${shadows.top}` }]}
        >
          <View style={styles.jumpIcon}>
            <Icon name="down" size={ANDROID ? 24 : 20} color={colors.ink2} />
          </View>
        </PressScale>
        {unseen.messages > 0 ? (
          <View
            style={[styles.jumpCount, ANDROID && styles.jumpCountInBox, { borderColor: colors.bg }]}
            pointerEvents="none"
          >
            <Count
              value={unseen.messages}
              size={11}
              inverted
              max={99}
              {...(unseen.mentionsMe ? { fill: colors.danger, color: colors.raised } : {})}
            />
          </View>
        ) : null}
      </Animated.View>
    </Animated.View>
  );
}

/**
 * Where the way back stands: over the list at the dock's right, on the row of the pill over the field while there is one
 * (`jumpRise`), or on a row of its own over the day's greeting, which comes between the two (`greeted`, read here: the
 * greeting going redraws this alone). The list under the rest of its row still takes the touches.
 */
export function ToLatestSpot({
  pill,
  greeted,
  rest,
  children,
}: {
  pill: boolean;
  greeted: ValueStore<boolean>;
  /** Its side, as the capsule under it narrows at rest. */
  rest: ComponentProps<typeof Animated.View>["style"];
  children: ReactNode;
}) {
  const over = useValueOf(greeted);
  return (
    <Animated.View style={[styles.jumpAt, pill && !over ? styles.jumpBeside : null, rest]} pointerEvents="box-none">
      {children}
    </Animated.View>
  );
}

/**
 * The round button's place (`ToLatest`): shown when the screen says so (`shown`), or away from the end and more than a
 * screen up (`far`, read here: crossing that line redraws this alone). A moment after it is wanted (`JUMP_AFTER_MS`): a
 * conversation that opens at what is new, and fits the screen, asks for it and takes it back as its list is placed. It
 * goes by fading where it stands, in the dock's layout until it is gone: a pill that leaves its row in the same touch
 * took the row from under it.
 */
export function FarGate({
  far,
  away,
  shown,
  children,
}: {
  far: ValueStore<boolean>;
  away: boolean;
  shown: boolean;
  children: ReactNode;
}) {
  const isFar = useValueOf(far);
  const wanted = shown || (away && isFar);
  const [stays, setStays] = useState(false);
  useEffect(() => {
    if (!wanted) return;
    const timer = setTimeout(() => setStays(true), JUMP_AFTER_MS);
    return () => {
      clearTimeout(timer);
      setStays(false);
    };
  }, [wanted]);
  const { shown: here, leaving } = useLeaving(wanted && stays ? true : null, useReducedMotion() ? 0 : JUMP_OUT);
  return here ? <JumpLeaves.Provider value={leaving}>{children}</JumpLeaves.Provider> : null;
}

/**
 * Measuring builds only, mounted only there (`perf-bench`): a moment of the conversation's opening, marked where React
 * reaches this point of the screen as it draws (`at`), or as it commits (`commit`: its layout effect, the screen's first
 * when it is the first thing the screen draws).
 */
export function OpeningMark({ at, commit }: { at: string; commit?: boolean }) {
  useState(() => {
    if (commit !== true) markChatOpening(at);
  });
  useLayoutEffect(() => {
    if (commit === true) markChatOpening(at);
  }, [at, commit]);
  return null;
}

/** The channel's greeting (`ChannelWelcome`) with whether the person touched the conversation, which it reads itself. */
export function ChannelGreeting({
  touched,
  ...welcome
}: Omit<ComponentProps<typeof ChannelWelcome>, "touched"> & { touched: ValueStore<boolean> }) {
  return <ChannelWelcome {...welcome} touched={useValueOf(touched)} />;
}

/** Android: the way back's circle with its slop, in the middle. */
const JUMP_BOX = {
  width: JUMP + 2 * JUMP_SLOP,
  height: JUMP + 2 * JUMP_SLOP,
  alignItems: "center",
  justifyContent: "center",
} as const;

const styles = StyleSheet.create({
  grow: { flex: 1 },
  fills: { flexGrow: 1 },
  // Centered over the capsule's last button under it (`JUMP_END`).
  jumpAt: {
    alignSelf: "flex-end",
    marginRight: DOCK_SIDE + JUMP_END,
    marginBottom: jumpRise({ ...JUMP_AT, pill: false }),
  },
  // Down on the pill's row, over the box it now stands on.
  jumpBeside: { marginBottom: jumpRise({ ...JUMP_AT, pill: true }), zIndex: 1 },
  jump: { width: JUMP, height: JUMP, borderRadius: JUMP / 2 },
  // Android: the circle and its slop as the box, which takes the circle's 40 in the layout.
  jumpBox: {
    ...JUMP_BOX,
    margin: -JUMP_SLOP,
  },
  jumpInBox: JUMP_BOX,
  jumpIcon: { flex: 1, alignItems: "center", justifyContent: "center" },
  jumpCount: { position: "absolute", top: -6, right: -6, borderWidth: 2, borderRadius: 999 },
  // The count where it sits on the circle, from the larger box.
  jumpCountInBox: { top: -6 + JUMP_SLOP, right: -6 + JUMP_SLOP },
});
