import { describe, expect, test } from "bun:test";
import path from "node:path";
import { AGENT_COLORS } from "@agenteschat/ui";
import { gradientOf } from "@agenteschat/ui/agent/engine";
import { contrastRatio, mix } from "@agenteschat/ui/sky/math";
import { declarations } from "./built-css";

const ROOT = path.join(import.meta.dir, "../../..");
const sheet = (file: string) => Bun.file(path.join(ROOT, file)).text();
const last = (pairs: (readonly [string, string])[], property: string) => pairs.findLast(([p]) => p === property)?.[1];

/** The theme's tokens, light and dark, from the kit's sheet. */
async function themes() {
  const tokens = await sheet("packages/ui/src/styles/tokens.css");
  const block = (selector: string) => {
    const at = tokens.indexOf(selector);
    return tokens.slice(tokens.indexOf("{", at) + 1, tokens.indexOf("}", at));
  };
  const read = (text: string) =>
    Object.fromEntries(
      [...text.matchAll(/--([\w-]+):\s*(#[0-9a-f]{6});/gi)].map((m) => [m[1] as string, m[2] as string]),
    );
  return { light: read(block(':root,\n[data-theme="light"]')), dark: read(block('[data-theme="dark"] {')) };
}

/** `color-mix(in srgb, var(--a) N%, var(--b))` with these values. */
function colorMix(expr: string | undefined, vars: Record<string, string>) {
  const m = /^color-mix\(in srgb, var\(--([\w-]+)\) ([\d.]+)%, var\(--([\w-]+)\)\)$/.exec(expr ?? "");
  if (!m) throw new Error(`not a mix: ${expr}`);
  const [, a, pct, b] = m as unknown as [string, string, string, string];
  return mix(vars[b] as string, vars[a] as string, Number(pct) / 100);
}

describe("every item's words read on its fill", () => {
  test("4.5:1 in both themes, past and hovered, for every agent colour, a person's and a due date's", async () => {
    const css = await sheet("apps/web/src/pages/calendar.css");
    const base = declarations(css, ".cal-chip");
    const past = declarations(css, ".cal-chip[data-past]");
    const dark = declarations(css, '[data-theme="dark"] .cal-chip');
    const darkPast = declarations(css, '[data-theme="dark"] .cal-chip[data-past]');
    const t = await themes();
    // Presets (sky through the theme's own tokens, as `useAccent` gives them) and custom colours at every hue, the
    // darkest and the lightest the picker allows.
    const custom = [
      "#ff0000",
      "#ff8000",
      "#ffff00",
      "#80ff00",
      "#00ff00",
      "#00ff80",
      "#00ffff",
      "#0080ff",
      "#0000ff",
      "#8000ff",
      "#ff00ff",
      "#ff0080",
      "#7f7f7f",
      "#101010",
      "#f2f2f2",
      "#00008f",
    ];
    // Each owner's [deep, light] ends: what `useAccent` and the CSS give `--cal-accent` and `--cal-light`.
    type Ends = (v: Record<string, string>) => [string, string];
    const owners: { name: string; ends: Ends }[] = [
      { name: "sky", ends: (v) => [v.agent as string, v.agent2 as string] },
      { name: "person", ends: (v) => [v.ink2 as string, v.ink2 as string] },
      { name: "due date", ends: (v) => [v.warn as string, v.warn as string] },
      ...[...AGENT_COLORS.filter((c) => c !== "sky"), ...custom].map((c) => {
        const [top, bottom] = gradientOf(c);
        return { name: c, ends: () => [bottom, top] as [string, string] };
      }),
    ];
    const low: string[] = [];
    for (const [theme, tokens] of Object.entries(t)) {
      for (const owner of owners) {
        const [accent, light] = owner.ends(tokens);
        const vars: Record<string, string> = { ...tokens, "cal-accent": accent, "cal-light": light };
        const ink = (on: (readonly [string, string])[], fallback: (readonly [string, string])[]) =>
          colorMix(last(on, "--cal-ink") ?? last(fallback, "--cal-ink"), vars);
        const now = theme === "dark" ? ink(dark, base) : ink(base, base);
        const over = theme === "dark" ? ink(darkPast, past) : ink(past, past);
        const cases = [
          ["fill", now, colorMix(last(base, "--cal-fill"), vars)],
          ["hover", now, colorMix(last(base, "--cal-fill-on"), vars)],
          ["past", over, colorMix(last(past, "--cal-fill"), vars)],
          ["past hover", over, colorMix(last(past, "--cal-fill-on"), vars)],
        ] as const;
        for (const [state, words, fill] of cases) {
          const ratio = contrastRatio(words, fill);
          if (ratio < 4.5) low.push(`${theme} ${owner.name} ${state}: ${ratio.toFixed(2)}`);
        }
      }
    }
    expect(low).toEqual([]);
  });
});
