import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  APP_TEXT_SCALE,
  androidTracking,
  CHROME_MAX_SCALE,
  capsMiddle,
  capWithin,
  countBadge,
  countSide,
  countStyle,
  inlineFigure,
  leadBox,
  listTextLayout,
  ownTracking,
  readingMiddle,
  scaleMetrics,
  stackSegmentCounts,
  type TextVariant,
  type TypeStyle,
  typeScale,
  typeStyle,
  variantMetrics,
  type Weight,
  weightOf,
  weightOn,
  weights,
} from "../src/ui/type-scale";

/** Material 3's type roles (TypeScaleTokens): size and line (sp) and weight; our tracking (sp), `androidTracking`. */
const M3 = {
  headlineMedium: { fontSize: 28, lineHeight: 36, fontWeight: "400", letterSpacing: 0 },
  titleLarge: { fontSize: 22, lineHeight: 28, fontWeight: "400", letterSpacing: 0 },
  titleLargeEmphasized: { fontSize: 22, lineHeight: 28, fontWeight: "500", letterSpacing: 0 },
  titleMedium: { fontSize: 16, lineHeight: 24, fontWeight: "500", letterSpacing: 0 },
  titleSmall: { fontSize: 14, lineHeight: 20, fontWeight: "500", letterSpacing: 0 },
  bodyLarge: { fontSize: 16, lineHeight: 24, fontWeight: "400", letterSpacing: 0 },
  bodyMedium: { fontSize: 14, lineHeight: 20, fontWeight: "400", letterSpacing: 0 },
  bodySmall: { fontSize: 12, lineHeight: 16, fontWeight: "400", letterSpacing: 0.1 },
  labelLarge: { fontSize: 14, lineHeight: 20, fontWeight: "500", letterSpacing: 0 },
  labelMedium: { fontSize: 12, lineHeight: 16, fontWeight: "500", letterSpacing: 0.1 },
  labelSmall: { fontSize: 11, lineHeight: 16, fontWeight: "500", letterSpacing: 0.1 },
} as const;

const VARIANTS: TextVariant[] = [
  "display",
  "display2",
  "title2",
  "title3",
  "title",
  "body",
  "callout",
  "subhead",
  "small",
  "footnote",
  "label",
  "caption",
  "cardTitle",
  "cardKind",
];

const STYLES: TypeStyle[] = [
  "largeTitle",
  "title1",
  "title2",
  "title3",
  "headline",
  "body",
  "callout",
  "subhead",
  "footnote",
  "caption",
  "caption2",
];

describe("native type scale", () => {
  test("Android has no semibold: a weight over a style is the role of its size in that weight", () => {
    expect(weightOn("android", weights.semibold)).toBe(weights.medium);
    expect(weightOn("android", weights.bold)).toBe(weights.bold);
    expect(weightOn("ios", weights.semibold)).toBe(weights.semibold);
    // A button's, a chip's or a segment's words (subhead and footnote in semibold) are label large and label medium.
    expect(typeStyle("android", "subhead", weights.semibold)).toEqual(M3.labelLarge);
    expect(typeStyle("android", "footnote", weights.semibold)).toEqual(M3.labelMedium);
    expect(typeStyle("android", "caption", weights.semibold)).toEqual(M3.labelMedium);
    expect(typeStyle("android", "headline", weights.semibold)).toEqual(M3.titleMedium);
    expect(typeStyle("android", "body", weights.medium)).toEqual(M3.titleMedium);
    expect(typeStyle("android", "title3", weights.semibold)).toEqual(M3.titleLargeEmphasized);
    // Bold stays for emphasis; regular is the body role again.
    expect(typeStyle("android", "body", weights.bold)).toEqual({ ...M3.titleMedium, fontWeight: weights.bold });
    expect(typeStyle("android", "headline", weights.regular)).toEqual(M3.bodyLarge);
    for (const s of STYLES)
      for (const w of Object.values(weights))
        expect({ s, w, drawn: typeStyle("android", s, w).fontWeight }).not.toEqual({ s, w, drawn: weights.semibold });
  });

  test("Android follows Material 3: every style one of its roles, in the role's weight, its letters closer", () => {
    expect(typeScale("android")).toEqual({
      largeTitle: M3.headlineMedium,
      title1: M3.headlineMedium,
      title2: M3.titleLarge,
      title3: M3.titleLarge,
      headline: M3.titleMedium,
      body: M3.bodyLarge,
      callout: M3.bodyLarge,
      subhead: M3.bodyMedium,
      footnote: M3.bodySmall,
      caption: M3.bodySmall,
      caption2: M3.labelSmall,
    });
    // No room between the letters but a hair at 12 and under: a name, a placeholder and a conversation's words (17, a
    // size Material never sets) read as one font.
    expect([28, 22, 17, 16, 15, 14, 13, 12, 11].map(androidTracking)).toEqual([0, 0, 0, 0, 0, 0, 0, 0.1, 0.1]);
    // iOS sets no tracking of its own.
    for (const s of STYLES)
      expect({ s, tracked: "letterSpacing" in typeScale("ios")[s] }).toEqual({ s, tracked: false });
  });

  test("a weight written any way React Native takes it reads as one of the scale's", () => {
    for (const w of ["600", 600, "semibold"]) expect(weightOf(w)).toBe(weights.semibold);
    for (const w of ["700", 700, "bold"]) expect(weightOf(w)).toBe(weights.bold);
    for (const w of ["400", 400, "normal", "regular"]) expect(weightOf(w)).toBe(weights.regular);
    for (const w of ["500", 500, "medium"]) expect(weightOf(w)).toBe(weights.medium);
    expect(weightOf(undefined)).toBeUndefined();
    expect(weightOf("300")).toBeUndefined();
  });

  test("every style leaves room for its glyphs and steps down in size", () => {
    for (const os of ["ios", "android"] as const) {
      const scale = typeScale(os);
      for (const s of STYLES) expect(scale[s].lineHeight).toBeGreaterThanOrEqual(scale[s].fontSize);
      const order: TypeStyle[] = [
        "largeTitle",
        "title1",
        "title2",
        "title3",
        "body",
        "callout",
        "subhead",
        "caption",
        "caption2",
      ];
      for (let i = 1; i < order.length; i++)
        expect(scale[order[i] as TypeStyle].fontSize).toBeLessThanOrEqual(scale[order[i - 1] as TypeStyle].fontSize);
    }
  });

  test("a weight override keeps the size (labels: footnote semibold)", () => {
    expect(typeStyle("ios", "footnote", weights.semibold)).toEqual({
      fontSize: 13,
      lineHeight: 18,
      fontWeight: weights.semibold,
    });
    expect(typeStyle("ios", "footnote")).toBe(typeScale("ios").footnote);
  });

  test("in a box of a fixed height every text stops growing at the box's cap, or sooner at its own", () => {
    // Outside one, a text's own cap is all there is (0 and none are no cap).
    expect(capWithin(undefined, undefined)).toBeUndefined();
    expect(capWithin(null, undefined)).toBeUndefined();
    expect(capWithin(2, undefined)).toBe(2);
    expect(capWithin(undefined, 1.3)).toBe(1.3);
    expect(capWithin(0, 1.3)).toBe(1.3);
    expect(capWithin(2, 1.3)).toBe(1.3);
    // Words that don't grow at all still don't.
    expect(capWithin(1, 1.3)).toBe(1);
  });

  test("a count is semibold on iOS and medium on Android", () => {
    expect(countStyle(14, weights.semibold, "android").fontWeight).toBe(weights.medium);
    expect(countStyle(14, undefined, "android").fontWeight).toBe(weights.medium);
    expect(countStyle(14, weights.bold, "android").fontWeight).toBe(weights.bold);
    expect(countStyle(14).fontWeight).toBe(weights.semibold);
  });
});

describe("the text variants", () => {
  const metrics = (os: "ios" | "android") => Object.fromEntries(VARIANTS.map((v) => [v, variantMetrics(os, v)]));

  test("iOS keeps the HIG's sizes, with its bold large titles and semibold labels", () => {
    const at = (fontSize: number, lineHeight: number, fontWeight: Weight) => ({ fontSize, lineHeight, fontWeight });
    expect(metrics("ios")).toEqual({
      display: at(34, 41, weights.bold),
      display2: at(28, 34, weights.bold),
      title2: at(22, 28, weights.semibold),
      title3: at(20, 25, weights.semibold),
      title: at(17, 22, weights.semibold),
      body: at(17, 22, weights.regular),
      callout: at(16, 21, weights.regular),
      subhead: at(15, 20, weights.regular),
      small: at(15, 20, weights.regular),
      footnote: at(13, 18, weights.regular),
      label: at(13, 18, weights.semibold),
      caption: at(12, 16, weights.regular),
      cardTitle: at(15, 20, weights.semibold),
      cardKind: at(13, 18, weights.semibold),
    });
  });

  test("Android: each variant one of Material 3's roles, the large titles bold as the iPhone's and the labels medium", () => {
    expect(metrics("android")).toEqual({
      display: { ...M3.headlineMedium, fontWeight: weights.bold },
      display2: { ...M3.headlineMedium, fontWeight: weights.bold },
      title2: M3.titleLarge,
      // A list's section and a day's heading: Material 3 has nothing between the 22 of the bar's title and 16.
      title3: M3.titleMedium,
      title: M3.titleMedium,
      body: M3.bodyLarge,
      callout: M3.bodyLarge,
      subhead: M3.bodyMedium,
      small: M3.bodyMedium,
      footnote: M3.bodySmall,
      // An action said as a word.
      label: M3.labelLarge,
      caption: M3.bodySmall,
      cardTitle: M3.titleSmall,
      cardKind: M3.labelMedium,
    });
  });

  test("a size of its own takes that size's tracking on Android; a font of its own, none", () => {
    const body = variantMetrics("android", "body");
    expect(ownTracking("android", body, { fontSize: 17 })).toEqual(M3.bodyLarge);
    // Its own size's, whatever the variant.
    expect(ownTracking("android", variantMetrics("android", "caption"), { fontSize: 16 }).letterSpacing).toBe(0);
    expect(ownTracking("android", body, { fontSize: 12 }).letterSpacing).toBe(0.1);
    expect(ownTracking("android", variantMetrics("android", "small", weights.medium), { fontSize: 14 })).toEqual(
      M3.labelLarge,
    );
    // No size of its own: the variant's role as it is.
    expect(ownTracking("android", body, {})).toBe(body);
    expect(ownTracking("android", body, null)).toBe(body);
    // A font of its own keeps that font's spacing, on both systems.
    expect(ownTracking("android", body, { fontSize: 15, fontFamily: "mono" })).not.toHaveProperty("letterSpacing");
    expect(ownTracking("ios", variantMetrics("ios", "body"), { fontFamily: "mono" })).not.toHaveProperty(
      "letterSpacing",
    );
    // iOS's tracking is the system font's own at any size.
    const iosBody = variantMetrics("ios", "body");
    expect(ownTracking("ios", iosBody, { fontSize: 19 })).toBe(iosBody);
  });

  test("Android: a weight a text sets over its variant makes the variant that role in that weight", () => {
    expect(variantMetrics("android", "body", weights.semibold)).toEqual(M3.titleMedium);
    expect(variantMetrics("android", "small", weights.semibold)).toEqual(M3.labelLarge);
    expect(variantMetrics("android", "caption", weights.medium)).toEqual(M3.labelMedium);
    expect(variantMetrics("android", "title", weights.bold)).toEqual({ ...M3.titleMedium, fontWeight: weights.bold });
    expect(variantMetrics("android", "body")).toBe(variantMetrics("android", "body"));
  });
});

test("an icon beside text centers a hair under the line's middle, where the small letters are", () => {
  // The list preview (15.5/21): 10.5 is the line's middle; the eye reads the letters ~1.2 pt lower.
  expect(readingMiddle(15.5, 21)).toBeCloseTo(11.74, 2);
  expect(readingMiddle(17, 22)).toBeGreaterThan(11);
  expect(readingMiddle(17, 22)).toBeLessThan(13);
});

test("a line's lead, an icon or a maker's mark in its place, centers on the first line where the eye reads it", () => {
  // The computer setup sheet's lines (small: 15/20 on iOS), with a 16 pt icon or the 14 pt Claude mark.
  const line = { height: 20, middle: readingMiddle(15, 20) };
  for (const size of [14, 16]) {
    const box = leadBox(line, size);
    expect(box.paddingTop + size / 2).toBeCloseTo(line.middle, 6);
    expect(box.height).toBe(20);
  }
  // Taller than the line: from its top, the box as tall as the lead.
  expect(leadBox(line, 28)).toEqual({ paddingTop: 0, height: 28 });
});

test("a mark beside words (an orbit, the waiting mark) centres on the capitals, the line's middle, not lower", () => {
  // The work line (small: 15/20) with its 12 pt orbit: on the capitals it starts 4 pt down; where the eye reads the
  // small letters it sat 1.2 pt lower, and the words read higher than it.
  const line = { height: 20, middle: capsMiddle(20) };
  const box = leadBox(line, 12);
  expect(box.paddingTop + 12 / 2).toBe(10);
  expect(box).toEqual({ paddingTop: 4, height: 20 });
  expect(readingMiddle(15, 20) - capsMiddle(20)).toBeCloseTo(1.2, 6);
  // A task's state under a task's screen's head (footnote 13/18) with its 16 pt mark box.
  expect(leadBox({ height: 18, middle: capsMiddle(18) }, 16)).toEqual({ paddingTop: 1, height: 18 });
  // Every orbit led by a `LineIcon` is a mark, whatever wraps it inside (a step's cross-fade), and a `Note`'s own mark
  // (the work under way) too.
  const src = (f: string) => readFileSync(join(import.meta.dir, "../src", f), "utf8");
  expect(src("ui/LineIcon.tsx")).toContain("leadBox(mark ? { ...line, middle: capsMiddle(line.height) } : line, size)");
  const unmarked = /<LineIcon(?![^>]*\bmark\b)[^>]*[^/]>((?:(?!<\/LineIcon>)[\s\S])*)<\/LineIcon>/g;
  for (const f of [
    "features/chat/ConsultationScreen.tsx",
    "features/chat/WorkLine.tsx",
    "features/auth/AskWaiting.tsx",
    "features/auth/SignInScreen.tsx",
    "features/issues/IssueScreen.tsx",
    "features/task-manager/parts.tsx",
    "features/missions/MissionScreen.tsx",
    "features/computer/Cover.tsx",
  ])
    for (const [, inside] of src(f).matchAll(unmarked)) expect(inside).not.toMatch(/<(PixelOrbit|TaskMark|WaitMark)\b/);
  expect(src("features/ai/parts.tsx")).toContain('<LineIcon variant="small" size={15} mark>');
  // An event's own mark (the waiting square, the stop square) is a pixel mark; the cover's orbit leads its words'
  // first line, where a long name wraps them.
  expect(src("ui/EventPill.tsx")).toMatch(/<LineIcon size=\{MARK\} variant="small" mark>\s*\{mark\}/);
  expect(src("features/computer/Cover.tsx")).toMatch(/<LineIcon variant="subhead" size=\{16\} mark>\s*<PixelOrbit/);
  expect(src("features/computer/Cover.tsx")).toContain('row: { flexDirection: "row", alignItems: "flex-start"');
});

describe("count badge", () => {
  test("the number's line is the pill's height, centred both ways, Android's font padding off, even sides", () => {
    for (const size of [10, 12, 14]) {
      const { box, text } = countBadge(size);
      expect(text.lineHeight).toBe(box.minHeight);
      expect(box.minWidth).toBe(box.minHeight);
      expect([box.alignItems, box.justifyContent, text.textAlign, text.textAlignVertical]).toEqual([
        "center",
        "center",
        "center",
        "center",
      ]);
      expect(text.includeFontPadding).toBe(false);
      expect(box).not.toHaveProperty("paddingLeft");
      expect(box).not.toHaveProperty("paddingTop");
    }
  });

  test("the pill grows both ways with the text size, as far as chrome does, so one digit stays in a circle", () => {
    expect([0.85, 1, 1.15, 1.3, 2].map((scale) => countSide(20, scale))).toEqual([20, 20, 23, 26, 26]);
    expect(countSide(16, 2)).toBe(21);
  });
});

describe("the person's text size, for the whole app", () => {
  test("each step is about 2 points on the 17 body, the default unchanged", () => {
    const body = typeScale("ios").body;
    const sizes = (["xs", "sm", "md", "lg", "xl"] as const).map(
      (step) => scaleMetrics(body.fontSize, body.lineHeight, APP_TEXT_SCALE[step]).fontSize,
    );
    expect(sizes).toEqual([13, 15, 17, 19, 21]);
    expect(scaleMetrics(15, 20, APP_TEXT_SCALE.md)).toEqual({ fontSize: 15, lineHeight: 20 });
  });

  test("a style keeps its own line ratio, in whole points", () => {
    expect(scaleMetrics(17, 22, APP_TEXT_SCALE.lg)).toEqual({ fontSize: 19, lineHeight: 25 });
    expect(scaleMetrics(13, 18, APP_TEXT_SCALE.xl)).toEqual({ fontSize: 16, lineHeight: 22 });
  });
});

describe("grouped text at accessibility sizes", () => {
  test("usage fits under the setting when the trailing column only has room for a count", () => {
    expect(inlineFigure(false, "14% usado")).toBe(true);
    expect(inlineFigure(true, "14% usado")).toBe(false);
    expect(inlineFigure(true, "100%")).toBe(true);
    expect(inlineFigure(true, "2")).toBe(true);
  });

  test("keeps fields inline on iOS until labels would be squeezed, Android always stacks", () => {
    expect(listTextLayout("ios", 1).stacked).toBe(false);
    expect(listTextLayout("ios", CHROME_MAX_SCALE).stacked).toBe(false);
    expect(listTextLayout("ios", 1.4).stacked).toBe(true);
    expect(listTextLayout("android", 1).stacked).toBe(true);
  });

  test("allows room for names and summaries, preserving unlimited lines and longer requested limits", () => {
    expect(listTextLayout("android", 1)).toMatchObject({ labelLines: 1, subLines: 1, summaryLines: 2 });
    for (const system of ["android", "ios"] as const) {
      expect(listTextLayout(system, 2)).toMatchObject({ labelLines: 3, subLines: 3, summaryLines: 3, stacked: true });
      expect(listTextLayout(system, 3, 0, 5)).toMatchObject({ labelLines: 0, subLines: 5 });
    }
  });

  test("a switch keeps its full description at accessibility sizes, whether on or off", () => {
    for (const system of ["android", "ios"] as const) {
      expect(listTextLayout(system, 1, 2, 1, true).labelLines).toBe(2);
      expect(listTextLayout(system, 2, 2, 1, true)).toMatchObject({ labelLines: 0, subLines: 3 });
    }
  });
});

test("larger text leaves the full segment width for the words when three or more counters compete", () => {
  const counted = [{ count: 2 }, { count: 123 }, { count: 0 }];
  expect(stackSegmentCounts(1, counted)).toBe(false);
  expect(stackSegmentCounts(1.15, counted)).toBe(true);
  expect(stackSegmentCounts(2, counted.slice(0, 2))).toBe(false);
  expect(stackSegmentCounts(2, [{}, {}, {}])).toBe(false);
});
