import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { durations } from "@agenteschat/tokens";
import { contrastRatio } from "../../src/lib/nav";
import {
  composerContent,
  composerGlass,
  composerSurface,
  fieldEdges,
  quietFill,
  quoteSurface,
  voiceSurface,
} from "../../src/ui/field-surface";
import { appColors, sheetColors } from "../../src/ui/palette";

const src = (path: string) => readFileSync(join(import.meta.dir, "../../src", path), "utf8");

describe("the message field is one raised capsule on both systems", () => {
  test("light keeps the iOS hairline and the Android outline", () => {
    const ios = appColors("light");
    const android = appColors("light", "android");
    const edges = fieldEdges("light");
    expect(edges).toBeNull();
    expect(composerSurface(ios, edges, "ios").boxShadow).toContain(ios.separator);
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
        expect(surface.backgroundColor).toBe(page.raised);
        expect(surface.boxShadow).toContain(floating.boxShadow);
        expect(surface.outlineWidth).toBeUndefined();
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
        expect(composerSurface(colors, edges, os).boxShadow).toContain(line);
      }
    }
  });

  test("chat uses native glass only when available and the reader permits it", () => {
    const standard = { moreContrast: false, reducedTransparency: false };
    expect(composerGlass(true, standard)).toBe(true);
    expect(composerGlass(false, standard)).toBe(false);
    expect(composerGlass(true, { ...standard, reducedTransparency: true })).toBe(false);
    expect(composerGlass(true, { ...standard, moreContrast: true })).toBe(false);
  });

  test("the quiet buttons sit on the neutral fill, the glyph alone on the glass; the one filled circle is the mic, send or stop", () => {
    for (const scheme of ["light", "dark"] as const) {
      const colors = appColors(scheme);
      expect(quietFill(colors, false)).toEqual({ backgroundColor: colors.chip });
      // A grey disc on the glass read as a sticker stuck on it.
      expect(quietFill(colors, true)).toBeNull();
    }
    const composer = src("ui/Composer.tsx");
    const voice = src("features/voice/useVoiceComposer.tsx");
    // The "+" and the stickers.
    expect(composer.match(/style=\{\[styles\.media, quietFill\(colors, glass\)\]\}/g)).toHaveLength(2);
    // Send and stop, and the mic at rest in their place: in ink, or in a conversation with an agent its action tone.
    expect(composer).toContain("const fill = accent ?? colors.ink;");
    expect(composer.match(/style=\{\[styles\.send, \{ backgroundColor: fill \}/g)).toHaveLength(2);
    expect(voice).toContain("const micFill = accent ?? c.ink;");
    expect(voice).toContain("style={[styles.button, { backgroundColor: micFill }, micStyle]}");
    // Each keeps its finger's target and its label.
    const media = composer.slice(composer.indexOf("{mediaButton ? ("), composer.indexOf("{button ? ("));
    expect(media).toContain("hitSlop={INSET}");
    expect(media).toContain("accessibilityLabel={mediaButton.label}");
    expect(voice).toContain("hitSlop={MIC_SLOP}");
    expect(voice).toContain('accessibilityLabel={t("voice.holdToRecord")}');
  });

  test("replies and recordings keep opaque fills only with a solid field", () => {
    for (const scheme of ["light", "dark"] as const) {
      const colors = appColors(scheme);
      expect(quoteSurface(colors, true)).toBeNull();
      expect(voiceSurface(colors, true)).toBeNull();
      for (const solid of [colors, appColors(scheme, "android")]) {
        expect(quoteSurface(solid, false)).toEqual({ borderRadius: 10, backgroundColor: solid.sunken });
        expect(voiceSurface(solid, false)).toBe(solid.raised);
      }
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
