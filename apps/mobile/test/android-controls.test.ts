import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fieldEdges, filterSurface, searchBarSurface } from "../src/ui/field-surface";
import { FILTER_CHIP, revealFilter } from "../src/ui/filter-layout";
import { appColors } from "../src/ui/palette";
import { controlRadius } from "../src/ui/radius";
import { countStyle, weights } from "../src/ui/type-scale";

const src = (path: string) => readFileSync(join(import.meta.dir, "../src", path), "utf8");
/** A function's text, from its signature to the next top-level declaration. */
const body = (source: string, start: string, end: string) => {
  const from = source.indexOf(start);
  expect(from).toBeGreaterThan(-1);
  return source.slice(from, source.indexOf(end, from + start.length));
};

describe("the kit's controls on Android are Material 3's", () => {
  test("the switch: a 52×32 track with a 2dp outline, its handle 16 off, 24 on, 28 pressed, a 16dp check when on", () => {
    const toggle = src("ui/Toggle.tsx");
    expect(toggle).toMatch(
      /const MATERIAL_SWITCH = \{\s*width: 52,\s*height: 32,\s*outline: 2,\s*off: 16,\s*on: 24,\s*pressed: 28,\s*icon: 16,\s*offCentre: 16,\s*onCentre: 36,\s*\} as const;/,
    );
    expect(toggle).toContain(
      "return ANDROID ? <MaterialSwitch value={value} pressed={pressed} /> : <RoundSwitch value={value} />;",
    );
    const material = body(toggle, "function MaterialSwitch(", "\nconst styles");
    // Off: the tonal track in the strong line's outline; on: the ink track with the page's color on the handle.
    expect(material).toContain("backgroundColor: interpolateColor(k.value, [0, 1], [tonal, ink]),");
    expect(material).toContain("borderColor: interpolateColor(k.value, [0, 1], [lineStrong, ink]),");
    expect(material).toContain('<Icon name="check" size={MATERIAL_SWITCH.icon} color={ink} />');
    expect(material).not.toContain("boxShadow");
    // The whole row is the switch: Material's 56 one-line row, rippling.
    expect(toggle).toContain("android_ripple={rippleOf(colors.ripple)}");
    expect(toggle).toMatch(/androidRow: \{[^}]*minHeight: 56,[^}]*paddingHorizontal: 16,/);
    // Flipped, it plays the system's switch feedback for where it lands (Android's on or off; iOS's selection tick).
    expect(toggle).toMatch(/haptics\.toggle\(!value\);\s*onChange\(!value\);/);
    expect(toggle).not.toContain("haptics.selection()");
    // iOS keeps its own 46×28 switch.
    const round = body(toggle, "function RoundSwitch(", "\n/**");
    expect(round).toContain("width: 46,");
    expect(round).toContain("height: 28,");
  });

  test("filters, segments and the search field use the same proportion as the buttons beside them", () => {
    expect([32, 40, 44, 56].map(controlRadius)).toEqual([10, 12, 13, 17]);
    const { side, checkSide, gap, check } = FILTER_CHIP;
    expect(checkSide * 2 + gap + check).toBe(side * 2);
  });

  test("a filter already visible stays put, otherwise scroll just enough to show it with the page margin", () => {
    expect(revealFilter({ x: 120, width: 80 }, 50, 240, 16)).toBeNull();
    expect(revealFilter({ x: 0, width: 80 }, 50, 240, 16)).toBe(0);
    expect(revealFilter({ x: 205, width: 81 }, 0, 240, 16)).toBe(62);
    expect(revealFilter({ x: 205, width: 81 }, 62, 240, 16)).toBeNull();
    expect(revealFilter({ x: 120, width: 350 }, 50, 240, 16)).toBe(104);
    expect(revealFilter({ x: 120, width: 80 }, 0, 0, 16)).toBeNull();
  });

  test.each(["light", "dark"] as const)("only a resting %s filter has an edge", (scheme) => {
    const colors = appColors(scheme, "android");
    const edges = fieldEdges(scheme);
    expect(filterSurface(colors, edges, "android", true)).toEqual({
      borderColor: "transparent",
      backgroundColor: colors.tonal,
    });
    expect(filterSurface(colors, edges, "android", false)).toEqual(
      scheme === "light"
        ? { borderColor: colors.separator, backgroundColor: "transparent" }
        : { backgroundColor: colors.raised, ...edges?.border },
    );
  });

  test("a filter has a 48 target inside the row and a check while selected", () => {
    const filters = src("ui/Filters.tsx");
    // The scroll view holds the whole target (a touch never reaches past it) and gives it back in its margins.
    expect(filters).toContain("style={{ flexGrow: 0, flexShrink: 0, marginTop: -SLOP, marginBottom: 4 - SLOP }}");
    expect(filters).toContain("contentContainerStyle={{ gap: 8, paddingHorizontal: SCREEN_X, paddingVertical: SLOP }}");
    const chip = body(filters, "if (ANDROID) {", "\n        const color");
    expect(chip).toContain('{on ? <Icon name="check" size={CHIP.check} color={colors.ink} /> : null}');
    expect(chip).toContain("android_ripple={rippleOf(colors.ripple)}");
    expect(chip).not.toContain("haptics");
  });

  test("a static chip keeps 24 but takes Material's 8 corners and LabelMedium", () => {
    const chip = src("ui/Chip.tsx");
    expect(chip).toContain('? { ...systemText("caption", weights.medium), letterSpacing: 0.5 }');
    expect(chip).toContain("const CORNER = ANDROID ? 8 : HEIGHT / 2;");
  });

  test("a badge is Material's large badge: 16 tall, 4 at its sides, LabelSmall, the danger red by default", () => {
    const count = src("ui/Count.tsx");
    const badge = body(count, "const MATERIAL_BADGE = {", "\n};");
    expect(badge).toContain("minWidth: 16,");
    expect(badge).toContain("minHeight: 16,");
    expect(badge).toContain("paddingHorizontal: 4,");
    expect(badge).toContain("...countStyle(11, weights.medium),");
    expect(badge).toContain("lineHeight: 16,");
    expect(badge).toContain("letterSpacing: 0.5,");
    expect(count).toContain("<View style={[MATERIAL_BADGE.box, { backgroundColor: fill ?? colors.danger }]}>");
  });

  test("a count's figures are medium on Android, where the type has no semibold; iOS keeps semibold", () => {
    const count = src("ui/Count.tsx");
    expect(count).toContain('import { os } from "./Text";');
    expect(count).toContain(": countStyle(size, weight, os);");
    expect(countStyle(14, undefined, "android").fontWeight).toBe(weights.medium);
    expect(countStyle(14, undefined, "ios").fontWeight).toBe(weights.semibold);
    expect(countStyle(14, weights.medium, "android").fontWeight).toBe(weights.medium);
  });

  test("the search field is Material's search bar: 56, 24dp icons 16 in, the tonal step, no Cancelar", () => {
    const field = src("ui/SearchField.tsx");
    expect(field).toContain(
      "export const SEARCH_BAR = { height: 56, side: 16, gap: 16, icon: 24, slop: 12, ripple: 20 } as const;",
    );
    const android = body(field, "if (ANDROID) {", "\n  return (\n    <View");
    for (const scheme of ["light", "dark"] as const) {
      const colors = appColors(scheme, "android");
      const edges = fieldEdges(scheme);
      expect(searchBarSurface(colors, edges, "bar")).toEqual({ backgroundColor: colors.tonal, ...edges?.shadow });
      expect(searchBarSurface(colors, edges, "raised")).toEqual({ backgroundColor: colors.raised, ...edges?.shadow });
      expect(searchBarSurface(colors, edges, "expanded")).toEqual({ backgroundColor: colors.tonal });
    }
    expect(android).toContain(
      '<BarButton icon="back" label={t("mobile.common.cancel")} color={colors.ink} onPress={cancel} />',
    );
    expect(android).not.toContain("<RNText");
    // The clear button: a 24dp glyph with a 48 target and the 40 ripple around it.
    expect(field).toContain("hitSlop={SEARCH_BAR.slop}");
    expect(field).toContain(
      "android_ripple={rippleOf(colors.ripple, { borderless: true, radius: SEARCH_BAR.ripple })}",
    );
  });

  test("Android's search tab: the bar at the top, no large title, a full-width view while searching", () => {
    const screen = src("features/search/SearchScreen.tsx");
    expect(screen).toContain('if (Platform.OS === "android" && !pane) return <BarSearch />;');
    const bar = body(screen, "function BarSearch(", "\n/** No native bar");
    expect(bar).not.toContain("LargeTitleScreen");
    expect(bar).toContain("<Stack.Screen options={NO_BAR} />");
    expect(bar).toContain("onCancel={model.cancel}");
    expect(bar).toContain("useBackCancels(model, focused);");
    expect(screen).toContain("const NO_BAR = { headerShown: false } as const;");
    // The 64 bar row (4 around the 56 bar), the 72 view header (8 around it), on the page's 16 from its sides.
    expect(screen).toContain("const TOP_BAR = SEARCH_BAR.height + 2 * BAR_ROOM;");
    expect(screen).toContain("const VIEW_HEADER = SEARCH_BAR.height + 2 * VIEW_ROOM;");
    expect(screen).toContain("const BAR_SIDE = SCREEN_X;");
  });

  test("a refreshing list's bar on Android is Material's indeterminate linear indicator, 4dp, the whole width", () => {
    const skeleton = src("ui/Skeleton.tsx");
    expect(skeleton).toContain("const SWEEP_MS = 1750;");
    expect(skeleton).toContain("{ head: [0, 1000], tail: [250, 1000] },");
    expect(skeleton).toContain("{ head: [650, 850], tail: [900, 850] },");
    expect(skeleton).toContain("const SWEEP_EASE = Easing.bezierFn(0.3, 0, 0.8, 0.15);");
    expect(skeleton).toContain('sweep: { position: "absolute", top: 0, left: 0, right: 0, height: SWEEP_THICK },');
  });

  test("a swipe on Android acts past Material's 56 on letting go, with its 24dp icon and no panes", () => {
    const swipe = src("ui/SwipeRow.tsx");
    expect(swipe).toContain("const ACT_AT = 56;");
    expect(swipe).toContain("const ACT_ICON = 24;");
    expect(swipe).toContain("leftThreshold={ANDROID ? ACT_AT : (PANE * Math.max(1, lefts.length)) / 2}");
    expect(swipe).toContain("run((direction === SwipeDirection.RIGHT ? lefts : rights)[0], true)");
    const behind = body(swipe, "function Behind(", "\n/** The action's color");
    expect(behind).toContain("<Icon name={action.icon} size={ACT_ICON} color={action.ink} />");
    expect(behind).not.toContain("<Text");
    expect(behind).not.toContain("<Pressable");
  });

  test("an empty state's icon stands bare and its start-aligned title on Android is medium", () => {
    const empty = src("ui/EmptyState.tsx");
    expect(empty).toContain("<View style={styles.tile}>");
    expect(empty).not.toContain("borderWidth");
    expect(empty).toContain('startTitle: { textAlign: "left", fontWeight: ANDROID ? "500" : "600" },');
  });
});
