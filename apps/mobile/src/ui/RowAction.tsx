import { type AccessibilityRole, Platform, Text as RNText, StyleSheet, type TextStyle, View } from "react-native";
import { PressScale } from "./PressScale";
import { MESSAGE_CARD_X, TOUCH } from "./rhythm";
import { systemText } from "./Text";
import { useTheme } from "./theme";
import { CHROME_MAX_SCALE, weights } from "./type-scale";

const ANDROID = Platform.OS === "android";

/** The action's height: the line's first row it shares a middle with. */
const ROW_H = 32;

/**
 * Its words: a footnote in semibold on iOS; on Android Material's text button label (Label Large: 14/20, 500).
 */
const WORDS: TextStyle = ANDROID ? systemText("subhead", weights.medium) : systemText("footnote", weights.semibold);

/**
 * A row's action beside a line (Abrir on a team check, "Deixar Ana falar com ela" under a mention's reach): words
 * only, as tall as the line's first row so they share a middle, a finger's target past it (`TOUCH`). On Android a text
 * button's: Material's label, and its press a capsule ripple instead of the scale. `onPress` brings its own haptic, if
 * any.
 */
export function RowAction({
  label,
  onPress,
  accessibilityLabel,
  accessibilityRole = "button",
  strong = false,
  disabled = false,
}: {
  label: string;
  onPress: () => void;
  /** Read aloud instead of the label. */
  accessibilityLabel?: string;
  accessibilityRole?: AccessibilityRole;
  /** The row's main action among several (Send beside Not now): its word in ink. */
  strong?: boolean;
  disabled?: boolean;
}) {
  const { colors } = useTheme();
  return (
    <PressScale
      to={0.95}
      haptic={false}
      onPress={onPress}
      disabled={disabled}
      accessibilityRole={accessibilityRole}
      accessibilityLabel={accessibilityLabel ?? label}
      hitSlop={(TOUCH - ROW_H) / 2}
      // Material's text button is a capsule: its ripple takes that shape.
      style={[styles.row, ANDROID ? styles.capsule : null]}
    >
      {/* The press area fills the row; the word alone in it sat at its top. */}
      <View style={styles.face}>
        <RNText maxFontSizeMultiplier={CHROME_MAX_SCALE} style={[WORDS, { color: strong ? colors.ink : colors.muted }]}>
          {label}
        </RNText>
      </View>
    </PressScale>
  );
}

/** The room around the action's word inside its press area. */
const FACE_PAD = 4;

/**
 * The side padding of a card whose row can end in a `RowAction` (a team check, a mention's reach): its first icon and
 * the action's word as far from the card's edges as every card's content in a message (`MESSAGE_CARD_X`).
 */
export const ROW_CARD_INSET = { paddingLeft: MESSAGE_CARD_X, paddingRight: MESSAGE_CARD_X - FACE_PAD } as const;

const styles = StyleSheet.create({
  row: { height: ROW_H },
  capsule: { borderRadius: ROW_H / 2 },
  face: { flexGrow: 1, paddingHorizontal: FACE_PAD, alignItems: "center", justifyContent: "center" },
});
