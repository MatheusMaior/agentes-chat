import { type ReactNode, useContext } from "react";
import { ActivityIndicator, Text as RNText, StyleSheet, type TextStyle, View } from "react-native";
import { DecisionKeys } from "./Decision";
import { Icon, type IconName } from "./Icon";
import { PressScale } from "./PressScale";
import { disabledButton, UNDRAWN, withAlpha } from "./palette";
import { controlRadius, RADIUS } from "./radius";
import { SPACE, TOUCH } from "./rhythm";
import { EVEN_LINES, os, systemText } from "./Text";
import { type Theme, useTheme } from "./theme";
import { CHROME_MAX_SCALE, type OS, type TypeStyle, type Weight, weights } from "./type-scale";

const ANDROID = os === "android";

/** `text`: the ghost's words with no side padding, so they start where the text above does (under a message). */
export type ButtonVariant = "primary" | "secondary" | "ghost" | "text";

export interface ButtonProps {
  variant: ButtonVariant;
  size?: ButtonSize;
  /**
   * Kept for callers, never drawn. Only a brand name (`leading`) or a disclosure state (`expanded`) accompanies the label.
   */
  icon?: IconName;
  /** Drawn before the label instead of an icon (a brand's mark), given the label's color. */
  leading?: (color: string) => ReactNode;
  label: string;
  onPress: () => void;
  /** Full width. */
  wide?: boolean;
  disabled?: boolean;
  /**
   * Working on it: a spinner over its words, which stay laid out unseen so the button keeps its size, and it can't be
   * pressed again meanwhile.
   */
  loading?: boolean;
  /** A disclosure button: the chevron and the screen reader follow the content it opens. */
  expanded?: boolean;
  /** What a screen reader hears after the label: the state the label is too short to say. */
  hint?: string;
  /** The label wraps instead of being cut: it carries a name of any length. One line keeps the button's own height. */
  wrap?: boolean;
  /** A destructive action said as words (`text`): in the danger color, as the system's destructive buttons. */
  danger?: boolean;
  /** A notification's primary action can use its agent's accessible action tone under white text. */
  tint?: string | undefined;
  /** The words' color on `tint` where white doesn't read on it (a widget's ground's main button, ADR 0324). */
  tintInk?: string | undefined;
  /** A quiet action said as words (`ghost`, `text`), in the muted color: a request's Decline beside its main one. */
  muted?: boolean;
}

/** A button's size: its height, corner, side padding and its words' style, weight and (Android) tracking. */
export interface ButtonMetrics {
  height: number;
  radius: number;
  padding: number;
  text: TypeStyle;
  weight: Weight;
  /** Material's letter spacing for the label (sp); none on iOS, which spaces the system font itself. */
  tracking?: number;
}

export type ButtonSize = "md" | "card" | "sm" | "bar" | "ask";

/**
 * In a card or a row: 34 tall, its target grown to 44 past it (`slopOf`), sized for a finger rather than a pointer.
 * Every button's corner is 30% of its height (`controlRadius`), as the web's.
 */
const SMALL: ButtonMetrics = {
  height: 34,
  radius: controlRadius(34),
  padding: 14,
  text: "subhead",
  weight: weights.semibold,
};

/**
 * Android: Material 3's common button sizes, with the house corner. Small (ButtonSmallTokens) is 40 tall with 16 at its sides and
 * Label Large words (14/20, 500, +0.1), its target grown to 48 past it; medium (ButtonMediumTokens), the wide and
 * docked one, is 56 tall with 24 at its sides and Title Medium words (16/24, 500, +0.15).
 */
const ANDROID_SMALL: ButtonMetrics = {
  height: 40,
  radius: controlRadius(40),
  padding: 16,
  text: "subhead",
  weight: weights.medium,
  tracking: 0.1,
};

/**
 * A request's decision (ADR 0273, addendum of 2026-12-14, the second round): 40 tall, its corner the card's less the 8
 * it stands from the card's edges (`RADIUS.md`), 12 at its sides. On Android Material's small button with that corner.
 */
const ASK: ButtonMetrics = {
  height: 40,
  radius: RADIUS.md,
  padding: 12,
  text: "subhead",
  weight: weights.semibold,
};
const ANDROID_ASK: ButtonMetrics = { ...ANDROID_SMALL, radius: RADIUS.md };

const SIZES: Record<OS, Record<ButtonSize, ButtonMetrics>> = {
  ios: {
    md: { height: 50, radius: controlRadius(50), padding: 22, text: "headline", weight: weights.semibold },
    // A request's footer in the conversation: the in-card small button, so the card stays a message.
    card: SMALL,
    sm: SMALL,
    // A word in a screen's top bar (Salvar, Concluir).
    bar: SMALL,
    ask: ASK,
  },
  android: {
    md: {
      height: 56,
      radius: controlRadius(56),
      padding: 24,
      text: "headline",
      weight: weights.medium,
      tracking: 0.15,
    },
    card: ANDROID_SMALL,
    sm: ANDROID_SMALL,
    // Material's bar button is its small one (filled buttons are allowed in its top app bars).
    bar: ANDROID_SMALL,
    ask: ANDROID_ASK,
  },
};

/** The running system's sizes. */
export const BUTTON_SIZES = SIZES[os];

/** A button shorter than a finger's target grows it above and below, never sideways: two 8 apart never share one. */
export function slopOf(height: number) {
  const grow = (TOUCH - height) / 2;
  return grow > 0 ? { top: grow, bottom: grow } : undefined;
}

/** A button's words in its size's type: iOS's semibold; Material's label weight and tracking on Android. */
export function buttonLabel(s: ButtonMetrics): TextStyle {
  const style = systemText(s.text, s.weight);
  return s.tracking === undefined ? style : { ...style, letterSpacing: s.tracking };
}

/** What wrapped words keep above and below them: 8, or what one line of them has in the button's own height. */
const wrapPad = (s: ButtonMetrics, words: TextStyle) =>
  Math.min(SPACE[2], (s.height - (words.lineHeight ?? s.height)) / 2);

/**
 * Primary's look: the ink, solid, with the page's color for its words (no gradient, edge lines or shadow: a phone's
 * button is a fill a finger presses). A gradient pair of the same ink for what draws it as one (`HoldButton`).
 */
export function primaryLook(theme: Pick<Theme, "colors">) {
  const { ink, bg } = theme.colors;
  return {
    gradient: [ink, ink] as const,
    shadow: "none",
    highlight: "transparent",
    lowlight: "transparent",
    text: bg,
  };
}

/** White text on an agent's action color in a notification or in the composer. */
export const TINT_TEXT = "#ffffff";

/** The ripple's strength, the theme's own (`colors.ripple` is the ink at it), for words in another color. */
const RIPPLE_ALPHA = 0.2;

/**
 * Material's text button pads its words 12 at each side (TextButtonContentPadding), so its ripple doesn't hug them;
 * the same 12 pulled back outside keeps the words where the text above starts.
 */
const TEXT_PAD = 12;

/**
 * The kit's button, touch first: 50 tall wide or in a form, 34 in a row, its corner 30% of its height, that gives under the finger with a light
 * haptic. Primary is the ink, solid; secondary a tonal fill
 * (`tonal`); ghost and text the ink's words (or the muted color's, `muted`) with no fill. A request's decision in the
 * conversation is its own size (`ask`), its buttons the ink and keys inside one (`DecisionKeys`). On Android it is
 * Material 3's (`BUTTON_SIZES`): it keeps its size and ripples in its words' color, with no haptic.
 */
export function Button({
  variant,
  size = "md",
  leading,
  label,
  onPress,
  wide = false,
  disabled = false,
  loading = false,
  expanded,
  hint,
  wrap = false,
  danger = false,
  tint,
  tintInk,
  muted = false,
}: ButtonProps) {
  const theme = useTheme();
  const { colors } = theme;
  const s = BUTTON_SIZES[size];
  const primary = variant === "primary";
  const look = primaryLook(theme);
  const off = disabledButton(colors, disabled, loading);
  // In a request's decision: the main one the ink, the others with words its keys, each filling its room.
  const keys = useContext(DecisionKeys);
  const decision = size === "ask" ? keys : null;
  const key = decision && (variant === "secondary" || variant === "ghost") ? decision : null;
  const textColor = off
    ? primary || variant === "secondary" || key
      ? off.text
      : colors.faint
    : primary
      ? tint
        ? (tintInk ?? TINT_TEXT)
        : look.text
      : key
        ? colors.ink
        : danger
          ? colors.danger
          : muted
            ? colors.muted
            : colors.ink;
  const fill = primary ? (tint ?? colors.ink) : key ? key.fill : variant === "secondary" ? colors.tonal : null;
  // `text`'s words start where the text above does: no side room on iOS; Material's, pulled back outside, on Android.
  const pullBack = ANDROID && variant === "text";
  const sides = variant === "text" ? (pullBack ? TEXT_PAD : 0) : s.padding;
  const stretch = wide || Boolean(decision && (primary || key));
  const labelColor = loading ? UNDRAWN : textColor;
  const words = buttonLabel(s);
  return (
    <PressScale
      onPress={onPress}
      disabled={disabled || loading}
      sink
      fill={false}
      accessibilityRole="button"
      accessibilityLabel={label}
      {...(hint ? { accessibilityHint: hint } : {})}
      accessibilityState={{ disabled: disabled || loading, busy: loading, expanded }}
      hitSlop={slopOf(s.height)}
      ripple={{ color: textColor === colors.ink ? colors.ripple : withAlpha(textColor, RIPPLE_ALPHA) }}
      style={[
        {
          borderRadius: s.radius,
          alignSelf: stretch ? "stretch" : "flex-start",
        },
        pullBack ? { marginHorizontal: -TEXT_PAD } : null,
        // A key's lift, outside its face (the face clips what it holds).
        key?.lift && !off ? { boxShadow: key.lift } : null,
      ]}
    >
      <View
        style={[
          styles.face,
          { minHeight: s.height, borderRadius: s.radius, paddingHorizontal: sides },
          fill ? { backgroundColor: off ? off.fill : fill } : null,
        ]}
      >
        {leading ? leading(labelColor) : null}
        <RNText
          {...(wrap ? EVEN_LINES : null)}
          numberOfLines={wrap ? 0 : 1}
          maxFontSizeMultiplier={CHROME_MAX_SCALE}
          style={[words, { color: labelColor }, wrap ? [styles.wrap, { paddingVertical: wrapPad(s, words) }] : null]}
        >
          {label}
        </RNText>
        {expanded !== undefined ? (
          <View style={expanded ? styles.turned : null}>
            <Icon name="chev" size={14} color={labelColor} />
          </View>
        ) : null}
        {loading ? (
          <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.spinner]}>
            <ActivityIndicator size="small" color={textColor} />
          </View>
        ) : null}
      </View>
    </PressScale>
  );
}

const styles = StyleSheet.create({
  // Sized by its content and the minimum height, never grown: a growing face inside the press's growing
  // Pressable fills whatever height Yoga offers when it measures to fit, so a button beside a row's text
  // stood as tall as the screen.
  face: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    overflow: "hidden",
  },
  wrap: { flexShrink: 1, textAlign: "center" },
  turned: { transform: [{ rotate: "180deg" }] },
  spinner: { alignItems: "center", justifyContent: "center" },
});
