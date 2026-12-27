import { expect, test } from "bun:test";
import { builtCss, declarations } from "./built-css";

const css = await builtCss();
const last = (selector: string, property: string) =>
  declarations(css, selector)
    .filter(([p]) => p === property)
    .at(-1)?.[1];

test("on a phone a reply's card starts where the name and the words under it do", () => {
  const gap = last(".channel__messages .ac-msg", "column-gap");
  expect(gap).toBeTruthy();
  expect(last(".channel__messages .ac-msg", "--reply-gap")).toBe(gap as string);
});
