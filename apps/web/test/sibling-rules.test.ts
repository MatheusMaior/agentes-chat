import { expect, test } from "bun:test";
import { cssText, files } from "./ratchet";

/** Without what only narrows it: a class inside `:not()` or `:has()` never says which element a rule starts from. */
const bare = (compound: string) => {
  let left = compound;
  for (let was = ""; was !== left; ) {
    was = left;
    left = left.replace(/:(?:not|has)\((?:[^()]|\([^()]*\))*\)/g, "");
  }
  return left;
};

/** The compound that ends at `end` (going back) or starts at it (going on), brackets whole. */
const compound = (selector: string, from: number, step: 1 | -1) => {
  const [opens, closes] = step === 1 ? ["([", ")]"] : [")]", "(["];
  let depth = 0;
  let i = from;
  while (/\s/.test(selector[i] ?? "")) i += step;
  const start = i;
  for (; i >= 0 && i < selector.length; i += step) {
    const c = selector[i] as string;
    if (opens.includes(c)) depth++;
    else if (closes.includes(c)) {
      if (depth === 0) break;
      depth--;
    } else if (depth === 0 && /[\s>+~,]/.test(c)) break;
  }
  return step === 1 ? selector.slice(start, i) : selector.slice(i + 1, start + 1);
};

/** Each `X + Y` and `X ~ Y` in which neither side names a class, an id, an attribute or, for `Y`, a tag other
 * than the two everything is made of (a `div`, a `span`). */
export const unanchored = (css: string) =>
  [...css.matchAll(/([^{};]+)\{/g)]
    .map((rule) => (rule[1] ?? "").trim())
    .filter((selector) => !selector.startsWith("@"))
    .filter((selector) =>
      [...selector.matchAll(/[+~](?!=)/g)].some(({ index }) => {
        const before = compound(selector, index - 1, -1);
        const after = compound(selector, index + 1, 1);
        // `:nth-child(n + 3)`: a sum, not a sibling. `:has(+ …)`: it starts from the element that holds it.
        if (before === "" || /^\d+$/.test(after)) return false;
        return (
          ![bare(before), bare(after)].some((side) => /[.#[]/.test(side)) && !/^(?!(?:div|span)\b)[a-z]/i.test(after)
        );
      }),
    );

test("the check tells a sibling rule that starts anywhere from one that names where it starts", () => {
  const costly = [
    ".a > * + * {}",
    ".a b + * {}",
    ".a > :not(.b) ~ :not(.b) {}",
    ".a > * + *::before {}",
    ".a > div + div {}",
  ];
  const sound = [".a > .b + * {}", ".a > :where(:not(:first-child)) {}", ".a li + li {}", ".a > :nth-child(n + 3) {}"];
  expect(costly.map((css) => unanchored(css).length)).toEqual([1, 1, 1, 1, 1]);
  expect(sound.map((css) => unanchored(css).length)).toEqual([0, 0, 0, 0]);
});

/**
 * Every menu, dialog and card puts Radix's focus guard first in the body. A rule for "any element after any element"
 * then makes the browser work out the style of the whole page again, however few elements it can ever match. For "every
 * child but the first" write `> :where(:not(:first-child))`.
 */
test("no rule makes the page restyle whole when something opens", () => {
  const sheets = ["apps/web", "apps/desktop", "packages/ui"].flatMap((home) => files(`${home}/src/**/*.css`));
  expect(sheets.length).toBeGreaterThan(50);
  expect(sheets.flatMap((path) => unanchored(cssText(path)).map((selector) => `${path}: ${selector}`))).toEqual([]);
});
