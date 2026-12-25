import { NavigationContext } from "expo-router/react-navigation";
import { type ReactNode, useCallback, useContext, useEffect, useRef, useState } from "react";
import { Platform, Pressable, type PressableProps, type StyleProp, StyleSheet, type ViewStyle } from "react-native";
import Animated, { type CSSTransitionProperties, cubicBezier } from "react-native-reanimated";
import { haptics } from "./haptics";
import { heldTouch } from "./held-touch";
import { ROW_PRESS_DELAY } from "./PressScale";
import { rippleOf } from "./ripple";
import { closeWaitingRows } from "./swipe-open";
import { holdAfter, useTap } from "./tap";
import { useTheme } from "./theme";

/** Android presses a row with Material's ripple instead of the lit gray. */
const ANDROID = Platform.OS === "android";

/**
 * How a lit row goes out, the system lists' own: at once under the finger, then out over 0.3 s, ease-out (only its
 * opacity moves, on the UI thread).
 */
export const ROW_OUT_MS = 300;
const EASE_OUT = cubicBezier(0.23, 1, 0.32, 1);
/** How long a held row waits for the screen it opens before it goes out anyway (a tap that opened nothing). */
const HOLD_WAIT = 450;

type Fade = Pick<ViewStyle, "opacity"> & CSSTransitionProperties<ViewStyle>;
const LIT: Fade = { opacity: 1, transitionProperty: "opacity", transitionDuration: 0 };
const OUT: Fade = {
  opacity: 0,
  transitionProperty: "opacity",
  transitionDuration: ROW_OUT_MS,
  transitionTimingFunction: EASE_OUT,
};

type Held = "no" | "waiting";

export interface RowPressableProps extends Omit<PressableProps, "style" | "children"> {
  style?: StyleProp<ViewStyle>;
  /**
   * The row opens a screen: it stays lit until that screen covers it, then goes out underneath, so the list is plain
   * again when the person comes back (a row lit until the way back ended read as stuck). iOS only: Material holds no
   * pressed row.
   */
  hold?: boolean;
  /**
   * Lights under the finger (default true); off where the control in it answers on its own (a switch's row). iOS only:
   * on Android the whole row ripples, a switch's too, as Material's toggleable rows do.
   */
  light?: boolean;
  /** The lit color where the row doesn't sit on a list's card (default the system's `rowLit`). iOS only. */
  litColor?: string;
  /** The row's own corner, when it is a rounded box of its own: the light keeps it, and so does Android's ripple. */
  radius?: number;
  children?: ReactNode;
}

/**
 * A full-width row of a list or a sheet, pressed as the system's lists press theirs, never scaled. On iOS the row
 * lights in the system's gray as the finger lands (a beat late, `ROW_PRESS_DELAY`, so a finger that only scrolls never
 * flashes it), goes out over 0.3 s when it lifts, and a quick tap still shows it lit, going out. On Android the system
 * draws Material's ripple from the finger instead (`rippleOf`, over the row's own fill), and nothing stays lit. No
 * haptic on a tap: the system's lists give none; a switch, a choice and a swipe give their own. A long press (a row's
 * menu) is felt as it takes, as the system's own hold is. While a row waits open on its swipe's keys, a tap on any row
 * only closes it (`swipe-open`). A finger that moved the list opens nothing (`tap`).
 */
export function RowPressable({
  style,
  hold = false,
  light = true,
  litColor,
  radius,
  children,
  onTouchStart,
  onPressIn,
  onPressOut,
  onPress,
  onLongPress,
  unstable_pressDelay = ROW_PRESS_DELAY,
  ...rest
}: RowPressableProps) {
  const { colors } = useTheme();
  // The screen's own navigation, read without following its state (a row never redraws when the stack moves).
  const navigation = useContext(NavigationContext);
  const [lit, setLit] = useState(false);
  const tap = useTap({ always: true });
  const held = useRef<Held>("no");
  const wait = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lights = light && !ANDROID;
  const longPress = onLongPress
    ? (e: Parameters<NonNullable<PressableProps["onLongPress"]>>[0]) => {
        haptics.medium();
        heldTouch.set(true);
        onLongPress(e);
      }
    : undefined;
  const stopWaiting = useCallback(() => {
    if (wait.current) clearTimeout(wait.current);
    wait.current = null;
  }, []);
  const release = useCallback(() => {
    held.current = "no";
    stopWaiting();
    setLit(false);
  }, [stopWaiting]);

  useEffect(() => {
    if (!hold || !lights || !navigation) return;
    return navigation.addListener("blur", () => {
      if (held.current === "waiting") release();
    });
  }, [hold, lights, navigation, release]);
  useEffect(() => stopWaiting, [stopWaiting]);

  return (
    <Pressable
      unstable_pressDelay={unstable_pressDelay}
      // A rounded row draws the ripple over its content, which its own clip then keeps inside its corners (a ripple
      // under the content is a rectangle no clip of its own reaches).
      android_ripple={rippleOf(colors.ripple, radius === undefined ? {} : { foreground: true })}
      {...rest}
      style={ANDROID && radius !== undefined ? [style, { borderRadius: radius }, styles.clip] : style}
      onTouchStart={(e) => {
        tap.landed(e);
        onTouchStart?.(e);
      }}
      onPressIn={(e) => {
        if (lights && !tap.slid(e)) setLit(true);
        onPressIn?.(e);
      }}
      onPressOut={(e) => {
        // A frame later: a tap shorter than the delay lights and lifts at once, and it must be seen lit; a press that
        // opens a screen holds it in the meantime (`onPress` runs right after this).
        if (lights)
          requestAnimationFrame(() => {
            if (held.current === "no") setLit(false);
          });
        onPressOut?.(e);
      }}
      {...(longPress ? { onLongPress: longPress } : {})}
      {...(onPress
        ? {
            onPress: (e: Parameters<NonNullable<PressableProps["onPress"]>>[0]) => {
              if (tap.slid(e)) return;
              if (longPress && tap.rested(e) >= holdAfter({ ...rest, unstable_pressDelay })) return longPress(e);
              if (closeWaitingRows()) return;
              if (hold && lights) {
                held.current = "waiting";
                setLit(true);
                stopWaiting();
                wait.current = setTimeout(release, HOLD_WAIT);
              }
              onPress(e);
            },
          }
        : {})}
    >
      {lights ? (
        <Animated.View
          pointerEvents="none"
          style={[
            StyleSheet.absoluteFill,
            { backgroundColor: litColor ?? colors.rowLit },
            radius === undefined ? null : { borderRadius: radius },
            lit ? LIT : OUT,
          ]}
        />
      ) : null}
      {children}
    </Pressable>
  );
}

const styles = StyleSheet.create({ clip: { overflow: "hidden" } });
