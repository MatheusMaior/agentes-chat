import { expect, test } from "bun:test";
import { firstArrival, firstCarouselWidth, settledSlide, slideDraws } from "../src/ui/picture-carousel";

test("a picture carousel opens at a screen's content width, never as an empty box waiting for its layout", () => {
  expect(firstCarouselWidth(390)).toBe(358);
  expect(firstCarouselWidth(320)).toBe(288);
  expect(firstCarouselWidth(10)).toBe(0);
});

test("a swipe settles on the nearest whole slide, inside the ends", () => {
  expect(settledSlide(0, 358, 91)).toBe(0);
  expect(settledSlide(358 * 4 + 120, 358, 91)).toBe(4);
  expect(settledSlide(358 * 4 + 200, 358, 91)).toBe(5);
  expect(settledSlide(358 * 95, 358, 91)).toBe(90);
  expect(settledSlide(-40, 358, 91)).toBe(0);
  expect(settledSlide(500, 0, 91)).toBe(0);
});

test("only the slide shown and its neighbours draw", () => {
  expect([0, 1, 2, 3, 4, 5].filter((i) => slideDraws(i, 3))).toEqual([2, 3, 4]);
  expect([0, 1, 2].filter((i) => slideDraws(i, 0))).toEqual([0, 1]);
});

test("a carousel opened before the one in use is known moves to it once, when it first arrives", () => {
  expect(firstArrival(null, "cafe")).toBe(true);
  expect(firstArrival(undefined, "cafe")).toBe(true);
  expect(firstArrival("cafe", "loft")).toBe(false);
  expect(firstArrival(null, null)).toBe(false);
});
