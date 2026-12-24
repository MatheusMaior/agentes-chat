import { expect, test } from "bun:test";
import { builtCss, declarations, rules, topLevel } from "./built-css";
import { countBy } from "./jsx-scan";
import { cssText, files, ratchet } from "./ratchet";

const css = await builtCss("src/styles.css", "src/pages/routines.css", "src/components/plan-usage.css");
const top = topLevel(css);
const last = (sheet: string, selector: string, property: string) =>
  declarations(sheet, selector)
    .filter(([p]) => p === property)
    .at(-1)?.[1];

test("a text field of several lines in a settings row keeps its rows: the row's one-line control height spares it", () => {
  expect(last(top, "textarea.ac-input", "height")).toBe("auto");
  // What a rule in a settings row gives a height to, a textarea (`textarea`, or an `.ac-input` not kept to inputs).
  const squeezes = (selector: string) => {
    const inRow = selector.slice(selector.indexOf(".ac-setrow"));
    return (
      /(^|[^\w-])textarea\b/.test(inRow.replaceAll(":not(textarea)", "")) ||
      /\.ac-input(?![\w-])(?!:not\(textarea\))/.test(inRow)
    );
  };
  const squeezed = rules(css).flatMap((rule) =>
    rule.declarations.some(([p]) => p === "height" || p === "block-size")
      ? rule.selectors.filter((s) => s.includes(".ac-setrow") && squeezes(s))
      : [],
  );
  expect(squeezed).toEqual([]);
});

/*
 * Meaning wraps, it isn't cut (G16): `text-overflow: ellipsis` is for a message's preview, a path in code and the like.
 * Held at today's count per sheet (`ratchets/`): a sheet can lose a cut, never gain one.
 */
test("a cut with an ellipsis only goes away", () => {
  const sheets = [
    ...files("apps/web/src/**/*.css"),
    ...files("apps/desktop/src/**/*.css"),
    ...files("packages/ui/src/styles/*.css"),
  ];
  const cuts = countBy(sheets, cssText, (css) => css.match(/text-overflow\s*:\s*ellipsis/g)?.length ?? 0);
  expect(ratchet("ellipsis", cuts)).toEqual([]);
});
