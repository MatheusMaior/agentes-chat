import type { AgentColorName } from "@agenteschat/ui/agent/engine";
import { HAND_COLS, HAND_ROWS, HAND_UP_MS, handCells } from "@agenteschat/ui/camera/hand";
import { type ReactNode, useEffect, useMemo, useRef } from "react";
import { Animated, Easing, StyleSheet, View } from "react-native";
import Svg, { Path } from "react-native-svg";
import { Text, useReducedMotion } from "@/ui";
import { SPACE } from "@/ui/rhythm";

/** The camera's pixel hand (`camera/hand.ts`) in an agent's tones, one path per ink; people's take amber. */
export function PixelHand({ color = "amber", width }: { color?: AgentColorName; width: number }) {
  const paths = useMemo(
    () => handCells(color).map(({ ink, cells }) => ({ ink, d: cells.map(([x, y]) => `M${x} ${y}h1v1h-1z`).join("") })),
    [color],
  );
  return (
    <Svg width={width} height={(width * HAND_ROWS) / HAND_COLS} viewBox={`0 0 ${HAND_COLS} ${HAND_ROWS}`}>
      {paths.map((p) => (
        <Path key={p.ink} d={p.d} fill={p.ink} />
      ))}
    </Svg>
  );
}

/**
 * A raised hand's mark: the web's white chip, the pixel hand in its owner's tones and its place in line, on a tile's
 * corner and in the call's people. `label` is what VoiceOver says.
 */
export function HandChip({ place, color, label }: { place?: number; color?: AgentColorName; label: string }) {
  return (
    <View
      style={[styles.chip, !place && styles.chipAlone]}
      accessible
      accessibilityRole="image"
      accessibilityLabel={label}
    >
      <PixelHand color={color} width={SPACE[4]} />
      {place ? (
        <Text variant="caption" style={styles.place}>
          {place}
        </Text>
      ) : null}
    </View>
  );
}

/**
 * A live face with the pixel hand coming up from behind it while `up`: the camera-off tile's raised hand, and the
 * phone camera's, which draws its room still and its face live. It slides out beside the head and bobs a pixel now and
 * then; with reduced motion it is up or down at once.
 */
export function HandFace({
  up,
  color,
  size,
  children,
}: {
  up: boolean;
  color?: AgentColorName;
  size: number;
  children: ReactNode;
}) {
  const still = useReducedMotion();
  const k = useRef(new Animated.Value(up ? 1 : 0)).current;
  const bob = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (still) {
      k.setValue(up ? 1 : 0);
      return;
    }
    const rise = Animated.timing(k, {
      toValue: up ? 1 : 0,
      duration: up ? HAND_UP_MS : HAND_UP_MS * 0.7,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    });
    rise.start();
    return () => rise.stop();
  }, [up, still, k]);
  useEffect(() => {
    if (!up || still) {
      bob.setValue(0);
      return;
    }
    // One pixel up and back, as the camera's hand steps on its grid.
    const loop = Animated.loop(
      Animated.sequence([
        Animated.delay(700),
        Animated.timing(bob, { toValue: 1, duration: 0, useNativeDriver: true }),
        Animated.delay(700),
        Animated.timing(bob, { toValue: 0, duration: 0, useNativeDriver: true }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [up, still, bob]);
  const w = size * 0.545;
  const h = (w * HAND_ROWS) / HAND_COLS;
  return (
    <View style={{ width: size, height: size }}>
      <Animated.View
        pointerEvents="none"
        style={[
          styles.hand,
          {
            left: size * 0.91,
            top: -size * 0.18,
            opacity: k,
            transform: [
              { translateX: k.interpolate({ inputRange: [0, 1], outputRange: [-w * 0.75, 0] }) },
              {
                translateY: Animated.add(
                  k.interpolate({ inputRange: [0, 1], outputRange: [h * 0.6, 0] }),
                  bob.interpolate({ inputRange: [0, 1], outputRange: [0, -h * 0.09] }),
                ),
              },
            ],
          },
        ]}
      >
        <PixelHand color={color} width={w} />
      </Animated.View>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE[1],
    height: SPACE[6],
    paddingLeft: SPACE[1],
    paddingRight: SPACE[2],
    borderRadius: SPACE[3],
    backgroundColor: "#ffffff",
    shadowColor: "#000000",
    shadowOpacity: 0.25,
    shadowRadius: 2,
    shadowOffset: { width: 0, height: 1 },
    elevation: 1,
  },
  chipAlone: { paddingRight: SPACE[1] },
  place: { color: "#17181b", fontWeight: "600", fontVariant: ["tabular-nums"] },
  hand: { position: "absolute" },
});
