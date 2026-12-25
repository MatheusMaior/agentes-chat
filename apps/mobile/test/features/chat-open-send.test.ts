import { expect, test } from "bun:test";
import { openingDockHeight, rememberDockHeight } from "../../src/features/chat/dock-height";
import { placingEnd, REACH_LAST, REACH_SETTLED, reachOf } from "../../src/features/chat/screen/reach";
import { followAtEnd, listRevealMs, scrollMotion } from "../../src/features/chat/scroll";

test("a conversation opens with the dock's room known before the list places its end", () => {
  // The height laid out last, or a one-line composer over the home indicator before any.
  expect(openingDockHeight(89)).toBe(89);
  rememberDockHeight(0);
  expect(openingDockHeight(89)).toBe(89);
  rememberDockHeight(121);
  expect(openingDockHeight(89)).toBe(121);
  // A request over the field is this conversation's own: the next one opens with the room of a dock that has none.
  rememberDockHeight(286, 1, "asked");
  expect(openingDockHeight(89)).toBe(121);
  expect(openingDockHeight(89, false, "other")).toBe(121);
  // Opened again it has that room from the start, and once nothing waits in it the room of any other.
  expect(openingDockHeight(89, false, "asked")).toBe(286);
  rememberDockHeight(121, 0, "asked");
  expect(openingDockHeight(89, false, "asked")).toBe(121);
  // Peeked at from the list there is no composer to leave room for, whatever was laid out last.
  expect(openingDockHeight(89, true)).toBe(0);
  // The list's end starts there too, and the list is told as it mounts (the keyboard list's own report is a round trip
  // from the UI thread that landed after the list said it was placed: Legend List #586).
});

test("words in place before the page moves are there at once; later they come in softly, never with less motion", () => {
  expect(listRevealMs(scrollMotion(false), 20)).toBe(0);
  expect(listRevealMs(scrollMotion(false), 120)).toBeGreaterThan(0);
  expect(listRevealMs(scrollMotion(true), 120)).toBe(0);
});

test("sending and following the end share the motion setting and never pull a reader out of history", () => {
  for (const reduced of [false, true]) {
    const movement = scrollMotion(reduced);
    expect(movement.animated).toBe(!reduced);
    expect(scrollMotion(reduced)).toBe(movement);
    expect(followAtEnd(movement, false, false)).toBe(movement);
    expect(followAtEnd(movement, true, false)).toBe(false);
    expect(followAtEnd(movement, false, true)).toBe(false);
    expect(followAtEnd(movement, true, true)).toBe(false);
  }
});

test("measuring the opening page keeps the tail still without interrupting sends or following an unread line", () => {
  const movement = scrollMotion(false);
  for (const step of [0, REACH_LAST - 1, REACH_LAST]) {
    const measuring = placingEnd(step, "last", "last", 0);
    expect(measuring).toBe(true);
    expect(followAtEnd(movement, false, false, measuring)).toBe(scrollMotion(true));
    expect(followAtEnd(movement, true, false, measuring)).toBe(false);
    expect(followAtEnd(movement, false, true, measuring)).toBe(false);
    expect(placingEnd(step, undefined, undefined, 0)).toBe(false);
    expect(placingEnd(step, undefined, "last", 0)).toBe(false);
    expect(placingEnd(step, "last", "next", 0)).toBe(false);
    expect(placingEnd(step, "last", "last", 1)).toBe(false);
  }
  const placed = placingEnd(REACH_SETTLED, "last", "last", 0);
  expect(placed).toBe(false);
  expect(followAtEnd(movement, false, false, placed)).toBe(movement);
  expect(followAtEnd(scrollMotion(true), false, false, placed)).toBe(scrollMotion(true));
});

test("the last expansion measures another screen before restoring animated follow", () => {
  const following = (step: number) =>
    followAtEnd(scrollMotion(false), false, false, placingEnd(step, "last", "last", 0));
  expect(reachOf(REACH_LAST - 1, 874)).toBe(437);
  expect(reachOf(REACH_LAST, 874)).toBe(874);
  expect(following(REACH_LAST)).toBe(scrollMotion(true));
  expect(reachOf(REACH_SETTLED, 874)).toBe(874);
  expect(following(REACH_SETTLED)).toBe(scrollMotion(false));
});
