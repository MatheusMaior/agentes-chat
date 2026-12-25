import { LinearGradient } from "expo-linear-gradient";
import { type ReactNode, useState } from "react";
import { StyleSheet, View } from "react-native";
import Animated, { css } from "react-native-reanimated";
import { useLivePaused } from "@/agent/live";
import { loopStyle } from "@/agent/loop";
import { useReducedMotion, useTheme } from "@/ui";

/** One crossing of the light, in ms. */
const SHEEN_MS = 2200;
/** How much of the ink the veil takes: what is left reads as the page's muted words, in both themes. */
const VEIL = 0.38;
/** The veil is three times as wide as the words, its gap in its middle: moved by this much it covers them all along. */
const SWEEP = "26%";
const CROSSING = css.keyframes({
  from: { transform: [{ translateX: `-${SWEEP}` }] },
  to: { transform: [{ translateX: SWEEP }] },
});

/** A color with an alpha, as the gradient takes it (`#rrggbb` in both themes' pages). */
const veiled = (color: string, alpha: number) =>
  `${color}${Math.round(alpha * 255)
    .toString(16)
    .padStart(2, "0")}`;

/**
 * Light running over the words of what goes on now, as the web's shimmer: a phone can't paint words with a moving
 * gradient without masking them, so the words are in ink, a veil in the page's color dims them, and a soft gap in the
 * veil crosses them from end to end. One view moved by a CSS animation on the UI thread, held while its screen isn't
 * showing. The words must stand on the page itself: over a background the veil would show as a box (`on` off there).
 * Off, or with Reduce Motion, there is no veil: the words are drawn as they are handed.
 */
export function Sheen({ on, children }: { on: boolean; children: (lit: boolean) => ReactNode }) {
  const { colors: c } = useTheme();
  const reduced = useReducedMotion();
  const paused = useLivePaused();
  const lit = on && !reduced;
  // Where the crossing is when it starts, by the clock: every line lit at once moves together, and the words turning
  // under it never start it over.
  const [delay] = useState(() => -(Date.now() % SHEEN_MS));
  return (
    <View style={styles.words}>
      {children(lit)}
      {lit ? (
        <Animated.View
          pointerEvents="none"
          style={[styles.veil, loopStyle(CROSSING, SHEEN_MS, "linear", delay, paused)]}
        >
          <LinearGradient
            start={{ x: 0, y: 0.5 }}
            end={{ x: 1, y: 0.5 }}
            colors={[veiled(c.bg, VEIL), veiled(c.bg, VEIL), veiled(c.bg, 0), veiled(c.bg, VEIL), veiled(c.bg, VEIL)]}
            locations={[0, 0.4, 0.5, 0.6, 1]}
            style={StyleSheet.absoluteFill}
          />
        </Animated.View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  words: { flexShrink: 1, minWidth: 0, overflow: "hidden" },
  veil: { position: "absolute", top: 0, bottom: 0, left: "-100%", width: "300%" },
});
