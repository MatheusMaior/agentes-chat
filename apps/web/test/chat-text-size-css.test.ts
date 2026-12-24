import { expect, test } from "bun:test";
import { builtCss, declarations, rules } from "./built-css";

const css = await builtCss();
const last = (selector: string, property: string) =>
  declarations(css, selector)
    .filter(([p]) => p === property)
    .at(-1)?.[1];

test("every look's words take the step: the reading line on a row, the tighter one in a bubble and in Compacta", () => {
  expect(last(".ac-msg__text", "font-size")).toBe("var(--msg-text)");
  expect(last(".ac-msg__text", "line-height")).toBe("var(--msg-line)");
  for (const look of ["bubbles", "compact"])
    expect(last(`[data-look="${look}"]`, "--msg-line")).toBe("var(--msg-line-tight)");
  // No look, row of mine or bubble sets a number of its own for the words.
  const fixed = rules(css).flatMap((r) =>
    r.selectors
      .filter((s) => /\.ac-msg__text(?![\w-])(\s+\.md)?$/.test(s) && !s.includes(".chat-look__"))
      .flatMap((s) =>
        r.declarations
          .filter(([p, v]) => (p === "font-size" || p === "line-height") && !v.includes("var(--msg-"))
          .map(([p, v]) => `${s} ${p}: ${v}`),
      ),
  );
  expect(fixed).toEqual([]);
});
