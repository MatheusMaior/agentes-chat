import { describe, expect, test } from "bun:test";

const css = (await Bun.file(new URL("../src/styles/components.css", import.meta.url).pathname).text()).replace(
  /\/\*[\s\S]*?\*\//g,
  "",
);
/** Every rule as [selector, body], at-rule blocks included. */
const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => [(m[1] ?? "").trim(), m[2] ?? ""] as const);

describe("MediaRow", () => {
  test("nothing puts the text in a column beside the face, but a list's row that is made for it (`--beside`)", () => {
    const beside = rules.filter(
      ([s, b]) =>
        /\.ac-mediarow__body\b/.test(s) &&
        !/\.ac-mediarow--beside\b/.test(s) &&
        /grid-(column|area)\s*:\s*(2|auto \/ 2)\b/.test(b),
    );
    expect(beside).toEqual([]);
  });

  test("it comes last in the kit's sheet, so a row it is mixed with (a list row, an option) takes its grid", () => {
    const last = css.lastIndexOf(".ac-mediarow {");
    for (const other of [".ac-list__row {", ".ac-option {", ".ac-faceline {"])
      expect(css.lastIndexOf(other)).toBeLessThan(last);
  });
});
