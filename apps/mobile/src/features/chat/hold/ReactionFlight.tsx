import { gradientOf } from "@agenteschat/ui/agent/engine";
import { useEffect, useMemo, useState } from "react";
import { StyleSheet, View } from "react-native";
import Animated, {
  Easing,
  type SharedValue,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { CHROME_MAX_SCALE, Text } from "@/ui";
import { BITS, flightAt, PILL_EMOJI_X } from "./flight";
import { endFlight, type Flight, landFlight } from "./store";

/** How long the emoji flies, and how long its pixels take to leave. */
const FLIGHT = 440;
const BURST = 520;
/** The room the emoji is drawn in, around its middle. */
const ROOM = 48;
/** When its pill is looked for: laid out a frame or two after the pick, then moved as the list makes room for it. */
const LOOKS = [32, 80, 160, 260, 360];
const FOLLOW = { duration: 90, easing: Easing.out(Easing.quad) };

/**
 * A reaction picked from a held message's capsule, on its way to its pill under the message (ADR 0310): it rises off
 * the capsule, falls onto the pill, whose own emoji waits for it, and lands with a few pixels in the agents' tones.
 * Drawn over every screen, for it leaves the capsule as the menu closes.
 */
export function ReactionFlight({ flight }: { flight: Flight }) {
  const { id, emoji, from, guess, find } = flight;
  const t = useSharedValue(0);
  const x = useSharedValue(guess.x);
  const y = useSharedValue(guess.y);
  const [landed, setLanded] = useState<{ x: number; y: number } | null>(null);

  useEffect(() => {
    let live = true;
    let at: { x: number; y: number } | null = null;
    const look = () =>
      void find().then((pill) => {
        if (!live || !pill) return;
        at = { x: pill.x + PILL_EMOJI_X, y: pill.y + pill.height / 2 };
        x.value = withTiming(at.x, FOLLOW);
        y.value = withTiming(at.y, FOLLOW);
      });
    const land = () => {
      if (!live) return;
      landFlight(id);
      // Its pill went off the screen meanwhile: it ends where it is, with nothing to land on.
      if (at) setLanded(at);
      else endFlight(id);
    };
    const looks = LOOKS.map((ms) => setTimeout(look, ms));
    t.value = withTiming(1, { duration: FLIGHT, easing: Easing.linear }, (done) => {
      if (done) scheduleOnRN(land);
    });
    return () => {
      live = false;
      for (const l of looks) clearTimeout(l);
    };
  }, [id, find, t, x, y]);

  const fly = useAnimatedStyle(() => {
    const at = flightAt(t.value, x.value - from.x, y.value - from.y, from.scale);
    return { transform: [{ translateX: at.x }, { translateY: at.y }, { scale: at.scale }] };
  });
  return (
    <View
      pointerEvents="none"
      importantForAccessibility="no-hide-descendants"
      accessibilityElementsHidden
      style={StyleSheet.absoluteFill}
    >
      {landed ? (
        <Burst at={landed} onEnd={() => endFlight(id)} />
      ) : (
        <Animated.View style={[styles.emoji, { left: from.x - ROOM / 2, top: from.y - ROOM / 2 }, fly]}>
          <Text variant="display2" maxFontSizeMultiplier={CHROME_MAX_SCALE}>
            {emoji}
          </Text>
        </Animated.View>
      )}
    </View>
  );
}

/** The pixels that leave the emoji as it lands. */
function Burst({ at, onEnd }: { at: { x: number; y: number }; onEnd: () => void }) {
  const t = useSharedValue(0);
  const tones = useMemo(() => (["amber", "rose", "sky", "violet"] as const).map((color) => gradientOf(color)[0]), []);
  const [end] = useState(() => onEnd);
  useEffect(() => {
    t.value = withTiming(1, { duration: BURST, easing: Easing.out(Easing.cubic) }, (done) => {
      if (done) scheduleOnRN(end);
    });
  }, [t, end]);
  return BITS.map((bit, i) => (
    <Bit key={`${bit.x}:${bit.y}`} bit={bit} at={at} tone={tones[i % tones.length] ?? ""} t={t} />
  ));
}

function Bit({
  bit,
  at,
  tone,
  t,
}: {
  bit: { x: number; y: number; size: number };
  at: { x: number; y: number };
  tone: string;
  t: SharedValue<number>;
}) {
  const style = useAnimatedStyle(() => ({
    opacity: Math.min(1, (1 - t.value) / 0.45),
    transform: [{ translateX: bit.x * t.value }, { translateY: bit.y * t.value + 6 * t.value * t.value }],
  }));
  const { size } = bit;
  return (
    <Animated.View
      style={[
        styles.bit,
        { left: at.x - size / 2, top: at.y - size / 2, width: size, height: size, backgroundColor: tone },
        style,
      ]}
    />
  );
}

const styles = StyleSheet.create({
  emoji: { position: "absolute", width: ROOM, height: ROOM, alignItems: "center", justifyContent: "center" },
  bit: { position: "absolute" },
});
