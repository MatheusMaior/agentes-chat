import { expect, test } from "bun:test";
import { join } from "node:path";
import { declarations, topLevel } from "./built-css";

const SRC = join(import.meta.dir, "../src");
const sheet = async (file: string) => topLevel(await Bun.file(join(SRC, file)).text());

test("the take-control question stacks its buttons: take control, then Cancelar centered under it", async () => {
  expect(declarations(await sheet("components/browser/browser.css"), ".brw-dim__acts")).toEqual([
    ["display", "flex"],
    ["flex-direction", "column"],
    ["align-items", "center"],
    ["gap", "var(--space-1)"],
  ]);
});

test("a cover's card is opaque: the sky and the picture under it never show behind its words", async () => {
  const box = declarations(await sheet("components/browser/browser.css"), ".brw-dim__box");
  expect(box).toContainEqual(["background", "var(--raised)"]);
});

test("a card's last settings row is as deep under its control as above its title, over the card's foot", async () => {
  const css = topLevel(await Bun.file(join(SRC, "../../../packages/ui/src/styles/components.css")).text());
  // The rows reach the card's edges (`--card-pad`, and above and below the room it keeps there, `--card-py`) and the
  // card spaces its children by `--space-3`: over a foot the rows give that gap back, so the last row's own padding
  // is all that's under it.
  expect(declarations(css, ".ac-setrows")).toContainEqual([
    "margin",
    "calc(-1 * var(--card-py, var(--card-pad))) calc(-1 * var(--card-pad))",
  ]);
  expect(declarations(css, ".ac-setrows > .ac-setrow")).toContainEqual(["padding", "var(--row-py) var(--card-pad)"]);
  expect(declarations(css, ".ac-setrows:has(+ .ac-card__foot)")).toEqual([
    ["margin-bottom", "calc(-1 * var(--space-3))"],
  ]);
  const card = await Bun.file(join(SRC, "../../../packages/ui/src/styles/components.css")).text();
  expect(declarations(topLevel(card), ".ac-card")).toContainEqual(["gap", "var(--space-3)"]);
  expect(declarations(topLevel(card), ".ac-card__foot")).toContainEqual([
    "margin",
    "0 calc(0px - var(--card-pad, 16px)) calc(0px - var(--card-pad, 16px))",
  ]);
});
