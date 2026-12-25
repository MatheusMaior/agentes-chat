import { type ReactNode, useMemo, useState } from "react";
import { Platform, StyleSheet, View } from "react-native";
import { GestureDetector, type PanGesture, type PanGestureConfig, usePanGesture } from "react-native-gesture-handler";
import Animated, {
  Easing,
  interpolate,
  type SharedValue,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { haptics, Icon, useTheme } from "@/ui";
import { holdFrom, SWIPE_OFF, swipeInsets, swipeSlop } from "@/ui/swipe";
import { REPLY_AT, replyArmed, replyOnRelease, returnVelocity, rubberband } from "./pull";

/** How far the row follows the finger freely; past it the pull resists. */
const TRAVEL = 72;
const ANDROID = Platform.OS === "android";
const START = swipeSlop(ANDROID, false);
/** The reply mark: a plate at the row's left edge, under where the row slides from. */
const MARK = 32;
const EASE_OUT = Easing.bezier(0.23, 1, 0.32, 1);

/**
 * Swipe a message to the right to answer it in the conversation (the quote above the field). The row follows the
 * finger one to one on the UI thread and resists past `TRAVEL`; crossing `REPLY_AT` arms the reply with one tick
 * (pulling back disarms it), and the reply happens on letting go: armed, or flicked hard enough to have
 * crossed the line. Letting go springs the row back with the finger's speed. A vertical move fails the gesture at once,
 * so the list scrolls as before.
 *
 * Off (`enabled` false, a message still on its way) the same views stand around the row with the gesture disabled:
 * a message turning from sending to sent keeps its row mounted instead of being drawn again.
 *
 * `waitFor` is the row's hold (ADR 0310): the swipe starts only once it failed, which a finger moving does at once, so
 * a finger dragged sideways from a held message to its menu never answers it as well.
 *
 * The mark mounts only on the first real swipe. Scrolling through the conversation never asks JS to draw it.
 */
export function SwipeReply({
  enabled,
  onReply,
  waitFor,
  children,
}: {
  enabled: boolean;
  onReply: () => void;
  waitFor?: PanGesture | undefined;
  children: ReactNode;
}) {
  const { reducedMotion } = useTheme();
  const x = useSharedValue(0);
  const down = useSharedValue(0);
  const from = useSharedValue(0);
  const armed = useSharedValue(false);
  const [marked, setMarked] = useState(false);
  // One config for the row's life: a new one on each render sent the gesture's settings to the native side and its
  // callbacks to the UI thread again, the render a touch makes (the mark) included.
  const config = useMemo((): PanGestureConfig => {
    const showMark = () => setMarked(true);
    const tap = ANDROID ? haptics.selection : haptics.light;
    const reply = (tapped: boolean) => {
      // A flick commits without having crossed the line: its tap comes with the reply.
      if (!tapped) tap();
      onReply();
    };
    return {
      enabled,
      ...(waitFor ? { requireToFail: waitFor } : {}),
      // Offsets are [start, end]: the pan activates past `end` to the right (or before `start` to the left, never
      // here), so only a rightward move takes the row, as far as a list's row asks for. A move left, or up or down
      // before that, fails it at once and the list keeps the scroll: vertical motion is always the list's.
      activeOffsetX: [-1e6, START],
      failOffsetX: [-SWIPE_OFF, 1e6],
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
        scheduleOnRN(showMark);
      },
      onUpdate: (e) => {
        "worklet";
        const tx = Math.max(0, from.value + e.translationX);
        x.value = tx <= TRAVEL ? tx : TRAVEL + rubberband(tx - TRAVEL, TRAVEL);
        // On the frame the line is crossed, the tap lands with the mark filling in; nothing else leaves the UI thread.
        const ready = replyArmed(tx, armed.value);
        if (ready !== armed.value) {
          armed.value = ready;
          if (ready) scheduleOnRN(tap);
        }
      },
      onDeactivate: (e) => {
        "worklet";
        const wasArmed = armed.value;
        armed.value = false;
        if (replyOnRelease(from.value + e.translationX, e.velocityX, wasArmed, e.canceled))
          scheduleOnRN(reply, wasArmed);
        x.value = reducedMotion
          ? withTiming(0, { duration: 150, easing: EASE_OUT })
          : withSpring(0, {
              duration: 360,
              dampingRatio: 0.9,
              overshootClamping: true,
              velocity: returnVelocity(e.velocityX),
            });
      },
    };
  }, [enabled, onReply, waitFor, reducedMotion, x, down, from, armed]);
  const pan = usePanGesture(config);
  const slide = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }] }));
  return (
    <GestureDetector gesture={pan}>
      <View>
        {marked ? <ReplyMark x={x} armed={armed} /> : null}
        <Animated.View style={slide}>{children}</Animated.View>
      </View>
    </GestureDetector>
  );
}

/**
 * The reply mark at the row's left edge, under where the row slides from: it grows in with the pull and settles whole
 * once the reply is armed.
 */
function ReplyMark({ x, armed }: { x: SharedValue<number>; armed: SharedValue<boolean> }) {
  const { colors, reducedMotion } = useTheme();
  const mark = useAnimatedStyle(() => ({
    opacity: interpolate(x.value, [0, REPLY_AT * 0.75], [0, 1], "clamp"),
    transform: [
      { scale: reducedMotion || armed.value ? 1 : interpolate(x.value, [0, REPLY_AT], [0.72, 0.92], "clamp") },
    ],
  }));
  const ready = useAnimatedStyle(() => ({ opacity: armed.value ? 1 : 0 }));
  return (
    <Animated.View
      pointerEvents="none"
      style={[styles.mark, { backgroundColor: colors.plate }, mark]}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <Icon name="replyTo" size={16} color={colors.ink2} />
      <Animated.View style={[styles.ready, { backgroundColor: colors.action }, ready]}>
        <Icon name="replyTo" size={16} color={colors.onAction} />
      </Animated.View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  ready: {
    ...StyleSheet.absoluteFill,
    borderRadius: MARK / 2,
    alignItems: "center",
    justifyContent: "center",
  },
  mark: {
    position: "absolute",
    left: 16,
    top: "50%",
    marginTop: -MARK / 2,
    width: MARK,
    height: MARK,
    borderRadius: MARK / 2,
    alignItems: "center",
    justifyContent: "center",
  },
});
