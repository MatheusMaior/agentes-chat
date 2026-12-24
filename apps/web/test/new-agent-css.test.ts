import { expect, test } from "bun:test";
import { join } from "node:path";
import { atRule, declarations, rules, topLevel } from "./built-css";

const sheet = (file: string) => Bun.file(join(import.meta.dir, "../src", file)).text();

test("the chat's band fits an AI and four apps at 360px and at 300px, and scrolls sideways past that (ADR 0164)", async () => {
  const card = await sheet("components/new-agent/new-agent-card.css");
  const wide = atRule(card, "@container nac-band (max-width: 520px)");
  const narrow = atRule(card, "@container nac-band (max-width: 400px)");
  // A value in force at a width: the narrower block's over the wider one's.
  const px = (blocks: string[], selector: string, property: string) => {
    const found = blocks
      .flatMap((b) => declarations(b, selector))
      .filter(([p]) => p === property)
      .at(-1)?.[1];
    return Number.parseFloat(found ?? "NaN");
  };
  for (const [width, blocks] of [
    [360, [wide]],
    [300, [wide, narrow]],
  ] as const) {
    const room =
      px([...blocks], ".nac-band__path", "left") +
      px([...blocks], ".nac-band__path", "right") +
      5 * (px([...blocks], ".nac-band__trail", "width") + px([...blocks], ".nac-band__slot", "width"));
    expect(room).toBeLessThanOrEqual(width);
  }
  // Narrower still, the path scrolls and fades only at an edge with more past it.
  expect(declarations(wide, ".nac-band__path")).toContainEqual(["overflow-x", "auto"]);
  expect(declarations(wide, '.nac-band__path[data-fade-end="true"]')).toEqual([["--nac-band-fade-end", "24px"]]);
});

test("the step's head keeps its gap: the onboarding's unlayered head rule never reaches Criar agente", async () => {
  // layout.css is in a cascade layer and onboarding.css is not: an unscoped rule there wins whatever the selector.
  const onboarding = rules(await sheet("pages/onboarding.css")).flatMap((r) => r.selectors);
  expect(onboarding.filter((s) => s.includes(".onb__head") && !s.includes(".onb--rail"))).toEqual([]);
  const layout = topLevel(await sheet("layout.css"));
  expect(declarations(layout, ".newag .onb__head")).toEqual([["margin-bottom", "var(--space-6)"]]);
  // A section's label: 24 over, 8 under, centred with its ⓘ and its action (never on an icon's baseline).
  const sect = declarations(layout, ".newag__sect");
  expect(sect).toContainEqual(["margin", "var(--space-6) 0 var(--space-2)"]);
  expect(sect).toContainEqual(["align-items", "center"]);
});
