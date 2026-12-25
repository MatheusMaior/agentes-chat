/**
 * The native type scale (pure: no React Native import, so it is unit-tested).
 *
 * Body and UI text use the system font (SF Pro on iOS, Roboto on Android) at the platform's own sizes:
 * Apple's HIG text styles at the default Dynamic Type size, Material 3's type scale on Android (each style one of its
 * roles, in the role's weight, set closer than Material's own: `androidTracking`). The brand stays in
 * a rare hero number (Doto, `Count hero`) and code (mono); large titles are the system's own (bold on iOS,
 * like Mail and Settings). Counts, badges, times and countdowns are the system font, semibold, tabular (`countStyle`).
 * Every style scales with the person's text size setting; dense chrome caps its growth with
 * `CHROME_MAX_SCALE`.
 */
export type OS = "ios" | "android";

/** System font weights (no custom family: the platform picks SF Pro / Roboto at this weight). */
export const weights = {
  regular: "400",
  medium: "500",
  semibold: "600",
  bold: "700",
} as const;

export type Weight = (typeof weights)[keyof typeof weights];

/**
 * A weight as the system sets it. Material 3 sets its words in regular (400) and medium (500), and bold (700) only for
 * emphasis: it has no semibold, so semibold is medium on Android.
 */
export const weightOn = (os: OS, fontWeight: Weight): Weight =>
  os === "android" && fontWeight === weights.semibold ? weights.medium : fontWeight;

/** A style's `fontWeight` as one of `weights`, whichever way it is written ("600", 600, "semibold"); else undefined. */
export function weightOf(fontWeight: string | number | undefined): Weight | undefined {
  switch (fontWeight) {
    case "400":
    case 400:
    case "normal":
    case "regular":
      return weights.regular;
    case "500":
    case 500:
    case "medium":
      return weights.medium;
    case "600":
    case 600:
    case "semibold":
      return weights.semibold;
    case "700":
    case 700:
    case "bold":
      return weights.bold;
    default:
      return undefined;
  }
}

export type TypeStyle =
  | "largeTitle"
  | "title1"
  | "title2"
  | "title3"
  | "headline"
  | "body"
  | "callout"
  | "subhead"
  | "footnote"
  | "caption"
  | "caption2";

export interface TypeMetrics {
  fontSize: number;
  lineHeight: number;
  fontWeight: Weight;
  /** Tracking (sp), on Android (`androidTracking`); the iOS scale sets none. */
  letterSpacing?: number;
}

/** The most a dense piece of chrome (tab labels, chips, badges, timestamps) grows with the text size setting. */
export const CHROME_MAX_SCALE = 1.3;

/**
 * The most the words of a conversation, of a tab's list and of the menu grow with the system's text size: every
 * Android scale (up to 2) and iOS's larger sizes up to its second accessibility one. Past it a row's column holds a
 * word or two a line, and a name breaks in the middle.
 */
export const CONTENT_MAX_SCALE = 2;

/**
 * The lines a list row's name and its preview may take. From iOS's accessibility sizes on one line holds two or three
 * words, so each takes a second.
 */
export const rowLines = (fontScale: number, lines = 1) => (lines > 0 && fontScale > 1.5 ? Math.max(2, lines) : lines);

/** The most a text grows inside a box with a cap of its own (`TextCap`): the lower of the two. A cap of 0 is none. */
export function capWithin(own: number | null | undefined, box: number | undefined): number | undefined {
  if (box === undefined) return own ?? undefined;
  return own != null && own > 0 ? Math.min(own, box) : box;
}

/** Three labels plus their counts compete for a compact phone's width as the type grows.
 * Move all counts to the second line together, even if only one of the labels is long. */
export const stackSegmentCounts = (fontScale: number, items: readonly { count?: number | undefined }[]) =>
  fontScale >= 1.15 && items.length >= 3 && items.some((item) => item.count !== undefined);

/** At the largest text sizes, put icons and switches on their own line when the whole phone
 * is less than eleven body characters wide. A landscape or tablet layout can still fit both. */
export const fullWidthRowText = (width: number, fontScale: number) => fontScale > 1.8 && width < 11 * 17 * fontScale;

/** A count or "100%" fits by the chevron. A longer value like "14% used" needs the label's width at large sizes. */
export const inlineFigure = (fullWidth: boolean, value: string | undefined) => !fullWidth || (value?.length ?? 0) <= 4;

/** At accessibility sizes share the width vertically. Zero lines means no limit in React Native. */
export function listTextLayout(os: OS, fontScale: number, labelLines = 1, subLines = 1, hasSwitch = false) {
  const expanded = fontScale > CHROME_MAX_SCALE;
  const lines = (n: number) => (expanded && n > 0 ? Math.max(3, n) : n);
  return {
    stacked: os === "android" || expanded,
    // A switch's label must tell the whole effect of changing the setting, even beside a hint.
    labelLines: expanded && hasSwitch ? 0 : lines(labelLines),
    subLines: lines(subLines),
    summaryLines: lines(2),
  };
}

const m = (fontSize: number, lineHeight: number, fontWeight: Weight = weights.regular): TypeMetrics => ({
  fontSize,
  lineHeight,
  fontWeight,
});

/** iOS: HIG text styles at the default ("Large") Dynamic Type size. */
const IOS: Record<TypeStyle, TypeMetrics> = {
  largeTitle: m(34, 41),
  title1: m(28, 34),
  title2: m(22, 28),
  title3: m(20, 25),
  headline: m(17, 22, weights.semibold),
  body: m(17, 22),
  callout: m(16, 21),
  subhead: m(15, 20),
  footnote: m(13, 18),
  caption: m(12, 16),
  caption2: m(11, 13),
};

/**
 * The room between letters on Android (sp): none, and a hair at 12 and under, where small letters need the air. Material
 * 3's own (0.5 at 16, 0.25 at 14, 0.4 and 0.5 at 12 and 11) pulls the words apart: beside a conversation's, whose 17
 * Material never sets and so has none, a name, a placeholder and a time read as set in another font.
 */
export const androidTracking = (fontSize: number): number => (fontSize <= 12 ? 0.1 : 0);

/** One of Material 3's roles: its size and line (sp) and its weight, with our tracking. */
const role = (fontSize: number, lineHeight: number, fontWeight: Weight = weights.regular): TypeMetrics => ({
  fontSize,
  lineHeight,
  fontWeight,
  letterSpacing: androidTracking(fontSize),
});

/**
 * Android: Material 3's type scale, each style one of its roles. Large titles and title1 are headline medium (28/36,
 * the title of the medium and large app bars), title2 and title3 title large (22/28), headline title medium (16/24
 * medium), body and callout body large (16/24), subhead body medium (14/20), footnote and caption body small (12/16),
 * caption2 label small (11/16 medium). No Material 3 bar sets its title at 32/40, and the scale has no 20 or 15.
 */
const ANDROID: Record<TypeStyle, TypeMetrics> = {
  largeTitle: role(28, 36),
  title1: role(28, 36),
  title2: role(22, 28),
  title3: role(22, 28),
  headline: role(16, 24, weights.medium),
  body: role(16, 24),
  callout: role(16, 24),
  subhead: role(14, 20),
  footnote: role(12, 16),
  caption: role(12, 16),
  caption2: role(11, 16, weights.medium),
};

/**
 * The person's text size (Você › Conversa › Tamanho do texto: `textSize`, packages/client/src/lib/chat-look.ts) for the
 * whole app, as a multiplier over this scale: about 2 points a step on the 17 body (xs 13, sm 15, md 17, lg 19, xl 21),
 * the same steps the conversation's words take (`CHAT_TEXT`). It stacks on the system's own text size.
 */
export const APP_TEXT_SCALE = { xs: 13 / 17, sm: 15 / 17, md: 1, lg: 19 / 17, xl: 21 / 17 } as const;
export type AppTextSize = keyof typeof APP_TEXT_SCALE;

/** A size and its line at `k`, in whole points, the line keeping the style's own ratio to its size. */
export function scaleMetrics(
  fontSize: number,
  lineHeight: number,
  k: number,
): { fontSize: number; lineHeight: number } {
  if (k === 1) return { fontSize, lineHeight };
  const size = Math.round(fontSize * k);
  return { fontSize: size, lineHeight: Math.round((size * lineHeight) / fontSize) };
}

export function typeScale(os: OS): Record<TypeStyle, TypeMetrics> {
  return os === "android" ? ANDROID : IOS;
}

/**
 * One style's metrics, with another weight when asked (e.g. footnote semibold for labels). On Android the weight is
 * Material 3's (`weightOn`) and the style becomes the role of its size set in that weight: in medium or bold a title or
 * a label, as a button's, a chip's or a tab's words are (subhead as label large, footnote as label medium), in regular
 * the body role.
 */
export function typeStyle(os: OS, style: TypeStyle, fontWeight?: Weight): TypeMetrics {
  const base = typeScale(os)[style];
  if (!fontWeight) return base;
  return os === "android" ? role(base.fontSize, base.lineHeight, weightOn(os, fontWeight)) : { ...base, fontWeight };
}

/** The design system's text variants (`Text`). */
export type TextVariant =
  | "display"
  | "display2"
  | "title2"
  | "title3"
  | "title"
  | "body"
  | "callout"
  | "subhead"
  | "small"
  | "footnote"
  | "label"
  | "caption"
  | "cardTitle"
  | "cardKind";

/**
 * Where each variant sits on each system's scale: a style, and the weight it sets over it.
 *
 * iOS: display 34 bold (the large titles, as Mail and Settings), display2 28 bold (a question or a heading inside a
 * screen, an empty state), title2 22 semibold, title3 20 semibold (a list's section, a day's heading), title 17
 * semibold (headline), body 17/22, callout 16/21, subhead/small 15/20, footnote 13/18, label 13 semibold (an action
 * said as a word), caption 12/16. A card in a message has one hierarchy, a step under the message's words (17):
 * `cardKind` what it is, over its title (13 semibold, muted: "Mission", "Approval"); `cardTitle` its title (15
 * semibold, ink); `small` its own text (15); `footnote` what supports it (13); `label` an action said as a word.
 *
 * Android: each variant one Material 3 role. display and display2 are headline medium (28/36), bold as on the iPhone:
 * a tab's title stands where the workspace's name does on the one beside it, and Material 3's regular read as another
 * app's. title2 is title large (22/28, regular); a list's section and a day's heading (title3) title medium (16/24
 * medium, as title): Material 3 has nothing between 22 and 16, and the 22 is the bar's title. An action said as a word
 * is label large (14/20 medium), a card's title title small (14/20 medium) and what it is label medium (12/16 medium).
 */
const VARIANT_STYLE: Record<OS, Record<TextVariant, readonly [TypeStyle, Weight?]>> = {
  ios: {
    display: ["largeTitle", weights.bold],
    display2: ["title1", weights.bold],
    title2: ["title2", weights.semibold],
    title3: ["title3", weights.semibold],
    title: ["headline"],
    body: ["body"],
    callout: ["callout"],
    subhead: ["subhead"],
    small: ["subhead"],
    footnote: ["footnote"],
    label: ["footnote", weights.semibold],
    caption: ["caption"],
    cardTitle: ["subhead", weights.semibold],
    cardKind: ["footnote", weights.semibold],
  },
  android: {
    display: ["largeTitle", weights.bold],
    display2: ["title1", weights.bold],
    title2: ["title2"],
    title3: ["headline"],
    title: ["headline"],
    body: ["body"],
    callout: ["callout"],
    subhead: ["subhead"],
    small: ["subhead"],
    footnote: ["footnote"],
    label: ["subhead", weights.medium],
    caption: ["caption"],
    cardTitle: ["subhead", weights.medium],
    cardKind: ["footnote", weights.medium],
  },
};

/** Each system's variants, made once. */
const metricsOf = (os: OS) =>
  Object.fromEntries(
    Object.entries(VARIANT_STYLE[os]).map(([variant, [style, weight]]) => [variant, typeStyle(os, style, weight)]),
  ) as Record<TextVariant, TypeMetrics>;
const VARIANT_METRICS: Record<OS, Record<TextVariant, TypeMetrics>> = {
  ios: metricsOf("ios"),
  android: metricsOf("android"),
};

/**
 * A variant's metrics on `os`. `fontWeight`: a weight the text sets over its variant (`Text`'s own style); on Android
 * the variant then becomes the role of its size in that weight, as `typeStyle` makes it (a name in semibold on a body
 * line is title medium).
 */
export function variantMetrics(os: OS, variant: TextVariant, fontWeight?: Weight): TypeMetrics {
  if (!fontWeight) return VARIANT_METRICS[os][variant];
  const [style] = VARIANT_STYLE[os][variant];
  return typeStyle(os, style, fontWeight);
}

/**
 * A variant's role under a text that sets its own size or font (`Text`'s own style). A font of its own (code's mono, a
 * document's) keeps that font's spacing: no tracking. On Android a size of its own takes that size's tracking, not the
 * variant's (a caption set at 16 has none of 12's). iOS's tracking is the system font's own, whatever the size.
 */
export function ownTracking(
  os: OS,
  role: TypeMetrics,
  own: { fontSize?: number | undefined; fontFamily?: string | undefined } | null | undefined,
): TypeMetrics {
  if (own?.fontFamily != null && role.letterSpacing !== undefined) {
    const { letterSpacing: _drop, ...rest } = role;
    return rest;
  }
  if (os !== "android" || own?.fontSize == null) return role;
  return { ...role, letterSpacing: androidTracking(own.fontSize) };
}

/**
 * A number in the chrome (unread badges, section counts, times, "expira em", the undo countdown): the system
 * font, semibold (medium on Android, `weightOn`), tabular figures so it doesn't jump as it changes. Doto is only for a
 * rare hero number.
 */
export function countStyle(fontSize: number, fontWeight: Weight = weights.semibold, os: OS = "ios") {
  return {
    fontSize,
    lineHeight: Math.round(fontSize * 1.2),
    fontWeight: weightOn(os, fontWeight),
    fontVariant: ["tabular-nums"] as ["tabular-nums"],
  };
}

/**
 * A count on a pill (`<Count inverted />`: unread badges, tab badges): one line exactly the pill's height, centered
 * both ways, so "1", "12" and "99+" sit in its middle. Android's extra font padding off, or the figures sit low.
 */
export function countBadge(fontSize: number) {
  const height = Math.round(fontSize * 1.55);
  return {
    box: {
      minWidth: height,
      // Not a fixed height: the line grows with the person's text size (up to the chrome's cap) and the pill with it.
      minHeight: height,
      paddingHorizontal: Math.round(fontSize * 0.45),
      borderRadius: 999,
      alignItems: "center" as const,
      justifyContent: "center" as const,
    },
    text: {
      lineHeight: height,
      includeFontPadding: false,
      textAlign: "center" as const,
      textAlignVertical: "center" as const,
    },
  };
}

/**
 * A count's pill at the system's text size: it grows both ways with its figures, as far as chrome does. A line that grew
 * by itself left one digit in a standing oval.
 */
export const countSide = (side: number, fontScale: number) =>
  Math.round(side * Math.min(CHROME_MAX_SCALE, Math.max(1, fontScale)));

/**
 * A tile's initial (a person's face, a maker without a mark, a voter): one line exactly the tile's height, centred both
 * ways, Android's extra font padding off, as a count sits in its pill (`countBadge`). With no line height the line box
 * centres instead of the letter.
 */
export function initialText(size: number, fontSize = size * 0.42) {
  return {
    fontSize,
    lineHeight: size,
    includeFontPadding: false,
    textAlign: "center" as const,
    textAlignVertical: "center" as const,
  };
}

/**
 * Where the eye reads a line of text, from the top of its line box (points). The letters are centered in the
 * line, but text reads at its small letters (the x-height), a hair under the line's middle: an icon beside
 * text centers there, or it looks too high.
 */
export const readingMiddle = (fontSize: number, lineHeight: number) => lineHeight / 2 + 0.08 * fontSize;

/**
 * Where a line's capitals' middle sits, from the top of its line box (points). Both platforms centre the font's own
 * line in a set line height, and the system fonts' capitals sit within 0.2 pt of that middle (SF Pro, Roboto). A mark
 * beside words (a working orbit, the waiting mark, a spinner) centres here, as the web's marks do (`--cap-mid`): on
 * `readingMiddle` the words read higher than it.
 */
export const capsMiddle = (lineHeight: number) => lineHeight / 2;

/** How far over the baseline the capitals' middle stands, of the font's size (SF Pro and Roboto: 0.70–0.71 caps). */
export const CAPS_MIDDLE = 0.355;

/**
 * A chip in a line of words (`InlineChip`), at the system's text size `k` in a column `columnWidth` wide: the room it
 * takes in the line (the capitals' height, so its middle is theirs and it never reaches over the font's ascent), the
 * height of the plate it draws over that room (the line's), and its widest (half the column's, so it fits a line of
 * any message: a chip wider than what's left of a line moved to the next on Android, but was drawn where it was).
 */
export function inlineChipBox(line: { fontSize: number; lineHeight: number }, k: number, columnWidth: number) {
  return { room: 2 * CAPS_MIDDLE * line.fontSize * k, height: line.lineHeight * k, maxWidth: columnWidth / 2 };
}

/** The box that sets a lead `size` tall (an icon, a maker's mark) on a line's reading middle, never above its top. */
export function leadBox(line: { height: number; middle: number }, size: number) {
  const paddingTop = Math.max(0, line.middle - size / 2);
  return { paddingTop, height: Math.max(line.height, paddingTop + size) };
}
