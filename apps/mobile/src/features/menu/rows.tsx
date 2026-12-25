import type { ReactNode } from "react";
import { type AccessibilityState, type StyleProp, StyleSheet, View, type ViewStyle } from "react-native";
import Animated, { Keyframe, type SharedValue, useAnimatedStyle } from "react-native-reanimated";
import { CHROME_MAX_SCALE, Icon, type IconName, RowPressable, Text, useFontScale, useTheme } from "@/ui";
import { ROOMY_ROW } from "@/ui/list-row";
import { GROUPED_ROW, SPACE } from "@/ui/rhythm";
import { motion } from "@/ui/theme";
import { listTextLayout, weights } from "@/ui/type-scale";
import { progress, rowShift, rowShows } from "./logic";

/** The menu's side: what its rows' own corners stand in from the panel's edge. */
export const PANEL_X = SPACE[3];
/** What leads a row (a workspace's mark, a place's icon) stands in one column, so every word starts on one line. */
export const LEAD = 40;
/** A workspace's mark in it: its logo, your photo or the agent mark, all this big. */
export const MARK = 36;
/** A place's icon in that column. */
const ICON = 24;
/** The mark at a row's end: the check on the workspace you are in, the arrow on "More". */
export const END_ICON = 20;

/** A workspace's row, with room for where it lives on a second line, and a place's, as tall as a settings row. */
export const ROWS = {
  workspace: { minHeight: 58, radius: 20 },
  place: { minHeight: GROUPED_ROW.minHeight, radius: 18 },
} as const;

/** A mark that takes a row's end pops into place (never as the menu is first drawn: its caller says when). */
export const POP_IN = new Keyframe({
  0: { opacity: 0, transform: [{ scale: 0.4 }] },
  100: { opacity: 1, transform: [{ scale: 1 }], easing: motion.easeOut },
}).duration(motion.morph);

/** What moves with the home's way: `x`, where it stands, and `width`, how far it goes. */
export interface Way {
  x: SharedValue<number>;
  width: number;
}

/** A piece of the menu that comes in behind the home as it goes, each a little after the one above (`lag`). */
export function Lagged({
  x,
  width,
  lag,
  style,
  children,
}: Way & { lag: number; style?: StyleProp<ViewStyle>; children: ReactNode }) {
  const at = useAnimatedStyle(() => {
    const p = progress(x.get(), width);
    return { opacity: rowShows(p), transform: [{ translateX: rowShift(p, lag) }] };
  });
  return <Animated.View style={[style, at]}>{children}</Animated.View>;
}

/** One row of the menu: what leads it, its word (with a quiet line under it), what ends it. */
export function MenuRow({
  look,
  lead,
  label,
  note,
  strong = false,
  faint = false,
  end,
  onPress,
  accessibilityState,
}: {
  look: keyof typeof ROWS;
  lead: ReactNode;
  label: string;
  note?: string | null;
  strong?: boolean;
  /** Its server didn't answer this time: still there, and still opens. */
  faint?: boolean;
  end?: ReactNode;
  onPress: () => void;
  accessibilityState?: AccessibilityState;
}) {
  const { minHeight, radius } = ROWS[look];
  // At the largest text sizes a word takes the lines it needs, as a settings row's.
  const { labelLines, subLines } = listTextLayout("ios", useFontScale());
  return (
    <RowPressable
      onPress={onPress}
      radius={radius}
      accessibilityRole="button"
      {...(accessibilityState ? { accessibilityState } : {})}
      style={[styles.row, { minHeight }]}
    >
      <View style={[styles.lead, faint ? styles.faint : null]}>{lead}</View>
      <View style={[styles.words, faint ? styles.faint : null]}>
        <Text variant={strong ? "title" : "body"} numberOfLines={labelLines} style={strong ? null : styles.medium}>
          {label}
        </Text>
        {note ? (
          <Text variant="footnote" numberOfLines={subLines}>
            {note}
          </Text>
        ) : null}
      </View>
      {end}
    </RowPressable>
  );
}

/** A place's icon, in the ink of the word beside it. */
export function PlaceIcon({ name }: { name: IconName }) {
  const { colors } = useTheme();
  return <Icon name={name} size={ICON} color={colors.ink} />;
}

/** What a place holds now, in quiet words at its row's end ("2 at work"). */
export function EndWords({ children }: { children: string }) {
  return (
    <Text variant="small" numberOfLines={1} maxFontSizeMultiplier={CHROME_MAX_SCALE} style={styles.end}>
      {children}
    </Text>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: ROOMY_ROW.gap,
    paddingLeft: SPACE[2],
    paddingRight: SPACE[4],
    paddingVertical: SPACE[1],
  },
  lead: { width: LEAD, alignItems: "center" },
  words: { flex: 1 },
  medium: { fontWeight: weights.medium },
  faint: { opacity: 0.5 },
  end: { flexShrink: 0 },
});
