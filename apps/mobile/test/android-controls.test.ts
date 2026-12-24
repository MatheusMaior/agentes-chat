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
    const resting = filterSurface(colors, edges, "android", false);
    if (scheme === "light") expect(resting).toEqual({ borderColor: colors.separator, backgroundColor: "transparent" });
    else expect({ backgroundColor: colors.raised, ...edges?.border }).toEqual({ ...resting });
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
});
