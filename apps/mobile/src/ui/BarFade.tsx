import { LinearGradient } from "expo-linear-gradient";
import { memo, useMemo } from "react";
import { type StyleProp, StyleSheet, type ViewStyle } from "react-native";
import { BAR_FADE, barFade, barFadeStops } from "./bar-fade";
import { withAlpha } from "./palette";

/**
 * What a floating bar this tall (`bar`) stands on, over the list that scrolls under it: the page's color (`barFade`). No
 * blur: the system's material is a lighter gray than a black page, and showed as a band where the color over it went
 * thin. `ownGround`: the bar has its own (Android's, opaque), so only the way out under it is drawn, `reach` long.
 */
export const BarFade = memo(function BarFade({
  color,
  bar,
  reach = BAR_FADE,
  ownGround = false,
  style,
}: {
  color: string;
  bar: number;
  reach?: number;
  ownGround?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  const { band, hold } = barFade(ownGround ? 0 : bar, reach);
  const { alphas, locations } = useMemo(() => barFadeStops(hold), [hold]);
  const colors = useMemo(() => alphas.map((alpha) => withAlpha(color, alpha)), [alphas, color]);
  return (
    <LinearGradient
      pointerEvents="none"
      colors={colors as [string, string, ...string[]]}
      locations={locations as [number, number, ...number[]]}
      style={[styles.ground, { top: ownGround ? bar : 0, height: band }, style]}
    />
  );
});

const styles = StyleSheet.create({
  ground: { position: "absolute", left: 0, right: 0 },
});
