import { describe, expect, test } from "bun:test";
import { clippedHeight, LONG_MESSAGE } from "@agenteschat/client/lib/message-length";
import { keptHeightAfter, PAST_RULE } from "../../src/features/chat/kept-sizes";

/**
 * A long paragraph in `ClippedMessage`, as React Native lays it out: a text reads no taller than the room its box
 * gives it, so under a cap it measures the cap. `past`: how far past the rule the cap before the first measure stands.
 * Gives the height the row draws at on each layout.
 */
function paragraphLayouts(whole: number, past: number, layouts = 6): number[] {
  let kept = 0;
  const drawn: number[] = [];
  for (let i = 0; i < layouts; i++) {
    const shows = clippedHeight(kept);
    const unmeasured = kept === 0;
    const room = shows ?? (unmeasured ? LONG_MESSAGE.over + past : Number.POSITIVE_INFINITY);
    const measured = Math.min(whole, room);
    drawn.push(measured);
    kept = keptHeightAfter(kept, measured, shows !== null || unmeasured) ?? kept;
  }
  return drawn;
}

describe("a long message near the rule never flips between folded and whole", () => {
  test("whole, a measure is the truth; folded, it only raises the height", () => {
    expect(keptHeightAfter(530, 515, true)).toBeNull();
    expect(keptHeightAfter(530, 560, true)).toBe(560);
    expect(keptHeightAfter(530, 515, false)).toBe(515);
    expect(keptHeightAfter(0, 400, true)).toBe(400);
    expect(keptHeightAfter(400, 400, false)).toBeNull();
    expect(keptHeightAfter(400, Number.NaN, false)).toBeNull();
  });
});

describe("a long paragraph is cut from its first measure, never drawn whole on the way", () => {
  test("under a cap a point past the rule, it reads over the rule and folds once", () => {
    const drawn = paragraphLayouts(LONG_MESSAGE.over * 2, PAST_RULE);
    expect(PAST_RULE).toBeGreaterThan(0);
    expect(Math.max(...drawn)).toBe(LONG_MESSAGE.over + PAST_RULE);
    expect(drawn.slice(1).every((h) => h === LONG_MESSAGE.shows)).toBe(true);
  });
});
