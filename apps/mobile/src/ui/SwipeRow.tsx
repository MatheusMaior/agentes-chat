import { type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Platform, Pressable, StyleSheet, View } from "react-native";
import ReanimatedSwipeable, {
  type SwipeableMethods,
  SwipeDirection,
} from "react-native-gesture-handler/ReanimatedSwipeable";
import Animated, {
  interpolate,
  type SharedValue,
  useAnimatedReaction,
  useAnimatedStyle,
  useSharedValue,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { haptics } from "./haptics";
import { Icon, type IconName } from "./Icon";
import { fullSwipeSide, swipeArmed, swipeInsets, swipeOffsets } from "./swipe";
import { Text } from "./Text";
import { useReducedMotion } from "./theme";

/** What a swipe does: its word and icon on the pane, the pane's color and the word's color on it. */
export interface SwipeAction {
  label: string;
  icon: IconName;
  color: string;
  ink: string;
  onAction: () => void;
}

/** The pane's width: the row opens this far, and letting go past half of it leaves it open. */
const PANE = 92;

const ANDROID = Platform.OS === "android";
const PAN_INSETS = swipeInsets(ANDROID);
const SETTLE = ANDROID ? { mass: 1, stiffness: 480, damping: 40 } : { mass: 1, stiffness: 420, damping: 36 };
/**
 * Android: Material 3's swipe to act (SwipeToDismissBox). The row follows the finger, the action's color and its 24dp
 * icon under it, and letting go past 56 (its default positional threshold) or with a fling does the action, then the
 * row settles back. No panes to tap, no word: the icon sits 16 in from the row's edge, where a list row's own start.
 */
const ACT_AT = 56;
const ACT_ICON = 24;
const ACT_INSET = 16;

/** One action, or two side by side (Fixar · Silenciar), on a side. */
type Side = SwipeAction | readonly SwipeAction[] | undefined;
const actionsOf = (side: Side): readonly SwipeAction[] => (side ? ("label" in side ? [side] : side) : []);

/**
 * The rows waiting open on their panes (iOS: Android's never wait). A swipe of the screen's own that takes a right
 * move before a row does (Chats' swipe to You, `features/you-sky`) closes them instead while any waits, as the
 * system's lists close an open row on the next touch.
 */
type RowRef = { readonly current: SwipeableMethods | null };
const waitingRows = new Set<RowRef>();
const waitingListeners = new Set<() => void>();
const subscribeWaiting = (listener: () => void) => {
  waitingListeners.add(listener);
  return () => {
    waitingListeners.delete(listener);
  };
};
const anyWaiting = () => waitingRows.size > 0;
/** A row settling open, or closing or leaving. */
const noteWaiting = (row: RowRef, open: boolean) => {
  if (waitingRows.has(row) === open) return;
  if (open) waitingRows.add(row);
  else waitingRows.delete(row);
  for (const listener of waitingListeners) listener();
};

/** Whether any row waits open on its panes. */
export function useRowWaitingOpen(): boolean {
  return useSyncExternalStore(subscribeWaiting, anyWaiting, anyWaiting);
}

/** Closes every row waiting open. */
export function closeWaitingRows(): void {
  for (const row of [...waitingRows]) row.current?.close();
}

/**
 * A list row that swipes to an action, as the system's lists do: the row follows the finger (on the UI thread),
 * revealing the action's color under all of it and its pane with the icon and the word, always whole. As the system's
 * lists: letting go past half the pane leaves the row open on its panes (a light tap as it catches) and a tap on a pane
 * does it; pulling all the way with one action on that side is the action itself, felt as the finger first
 * crosses that line, so letting go needs no second tap. A short swipe never acts on
 * its own (it used to, past 46 points: a look at the pane pinned the row and closed it). `left` is revealed by swiping right, `right` by swiping left. The row's content must be opaque (it covers
 * the panes).
 *
 * On Android a swipe is Material's instead (`ACT_AT`): one action a side, the side's first (the others stay in the
 * row's other ways to them), done as the finger lets go past the line, felt once as it first crosses it.
 */
export function SwipeRow({ left, right, children }: { left?: Side; right?: Side; children: ReactNode }) {
  const ref = useRef<SwipeableMethods>(null);
  // Counted in `waitingRows` while it waits open; let go of when it closes or leaves.
  useEffect(() => () => noteWaiting(ref, false), []);
  // The side armed for a full swipe, read when the row settles open.
  const reach = useSharedValue(0);
  // A closed pane is physically behind the row, but still reachable by VoiceOver unless hidden explicitly.
  const [openSide, setOpenSide] = useState<-1 | 0 | 1>(0);
  const lefts = actionsOf(left);
  const rights = actionsOf(right);
  const run = (action: SwipeAction | undefined, felt = false) => {
    ref.current?.close();
    if (!action) return;
    if (!felt) haptics.light();
    action.onAction();
  };
  // `toward`: the way the row moves to show this side (right for `left`'s panes).
  const panes = (actions: readonly SwipeAction[], toward: 1 | -1) => {
    const [only, ...more] = actions;
    if (!only) return undefined;
    if (ANDROID)
      return (progress: SharedValue<number>, drag: SharedValue<number>) => (
        <Behind action={only} progress={progress} drag={drag} toward={toward} />
      );
    if (more.length === 0)
      return (progress: SharedValue<number>, drag: SharedValue<number>) => (
        <>
          <Reach drag={drag} reach={reach} toward={toward} />
          <Pane visible={openSide === toward} action={only} progress={progress} onPress={() => run(only)} />
        </>
      );
    // Two: the outer action's color under the whole row, each pane on its own color, side by side.
    const outer = actions[actions.length - 1] ?? only;
    return (progress: SharedValue<number>) => (
      <>
        <Under color={outer.color} progress={progress} />
        <View style={styles.panes}>
          {actions.map((action) => (
            <Pane
              visible={openSide === toward}
              key={action.label}
              action={action}
              progress={progress}
              fill={false}
              onPress={() => run(action)}
            />
          ))}
        </View>
      </>
    );
  };
  const renderLeft = panes(lefts, 1);
  const renderRight = panes(rights, -1);
  return (
    <ReanimatedSwipeable
      ref={ref}
      {...swipeOffsets(!!renderLeft, !!renderRight, openSide)}
      hitSlop={PAN_INSETS}
      animationOptions={SETTLE}
      enableTrackpadTwoFingerGesture={!ANDROID}
      onSwipeableOpenStartDrag={ANDROID ? undefined : closeWaitingRows}
      friction={1}
      // Past the panes the row still follows, at half the finger's pace, so a full pull is reachable and feels heavy.
      // Android's row follows the finger all the way, as Material's does.
      overshootFriction={ANDROID ? 1 : 2}
      leftThreshold={ANDROID ? ACT_AT : (PANE * Math.max(1, lefts.length)) / 2}
      rightThreshold={ANDROID ? ACT_AT : (PANE * Math.max(1, rights.length)) / 2}
      {...(renderLeft ? { renderLeftActions: renderLeft } : {})}
      {...(renderRight ? { renderRightActions: renderRight } : {})}
      // Register at release so a scroll or another swipe can close the pane even while its spring is running.
      // Android acts immediately instead. Events queued on the UI thread can arrive after the row leaves.
      onSwipeableWillOpen={(direction) => {
        if (!ref.current) return;
        if (ANDROID) run((direction === SwipeDirection.RIGHT ? lefts : rights)[0], true);
        else {
          noteWaiting(ref, true);
          setOpenSide(direction === SwipeDirection.RIGHT ? 1 : -1);
        }
      }}
      // Settled open: pulled all the way with one action, the swipe was it (the row moved right: the left pane's);
      // otherwise the row waits open and the tap marks the moment it caught.
      onSwipeableOpen={(direction) => {
        if (ANDROID || !ref.current || !waitingRows.has(ref)) return;
        const side = direction === SwipeDirection.RIGHT ? lefts : rights;
        const full = reach.value === (direction === SwipeDirection.RIGHT ? 1 : -1);
        reach.value = 0;
        if (full && side.length === 1) run(side[0], true);
        else haptics.light();
      }}
      onSwipeableWillClose={ANDROID ? undefined : () => setOpenSide(0)}
      onSwipeableClose={() => {
        reach.value = 0;
        noteWaiting(ref, false);
      }}
    >
      {children}
    </ReanimatedSwipeable>
  );
}

/** Only a side with one action can arm it. A pull on the opposite side must never commit this one. */
function Reach({ drag, reach, toward }: { drag: SharedValue<number>; reach: SharedValue<number>; toward: 1 | -1 }) {
  useAnimatedReaction(
    () => drag.value * toward,
    (pulled) => {
      const side = fullSwipeSide(reach.value, toward, pulled, PANE);
      if (side === reach.value) return;
      reach.value = side;
      if (side === toward) scheduleOnRN(haptics.light);
    },
  );
  return null;
}

/**
 * Android: what a swipe uncovers, Material's way. The action's color under the whole row and its icon 16 in from the
 * edge the row leaves, growing in as the row nears the line; a tick the first time in a swipe the finger crosses it (a
 * second only after it came back under). The tick is the system's segment tick (`haptics.selection`), the nearest it
 * has to a threshold crossed; a phone without it feels nothing, as Android asks, never a plain tap in its place.
 */
function Behind({
  action,
  progress,
  drag,
  toward,
}: {
  action: SwipeAction;
  progress: SharedValue<number>;
  drag: SharedValue<number>;
  toward: 1 | -1;
}) {
  const armed = useSharedValue(false);
  useAnimatedReaction(
    () => drag.value * toward,
    (pulled) => {
      const next = swipeArmed(pulled, ACT_AT, armed.value);
      if (next === armed.value) return;
      armed.value = next;
      if (next) scheduleOnRN(haptics.selection);
    },
  );
  const grow = usePaneStyle(progress);
  return (
    <>
      <Under color={action.color} progress={progress} />
      {/* As wide as the line: the row "opens" this far, so its progress is how near the line it is. */}
      <View
        pointerEvents="none"
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={[styles.act, toward === 1 ? styles.actStart : styles.actEnd]}
      >
        <Animated.View style={grow}>
          <Icon name={action.icon} size={ACT_ICON} color={action.ink} />
        </Animated.View>
      </View>
    </>
  );
}

/** Both systems reveal the glyph with the finger, without the zoom when motion is reduced. */
function usePaneStyle(progress: SharedValue<number>) {
  const reduced = useReducedMotion();
  return useAnimatedStyle(() => {
    const k = Math.min(1, progress.value);
    return {
      opacity: interpolate(k, [0, 0.5, 1], [0, 0.6, 1]),
      transform: [{ scale: reduced ? 1 : interpolate(k, [0, 1], [0.7, 1]) }],
    };
  });
}

/** The action's color under the whole row, only while its side shows. */
function Under({ color, progress }: { color: string; progress: SharedValue<number> }) {
  const shown = useAnimatedStyle(() => ({ opacity: progress.value > 0 ? 1 : 0 }));
  return <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: color }, shown]} />;
}

/** One side's pane: the action's color under the whole row (only while its side shows) and its word at the edge. */
function Pane({
  visible,
  action,
  progress,
  fill = true,
  onPress,
}: {
  action: SwipeAction;
  progress: SharedValue<number>;
  visible: boolean;
  /** Paint the action's color under the whole row (the outer pane); else only under its own width. */
  fill?: boolean;
  onPress: () => void;
}) {
  const grow = usePaneStyle(progress);
  return (
    <>
      {fill ? <Under color={action.color} progress={progress} /> : null}
      <Pressable
        onPress={onPress}
        accessibilityRole="button"
        accessibilityLabel={action.label}
        aria-hidden={!visible}
        style={({ pressed }) => [
          styles.pane,
          !fill && { backgroundColor: action.color },
          pressed ? { opacity: 0.6 } : null,
        ]}
      >
        <Animated.View style={[styles.in, grow]}>
          <Icon name={action.icon} size={20} color={action.ink} />
          <Text variant="caption" numberOfLines={1} style={[styles.word, { color: action.ink }]}>
            {action.label}
          </Text>
        </Animated.View>
      </Pressable>
    </>
  );
}

const styles = StyleSheet.create({
  panes: { flexDirection: "row" },
  pane: { width: PANE, alignItems: "center", justifyContent: "center" },
  in: { alignItems: "center", gap: 4 },
  word: { fontWeight: "600" },
  act: { width: ACT_AT, justifyContent: "center" },
  // The row moved right (the left side): the icon at the screen's start; moved left, at its end.
  actStart: { alignItems: "flex-start", paddingLeft: ACT_INSET },
  actEnd: { alignItems: "flex-end", paddingRight: ACT_INSET },
});
