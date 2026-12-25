import { formatInt } from "@agenteschat/client/lib/format";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Platform, useWindowDimensions, View } from "react-native";
import Animated, { useAnimatedStyle, useSharedValue, withSpring, withTiming } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { os } from "./Text";
import { useTheme } from "./theme";
import { CHROME_MAX_SCALE, countBadge, countSide, countStyle, type Weight, weights } from "./type-scale";

export interface CountProps {
  value: number;
  /**
   * Font size (default 14). A badge on Android is always Material's one size (`MATERIAL_BADGE`), whatever this says.
   */
  size?: number;
  /**
   * A badge: the number in the background color on an ink pill (unread counts). On Android, Material 3's large badge,
   * 16 tall, in the ink too.
   */
  inverted?: boolean;
  /**
   * An `inverted` count at the end of a conversation's row: the same pill on both systems, 20 tall.
   */
  inRow?: boolean;
  /** Text color override (e.g. on a selected filter). */
  color?: string;
  /**
   * The badge's pill color, ink by default: red is left for a count that calls on the person by name (a mention).
   */
  fill?: string;
  /** Past this, shows "max+" (unread counts: the server stops counting at 100). */
  max?: number;
  /** A rare large hero number: drawn in Doto (ROND 100). Everything else is the system font. */
  hero?: boolean;
  /** The weight (default semibold; section counts are medium). */
  weight?: Weight;
}

/** The figures of a row's count: 13 points, on a pill 20 tall (`countBadge`), as tall as the preview's line beside it. */
const ROW_COUNT = 13;

/** How far the figures travel as one number leaves and the next arrives (points). */
const ROLL = 6;

const ANDROID = Platform.OS === "android";

/**
 * Android's badge: Material 3's large badge (BadgeTokens): 16 tall and at least as wide, fully round, 4 at its sides,
 * the figures in LabelSmall (11/16, medium). The pill grows with the person's text size (up to the chrome's cap), as the
 * iOS pill does (`countSide`).
 */
const MATERIAL_BADGE = {
  box: {
    minWidth: 16,
    minHeight: 16,
    paddingHorizontal: 4,
    borderRadius: 999,
    alignItems: "center" as const,
    justifyContent: "center" as const,
  },
  text: {
    ...countStyle(11, weights.medium),
    lineHeight: 16,
    includeFontPadding: false,
    textAlign: "center" as const,
    textAlignVertical: "center" as const,
  },
};

/** Android caps a text's letters but not its line, so at a larger text size the pill holds the figures' own line. */
const OWN_LINE = ANDROID ? { lineHeight: undefined } : null;

/**
 * Every counter in the app: the system font, semibold (medium on Android, whose type has no semibold), tabular figures
 * (badges, section counts); a badge on Android is Material's (`MATERIAL_BADGE`). Doto only for the rare hero number
 * (`hero`). When the number changes it rolls: the old figures leave upward and the new ones arrive from below on a
 * spring, so a change reads as a change (never with reduced motion, nor on mount).
 */
export function Count({
  value,
  inverted = false,
  inRow = false,
  size = inRow ? ROW_COUNT : 14,
  color,
  fill,
  max,
  hero = false,
  weight,
}: CountProps) {
  const { colors, fonts, motion, reducedMotion } = useTheme();
  const { i18n } = useTranslation();
  const { fontScale } = useWindowDimensions();
  // In the person's language ("1.284" in Portuguese).
  const label =
    max !== undefined && value > max ? `${formatInt(i18n.language, max)}+` : formatInt(i18n.language, value);
  const [shown, setShown] = useState(label);
  // -1: the old figures gone upward; 1: the new ones below, about to arrive; 0: at rest.
  const k = useSharedValue(0);
  const next = useRef(label);
  next.current = label;
  const arrive = () => {
    setShown(next.current);
    k.set(1);
    k.set(withSpring(0, motion.snap));
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: only a new label starts a roll
  useEffect(() => {
    if (label === shown) return;
    if (reducedMotion) {
      setShown(label);
      return;
    }
    k.set(
      withTiming(-1, { duration: 110 }, (done) => {
        if (done) scheduleOnRN(arrive);
      }),
    );
  }, [label, reducedMotion]);
  const roll = useAnimatedStyle(() => ({
    opacity: 1 - Math.min(1, Math.abs(k.get())),
    transform: [{ translateY: k.get() * ROLL }],
  }));
  const face = hero
    ? { fontFamily: fonts.dot, fontSize: size, lineHeight: Math.round(size * 1.2) }
    : countStyle(size, weight, os);
  if (inverted) {
    const material = ANDROID && !inRow;
    const badge = material ? MATERIAL_BADGE : countBadge(size);
    const side = countSide(badge.box.minHeight, fontScale);
    return (
      <View style={[badge.box, { backgroundColor: fill ?? colors.ink, minWidth: side, minHeight: side }]}>
        <Animated.Text
          style={[material ? null : face, badge.text, fontScale > 1 && OWN_LINE, { color: color ?? colors.bg }, roll]}
          maxFontSizeMultiplier={CHROME_MAX_SCALE}
        >
          {shown}
        </Animated.Text>
      </View>
    );
  }
  return (
    <Animated.Text maxFontSizeMultiplier={CHROME_MAX_SCALE} style={[face, { color: color ?? colors.ink }, roll]}>
      {shown}
    </Animated.Text>
  );
}
