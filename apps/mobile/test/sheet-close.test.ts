import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
// React Native as the tests run it (iOS), mocked before the rhythm loads.
import "./app-state";

const {
  BAR_BEFORE_26,
  BAR_BUTTON,
  BAR_GLASS_TINT_26,
  BAR_SYMBOL_INK,
  barGlassTint,
  barSymbolInk,
  barSymbolOf,
  glassBars,
} = await import("../src/ui/bar-button");
const { SHEET_BAR_OF, SHEET_X } = await import("../src/ui/rhythm");
const { SF_SYMBOLS } = await import("../src/ui/icons.sf");

const src = (path: string) => readFileSync(join(import.meta.dir, "../src", path), "utf8");

describe("a sheet's close is the system's bar button, wherever the bar is drawn", () => {
  test("the bar button as the system draws it in a sheet: a 44 circle 16 from the top and side, a 17 large symbol", () => {
    // Measured in the Simulator (iPhone 17, iOS 26.5 and 27.2) on a section sheet's close and a pushed screen's back,
    // the native bar's: the xmark's strokes as wide as a medium symbol's, the back's chevron as a semibold one's.
    expect(BAR_BUTTON).toEqual({
      size: 44,
      edge: 16,
      symbol: { size: 17, scale: "large", weight: "medium" },
      back: { size: 17, scale: "large", weight: "semibold" },
    });
    expect(barSymbolOf("x")).toBe(BAR_BUTTON.symbol);
    expect(barSymbolOf("plus")).toBe(BAR_BUTTON.symbol);
    expect(barSymbolOf("back")).toBe(BAR_BUTTON.back);
    // A task sheet's bar is that row: the circle's top 16 under the sheet's edge, its side the sheet's 16.
    expect(SHEET_BAR_OF.glass).toEqual({ height: BAR_BUTTON.size, top: BAR_BUTTON.edge });
    expect(SHEET_X).toBe(BAR_BUTTON.edge);
    expect(glassBars("ios", "26.0")).toBe(true);
    expect(glassBars("ios", "27.2")).toBe(true);
    // The same symbols as the native bar's close and back.
    expect(SF_SYMBOLS.x?.sf).toBe("xmark");
    expect(SF_SYMBOLS.back?.sf).toBe("chevron.left");
    expect(src("features/dock/SectionSheet.tsx")).toContain(
      '{ icon: "x", sf: "xmark", label: t("mobile.common.close")',
    );
  });

  test("before iOS 26 the bar as the system drew it in a sheet: 56 tall from the edge, the xmark regular from the 16", () => {
    // Measured in the Simulator (iPhone 16, iOS 18.6) on a section sheet's close: 17 by 17, strokes 1.62 wide, its
    // middle 28 under the sheet's top edge; ours (the leading edge at the bar's 16) stood at the same 27.2 from the side.
    expect(BAR_BEFORE_26).toEqual({ row: 56, symbol: { size: 17, scale: "large", weight: "regular" } });
    expect(SHEET_BAR_OF.before26).toEqual({ height: BAR_BEFORE_26.row, top: 0 });
    expect(SHEET_BAR_OF.before26.top + SHEET_BAR_OF.before26.height / 2).toBe(28);
    expect(barSymbolOf("x", false)).toBe(BAR_BEFORE_26.symbol);
    expect(barSymbolOf("back", false)).toBe(BAR_BUTTON.back);
    for (const version of ["16.4", "17.5", "18.6", undefined]) expect(glassBars("ios", version)).toBe(false);
    expect(glassBars("android", 36)).toBe(false);
    // The running system's row is picked by the same rule, and a bar takes its symbol by the glass the button draws.
    expect(src("ui/rhythm.ts")).toContain(
      "export const SHEET_BAR = glassBars(Platform.OS, Platform.Version) ? SHEET_BAR_OF.glass : SHEET_BAR_OF.before26;",
    );
    expect(src("ui/BarButton.tsx")).toContain("const symbol = barSymbolOf(icon, liquidHere);");
  });

  test("iOS 26's bar glass draws a little lighter than a view's: a 4% white tint there, none on iOS 27 or elsewhere", () => {
    expect(BAR_GLASS_TINT_26).toBe("#ffffff0a");
    expect(Math.round((0x0a / 255) * 1000) / 10).toBe(3.9);
    // Every iOS 26 the Simulators have: 26.0 to 26.5 draw the bar's glass and ours (tinted) alike.
    for (const version of ["26.0", "26.1", "26.2", "26.4", "26.5"]) {
      expect(barGlassTint("ios", version)).toBe(BAR_GLASS_TINT_26);
    }
    expect(barGlassTint("ios", "27.2")).toBeUndefined();
    expect(barGlassTint("ios", "18.6")).toBeUndefined();
    expect(barGlassTint("android", 36)).toBeUndefined();
    // The small plate's glass is the bar buttons', tinted the same.
    const icon = src("ui/IconButton.tsx");
    expect(icon).toContain("const GLASS_TINT = barGlassTint(Platform.OS, Platform.Version);");
    expect(icon).toContain("<Glass liquid tint={GLASS_TINT} style={styles.smallGlass}>");
    expect(src("ui/Glass.tsx")).toContain("{...(tint ? { tintColor: tint } : {})}");
  });

  test("a bar's symbol color where SwiftUI's differs, as measured on each system: light's lift, 26.0's dark", () => {
    // The middle of the xmark's strokes on a section sheet's close: 26 in light mode on iOS 26.0 to 26.5, 14 on 27.2;
    // in dark mode 244 on 26.0, where SwiftUI's own is pure white (on 26.1 and later the two are the same).
    expect(BAR_SYMBOL_INK).toEqual({ "26 light": "#1a1919", "27 light": "#0e0e0e", "26.0 dark": "#f4f4f3" });
    for (const version of ["26.0", "26.1", "26.2", "26.4", "26.5", "26.5.1"]) {
      expect(barSymbolInk("ios", version, "light")).toBe("#1a1919");
    }
    expect(barSymbolInk("ios", "27.2", "light")).toBe("#0e0e0e");
    expect(barSymbolInk("ios", "26.0", "dark")).toBe("#f4f4f3");
    expect(barSymbolInk("ios", "26.0.1", "dark")).toBe("#f4f4f3");
    for (const version of ["26.1", "26.2", "26.4", "26.5", "27.2"]) {
      expect(barSymbolInk("ios", version, "dark")).toBeUndefined();
    }
    // A system nobody measured keeps SwiftUI's own; so does every other.
    expect(barSymbolInk("ios", "28.0", "light")).toBeUndefined();
    expect(barSymbolInk("ios", "18.6", "light")).toBeUndefined();
    expect(barSymbolInk("android", 36, "light")).toBeUndefined();
  });
});
