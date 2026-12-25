import type { ComponentProps, ReactNode } from "react";
import { type StyleProp, StyleSheet, type ViewStyle } from "react-native";
import Animated, { cubicBezier } from "react-native-reanimated";
import { RISE_IN } from "./entrances";
import { composerGlass, composerSurface } from "./field-surface";
import { Glass, liquidHere, useShown } from "./Glass";
import { os } from "./Text";
import { motion, useTheme } from "./theme";

/** Whether the message field is Liquid Glass here, and with it whatever floats beside it. */
export const useFieldGlass = () => composerGlass(liquidHere, useTheme());

/**
 * The message field's own surface for what floats beside it over a conversation (a request waiting out of view, a
 * notice). Where the iPhone has Liquid Glass it is a layer behind the content (`back`, its first child), never clipped
 * to its box: the shadow the system draws around the glass is what lifts it. Elsewhere it is the raised fill with the
 * field's edge (`surface`, on the box itself).
 *
 * What comes and goes says so (`on`): its glass comes in by itself, its words fade over it (`OnGlass`), and its box
 * only moves (`Rises`), as the system draws no glass under an opacity. `there`: a conversation opens with it.
 */
export function useFieldSurface(
  radius: number,
  on?: boolean,
  there = false,
): { glass: boolean; surface: ViewStyle | null; back: ReactNode } {
  const theme = useTheme();
  if (!composerGlass(liquidHere, theme))
    return { glass: false, surface: composerSurface(theme.colors, theme.fieldEdges, os), back: null };
  return {
    glass: true,
    surface: null,
    back: (
      <Glass
        liquid
        interactive={false}
        {...(on === undefined ? {} : { on, there })}
        style={[styles.back, { borderRadius: radius }]}
      />
    ),
  };
}

/**
 * What stands on a glass that comes and goes (`Glass`'s `on`): it fades there by itself, on the glass's own time.
 * `there`: a conversation opens with it.
 */
export function OnGlass({
  on = true,
  there = false,
  style,
  children,
}: {
  on?: boolean;
  there?: boolean;
  style?: StyleProp<ViewStyle>;
  children: ReactNode;
}) {
  const { reducedMotion } = useTheme();
  const shown = useShown(on, there);
  return (
    <Animated.View style={[style, reducedMotion ? null : FADES, { opacity: shown ? 1 : 0 }]}>{children}</Animated.View>
  );
}

/**
 * What comes in over the conversation, on the field's own surface: it fades in as it rises (`entering`, `RISE_IN`'s 6
 * points). On glass it only moves, and by a transition: a layout animation keeps its view at opacity 0 until its first
 * frame, even one that only moves, and a glass asked for under one is never drawn, so its words stood on the
 * conversation's. `from`: how far under its place it starts there. `there`: a conversation opens with it, in place.
 */
export function Rises({
  glass,
  there = false,
  entering = RISE_IN,
  from = 6,
  style,
  ...rest
}: ComponentProps<typeof Animated.View> & { glass: boolean; there?: boolean; from?: number }) {
  const { reducedMotion } = useTheme();
  const placed = useShown(true, there || !glass || reducedMotion);
  if (!glass) return <Animated.View entering={there || reducedMotion ? undefined : entering} style={style} {...rest} />;
  return (
    <Animated.View
      style={[style, reducedMotion ? null : MOVES, { transform: [{ translateY: placed ? 0 : from }] }]}
      {...rest}
    />
  );
}

const IN = { transitionDuration: motion.base, transitionTimingFunction: cubicBezier(0.23, 1, 0.32, 1) };
const FADES = { ...IN, transitionProperty: "opacity" as const };
const MOVES = { ...IN, transitionProperty: "transform" as const };

const styles = StyleSheet.create({
  back: { ...StyleSheet.absoluteFill, pointerEvents: "none", borderCurve: "continuous", overflow: "visible" },
});
