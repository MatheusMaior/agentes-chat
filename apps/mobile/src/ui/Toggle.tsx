import { useEffect } from "react";
import { Platform, StyleSheet } from "react-native";
import Animated, {
  interpolate,
  interpolateColor,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { haptics } from "./haptics";
import { Icon } from "./Icon";
import { Pressable } from "./Pressable";
import { rippleOf } from "./ripple";
import { Text } from "./Text";
import { motion, useTheme } from "./theme";

export interface ToggleProps {
  value: boolean;
  onChange: (value: boolean) => void;
  /** Shown on the left of the switch (and read by screen readers). */
  label: string;
}

const ANDROID = Platform.OS === "android";

/** A custom switch (never the native one) in a row with its label. */
export function Toggle({ value, onChange, label }: ToggleProps) {
  const { colors } = useTheme();
  return (
    <Pressable
      onPress={() => {
        // The switch's own feel where it lands: Android's on or off, iOS's selection tick.
        haptics.toggle(!value);
        onChange(!value);
      }}
      accessibilityRole="switch"
      accessibilityLabel={label}
      accessibilityState={{ checked: value }}
      // On iOS the switch answers on its own (its flip and a tick), as the system's: the row doesn't light. On Android
      // the whole row is the switch, as Material's list rows are: it ripples, and its handle grows under the finger.
      android_ripple={rippleOf(colors.ripple)}
      style={ANDROID ? styles.androidRow : styles.row}
    >
      {({ pressed }) => (
        <>
          <Text variant="body" style={{ flex: 1 }}>
            {label}
          </Text>
          <ToggleSwitch value={value} pressed={pressed} />
        </>
      )}
    </Pressable>
  );
}

/** A switch's flip: short, ease-out, no overshoot. */
const SWITCH = { duration: 160, easing: motion.easeOut };

/**
 * Only the switch (track and knob), for rows that bring their own press and label (a sheet action with an icon and a
 * hint). The row carries `accessibilityRole="switch"` and the checked state; `pressed` (Android) is the row's finger.
 */
export function ToggleSwitch({ value, pressed = false }: { value: boolean; pressed?: boolean }) {
  return ANDROID ? <MaterialSwitch value={value} pressed={pressed} /> : <RoundSwitch value={value} />;
}

/** iOS: the system's 46×28 shape, drawn by us. */
function RoundSwitch({ value }: { value: boolean }) {
  const { colors, reducedMotion } = useTheme();
  const k = useSharedValue(value ? 1 : 0);
  // A short ease-out: a switch flipped all day never wobbles past its stop.
  useEffect(() => {
    k.value = reducedMotion ? (value ? 1 : 0) : withTiming(value ? 1 : 0, SWITCH);
  }, [value, reducedMotion, k]);
  // The track fills and the knob turns with the knob's own travel, never a step ahead of it.
  const { ink, sunken, bg, raised } = colors;
  const knob = useAnimatedStyle(() => ({
    transform: [{ translateX: 18 * k.value }],
    backgroundColor: interpolateColor(k.value, [0, 1], [raised, bg]),
  }));
  const track = useAnimatedStyle(() => ({ backgroundColor: interpolateColor(k.value, [0, 1], [sunken, ink]) }));
  return (
    <Animated.View
      style={[
        {
          width: 46,
          height: 28,
          borderRadius: 999,
          boxShadow: "inset 0px 1px 2px 0px rgba(0, 0, 0, 0.1)",
        },
        track,
      ]}
    >
      <Animated.View
        style={[
          {
            position: "absolute",
            top: 3,
            left: 3,
            width: 22,
            height: 22,
            borderRadius: 11,
            boxShadow: "0px 1px 3px 0px rgba(0, 0, 0, 0.25)",
          },
          knob,
        ]}
      />
    </Animated.View>
  );
}

/**
 * Android: Material 3's switch (SwitchTokens). A 52×32 track with a 2dp outline while off; the handle 16 off, 24 on and
 * 28 under the finger, its centre 16 from the track's start off and 36 on; a 16dp check on the handle while on.
 */
const MATERIAL_SWITCH = {
  width: 52,
  height: 32,
  outline: 2,
  off: 16,
  on: 24,
  pressed: 28,
  icon: 16,
  offCentre: 16,
  onCentre: 36,
} as const;

/**
 * How the handle moves and grows: Material's fast spatial spring (its standard motion scheme: damping ratio 0.9,
 * stiffness 1400, unit mass), in the damping React Native's springs take.
 */
const HANDLE_SPRING = { mass: 1, stiffness: 1400, damping: 2 * 0.9 * Math.sqrt(1400) };

function MaterialSwitch({ value, pressed }: { value: boolean; pressed: boolean }) {
  const { colors, reducedMotion } = useTheme();
  const k = useSharedValue(value ? 1 : 0);
  const down = useSharedValue(pressed ? 1 : 0);
  useEffect(() => {
    k.value = reducedMotion ? (value ? 1 : 0) : withSpring(value ? 1 : 0, HANDLE_SPRING);
  }, [value, reducedMotion, k]);
  useEffect(() => {
    down.value = reducedMotion ? (pressed ? 1 : 0) : withSpring(pressed ? 1 : 0, HANDLE_SPRING);
  }, [pressed, reducedMotion, down]);
  // Off: the tonal track (Material's highest container) in the strong line's outline, the handle in that line (the
  // muted words' tone under the finger). On: the ink track, its outline gone into it, the handle in the page's color
  // with the check in ink.
  const { ink, bg, tonal, lineStrong, muted } = colors;
  const { width, height, outline, off, on, offCentre, onCentre } = MATERIAL_SWITCH;
  const big = MATERIAL_SWITCH.pressed;
  const track = useAnimatedStyle(() => ({
    backgroundColor: interpolateColor(k.value, [0, 1], [tonal, ink]),
    borderColor: interpolateColor(k.value, [0, 1], [lineStrong, ink]),
  }));
  // Placed inside the outline (an absolute child starts at the border's inner edge), on the track's middle.
  const handle = useAnimatedStyle(() => {
    const size = interpolate(down.value, [0, 1], [interpolate(k.value, [0, 1], [off, on]), big]);
    const centre = interpolate(k.value, [0, 1], [offCentre, onCentre]);
    return {
      width: size,
      height: size,
      borderRadius: size / 2,
      left: centre - outline - size / 2,
      top: height / 2 - outline - size / 2,
      backgroundColor: interpolateColor(
        k.value,
        [0, 1],
        [interpolateColor(down.value, [0, 1], [lineStrong, muted]), bg],
      ),
    };
  });
  const check = useAnimatedStyle(() => ({ opacity: k.value }));
  return (
    <Animated.View style={[{ width, height, borderRadius: height / 2, borderWidth: outline }, track]}>
      <Animated.View style={[styles.handle, handle]}>
        <Animated.View style={check}>
          <Icon name="check" size={MATERIAL_SWITCH.icon} color={ink} />
        </Animated.View>
      </Animated.View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  // A grouped row's 50 pt: 22 of text and 14 above and under it.
  row: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 14, paddingHorizontal: 14 },
  // Material's one-line list row: 56 tall, 16 at the sides, the 32 switch with 12 above and under it.
  androidRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 56,
    paddingVertical: 12,
    paddingHorizontal: 16,
  },
  handle: { position: "absolute", alignItems: "center", justifyContent: "center", overflow: "hidden" },
});
