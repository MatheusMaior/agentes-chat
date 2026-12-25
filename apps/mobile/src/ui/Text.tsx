import type { ReactNode } from "react";
import { Platform, Text as RNText, type TextProps as RNTextProps, StyleSheet, type TextStyle } from "react-native";
import { TapText } from "./TapText";
import { useTextCap, useTextScale } from "./text-scale";
import { useTheme } from "./theme";
import {
  CHROME_MAX_SCALE,
  capWithin,
  type OS,
  ownTracking,
  readingMiddle,
  scaleMetrics,
  type TextVariant,
  type TypeStyle,
  typeStyle,
  variantMetrics,
  type Weight,
  weightOf,
  weights,
} from "./type-scale";

export type { TextVariant } from "./type-scale";
export type TextTone = "ink" | "ink2" | "muted" | "faint" | "danger" | "ok";

export interface TextProps extends RNTextProps {
  variant?: TextVariant;
  tone?: TextTone;
  children?: ReactNode;
}

const DEFAULT_TONE: Record<TextVariant, TextTone> = {
  display: "ink",
  display2: "ink",
  title2: "ink",
  title3: "ink",
  title: "ink",
  body: "ink",
  callout: "ink",
  subhead: "ink",
  small: "muted",
  footnote: "muted",
  label: "faint",
  caption: "faint",
  cardTitle: "ink",
  cardKind: "muted",
};

export const os: OS = Platform.OS === "android" ? "android" : "ios";

/**
 * Android puts the font's own padding above and below every line by default, so words sat a point or two under the
 * middle of a row whose icon was centred, and every line was a little taller than its set height. Off, the line is
 * the height the scale sets and the letters sit in its middle, as on iOS. A style that wants it back still can.
 */
const LINE_BOX: TextStyle | null = os === "android" ? { includeFontPadding: false } : null;

/** A system-font style from the native scale (for raw `RNText`/`TextInput` in the design system). */
export function systemText(style: TypeStyle, fontWeight?: Weight): TextStyle {
  return typeStyle(os, style, fontWeight);
}

/**
 * The same for a one-line `TextInput`: no line height, which iOS adds under the text of a one-line field
 * (it sits lower than a label beside it). Multi-line fields keep `systemText`.
 */
export function fieldText(style: TypeStyle, fontWeight?: Weight): TextStyle {
  const { lineHeight: _drop, ...rest } = typeStyle(os, style, fontWeight);
  return rest;
}

/**
 * `systemText` grown by the person's text size (`useTextScale`), for what people write and read as content in a raw
 * `TextInput` (a text area, a note). Chrome (buttons, chips, the search bar) keeps `systemText`.
 */
export function useSystemText(style: TypeStyle, fontWeight?: Weight): TextStyle {
  const k = useTextScale();
  const base = typeStyle(os, style, fontWeight);
  return k === 1 ? base : { ...base, ...scaleMetrics(base.fontSize, base.lineHeight, k) };
}

/** `useSystemText` for a one-line field: no line height, as `fieldText`. */
export function useFieldText(style: TypeStyle, fontWeight?: Weight): TextStyle {
  const { lineHeight: _drop, ...rest } = useSystemText(style, fontWeight);
  return rest;
}

/**
 * Variants (`variantMetrics`): display 34 bold (the large titles), display2 28 bold (a question or a heading inside a
 * screen, an empty state), title2 22 semibold, title3 20 semibold (a list's section, a day's heading), title 17
 * semibold (headline), body 17/22, callout 16/21, subhead/small 15/20, footnote 13/18, label 13 semibold, caption 12/16
 * (iOS HIG sizes). On Android each is one of Material 3's roles: headline medium 28/36 bold for the large titles, title
 * large 22/28, title medium 16/24 for a section's or a day's heading, body large 16/24, body medium 14/20, body small
 * 12/16, label large 14/20 for an action word. All in the system font, so titles sit with the rest of the OS.
 *
 * A card in a message has one hierarchy, a step under the message's words (17), whatever the card: `cardKind` what it
 * is, over its title (13 semibold, muted: "Mission", "Approval"; label medium 12/16 on Android); `cardTitle` its title
 * (15 semibold, ink; title small 14/20); `small` its own text (15); `footnote` what supports it (its state, a time, a
 * count, a detail: 13, the state's word semibold in the state's color); `label` an action said as a word (13 semibold).
 */
export function variantStyle(variant: TextVariant): TextStyle {
  return variantMetrics(os, variant);
}

/** Variants that are chrome (timestamps, meta) or already big grow less with the text size setting. */
const MAX_SCALE: Partial<Record<TextVariant, number>> = {
  display: CHROME_MAX_SCALE,
  display2: CHROME_MAX_SCALE,
  caption: CHROME_MAX_SCALE,
};

/**
 * One line of a variant on screen, grown with the text size setting as far as the variant grows: its height
 * and where the eye reads it (`readingMiddle`). `metrics`: the text's own size when it sets one over its
 * variant (e.g. `LIST_PREVIEW`).
 */
export function textLineOf(
  variant: TextVariant,
  fontScale: number,
  metrics?: { fontSize?: number; lineHeight?: number },
): { height: number; middle: number } {
  const base = variantStyle(variant);
  const max = MAX_SCALE[variant];
  const k = max ? Math.min(fontScale, max) : fontScale;
  const fontSize = (metrics?.fontSize ?? base.fontSize ?? 17) * k;
  const height = (metrics?.lineHeight ?? base.lineHeight ?? 22) * k;
  return { height, middle: readingMiddle(fontSize, height) };
}

/** Material 3 has no semibold: a semibold a text sets on its own style is medium on Android (`weightOn`). */
const MEDIUM: TextStyle = { fontWeight: weights.medium };

/**
 * Android's line breaking, iOS's: each line holds as many words as fit (`simple`). Android's own (`highQuality`)
 * evens out a paragraph's lines, so a message's lines ended a word or two short of its bubble, and a box as wide as its
 * words (a bubble, a card) was measured with one breaking and drawn with another. A text can still ask for another.
 */
const BREAKS: RNTextProps | null = os === "android" ? { textBreakStrategy: "simple" } : null;

/**
 * Centred words' lines evened out (Android's balanced breaking, iOS's push-out): no word is left alone on the last line
 * ("works.", "do?"), nor an address's end (".com") under a button's first line.
 */
export const EVEN_LINES = { textBreakStrategy: "balanced", lineBreakStrategyIOS: "push-out" } as const;

/**
 * Text in the design system's scale and tones. Names stay in ink; counts use `Count`.
 *
 * The person's text size (`useTextScale`) grows the variant's size and line. Text that sets its own `fontSize` keeps it
 * (a conversation's words follow `CHAT_TEXT`, which already has the same steps; a drawn mark sizes itself). A cap
 * (`maxFontSizeMultiplier`, or the variant's, and the box's it is in: `TextCap`) bounds the two together: the app's
 * step first, the system's text size only as far as the rest of the cap; a cap of 1 (fixed chrome) takes neither.
 *
 * On Android a weight the text sets over its variant makes the variant Material 3's role in that weight (a name in
 * semibold on a body line is title medium, 16/24 medium), and semibold is drawn medium. The roles'
 * tracking is the system font's: a text in a font of its own (code's mono, a document's font) keeps that font's, and on
 * Android a size of its own takes that size's tracking (`ownTracking`). Lines break as on iOS (`BREAKS`).
 */
export function Text({ variant = "body", tone, style, maxFontSizeMultiplier, ...rest }: TextProps) {
  const { colors } = useTheme();
  const appScale = useTextScale();
  const color = colors[tone ?? DEFAULT_TONE[variant]];
  const cap = capWithin(maxFontSizeMultiplier ?? MAX_SCALE[variant], useTextCap());
  // Android reads the style's own weight and font too; iOS reads the style only to grow it.
  const own = appScale === 1 && os === "ios" ? null : StyleSheet.flatten(style);
  const fixed = own?.fontSize != null || (cap != null && cap > 0 && cap <= 1);
  const k = appScale === 1 || fixed ? 1 : cap != null && cap > 0 ? Math.min(appScale, cap) : appScale;
  const weight = os === "android" ? weightOf(own?.fontWeight) : undefined;
  const role = variantMetrics(os, variant, weight);
  const base = ownTracking(os, role, own);
  const sized = k === 1 ? base : { ...base, ...scaleMetrics(base.fontSize, base.lineHeight, k) };
  // A line set over the variant (and no size of its own) grows with the size, or the letters clip.
  const line = k !== 1 && own?.lineHeight != null ? { lineHeight: Math.round(own.lineHeight * k) } : null;
  const Words = rest.onPress ? TapText : RNText;
  return (
    <Words
      {...BREAKS}
      {...rest}
      maxFontSizeMultiplier={k !== 1 && cap != null && cap > 0 ? Math.max(1, cap / k) : cap}
      style={[LINE_BOX, sized, { color }, style, line, weight === weights.semibold ? MEDIUM : null]}
    />
  );
}
