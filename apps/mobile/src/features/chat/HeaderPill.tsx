import { memo, type ReactNode, useEffect, useState } from "react";
import { type LayoutChangeEvent, Platform, Pressable, StyleSheet, useWindowDimensions, View } from "react-native";
import Animated, {
  cancelAnimation,
  Easing,
  type EntryExitAnimationFunction,
  LayoutAnimationConfig,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withSequence,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { scheduleOnRN } from "react-native-worklets";
import { needsHeaderBlur } from "@/lib/nav";
import { Glass, haptics, motion, PressScale, Text, useReducedMotion, useTheme } from "@/ui";
import { usePane } from "@/ui/pane";
import { rippleOf } from "@/ui/ripple";
import { useFontScale } from "@/ui/text-scale";
import { WordCutText } from "@/ui/WordCutText";
import { type StatusWords, wordsOf } from "../status/logic";
import { StatusWordsText } from "../status/StatusWords";
import { centredRoom, materialBarTitleRoom, materialPanePill, panePillRoom, pillRoom } from "./pill-room";

/** iOS 26's bar, whose buttons are the system's glass ones; before it our own 44-point buttons side by side. */
const LIQUID = Platform.OS === "ios" && !needsHeaderBlur(Platform.OS, Platform.Version);
/** The face's box: the pill's lead, and on Android Material 3's app bar avatar (AppBarTokens.AvatarSize). */
export const LEAD = 32;
const HEIGHT = 44;
const BORDER = StyleSheet.hairlineWidth;
/**
 * The pill's own padding, the gaps: the face sits in the capsule's curve, its middle the curve's middle (the hairline
 * border is inside the pill, so the padding gives it back), 6 from the edge all along the curve.
 */
const PAD_LEFT = (HEIGHT - LEAD) / 2 - BORDER;
const PAD_RIGHT = 16;
const GAP = 9;
const TRAILING_GAP = 2;
/** Android's title: from the face to the words, a list item's 16. */
const BAR_GAP = 16;
/** Android's title: the room a mark before the name takes ("#" in Title Large and the space after it). */
const MARK_ROOM = 18;
const MIN_WIDTH = 120;
/**
 * The lead's corner: a circle, as the notice island's closed pill has at its end, so the face's tile and its aura
 * follow the capsule's curve (a square's corners came closer to the curve than its sides).
 */
export const LEAD_RADIUS = LEAD / 2;
/**
 * The side an agent's aura is drawn for on the pill's face (`AgentFace`'s `auraSize`): the face's own circle, the aura
 * a circle right outside it (`AuraFace`'s `round`), 4 from the pill's edge all along the curve (and its circle, closed).
 */
export const LEAD_AURA = LEAD;
/**
 * The most the pill's words grow with the text size (the system's and the app's together): they are the bar's, and its
 * height is fixed, so a name and its line at this size still fit in it (20 and 16 points grown by 1.2 is 43; Android's
 * 28 and 16 grown by 1.2 is 53, inside its 56-point bar).
 */
const PILL_MAX = 1.2;
/** The quiet line's height at the default text size. */
const LINE = 16;
/*
 * No finger drives any of these, so they are timed, not sprung (springs carry a finger's velocity; there is none):
 * the width morphs on screen (ease-in-out), a line enters and leaves (ease-out).
 */
const WIDTH = { duration: 260, easing: motion.easeInOut };
const LINE_IN = { duration: 220, easing: motion.easeOut };
const LINE_OUT = { duration: 140, easing: motion.easeOut };
/** How far a line rolls in and out. */
const ROLL = 15;

const rollIn: EntryExitAnimationFunction = () => {
  "worklet";
  return {
    initialValues: { opacity: 0, transform: [{ translateY: ROLL }] },
    animations: {
      opacity: withTiming(1, LINE_IN),
      transform: [{ translateY: withTiming(0, LINE_IN) }],
    },
  };
};

const rollOut: EntryExitAnimationFunction = () => {
  "worklet";
  return {
    initialValues: { opacity: 1, transform: [{ translateY: 0 }] },
    animations: {
      opacity: withTiming(0, LINE_OUT),
      transform: [{ translateY: withTiming(-ROLL, LINE_OUT) }],
    },
  };
};

export interface HeaderPillProps {
  lead?: ReactNode;
  /** Android: the lead's side when it is not the 32-point face (a DM's face, as tall as the name and its line). */
  leadSize?: number;
  /** Android: from the lead to the words, when not a list item's 16 (a bigger face sits closer). */
  leadGap?: number;
  /** Android: drawn before the name, in its line (a channel's "#"). */
  mark?: ReactNode;
  title: string;
  /** Its quiet line: an agent's status in it leads with our icon (`IconWords`). */
  subtitle?: StatusWords | undefined;
  working?: boolean;
  /** Only the lead, in a circle (reading far up the conversation); the words fade and come back with the width. */
  collapsed?: boolean;
  /** Faces of who is in (channels). */
  trailing?: ReactNode;
  onPress?: () => void;
  /** What a screen reader says (name, state and what a tap does). */
  label: string;
  /** The system's bar buttons beside "…" (an agent's computer, search): the pill makes room for each (`pillRoom`). */
  extraActions?: number;
  /** The width of our own counted views first in the buttons' group (an agent's tasks, a computer's line), measured. */
  leadRoom?: number;
  /**
   * How many of the bar's items stand on each side, the back button and "…" included (iOS): the slot is then the room
   * UIKit centres a title view in (`centredRoom`), so the pill stands in the middle of the screen whatever its width.
   * A conversation's bar has one a side (back · pill · "…"). Without it, the room between the back button and the
   * right buttons (`pillRoom`: a computer's bar), which UIKit lays after the back button when the sides differ. A
   * pane's bar (ADR 0212), ours, centres it by itself from `extraActions` and `leadRoom`.
   */
  sides?: { left: number; right: number } | undefined;
  onHold?: () => void;
  /** What a screen reader says the hold does. */
  holdHint?: string;
}

/**
 * The conversation's title in the header (a computer's too): the glass pill on iOS (`GlassPill`), Material 3's app bar
 * title on Android (`BarTitle`).
 *
 * Memoized: the bar draws it outside the screen, and a screen that redraws often (a conversation while agents work)
 * hands it the same props most of the time.
 */
export const HeaderPill = memo(function HeaderPill(props: HeaderPillProps) {
  return Platform.OS === "android" ? <BarTitle {...props} /> : <GlassPill {...props} />;
});

/**
 * The conversation's title as a glass pill in the header: who or where on the left, the name and a quiet line
 * under it. It moves instead of jumping: a new line rolls in over the old one and the width follows the words. Plain
 * glass, as the bar's buttons beside it: no agent's sky in it (it read as a tint behind the words), work said by the
 * line and the face's rings. In a DM the face wears its presence badge and the quiet line says how the other side is: an agent's presence
 * and line, a person's status (ADR 0084). A channel shows who is in on the right. Held (`onHold`), it opens the
 * conversation switcher.
 *
 * The bar lays its title out once: the slot keeps the width of the room beside the buttons (with `sides`, the room the
 * bar centres a title in, the same for as long as the items on the bar stay), and only the pill inside it changes, on
 * the UI thread, so the native bar never lays out again while it moves.
 *
 * Reading up the conversation (`collapsed`), the pill closes to its lead alone, a glass circle: the screen is only
 * messages. While an agent works its quiet line says each step, many a minute: the pill then holds the room's width
 * (any step fits, cut with "…"), so a step only rolls its line in and never springs the width, and the line never
 * slides to show its end; only a new title or closing moves the width.
 */
function GlassPill({
  lead,
  title,
  subtitle,
  working = false,
  trailing,
  onPress,
  label,
  extraActions = 0,
  leadRoom = 0,
  sides,
  onHold,
  holdHint,
  collapsed = false,
}: HeaderPillProps) {
  const { colors } = useTheme();
  const reduced = useReducedMotion();
  const { width: screen } = useWindowDimensions();
  const inset = useSafeAreaInsets();
  // In a pane (ADR 0212) the bar is the pane's: as wide as the pane, with no back button.
  const pane = usePane();
  const room = pane
    ? panePillRoom(pane.width, extraActions, leadRoom)
    : sides
      ? // The bar's own width: the window's, less the side insets it keeps clear (a landscape notch, an iPad's edge).
        centredRoom(screen - inset.left - inset.right, sides.left, sides.right, LIQUID)
      : pillRoom(screen, extraActions, leadRoom, LIQUID);

  const [nameWidth, setNameWidth] = useState<number | null>(null);
  const [lineWidth, setLineWidth] = useState(0);
  const [trailingWidth, setTrailingWidth] = useState(0);
  // The hairline border is inside the pill's width too: without it a name sized to fit loses its last letters to "…".
  const chrome =
    PAD_LEFT + PAD_RIGHT + 2 * BORDER + (lead ? LEAD + GAP : 0) + (trailing ? trailingWidth + GAP + TRAILING_GAP : 0);
  const words = Math.max(nameWidth ?? 0, subtitle ? lineWidth : 0);
  // Closed, the pill is a circle around its lead (no lead to close around: it stays open).
  const closed = collapsed && Boolean(lead);
  // While an agent works, the room's width whatever its step says: the steps never move it.
  const target =
    nameWidth === null ? null : closed ? HEIGHT : working ? room : Math.min(room, Math.max(MIN_WIDTH, chrome + words));

  // -1 until the words are measured: the first width is set, not sprung.
  const pillWidth = useSharedValue(-1);
  // The words' presence: they fade before the width closes on them and come back as it opens.
  const open = useSharedValue(closed ? 0 : 1);
  useEffect(() => {
    if (target === null) return;
    pillWidth.value = reduced || pillWidth.value < 0 ? target : withTiming(target, WIDTH);
  }, [target, reduced, pillWidth]);
  useEffect(() => {
    open.value = withTiming(closed ? 0 : 1, { duration: closed ? 120 : 200, easing: motion.easeOut });
  }, [closed, open]);

  const sized = useAnimatedStyle(() => ({
    width: pillWidth.value < 0 ? room : pillWidth.value,
    opacity: pillWidth.value < 0 ? 0 : 1,
  }));
  const wordsShown = useAnimatedStyle(() => ({ opacity: open.value }));

  const measured = (set: (width: number) => void) => (e: LayoutChangeEvent) =>
    set(Math.ceil(e.nativeEvent.layout.width));

  return (
    <View style={[styles.slot, { width: room }, pane && styles.centred]} pointerEvents="box-none">
      {/* What the words measure, whole, with no room limit. */}
      <View
        style={styles.measure}
        pointerEvents="none"
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      >
        <Text
          variant="callout"
          numberOfLines={1}
          maxFontSizeMultiplier={PILL_MAX}
          style={styles.title}
          onLayout={measured(setNameWidth)}
        >
          {title}
        </Text>
        {subtitle ? (
          <Text variant="caption" numberOfLines={1} maxFontSizeMultiplier={PILL_MAX} onLayout={measured(setLineWidth)}>
            <StatusWordsText words={subtitle} variant="caption" color={colors.muted} cap={PILL_MAX} />
          </Text>
        ) : null}
      </View>
      <PressScale
        to={0.97}
        onPress={onPress}
        disabled={!onPress && !onHold}
        // One buzz per gesture: a tap gets PressScale's light one (it fires on `onPress`, which a hold never reaches),
        // a hold only its own firmer one.
        {...(onHold
          ? {
              delayLongPress: 300,
              onLongPress: () => {
                haptics.medium();
                onHold();
              },
            }
          : {})}
        accessibilityRole={onPress ? "button" : "header"}
        accessibilityLabel={label}
        accessibilityHint={holdHint}
        style={sized}
      >
        {/* The same Liquid Glass as the bar's own buttons beside it (iOS 26); the blur and a hairline before. */}
        <Glass liquid intensity={70} style={[styles.pill, closed && styles.pillClosed, { borderColor: colors.line2 }]}>
          {lead ? <View style={styles.lead}>{lead}</View> : null}
          <Animated.View style={[styles.text, wordsShown]} aria-hidden pointerEvents="none">
            <WordCutText room={room - chrome} variant="callout" maxFontSizeMultiplier={PILL_MAX} style={styles.title}>
              {title}
            </WordCutText>
            {subtitle ? (
              <StatusLine
                words={subtitle}
                natural={lineWidth}
                // Closed, the line is faded out: no sliding to read it.
                box={(closed ? room : (target ?? room)) - chrome}
                reduced={reduced}
                // A step lasts a moment: it rests with "…", never sliding to show its end.
                still={working}
              />
            ) : null}
          </Animated.View>
          {trailing ? (
            <Animated.View style={[styles.trailing, wordsShown]} onLayout={measured(setTrailingWidth)}>
              {trailing}
            </Animated.View>
          ) : null}
        </Glass>
      </PressScale>
    </View>
  );
}

/**
 * The title on Android: Material 3's small app bar title, with no container (AppBarSmallTokens, AppBarTokens). From the
 * bar's start past the back arrow: the face (`LEAD`, the avatar's 32, or `leadSize`: a DM's face, as tall as the name
 * and its line, 12 off them), 16 of room (a list item's, from its avatar to its words), then the name in Title Large
 * (22/28, regular; a channel's "#" before it, `mark`) over its line in Label Medium (12/16, medium, +0.5,
 * muted), each on one line, the name cut after its last whole word (`WordCutText`), before the bar's buttons
 * (`materialBarTitleRoom`: the native bar laid a long title, a thread's first words, out under "⋮"); in a pane it
 * stands in the pane's middle (`materialPanePill`). One ripple
 * over the whole block answers a tap, and a hold (the conversation switcher) with the system's long-press tick; a tap
 * gives none. What only the glass pill does stays on iOS: closing to the face while reading up, a step that rolls in,
 * and a channel's faces after its name (its line here says who is in).
 */
function BarTitle({
  lead,
  leadSize = LEAD,
  leadGap = BAR_GAP,
  mark,
  title,
  subtitle,
  onPress,
  label,
  onHold,
  holdHint,
  extraActions = 0,
  leadRoom = 0,
}: HeaderPillProps) {
  const { colors } = useTheme();
  // In a pane (ADR 0212) there is no back button beside it: the pane's bar holds it centred on the pane, by Material's
  // numbers (its keyline, its 48-point icon buttons), and clear of the buttons when the pane is short of room.
  const pane = usePane();
  const { width: screen } = useWindowDimensions();
  const inset = useSafeAreaInsets();
  const box = pane ? materialPanePill(pane.width, extraActions, leadRoom) : null;
  const room = pane ? null : materialBarTitleRoom(screen - inset.left - inset.right, extraActions, leadRoom);
  const words = (box ? box.room : (room ?? 0)) - (lead ? leadSize + leadGap : 0) - (mark ? MARK_ROOM : 0);
  return (
    <View
      style={box ? [styles.centred, { width: box.room, marginLeft: box.shift }] : { maxWidth: room ?? undefined }}
      pointerEvents="box-none"
    >
      <Pressable
        onPress={onPress}
        disabled={!onPress && !onHold}
        {...(onHold
          ? {
              delayLongPress: 300,
              onLongPress: () => {
                haptics.medium();
                onHold();
              },
            }
          : {})}
        android_ripple={rippleOf(colors.ripple)}
        accessibilityRole={onPress ? "button" : "header"}
        accessibilityLabel={label}
        accessibilityHint={holdHint}
        style={[styles.bar, leadGap !== BAR_GAP && { gap: leadGap }]}
      >
        {lead ? <View style={[styles.lead, { width: leadSize }]}>{lead}</View> : null}
        <View style={styles.barWords} aria-hidden>
          <View style={styles.barNameRow}>
            {mark}
            <WordCutText room={words} variant="title2" maxFontSizeMultiplier={PILL_MAX} style={styles.barName}>
              {title}
            </WordCutText>
          </View>
          {subtitle ? (
            <Text
              variant="caption"
              tone="muted"
              numberOfLines={1}
              maxFontSizeMultiplier={PILL_MAX}
              style={styles.barLine}
            >
              <StatusWordsText words={subtitle} variant="caption" color={colors.muted} cap={PILL_MAX} />
            </Text>
          ) : null}
        </View>
      </Pressable>
    </View>
  );
}

/** The quiet line: each new one rolls in over the last. `still`: it never slides to show its end. */
function StatusLine({
  words,
  natural,
  box,
  reduced,
  still,
}: {
  words: StatusWords;
  natural: number;
  box: number;
  reduced: boolean;
  still: boolean;
}) {
  // As tall as the line grows (to the pill's cap), so its letters' feet aren't cut.
  const height = Math.ceil(LINE * Math.min(useFontScale(), PILL_MAX));
  return (
    <View style={[styles.lineBox, { height }]}>
      <LayoutAnimationConfig skipEntering>
        <Animated.View
          key={wordsOf(words)}
          {...(reduced ? {} : { entering: rollIn, exiting: rollOut })}
          style={styles.line}
        >
          <SlidingText words={words} natural={natural} box={box} still={reduced || still} />
        </Animated.View>
      </LayoutAnimationConfig>
    </View>
  );
}

/**
 * A line longer than the pill slides once to its end and back, so all of it gets read; it rests with "…". `still`
 * (reduced motion, an agent's passing step): it only rests.
 */
function SlidingText({
  words,
  natural,
  box,
  still,
}: {
  words: StatusWords;
  natural: number;
  box: number;
  still: boolean;
}) {
  const { colors } = useTheme();
  const x = useSharedValue(0);
  const [free, setFree] = useState(false);
  const over = natural - box;
  const long = over > 1;
  useEffect(() => {
    if (!long || still) return;
    // A marquee is constant motion: linear, so the words read at one pace.
    const ease = Easing.linear;
    const timer = setTimeout(() => {
      setFree(true);
      const out = Math.max(1400, over * 32);
      x.value = withSequence(
        withTiming(-over - 4, { duration: out, easing: ease }),
        withDelay(
          800,
          withTiming(0, { duration: out * 0.6, easing: ease }, (done) => {
            if (done) scheduleOnRN(setFree, false);
          }),
        ),
      );
    }, 1100);
    return () => {
      clearTimeout(timer);
      cancelAnimation(x);
      x.value = 0;
      setFree(false);
    };
  }, [long, over, still, x]);
  const moved = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }] }));
  return (
    <Animated.View style={[free && { width: natural + 2 }, moved]}>
      <Text variant="caption" tone="muted" numberOfLines={1} maxFontSizeMultiplier={PILL_MAX}>
        <StatusWordsText words={words} variant="caption" color={colors.muted} cap={PILL_MAX} />
      </Text>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  slot: { alignItems: "center" },
  // In a pane (ADR 0212) the pill stands in the middle of the bar on every platform: there is no back button beside it.
  centred: { alignItems: "center" },
  measure: { position: "absolute", top: 0, left: 0, width: 1000, alignItems: "flex-start", opacity: 0 },
  pill: {
    flexDirection: "row",
    alignItems: "center",
    gap: GAP,
    height: HEIGHT,
    paddingLeft: PAD_LEFT,
    paddingRight: PAD_RIGHT,
    borderRadius: HEIGHT / 2,
    borderWidth: BORDER,
    overflow: "hidden",
  },
  // A circle: the lead's box centered in the pill's height (the words, clipped, sit outside it).
  pillClosed: { paddingRight: PAD_LEFT },
  // The drawing keeps the room's width and reads the pill's as a uniform: no canvas resize during a spring.
  lead: { alignItems: "center", justifyContent: "center", width: LEAD },
  text: { flex: 1, minWidth: 0 },
  title: { fontWeight: "600", lineHeight: 20 },
  lineBox: { height: LINE, overflow: "hidden" },
  line: { position: "absolute", top: 0, left: 0, right: 0 },
  trailing: { flexDirection: "row", alignItems: "center", marginLeft: TRAILING_GAP },
  // Android's title: the face, 16, the words; at least a finger's 48 tall, its ripple over all of it.
  bar: { flexDirection: "row", alignItems: "center", gap: BAR_GAP, minHeight: 48 },
  // Their own width, cut at the bar's end (a growing basis of zero would squeeze them to nothing in a row as wide as
  // its content).
  barWords: { flexShrink: 1, minWidth: 0 },
  barNameRow: { flexDirection: "row", alignItems: "center", minWidth: 0 },
  barName: { fontWeight: "400", letterSpacing: 0 },
  barLine: { fontWeight: "500", letterSpacing: 0.5 },
});
