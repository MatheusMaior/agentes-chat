import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  BUBBLE_PART_CORNERS,
  BUBBLE_RADIUS,
  bubbleCorners,
  MESSAGE_CARD_CORNERS,
  MY_BUBBLE_CORNERS,
} from "../../src/features/shared/bubble-part";
import { corners, insetCorners, RADIUS } from "../../src/ui/radius";

test("the phone's corner scale is the design system's", () => {
  const tokens = readFileSync(join(import.meta.dir, "../../../../packages/ui/src/styles/tokens.css"), "utf8");
  const web = (name: string) => Number(tokens.match(new RegExp(`--radius-${name}: (\\d+)px;`))?.[1]);
  expect(Object.fromEntries(Object.keys(RADIUS).map((name) => [name, web(name)]))).toEqual({ ...RADIUS });
});

test("a shape names its four corners: a corner named earlier never wins over it", () => {
  // React Native draws a corner's own radius over `borderRadius`: a card whose base named its corners (14) kept them
  // under a later `borderRadius: 18`, and stood under the bubble with smaller corners than it.
  for (const shape of [MESSAGE_CARD_CORNERS, BUBBLE_PART_CORNERS, bubbleCorners("mid", false), MY_BUBBLE_CORNERS]) {
    expect(Object.keys(shape).sort()).toEqual([
      "borderBottomLeftRadius",
      "borderBottomRightRadius",
      "borderTopLeftRadius",
      "borderTopRightRadius",
    ]);
    expect("borderRadius" in shape).toBe(false);
  }
  // No bubble to join in the other looks: every corner as round as a bubble's.
  expect(MESSAGE_CARD_CORNERS).toEqual(corners(18, 18, 18, 18));
  // Mine on a page is one shape alone on its side, so every corner is as round.
  expect(new Set(Object.values(MY_BUBBLE_CORNERS)).size).toBe(1);
  expect(BUBBLE_PART_CORNERS).toEqual(bubbleCorners("solo", false));
  expect(insetCorners(BUBBLE_PART_CORNERS, 5)).toEqual(corners(13, 13, 13, 13));
});

test("only adjacent corners on the speaker's side tighten", () => {
  const big = RADIUS.xl;
  const small = RADIUS.sm;
  expect(BUBBLE_RADIUS).toBe(big);
  for (const mine of [false, true]) expect(bubbleCorners("solo", mine)).toEqual(corners(big, big, big, big));
  expect(bubbleCorners("start", false)).toEqual(corners(big, big, big, small));
  expect(bubbleCorners("mid", false)).toEqual(corners(small, big, big, small));
  expect(bubbleCorners("end", false)).toEqual(corners(small, big, big, big));
  expect(bubbleCorners("start", true)).toEqual(corners(big, big, small, big));
  expect(bubbleCorners("mid", true)).toEqual(corners(big, small, small, big));
  expect(bubbleCorners("end", true)).toEqual(corners(big, small, big, big));
});
