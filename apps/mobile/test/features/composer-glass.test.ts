import { describe, expect, test } from "bun:test";
import { durations } from "@agenteschat/tokens";
import { contrastRatio } from "../../src/lib/nav";
import {
  composerContent,
  composerGlass,
  composerSurface,
  fieldEdges,
  liftedSurface,
  voiceSurface,
} from "../../src/ui/field-surface";
import { appColors, sheetColors } from "../../src/ui/palette";

describe("the message field is one raised capsule on both systems", () => {
  test("light keeps the iOS hairline and the Android outline", () => {
    const ios = appColors("light");
    const android = appColors("light", "android");
    const edges = fieldEdges("light");
    expect(edges).toBeNull();
    expect(composerSurface(ios, edges, "ios")).toEqual(liftedSurface(ios, edges));
    expect(liftedSurface(ios, edges).boxShadow).toContain(ios.separator);
    expect(composerSurface(android, edges, "android")).toEqual({
      backgroundColor: android.raised,
      outlineColor: android.separator,
      outlineStyle: "solid",
      outlineWidth: 1,
    });
  });

  test("dark fields draw one rim, with a highlight inside and shade underneath, on a page or sheet", () => {
    const edges = fieldEdges("dark");
    if (!edges) throw new Error("Missing dark field edges");
    const { border: bordered, shadow: floating } = edges;
    for (const os of ["ios", "android"] as const) {
      const colors = appColors("dark", os);
      expect(bordered).toMatchObject({ borderColor: colors.fieldLine });
      expect(bordered.boxShadow).not.toContain(colors.fieldLine);
      expect(floating.boxShadow).toContain(colors.fieldLine);
      expect(floating.boxShadow).toContain(bordered.boxShadow);
      expect(bordered.boxShadow).toContain(colors.fieldHighlight);
      expect(bordered.boxShadow).toContain(colors.fieldShade);
      for (const page of [colors, sheetColors(colors, "dark")]) {
        const surface = composerSurface(page, edges, os);
        expect(surface).toEqual({
          backgroundColor: page.raised,
          boxShadow: expect.stringContaining(floating.boxShadow),
        });
      }
    }
  });

  test("increased contrast strengthens the rim on the field, the page and a sheet", () => {
    const edges = fieldEdges("dark", true);
    if (!edges) throw new Error("Missing high-contrast field edges");
    const line = edges.border.borderColor;
    for (const os of ["ios", "android"] as const) {
      const page = appColors("dark", os);
      for (const colors of [page, sheetColors(page, "dark")]) {
        expect(contrastRatio(line, colors.bg)).toBeGreaterThanOrEqual(3);
        expect(contrastRatio(line, colors.raised)).toBeGreaterThanOrEqual(3);
        expect(composerSurface(colors, edges, os)).toMatchObject({ boxShadow: expect.stringContaining(line) });
      }
    }
  });

  test("the right hand's field on Conversas is lifted off the sky on both systems, in the message field's own way", () => {
    for (const os of ["ios", "android"] as const) {
      const light = appColors("light", os);
      const lifted = liftedSurface(light, fieldEdges("light"));
      expect(lifted.backgroundColor).toBe(light.raised);
      // The hairline, and the shadow under it: white on the pale sky has to stand off it.
      expect(lifted.boxShadow).toMatch(/^0px 0px 0px 0\.5px .+, 0px 8px 22px -12px /);
      const dark = appColors("dark", os);
      expect(composerSurface(dark, fieldEdges("dark"), os)).toEqual(liftedSurface(dark, fieldEdges("dark")));
    }
  });

  test("chat uses native glass only when available and the reader permits it", () => {
    const standard = { moreContrast: false, reducedTransparency: false };
    expect(composerGlass(true, standard)).toBe(true);
    expect(composerGlass(false, standard)).toBe(false);
    expect(composerGlass(true, { ...standard, reducedTransparency: true })).toBe(false);
    expect(composerGlass(true, { ...standard, moreContrast: true })).toBe(false);
  });

  test("a recording keeps an opaque fill only with a solid field", () => {
    for (const scheme of ["light", "dark"] as const) {
      const colors = appColors(scheme);
      expect(voiceSurface(colors, true)).toBeNull();
      for (const solid of [colors, appColors(scheme, "android")]) expect(voiceSurface(solid, false)).toBe(solid.raised);
    }
  });

  test("only holding the mic on glass hides the field contents, with no delay under Reduce Motion", () => {
    for (const holding of [true, false]) {
      expect(composerContent(false, holding, false)).toBeNull();
      expect(composerContent(true, holding, false)).toMatchObject({
        opacity: holding ? 0 : 1,
        transitionDuration: holding ? durations.base : durations.fast,
      });
      expect(composerContent(true, holding, true)).toMatchObject({
        opacity: holding ? 0 : 1,
        transitionDuration: 0,
      });
    }
  });
});
