import { expect, test } from "bun:test";
import { builtCss, declarations, topLevel } from "./built-css";

const built = await builtCss("src/styles.css", "src/components/no-ai.css", "src/components/computer/computer.css");
const css = topLevel(built);
const last = (selector: string, property: string) =>
  declarations(css, selector)
    .filter(([p]) => p === property)
    .at(-1)?.[1];

test("boxes holding buttons take their corner from them: the button's plus the room around it", () => {
  expect(last(".ac-toast", "border-radius")).toBe("calc(var(--control-r-sm) + var(--toast-pad))");
  expect(last(".ac-notice", "border-radius")).toBe("calc(var(--control-r-sm) + var(--space-2))");
  expect(last(".cmp-banner", "border-radius")).toBe("calc(var(--control-r-sm) + 10px)");
  // The toast's × sits 4 from its side and 12 from its top: no plate there can follow the corner.
  expect(last(".ac-toast>.ac-toast__close:hover", "background")).toBe("0 0");
});
