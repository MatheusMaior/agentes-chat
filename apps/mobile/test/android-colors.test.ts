import { describe, expect, test } from "bun:test";
import { contrastRatio } from "../src/lib/nav";
import { appColors, appShadows, cardEdge, disabledButton, sheetColors, UNDRAWN } from "../src/ui/palette";

const SCHEMES = ["light", "dark"] as const;
/** A ring: a layer with no blur that only spreads (the hairline edge iOS draws around a raised surface). */
const ring = (l: { blur: number; spread: number }) => l.blur === 0 && l.spread > 0;
/** `rgba(…)` laid over an opaque `#rrggbb`, as the screen shows it. */
const over = (rgba: string, behind: string) => {
  const [r, g, b, a] = (rgba.match(/[\d.]+/g) ?? []).map(Number) as [number, number, number, number];
  const base = [1, 3, 5].map((i) => Number.parseInt(behind.slice(i, i + 2), 16));
  const mix = [r, g, b].map((v, i) => Math.round(v * a + (base[i] ?? 0) * (1 - a)));
  return `#${mix.map((v) => v.toString(16).padStart(2, "0")).join("")}`;
};

test("disabled actions and holds stay legible on a page, a card and a sheet, including in dark mode", () => {
  for (const os of ["ios", "android"] as const) {
    for (const scheme of SCHEMES) {
      const c = appColors(scheme, os);
      const sheet = sheetColors(c, scheme);
      const off = disabledButton(c, true);
      expect(disabledButton(c, false)).toBeNull();
      // A spinner always keeps the active fill under it, even when the form also locked the action.
      expect(disabledButton(c, true, true)).toBeNull();
      if (!off) throw new Error("Missing disabled colors");
      expect(off.text).not.toBe(c.ink);
      for (const behind of [c.bg, c.grouped, c.raised, sheet.bg, sheet.raised]) {
        const background = over(off.fill, behind);
        expect(contrastRatio(off.text, background)).toBeGreaterThanOrEqual(4.5);
      }
    }
  }
});

test("words kept but not drawn have no ink, in a color a text on Android doesn't read as none (all zeros)", () => {
  const [, ink, alpha] = UNDRAWN.match(/^#([0-9a-f]{6})([0-9a-f]{2})$/) ?? [];
  expect(alpha).toBe("00");
  expect(Number.parseInt(ink ?? "0", 16)).not.toBe(0);
});

describe("Android's colors (Material 3's roles where iOS's system colors stood)", () => {
  test("secondary words and a row's marks in the muted ink, badges in the theme's danger, light's tonal fill stronger; nothing else moves", () => {
    for (const scheme of SCHEMES) {
      const ios = appColors(scheme);
      const android = appColors(scheme, "android");
      expect([android.label2, android.label3, android.badge]).toEqual([ios.muted, ios.muted, ios.danger]);
      expect({ scheme, sameTonal: android.tonal === ios.tonal }).toEqual({ scheme, sameTonal: scheme === "dark" });
      // The bars' tone, the press, the separator and every other color stay as they are.
      const moved = { label2: "", label3: "", badge: "", tonal: "" };
      expect({ ...android, ...moved }).toEqual({ ...ios, ...moved });
      // iOS keeps its system colors.
      expect(appColors(scheme, "ios")).toEqual(ios);
    }
  });

  test("a row's value and its small line keep 4.5:1 on every page, card and sheet", () => {
    for (const scheme of SCHEMES) {
      const c = appColors(scheme, "android");
      const sheet = sheetColors(c, scheme);
      for (const behind of [c.bg, c.raised, c.grouped, sheet.bg, sheet.raised])
        expect({ scheme, behind, ok: contrastRatio(c.label2, behind) >= 4.5 }).toEqual({ scheme, behind, ok: true });
    }
  });

  test("what lies on a ground of its own tone shows its edge: a field's at 3:1, a card's and a tonal button's apart", () => {
    for (const scheme of SCHEMES) {
      const c = appColors(scheme, "android");
      const sheet = sheetColors(c, scheme);
      for (const behind of [c.bg, c.grouped, sheet.bg, sheet.raised]) {
        const field = contrastRatio(c.outline, behind) >= 3;
        const card = contrastRatio(over(c.separator, behind), behind) >= 1.25;
        expect({ scheme, behind, field, card }).toEqual({ scheme, behind, field: true, card: true });
      }
    }
    // Light's rows lie flat on the white page and the gray sheet: the tonal fill stands apart from both.
    const light = appColors("light", "android");
    for (const behind of [light.bg, light.grouped])
      expect({ behind, ok: contrastRatio(over(light.tonal, behind), behind) >= 1.35 }).toEqual({ behind, ok: true });
  });
});

describe("Android's elevations (Material 3's: no ring, no inset highlight)", () => {
  test("the same shadows without iOS's ring, and no top highlight", () => {
    for (const scheme of SCHEMES) {
      const ios = appShadows(scheme);
      const android = appShadows(scheme, "android");
      expect(android.top).toEqual([]);
      for (const level of ["e1", "e2", "e3"] as const) {
        expect(android[level]).toEqual(ios[level].filter((l) => !ring(l)));
        expect(android[level].length).toBeGreaterThan(0);
        expect(android[level].some(ring)).toBe(false);
      }
      // iOS keeps its ring and highlight.
      expect(appShadows(scheme, "ios")).toEqual(ios);
      expect(ios.e1.some(ring)).toBe(true);
      expect(ios.top.length).toBe(1);
    }
  });

  test("no cards' edge on Android; iOS keeps its ring as an outline", () => {
    for (const scheme of SCHEMES) {
      expect(cardEdge(scheme, "android")).toBeNull();
      expect(cardEdge(scheme, "ios")).toEqual(cardEdge(scheme));
      expect(cardEdge(scheme)).not.toBeNull();
    }
  });
});
