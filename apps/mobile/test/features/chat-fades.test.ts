import { expect, test } from "bun:test";
import { dockFade, jumpRise } from "../../src/features/chat/dock-height";
import { BAR_FADE, barFade, barFadeStops } from "../../src/ui/bar-fade";

test("the glass composer never paints over the conversation, including with a working line", () => {
  expect(dockFade({ lead: true, glass: true })).toBeNull();
  expect(dockFade({ lead: false, glass: true })).toBeNull();
});

test("solid fields keep their reach, and the working line stays clear", () => {
  expect(dockFade({ lead: true, glass: false })).toEqual({ top: -32, height: 48 });
  expect(dockFade({ lead: false, glass: false })).toEqual({ top: 0, height: 16 });
});

test("a pill over the field and the way back share a row: the circle never moves as the pill comes and goes", () => {
  // A finger's target on the iPhone and on Android (`TOUCH_OF`).
  for (const touch of [44, 48]) {
    const at = { touch, jump: 40, boxTop: 6, gap: 8 };
    // Its bottom edge over the field's top: the box's room under it, and with a pill the pill and its gap too.
    const alone = jumpRise({ ...at, pill: false }) + at.boxTop;
    const beside = jumpRise({ ...at, pill: true }) + at.boxTop + touch + at.gap;
    expect(beside).toBe(alone);
    // Its middle is the pill's.
    expect(beside + at.jump / 2).toBe(at.gap + touch / 2);
  }
});

test("what scrolls under the header is covered behind the whole of it and clear by the first row", () => {
  for (const bar of [32, 64, 103, 113, 116]) {
    const { band, hold } = barFade(bar);
    expect(hold * band).toBeCloseTo(bar);
    expect(band).toBe(bar + BAR_FADE);
    const { alphas, locations } = barFadeStops(hold);
    // Whole through the bar, nothing left at the end, and every step weaker than the one before it.
    expect(locations[1]).toBeCloseTo(hold);
    expect(alphas.slice(0, 2)).toEqual([1, 1]);
    expect(alphas.at(-1)).toBe(0);
    expect(locations.at(-1)).toBe(1);
    for (let i = 1; i < alphas.length; i++) {
      expect(alphas[i] as number).toBeLessThanOrEqual(alphas[i - 1] as number);
      expect(locations[i] as number).toBeGreaterThan(locations[i - 1] as number);
    }
  }
});

test("under a bar with a ground of its own only the way out is drawn", () => {
  const { band, hold } = barFade(0, 16);
  expect({ band, hold }).toEqual({ band: 16, hold: 0 });
  const { alphas, locations } = barFadeStops(hold);
  expect([alphas[0], alphas.at(-1)]).toEqual([1, 0]);
  expect([locations[0], locations.at(-1)]).toEqual([0, 1]);
});
