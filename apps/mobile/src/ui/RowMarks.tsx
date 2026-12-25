import { useEffect } from "react";
import { Platform, StyleSheet, View } from "react-native";
import Animated, { interpolateColor, useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { Icon } from "./Icon";
import { SPACE } from "./rhythm";
import { useTheme } from "./theme";

const ANDROID = Platform.OS === "android";

/**
 * The marks at a row's end, in points: the system lists' chevron, a menu's up-down mark and the chosen check. Apple's
 * at the system's own sizes on iOS; Google's on Android a size up (their chevron fills less of its box).
 */
export const ROW_MARK =
  Platform.OS === "ios"
    ? ({ disclosure: 17, menu: 16, check: 20 } as const)
    : ({ disclosure: 22, menu: 20, check: 22 } as const);

/**
 * › at a row's end: it opens a screen. The system's chevron, semibold, in its tertiary gray. Nothing on Android, whose
 * lists never mark a row that goes deeper: the row still opens its screen. `tight` at the end of a pill as wide as its
 * words: the chevron is a third of its box, and the air at its sides read as a wider step there.
 */
export function Disclosure({ color, tight = false }: { color?: string; tight?: boolean }) {
  const { colors } = useTheme();
  if (ANDROID) return null;
  const mark = <Icon name="right" size={ROW_MARK.disclosure} weight="semibold" color={color ?? colors.label3} />;
  return tight ? <View style={{ marginHorizontal: -SPACE[1] }}>{mark}</View> : mark;
}

/**
 * ⇅ after a row's value: the value changes in the row, through a menu (the system's pop-up button mark). Nothing on
 * Android: the value is the row's summary under its label there, as a setting's is.
 */
export function MenuMark() {
  const { colors } = useTheme();
  if (ANDROID) return null;
  return <Icon name="updown" size={ROW_MARK.menu} weight="semibold" color={colors.label3} />;
}

/** ✓ at a row's end: the chosen option. */
export function CheckMark({ color }: { color?: string }) {
  const { colors } = useTheme();
  return <Icon name="check" size={ROW_MARK.check} weight="semibold" color={color ?? colors.ink} />;
}

/** Material 3's radio button (RadioButtonTokens, RadioButton.kt): a 20dp ring of a 2dp line, a 10dp dot, 100 ms. */
const RADIO = { size: 20, line: 2, dot: 10, ms: 100 } as const;

/**
 * A choice's radio, at the start of its row on Android (where iOS checks the chosen one at the end): the chosen one's
 * ring and dot in the brand's ink (Material's primary), the others' ring in the secondary ink. The dot grows in as it
 * is chosen, the ring changing color with it.
 */
export function RadioMark({ on }: { on: boolean }) {
  const { colors, reducedMotion } = useTheme();
  const k = useSharedValue(on ? 1 : 0);
  useEffect(() => {
    k.value = reducedMotion ? (on ? 1 : 0) : withTiming(on ? 1 : 0, { duration: RADIO.ms });
  }, [on, reducedMotion, k]);
  const { muted, ink } = colors;
  const ring = useAnimatedStyle(() => ({ borderColor: interpolateColor(k.value, [0, 1], [muted, ink]) }));
  const dot = useAnimatedStyle(() => ({ transform: [{ scale: k.value }] }));
  return (
    <Animated.View style={[styles.ring, ring]}>
      <Animated.View style={[styles.dot, { backgroundColor: ink }, dot]} />
    </Animated.View>
  );
}

/** Material 3's checkbox (CheckboxTokens): an 18dp box of a 2dp line with a 2dp corner, filled with its check when on. */
const CHECKBOX = { size: 18, line: 2, corner: 2, glyph: 14 } as const;

/**
 * One of several picks, at the start of its row on Android, where a radio would say "only one": the chosen ones filled
 * in the ink with the page's color for the check (Material's primary and on-primary), the others an outline in the
 * secondary ink.
 */
export function CheckboxMark({ on }: { on: boolean }) {
  const { colors } = useTheme();
  return (
    <View
      style={[
        styles.box,
        on ? { backgroundColor: colors.ink, borderColor: colors.ink } : { borderColor: colors.muted },
      ]}
    >
      {on ? <Icon name="check" size={CHECKBOX.glyph} weight="bold" color={colors.bg} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  box: {
    width: CHECKBOX.size,
    height: CHECKBOX.size,
    borderRadius: CHECKBOX.corner,
    borderWidth: CHECKBOX.line,
    alignItems: "center",
    justifyContent: "center",
  },
  ring: {
    width: RADIO.size,
    height: RADIO.size,
    borderRadius: RADIO.size / 2,
    borderWidth: RADIO.line,
    alignItems: "center",
    justifyContent: "center",
  },
  dot: { width: RADIO.dot, height: RADIO.dot, borderRadius: RADIO.dot / 2 },
});
