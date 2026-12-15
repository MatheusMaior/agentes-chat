import { expect, test } from "bun:test";
import { modesFor } from "./modes";

const ids = (tags: string[]) => modesFor(tags).map((m) => m.id);

test("every story gets the four modes; a tag adds its own, and only its own", () => {
  expect(ids([])).toEqual(["light-1280", "dark-1280", "light-390", "dark-390"]);
  expect(ids(["long-text"])).toEqual([...ids([]), "de-390"]);
  expect(ids(["mid-width"])).toEqual([...ids([]), "light-768", "light-1024"]);
  expect(ids(["mid-width", "long-text", "autodocs"])).toEqual([...ids([]), "de-390", "light-768", "light-1024"]);
  expect(ids(["mid-width", "one-theme"])).toEqual(["light-1280", "light-390", "light-768", "light-1024"]);
  expect(ids(["narrow", "long-text"])).toEqual([...ids([]), "de-390", "light-320"]);
  expect(ids(["phone-widths"])).toEqual([...ids([]), "light-320", "dark-320", "light-430", "dark-430"]);
  expect(ids(["narrow", "phone-widths"])).toEqual([...ids([]), "light-320", "dark-320", "light-430", "dark-430"]);
  // A fixed-size story is the same picture at every width.
  expect(ids(["mid-width", "fixed-size"])).toEqual(["light-1280", "dark-1280"]);
  expect(ids(["narrow", "fixed-size"])).toEqual(["light-1280", "dark-1280"]);
  expect(ids(["phone-widths", "fixed-size"])).toEqual(["light-1280", "dark-1280"]);
});

test("the narrowest phone is a phone: touch, twice the pixels, in light", () => {
  const [narrow] = modesFor(["narrow"]).slice(-1);
  expect(narrow).toEqual({
    id: "light-320",
    theme: "light",
    width: 320,
    height: 568,
    scale: 2,
    touch: true,
    locale: "en",
  });
});

test("the middle widths are desktop pages in light, each a size of its own", () => {
  const mid = modesFor(["mid-width"]).slice(-2);
  expect(mid.map(({ width, theme, scale, touch, locale }) => ({ width, theme, scale, touch, locale }))).toEqual([
    { width: 768, theme: "light", scale: 1, touch: false, locale: "en" },
    { width: 1024, theme: "light", scale: 1, touch: false, locale: "en" },
  ]);
  // The capture resizes the window when this part of a mode's id changes.
  const sizes = modesFor(["mid-width", "long-text"]).map((m) => m.id.replace(/^\w+-/, ""));
  expect(new Set(sizes)).toEqual(new Set(["1280", "390", "768", "1024"]));
});
