import { createContext, type ReactNode, useCallback, useContext, useMemo } from "react";
import { type LayoutChangeEvent, Platform, type StyleProp, StyleSheet, View, type ViewStyle } from "react-native";
import { GestureDetector, type PanGestureConfig, usePanGesture } from "react-native-gesture-handler";
import Animated, {
  Easing,
  makeMutable,
  type SharedValue,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { holdFrom, SWIPE_OFF, swipeInsets, swipeSlop } from "@/ui/swipe";
import { giveWay, pullOf, returnVelocity, timeShown } from "./pull";

const EASE_OUT = Easing.bezier(0.23, 1, 0.32, 1);
const ANDROID = Platform.OS === "android";
const START = swipeSlop(ANDROID, false);

/** The conversation's pull to the left (0 at rest), on the UI thread: rows read it to slide and show their times. */
export const SwipeTimeContext = createContext<SharedValue<number>>(makeMutable(0));

// The pull moves every timestamp and every full-width lane by the same amount. Give each of those
// movements one worklet for the whole list. Only a bubble with its own measured width needs its own.
function usePullStyles(pull: SharedValue<number>) {
  const slide = useAnimatedStyle(() => ({ transform: [{ translateX: -pull.value }] }));
  const shown = useAnimatedStyle(() => {
    const { opacity, shift } = timeShown(pull.value);
    return { opacity, transform: [{ translateX: shift }] };
  });
  return useMemo(() => ({ slide, shown }), [slide, shown]);
}

const PullStyles = createContext<ReturnType<typeof usePullStyles> | null>(null);

/**
 * The way to the times in a conversation of bubbles or compact rows, which hold none (`timesOnPull`): pulled to the
 * left, anywhere on it, my own bubbles and every compact row slide over and every message's time (with what became of
 * mine, in bubbles) comes in at the screen's right edge, one to one with the finger on the UI thread, resisting past
 * `TIME_REVEAL`; let go, it springs back with the finger's speed (a short ease with Reduce Motion). Leftward only and
 * failed by a move to the right or up or down first: a reply's swipe (to the right) and the scroll (up and down) keep
 * theirs.
 */
export function useSwipeTimePan(pull: SharedValue<number>, enabled: boolean, reduced: boolean) {
  const down = useSharedValue(0);
  const from = useSharedValue(0);
  // One config for the screen's life: a new one each render sent the gesture's settings to the native side again.
  const config = useMemo(
    (): PanGestureConfig => ({
      enabled,
      // Offsets are [start, end]: it takes the conversation to the left, never to the right.
      activeOffsetX: [-START, 1e6],
      failOffsetX: [-1e6, SWIPE_OFF],
      failOffsetY: [-SWIPE_OFF, SWIPE_OFF],
      maxPointers: 1,
      hitSlop: swipeInsets(ANDROID),
      onBegin: (e) => {
        "worklet";
        down.value = e.absoluteX;
      },
      onActivate: (e) => {
        "worklet";
        from.value = holdFrom(0, e.absoluteX - down.value, e.translationX, START);
      },
      onUpdate: (e) => {
        "worklet";
        pull.value = pullOf(-(from.value + e.translationX));
      },
      onDeactivate: (e) => {
        "worklet";
        pull.value = reduced
          ? withTiming(0, { duration: 150, easing: EASE_OUT })
          : withSpring(0, {
              duration: 360,
              dampingRatio: 0.9,
              overshootClamping: true,
              velocity: returnVelocity(-e.velocityX),
            });
      },
    }),
    [enabled, reduced, pull, down, from],
  );
  return usePanGesture(config);
}

/** The conversation under the pull: the pan takes it anywhere on the list, its rows read it (`SwipeTimeContext`). */
export function SwipeTimeFrame({
  pull,
  gesture,
  children,
}: {
  pull: SharedValue<number>;
  gesture: ReturnType<typeof usePanGesture>;
  children: ReactNode;
}) {
  const motion = usePullStyles(pull);
  return (
    <SwipeTimeContext.Provider value={pull}>
      <PullStyles.Provider value={motion}>
        <GestureDetector gesture={gesture}>
          <View style={styles.frame} collapsable={false}>
            {children}
          </View>
        </GestureDetector>
      </PullStyles.Provider>
    </SwipeTimeContext.Provider>
  );
}

/**
 * My own message, at the screen's right edge: it slides over with the pull, so its time has room. Off (a look whose
 * rows hold their time), a plain view: no style on the UI thread for a pull that never comes.
 */
export function SwipeSlide({
  on,
  style,
  children,
}: {
  on: boolean;
  style?: StyleProp<ViewStyle>;
  children: ReactNode;
}) {
  const slide = useContext(PullStyles)?.slide;
  return on && slide ? (
    <Animated.View style={[style, slide]}>{children}</Animated.View>
  ) : (
    <View style={style}>{children}</View>
  );
}

/** What a row's body hands its bubble and the room around it, to measure them for giving way (`useGiveWay`). */
export interface Lane {
  onArea?: ((e: LayoutChangeEvent) => void) | undefined;
  onBubble?: ((e: LayoutChangeEvent) => void) | undefined;
}

const STILL_LANE: Lane = {};
type BubbleWidth = "text" | "card" | null;

/**
 * Someone else's row: the face's slot and the body side by side, moved together by the pull to the times. `giveWay`
 * (bubbles): the widest bubble, a full card or the measured words, gives way to the times; `slide`
 * (compact): they slide over with the pull; null (the looks that hold their time): plain views, with no style on the UI
 * thread and nothing measured for a pull that never comes.
 */
export function RowLanes({
  move,
  bubble,
  spare,
  slot,
  bodyStyle,
  children,
}: {
  move: "giveWay" | "slide" | null;
  bubble: BubbleWidth;
  /** The room a bubble leaves at its end before the times reach it (`giveWay`'s `spare`). */
  spare: number;
  /** The face's slot (null: a look without faces). */
  slot: { style: StyleProp<ViewStyle>; face: ReactNode } | null;
  bodyStyle: StyleProp<ViewStyle>;
  children: (lane: Lane) => ReactNode;
}) {
  if (move === "giveWay")
    return (
      <GiveWayLanes bubble={bubble} spare={spare} slot={slot} bodyStyle={bodyStyle}>
        {children}
      </GiveWayLanes>
    );
  if (move === "slide")
    return (
      <SlideLanes slot={slot} bodyStyle={bodyStyle}>
        {children}
      </SlideLanes>
    );
  return (
    <>
      {slot ? <View style={slot.style}>{slot.face}</View> : null}
      <View style={bodyStyle}>{children(STILL_LANE)}</View>
    </>
  );
}

function GiveWayLanes({
  bubble,
  spare,
  slot,
  bodyStyle,
  children,
}: {
  bubble: BubbleWidth;
  spare: number;
  slot: { style: StyleProp<ViewStyle>; face: ReactNode } | null;
  bodyStyle: StyleProp<ViewStyle>;
  children: (lane: Lane) => ReactNode;
}) {
  const giveWay = useGiveWay(spare, bubble === "card");
  const moved = bubble ? giveWay.style : undefined;
  return (
    <>
      {slot ? <Animated.View style={[slot.style, moved]}>{slot.face}</Animated.View> : null}
      <Animated.View style={[bodyStyle, moved]}>{children(bubble === "text" ? giveWay : STILL_LANE)}</Animated.View>
    </>
  );
}

function SlideLanes({
  slot,
  bodyStyle,
  children,
}: {
  slot: { style: StyleProp<ViewStyle>; face: ReactNode } | null;
  bodyStyle: StyleProp<ViewStyle>;
  children: (lane: Lane) => ReactNode;
}) {
  const slide = useContext(PullStyles)?.slide;
  return (
    <>
      {slot ? <Animated.View style={[slot.style, slide]}>{slot.face}</Animated.View> : null}
      <Animated.View style={[bodyStyle, slide]}>{children(STILL_LANE)}</Animated.View>
    </>
  );
}

/**
 * Someone else's message in a bubble: it stays where it is while the times come in, unless its bubble is too wide
 * for them; then the row gives way, only as far as they need. `onArea` measures the width the bubble may take and
 * `onBubble` its own: the difference (and `spare`, see `giveWay`) is the room at its right, which the pull fills first.
 */
export function useGiveWay(spare: number, fullWidth: boolean) {
  const pull = useContext(SwipeTimeContext);
  const area = useSharedValue(0);
  const bubble = useSharedValue(0);
  const style = useAnimatedStyle(() => ({
    transform: [{ translateX: -giveWay(pull.value, area.value, fullWidth ? null : bubble.value, spare) }],
  }));
  const onArea = useCallback(
    (e: LayoutChangeEvent) => {
      area.value = e.nativeEvent.layout.width;
    },
    [area],
  );
  const onBubble = useCallback(
    (e: LayoutChangeEvent) => {
      bubble.value = e.nativeEvent.layout.width;
    },
    [bubble],
  );
  return { style, onArea, onBubble };
}

/**
 * A message's time (and what became of mine) at the screen's right edge, on its row's middle: out of sight at rest,
 * coming in with the pull and fully there at `TIME_REVEAL`. Takes no touch. `said`: the row shows it elsewhere too, and
 * a screen reader hears it there alone.
 */
export function SwipeTime({ said, children }: { said: boolean; children: ReactNode }) {
  const shown = useContext(PullStyles)?.shown;
  if (!shown) return null;
  return (
    <Animated.View
      pointerEvents="none"
      accessibilityElementsHidden={said}
      importantForAccessibility={said ? "no-hide-descendants" : "auto"}
      style={[styles.time, shown]}
    >
      {children}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  frame: { flex: 1 },
  // In the row's gutter at the right (12 from the screen's edge), on its middle.
  time: { position: "absolute", top: 0, bottom: 0, right: 12, flexDirection: "row", alignItems: "center", gap: 4 },
});
