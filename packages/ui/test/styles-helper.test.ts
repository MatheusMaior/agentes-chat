import { afterEach, expect, test } from "bun:test";
import { applyStyles, seen, setupDom, styleOf } from "../testing";

setupDom();

let undo = () => {};
afterEach(() => undo());

test("a test that reads what a box's width decides fails until it says how wide the box is", () => {
  document.body.innerHTML = '<p class="fact"></p>';
  const fact = document.body.firstElementChild as Element;
  const css = ".fact { display: grid; color: red } @container row (max-width: 400px) { .fact { display: none } }";
  undo = applyStyles(css);
  expect(() => styleOf(fact, "display")).toThrow("@container row (max-width: 400px)");
  expect(styleOf(fact, "color")).toBe("red");
  undo();
  const shown = [400, 401].map((container) => {
    undo = applyStyles(css, { container });
    const display = styleOf(fact, "display");
    undo();
    return display;
  });
  expect(shown).toEqual(["none", "grid"]);
});

test("it fails as well for what a box's width decides through a variable, or on what the element inherits from", () => {
  document.body.innerHTML = '<div class="row"><p class="fact"><b></b></p></div>';
  const [row, fact, word] = [".row", ".fact", "b"].map((s) => document.querySelector(s)) as [Element, Element, Element];
  const box = (rule: string) => `@container row (max-width: 400px) { ${rule} }`;
  const reads = (css: string, el: Element, property: string) => {
    undo = applyStyles(css);
    try {
      return styleOf(el, property);
    } finally {
      undo();
    }
  };
  const waits = "depends on @container row (max-width: 400px)";
  const gap = ".row { --gap: 8px; --pad: calc(2 * var(--gap)) } .fact { padding: var(--pad); margin: 4px }";
  expect(() => reads(`${gap} ${box(".row { --gap: 4px }")}`, fact, "padding-top")).toThrow(waits);
  expect(() => reads(`${gap} ${box(".fact { --pad: 4px }")}`, fact, "padding-top")).toThrow(waits);
  // What isn't made of it, or is said nearer than the box says it, is sure.
  expect(reads(`${gap} ${box(".row { --gap: 4px }")}`, fact, "margin-top")).toBe("4px");
  expect(reads(`${gap} .fact { --pad: 2px } ${box(".row { --gap: 4px }")}`, fact, "padding-top")).toBe("2px");

  for (const [property, value] of [
    ["color", "red"],
    ["font-size", "12px"],
    ["line-height", "20px"],
  ] as const) {
    const says = (selector: string) => `${selector} { ${property}: ${value} }`;
    expect(() => reads(box(says(".row")), word, property)).toThrow(waits);
    expect(reads(`${says(".fact")} ${box(says(".row"))}`, word, property)).toBe(value);
  }
  // An element's own box is no other's.
  expect(reads(`.row { display: grid } ${box(".fact { display: none }")}`, row, "display")).toBe("grid");
});

test("what is faded to nothing, or nearly, is not seen, however it is written", () => {
  document.body.innerHTML = '<p class="fact"></p>';
  const fact = document.body.firstElementChild as Element;
  const shown = ["0", "0.0", "0%", "0.01", "1%", "0.4", "40%", "1"].filter((opacity) => {
    undo = applyStyles(`.fact { opacity: ${opacity} }`);
    const is = seen(fact);
    undo();
    return is;
  });
  expect(shown).toEqual(["0.4", "40%", "1"]);
});
