import { expect, test } from "bun:test";
import { builtCss, declarations, topLevel } from "./built-css";

const css = topLevel(
  await builtCss("src/styles.css", "src/components/notice-island.css", "src/components/request-card.css"),
);
const last = (selector: string, property: string) =>
  declarations(css, selector)
    .filter(([p]) => p === property)
    .at(-1)?.[1];

test("the inbox's times end at the card's edge on every row, the hover bar floating over the time", async () => {
  const inbox = await builtCss("src/pages/notifications.css");
  expect(inbox).toMatch(/\.nt-item:is\([^{]*\.is-cur[^{]*\.nt-tm\{visibility:hidden\}/);
});

test("a wiki folder's name stops short of the button beside its count", async () => {
  expect(await builtCss("src/pages/wiki.css")).toContain(".wiki-folder-row .wiki-row__t{margin-right:30px}");
});

test("an agent's answer choices grow with their text and wrap in the conversation and notifications", () => {
  const choice = ".rq__choice";
  const own = declarations(css, choice);
  expect(own.filter(([p, v]) => p === "height" && v !== "auto")).toEqual([]);
  expect(last(choice, "min-height")).toBeDefined();
  expect(last(choice, "white-space") ?? "normal").toBe("normal");
  expect([last(choice, "text-align"), last(choice, "overflow-wrap"), last(choice, "max-width")]).toEqual([
    "left",
    "anywhere",
    "100%",
  ]);
});

test("the island's open list keeps a max height and scrolls inside", () => {
  expect(last(".ni__list", "max-height")).toBeDefined();
  expect(last(".ni__list", "overflow")).toBe("auto");
});
