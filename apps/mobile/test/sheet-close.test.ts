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

/**
 * Each `<IconButton …>` opening tag in `source`, whole: the braces of its props (an arrow's `=>`, an element) are
 * stepped over as they nest, so a prop written after them is still in the tag.
 */
function iconButtonTags(source: string): string[] {
  return [...source.matchAll(/<IconButton\b/g)].map(({ index: at = 0 }) => {
    let depth = 0;
    let end = at;
    for (; end < source.length; end++) {
      const c = source[end];
      if (c === "{") depth++;
      else if (c === "}") depth--;
      else if (c === ">" && depth === 0) break;
    }
    return source.slice(at, end + 1);
  });
}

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

  test("the drawn one is the system's own pieces: the bar's symbol on the system's glass, its answer the only one", () => {
    const button = src("ui/BarButton.tsx");
    // SwiftUI's symbol at the bar's configuration: the close's xmark medium (regular before iOS 26), the back's chevron
    // semibold.
    expect(button).toContain("const symbol = barSymbolOf(icon, liquidHere);");
    expect(button).toContain(
      "const symbolAt = [font({ size: symbol.size, weight: symbol.weight }), imageScale(symbol.scale)];",
    );
    // iOS 26: a 44 circle of the system's interactive glass, tinted as a bar's is on iOS 26, the whole circle taking the
    // touch; the symbol in the color the system gives what stands on glass, but for the bar's own in light mode.
    expect(button).toContain("const target = frame({ width: BAR_BUTTON.size, height: BAR_BUTTON.size });");
    expect(button).toContain("{liquidHere ? (");
    expect(button).toContain(
      'glass: { variant: "regular", interactive: !disabled, ...(GLASS_TINT ? { tint: GLASS_TINT } : {}) },',
    );
    expect(button).toContain('shape: "circle",');
    expect(button).toContain("const GLASS_TINT = barGlassTint(Platform.OS, Platform.Version);");
    expect(button).toContain("const ink = barSymbolInk(Platform.OS, Platform.Version, scheme);");
    const glass = button.slice(button.indexOf("{liquidHere ? ("), button.indexOf(") : ("));
    expect(glass.match(/foregroundStyle\([^)]*\)/g)).toEqual(["foregroundStyle(ink)"]);
    expect(glass).toContain("...(ink ? [foregroundStyle(ink)] : []),");
    expect(glass).toContain("target,\n            contentShape(shapes.circle()),");
    expect(glass).toContain("...(disabled ? [] : [onTapGesture(onPress)]),");
    // Before iOS 26 the symbol alone in the bar's tint (the native bars' `headerTintColor`), fading while pressed, its
    // leading edge where a bar's first button starts, and the whole 44 target taking the touch (a plain button's label
    // takes it only where it draws, its symbol, without a content shape).
    const plain = button.slice(button.indexOf(") : ("));
    expect(plain).toContain('modifiers={[buttonStyle("plain"), mods.disabled(disabled), accessibilityLabel(label)]}');
    expect(plain).toContain(
      [
        "...symbolAt,",
        "foregroundStyle(colors.ink),",
        'frame({ width: BAR_BUTTON.size, height: BAR_BUTTON.size, alignment: "leading" }),',
        "contentShape(shapes.rectangle()),",
      ].join("\n              "),
    );
    expect(src("ui/navigation.tsx")).toContain("headerTintColor: colors.ink,");
    // No second answer to a press on top of the glass's: no scale of ours, no haptic. Said as a button, with our words.
    expect(button).not.toContain("PressScale");
    expect(button).not.toContain("haptics");
    expect(button).toContain("accessibilityLabel(label),");
    expect(button).toContain('accessibilityAddTraits(["isButton"]),');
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

  test("a sheet's bar and a floating plate draw that button; a small plate keeps the toolbar's 32 in its glass", () => {
    const icon = src("ui/IconButton.tsx");
    expect(icon).toContain("if ((bar || (plate && liquidHere)) && !small && !mark && drawsBarButton(icon)) {");
    expect(icon).toContain("return <BarButton icon={icon} label={label} onPress={onPress} disabled={disabled} />;");
    // A card's tool over a picture: the same glass answering the press alone (no scale), the bars' tint and weight.
    const small = icon.slice(icon.indexOf("if (plate && small && liquidHere) {"));
    expect(small).toContain("<Glass liquid tint={GLASS_TINT} style={styles.smallGlass}>");
    expect(small).toContain("color={colors.ink} weight={BAR_BUTTON.symbol.weight}");
    expect(small.slice(0, small.indexOf("</Pressable>"))).not.toContain("PressScale");
    const bar = src("ui/SheetBar.tsx");
    const ios = bar.slice(bar.lastIndexOf("\n  return (\n"));
    expect(ios).toMatch(/<IconButton\s+icon=\{icon\}\s+bar\s+label=/);
    expect(ios).not.toContain("plate");
    // The title's side balances the button's 44.
    expect(bar).toContain('side: { minWidth: BAR_BUTTON.size, alignItems: "flex-end" },');
  });

  test("every bar puts its close where the system does: at the sheet's top edge, or drawn up out of a padded body", () => {
    const bar = src("ui/SheetBar.tsx");
    expect(bar).toContain("edge: { paddingTop: SHEET_BAR.top, paddingHorizontal: SHEET_X },");
    expect(bar).toContain("insetEdge: { marginTop: SHEET_BAR.top - SHEET_TOP },");
    // A padded body brings `SHEET_TOP` above the bar: the inset bar's circle lands 16 under the sheet's edge too.
    expect(src("ui/Sheet.tsx")).toContain("const body = useSheetBody(header ? 8 : SHEET_TOP);");
    expect(src("ui/SheetScreen.tsx")).toContain("const body = useSheetBody();");
    // The zones sheet's header is such a body on both systems (on iOS it had no room over its bar).
    expect(src("features/me/AccountPage.tsx")).toContain("paddingTop: SHEET_TOP,");
    // The call's sheet too: its title sat under the grabber.
    expect(src("features/calls/CallScreen.tsx")).toContain("paddingTop: SHEET_TOP,");
    // Every task sheet's close goes through the bar: none draws a plate of its own, wherever the prop stands in the tag.
    expect(iconButtonTags('<IconButton icon="x" onPress={() => close()} plate label="Close" />')).toEqual([
      '<IconButton icon="x" onPress={() => close()} plate label="Close" />',
    ]);
    expect(iconButtonTags('<IconButton icon="x" mark={<Logo />} plate onPress={onClose} />')[0]).toMatch(
      /\splate(?=[\s=/>])/,
    );
    for (const file of [
      "features/new/NewScreen.tsx",
      "features/share/ShareScreen.tsx",
      "features/chat/CodeCard.tsx",
      "features/chat/ChartCard.tsx",
      "features/shared/PickerSheet.tsx",
      "features/right-hand/TeamCard.tsx",
      "features/files/ShareSheet.tsx",
      "features/new/parts.tsx",
      "features/me/AccountPage.tsx",
    ]) {
      const own = iconButtonTags(src(file)).some((tag) => /\splate(?=[\s=/>])/.test(tag));
      expect({ file, own }).toEqual({ file, own: false });
    }
  });
});
