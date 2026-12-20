import { expect, test } from "bun:test";
import { atRule, builtCss, declarations } from "./built-css";

const last = (sheet: string, selector: string, property: string) =>
  declarations(sheet, selector)
    .filter(([p]) => p === property)
    .at(-1)?.[1];

test("what ships: under a finger the sign-in's small controls and a small select reach the touch target", async () => {
  const touch = atRule(await builtCss("src/styles.css", "src/components/auth.css"), "@media (pointer: coarse)");
  const grows = (selector: string) => {
    expect({ selector, content: last(touch, selector, "content") }).toEqual({ selector, content: '""' });
    expect(last(touch, selector, "inset")).toContain("--touch-target");
  };
  grows(":is(.auth__fix, .auth__quiet)::after");
  grows(":is(.auth__who-change, .auth__place-change, .auth__fine a)::after");
  grows(":is(.ac-select--sm .ac-select__trigger, .ac-date__trigger--sm)::after");
});
