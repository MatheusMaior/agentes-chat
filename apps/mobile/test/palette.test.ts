import { describe, expect, test } from "bun:test";
import { accentPalette } from "@agenteschat/tokens/accent";
import { contrastOf } from "@agenteschat/ui/agent/engine";
import { searchHint } from "../src/ui/field-surface";
import { type AppColors, appColors, sheetColors, withAccent } from "../src/ui/palette";

// ADR 0035, addendum of 2026-12-22: the phone's own neutrals. What is held here is that words read on whatever they
// stand on and that a card stands apart from the page, never a value.

const SCHEMES = ["light", "dark"] as const;

/** Every color a word stands on in a screen or in a sheet. */
const grounds = (c: AppColors) => ({
  bg: c.bg,
  raised: c.raised,
  raised2: c.raised2,
  sunken: c.sunken,
  grouped: c.grouped,
  chrome: c.chrome,
});

/** A fill over an opaque ground: a translucent one ("rgba(…)") mixed with it, an opaque one as it is. */
function over(fill: string, ground: string): string {
  if (fill.startsWith("#")) return fill;
  const [r = 0, g = 0, b = 0, a = 1] = (fill.match(/[\d.]+/g) ?? []).map(Number);
  const under = [1, 3, 5].map((i) => Number.parseInt(ground.slice(i, i + 2), 16));
  return `#${[r, g, b]
    .map((c, i) =>
      Math.round(c * a + (under[i] ?? 0) * (1 - a))
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

describe("the phone's palette", () => {
  test("every word keeps 4.5:1 on every ground, on a screen and in a sheet", () => {
    const low: string[] = [];
    for (const scheme of SCHEMES)
      for (const [place, colors] of [
        ["screen", appColors(scheme)],
        ["sheet", sheetColors(appColors(scheme), scheme)],
      ] as const)
        for (const [ground, fill] of Object.entries(grounds(colors)))
          for (const words of ["ink", "ink2", "muted", "faint"] as const) {
            const ratio = contrastOf(colors[words], fill);
            if (ratio < 4.5) low.push(`${scheme} ${place}: ${words} on ${ground} ${ratio.toFixed(2)}`);
          }
    expect(low).toEqual([]);
  });

  test("a search field's hint keeps 4.5:1 on the field, whatever the system draws it on", () => {
    const low: string[] = [];
    for (const scheme of SCHEMES)
      for (const os of ["ios", "android"] as const) {
        const colors = appColors(scheme, os);
        for (const page of [colors.bg, colors.grouped]) {
          // The iPhone's stands on the system's fill over the page, on white over the grouped gray; Android's on its tone.
          const field = over(os === "android" ? colors.tonal : page === colors.bg ? colors.plate : colors.raised, page);
          const ratio = contrastOf(searchHint(colors, os), field);
          if (ratio < 4.5) low.push(`${scheme} ${os} on ${field}: ${ratio.toFixed(2)}`);
        }
      }
    expect(low).toEqual([]);
  });

  test("my bubble keeps the page's ink readable in the workspace's own color, whatever the workspace picked", () => {
    for (const scheme of SCHEMES)
      for (const accent of [null, "#e11d48", "#f59e0b", "#16a34a", "#2563eb", "#7c3aed", "#111111", "#fafafa"]) {
        const colors = withAccent(appColors(scheme), scheme, accent);
        expect([scheme, accent, contrastOf(colors.ink, colors.bubble) >= 7]).toEqual([scheme, accent, true]);
        // A tint off the page, never a block of the color itself.
        expect(colors.bubble).not.toBe(colors.bg);
        if (accent) expect(colors.bubble).not.toBe(accentPalette(accent)[scheme].agentSoft);
      }
  });

  test("a control's edge is 3:1 on the page", () => {
    for (const scheme of SCHEMES)
      for (const os of ["ios", "android"] as const) {
        const colors = appColors(scheme, os);
        expect([scheme, os, contrastOf(colors.outline, colors.bg) >= 3]).toEqual([scheme, os, true]);
      }
  });
});
