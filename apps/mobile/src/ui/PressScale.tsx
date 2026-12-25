import type { ReactNode } from "react";
import { Platform, type PressableProps, type StyleProp, StyleSheet, type ViewStyle } from "react-native";
import Animated, { type AnimatedStyle, useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { haptics } from "./haptics";
import { heldTouch } from "./held-touch";
import { Pressable } from "./Pressable";
import { rippleOf } from "./ripple";
import { motion, useTheme } from "./theme";

const ANDROID = Platform.OS === "android";

export interface PressScaleProps extends Omit<PressableProps, "style" | "children"> {
  /** Scale while pressed (default 0.97). iOS only: on Android a control keeps its size and draws `ripple`. */
  to?: number;
  /** Also sink half a point (buttons). iOS only, as `to`. */
  sink?: boolean;
  /**
   * A light haptic when the press lands (default true on iOS; none on Android, where Material's presses give none);
   * never when the finger only starts a scroll. A long press is felt as it takes (`haptics.medium`) either way: it opens
   * a menu.
   */
  haptic?: boolean;
  /** Only a tap presses it, wherever it stands (`Pressable`): what a flick must never press, such as a decision. */
  tapOnly?: boolean;
  /**
   * The press area fills the view (default true: a sized circle or tile centers its content). Off for
   * content-sized controls: a growing press area takes whatever height Yoga offers when it measures a row
   * to fit, so a button stood as tall as the screen.
   */
  fill?: boolean;
  /**
   * How the content sits in the press area. `style` is the button from the outside (size, color, shadow): alignment
   * set there moves the press area, not what is inside it, so a sized circle's icon stayed in its top corner.
   */
  contentStyle?: StyleProp<ViewStyle>;
  /**
   * Android's press (`rippleOf`): Material 3's state layer, drawn from the finger over the control, in the theme's
   * `ripple` unless `color` says otherwise (the words' own color on a filled button), and in the control's shape: a
   * corner in `style` or `contentStyle` clips it. `borderless` with `radius` draws a circle that wide around the
   * middle instead, for a round control in a larger target (an icon button's 40 in its 48).
   */
  ripple?: { color?: string; borderless?: boolean; radius?: number };
  style?: StyleProp<AnimatedStyle<ViewStyle>>;
  children?: ReactNode;
}

/** Press feedback: down fast as the finger lands, back a little slower, both ease-out, no overshoot. */
export const PRESS_IN = { duration: 120, easing: motion.easeOut };
export const PRESS_OUT = { duration: 180, easing: motion.easeOut };
/**
 * A press shows after this long (ms): a finger that only starts a scroll on a control never shrinks it or flashes a
 * row (React Native's scroll views don't hold touches back as the system's own do). Too short to feel as a delay.
 */
export const PRESS_DELAY = 60;
/** A full-width row lights a beat later than a button: a list is mostly scrolled, and a flash on every scroll reads as noise. */
export const ROW_PRESS_DELAY = 80;

/**
 * Whether a style rounds its box: a corner's radius (`borderRadius`, or one corner's own) still set once its parts are
 * merged, the last part winning as React Native merges them.
 */
function rounds(style: unknown): boolean {
  const flat = Array.isArray(style) ? StyleSheet.flatten(style) : style;
  if (!flat || typeof flat !== "object") return false;
  for (const key in flat) if (key.endsWith("Radius") && (flat as Record<string, unknown>)[key]) return true;
  return false;
}

/**
 * The design system's tactile press. On iOS the control eases down as the finger lands and back on release (instant
 * with reduced motion), with a light haptic when the press lands on it. On Android it keeps its size and the system
 * draws Material's ripple over it, in its shape: React Native's ripple is a rectangle, so a rounded control clips it
 * (`overflow: "hidden"` where the corner is). Everything pressable in src/ui uses it.
 */
export const PressScale = ANDROID ? PressTarget : ScaledPress;

/** Only iOS needs a scale worklet. On Android even an idle control used to subscribe to one. */
function ScaledPress({ to = 0.97, sink = false, onPressIn, onPressOut, ...props }: PressScaleProps) {
  const { reducedMotion } = useTheme();
  const k = useSharedValue(0);
  const animated = useAnimatedStyle(() => ({
    transform: [{ scale: 1 - (1 - to) * k.value }, { translateY: sink ? 0.5 * k.value : 0 }],
  }));
  return (
    <PressTarget
      {...props}
      animated={animated}
      onPressIn={(e) => {
        k.value = reducedMotion ? 1 : withTiming(1, PRESS_IN);
        onPressIn?.(e);
      }}
      onPressOut={(e) => {
        k.value = reducedMotion ? 0 : withTiming(0, PRESS_OUT);
        onPressOut?.(e);
      }}
    />
  );
}

function PressTarget({
  to: _to,
  sink: _sink,
  animated,
  haptic = !ANDROID,
  fill = true,
  ripple,
  contentStyle,
  style,
  children,
  onPress,
  onLongPress,
  disabled,
  needsOffscreenAlphaCompositing,
  ...rest
}: PressScaleProps & { animated?: PressScaleProps["style"] }) {
  const { colors } = useTheme();
  const bounded = ANDROID && !ripple?.borderless;
  // The wrapper reaches as far as the press does: iOS never asks a view's children about a touch outside it (unless
  // they overflow it), so a `hitSlop` only on the Pressable, which fills the wrapper, was never reached there. Android
  // asks a clipping view's children about a touch only inside its slop, so a clipped wrapper keeps the press's reach.
  return (
    <Animated.View
      hitSlop={rest.hitSlop}
      // A faded control (`opacity` in `style`) fades as one picture: Android otherwise fades its fill and its words
      // apart, so the words showed the fill through them (a disabled primary's label at about 2:1).
      needsOffscreenAlphaCompositing={needsOffscreenAlphaCompositing}
      style={[style, animated, bounded && rounds(style) ? styles.clip : null]}
    >
      <Pressable
        unstable_pressDelay={PRESS_DELAY}
        android_ripple={rippleOf(ripple?.color ?? colors.ripple, {
          foreground: true,
          ...(ripple?.borderless ? { borderless: true } : {}),
          ...(ripple?.radius !== undefined ? { radius: ripple.radius } : {}),
        })}
        {...rest}
        disabled={disabled}
        style={[fill ? styles.fill : undefined, contentStyle, bounded && rounds(contentStyle) ? styles.clip : null]}
        {...(onPress
          ? {
              onPress: (e: Parameters<NonNullable<PressableProps["onPress"]>>[0]) => {
                if (haptic && !disabled) haptics.light();
                onPress(e);
              },
            }
          : {})}
        {...(onLongPress
          ? {
              onLongPress: (e: Parameters<NonNullable<PressableProps["onLongPress"]>>[0]) => {
                haptics.medium();
                heldTouch.set(true);
                onLongPress(e);
              },
            }
          : {})}
      >
        {children}
      </Pressable>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  fill: { flexGrow: 1 },
  // The ripple drawn over the control keeps its corners (a foreground drawn by the pressable itself is clipped with
  // it, its children too).
  clip: { overflow: "hidden" },
});
