import { createContext, type ReactNode, useContext, useState } from "react";
import { StyleSheet, View, type ViewStyle } from "react-native";
import Animated, { cubicBezier } from "react-native-reanimated";
import { CHROME_MAX_SCALE, Icon, motion, PressScale, TextCap, TOUCH, useTheme } from "@/ui";
import { SPACE } from "@/ui/rhythm";
import { OnGlass, Rises, useFieldGlass, useFieldSurface } from "@/ui/useFieldSurface";
import { DOCK_PILL_END } from "./screen/constants";

/** Whether the pill is here to stay, or on its way out (`DockPillRow`, the dock's): its glass goes by itself. */
export const PillStays = createContext(true);
/** Whether its conversation opened with it: its glass and its words are there from the first drawing. */
const PillThere = createContext(false);

/**
 * One line over the message field, for what waits out of view: a pill on the field's own surface, as tall as a finger's
 * target and only as wide as its words. The whole pill opens what it says. `end` is something else to do there, past a
 * thin rule.
 */
export function DockPill({
  mark,
  label,
  hint,
  role = "button",
  toward = "right",
  onPress,
  end,
  children,
}: {
  /** The agent's face or a glyph, in the pill's round end. */
  mark: ReactNode;
  label: string;
  hint?: string;
  role?: "button" | "link";
  /** Where it leads: on to what waits, or up, a card out of the pill (felt, as its folding was). */
  toward?: "right" | "up";
  onPress: () => void;
  end?: ReactNode;
  /** Its words, on one line: the first gives way ("…"), the others stay whole. */
  children: ReactNode;
}) {
  const { colors } = useTheme();
  const stays = useContext(PillStays);
  const there = useContext(PillThere);
  const { glass, surface, back } = useFieldSurface(TOUCH / 2, stays, there);
  const up = toward === "up";
  const press = {
    onPress,
    // A place to go has none.
    ...(up ? {} : { haptic: false }),
    fill: false,
    accessibilityRole: role,
    accessibilityLabel: label,
    accessibilityHint: hint,
  } as const;
  // On glass they fade by themselves, never with the pill.
  const over = (what: ReactNode, style: ViewStyle) =>
    glass ? (
      <OnGlass on={stays} there={there} style={style}>
        {what}
      </OnGlass>
    ) : (
      <View style={style}>{what}</View>
    );
  const words = over(
    <>
      <View style={styles.mark}>{mark}</View>
      <View style={styles.words}>{children}</View>
      <View style={up ? styles.up : null}>
        <Icon name={up ? "chev" : "right"} size={14} color={colors.muted} />
      </View>
    </>,
    styles.line,
  );
  return (
    <TextCap max={CHROME_MAX_SCALE}>
      {end ? (
        <View style={[styles.pill, styles.split, surface]}>
          {back}
          <PressScale {...press} style={styles.shrink} contentStyle={styles.main}>
            {words}
          </PressScale>
          {over(
            <>
              <View style={[styles.rule, { backgroundColor: colors.line2 }]} />
              {end}
            </>,
            styles.end,
          )}
        </View>
      ) : (
        <PressScale {...press} style={[styles.pill, surface]} contentStyle={styles.main}>
          {back}
          {words}
        </PressScale>
      )}
    </TextCap>
  );
}

/**
 * The pill's row over the field, from the field's left edge: the other end is for the way back to the latest messages,
 * which its words never reach. It rises into place and leaves by fading where it stood (`useLeaving`), out of the dock's
 * height from the first frame of it: what stood over its row moves with it, not after. On glass it only rises, and the
 * pill's glass and words come and go by themselves. The one a conversation opens with just stands there (`there`).
 */
export function DockPillRow({ leaving, there, children }: { leaving: boolean; there: boolean; children: ReactNode }) {
  const glass = useFieldGlass();
  const [opened] = useState(there);
  return (
    <PillStays.Provider value={!leaving}>
      <PillThere.Provider value={opened}>
        <Animated.View
          pointerEvents={leaving ? "none" : "box-none"}
          style={[
            styles.row,
            leaving ? styles.going : null,
            glass ? null : LEAVE,
            glass ? null : { opacity: leaving ? 0 : 1 },
          ]}
        >
          <Rises glass={glass} there={opened} style={styles.shrink} pointerEvents="box-none">
            {children}
          </Rises>
        </Animated.View>
      </PillThere.Provider>
    </PillStays.Provider>
  );
}

const LEAVE = {
  transitionProperty: "opacity" as const,
  transitionDuration: motion.fast,
  transitionTimingFunction: cubicBezier(0.23, 1, 0.32, 1),
};

/** What the pill leads with: as far from its left end as from its top. */
export const PILL_MARK = 24;
const ROOM = (TOUCH - PILL_MARK) / 2;

const styles = StyleSheet.create({
  // The way back's place at the row's end is never the pill's (`DOCK_PILL_END`).
  row: { flexDirection: "row", marginBottom: SPACE[2], paddingRight: DOCK_PILL_END },
  // Over what the dock keeps, as far above it as in the row.
  going: { position: "absolute", left: 0, right: 0, bottom: "100%" },
  shrink: { flexShrink: 1 },
  pill: { height: TOUCH, borderRadius: TOUCH / 2, borderCurve: "continuous" },
  split: { flexDirection: "row", alignItems: "center" },
  main: { height: TOUCH, borderRadius: TOUCH / 2, justifyContent: "center", paddingLeft: ROOM, paddingRight: SPACE[3] },
  line: { flexDirection: "row", alignItems: "center", gap: SPACE[2] },
  end: { flexDirection: "row", alignItems: "center" },
  mark: { width: PILL_MARK, height: PILL_MARK, alignItems: "center", justifyContent: "center" },
  words: { flexShrink: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: SPACE[1] },
  up: { transform: [{ rotate: "180deg" }] },
  rule: { width: StyleSheet.hairlineWidth * 2, height: 16 },
});
