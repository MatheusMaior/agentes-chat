import { describe, expect, test } from "bun:test";
import { revealBy } from "../src/lib/reveal-in";

// The sidebar's list at a 1280 by 800 window in a call: from 160 to 490, the call's panel under it, a 40 px fade at its
// foot while more is below.
const column = { top: 160, bottom: 490 };
const room = { head: 0, foot: 40 };

describe("a call's tree in the sidebar", () => {
  test("under the fade at the list's foot: scrolled up just enough to show it whole", () => {
    const channel = { top: 360, bottom: 392 };
    const tree = { top: 392, bottom: 552 };
    expect(revealBy(column, tree, channel, room)).toBe(102);
  });

  test("already in sight: left where it is", () => {
    expect(revealBy(column, { top: 300, bottom: 440 }, { top: 268, bottom: 300 }, room)).toBe(0);
  });

  test("taller than the list: its channel's row stays at the top", () => {
    const channel = { top: 400, bottom: 432 };
    expect(revealBy(column, { top: 432, bottom: 900 }, channel, room)).toBe(240);
    expect(revealBy(column, { top: 432, bottom: 900 }, channel, { head: 24, foot: 40 })).toBe(216);
  });

  test("its channel's row already at the top: nothing to gain", () => {
    expect(revealBy(column, { top: 192, bottom: 900 }, { top: 150, bottom: 192 }, room)).toBe(0);
  });
});
