import { expect, test } from "bun:test";
import { dockFade } from "../../src/features/chat/dock-height";
import { headerFade, LIST_TOP_GAP } from "../../src/features/chat/screen/who-logic";

test("the glass composer never paints over the conversation, including with a working line", () => {
  expect(dockFade({ lead: true, glass: true })).toBeNull();
  expect(dockFade({ lead: false, glass: true })).toBeNull();
});

test("solid fields keep their reach, and the working line stays clear", () => {
  expect(dockFade({ lead: true, glass: false })).toEqual({ top: -32, height: 48 });
  expect(dockFade({ lead: false, glass: false })).toEqual({ top: 0, height: 16 });
});

test("a thread covers scrolling messages behind the entire title and clears before the first row", () => {
  for (const [status, bar] of [
    [0, 32],
    [20, 64],
    [59, 103],
    [59, 113],
    [62, 116],
  ] as const) {
    const { band, hold } = headerFade(bar, status, true);
    expect(hold * band).toBeCloseTo(bar);
    expect(band).toBeGreaterThan(bar);
    expect(band).toBeLessThanOrEqual(bar + LIST_TOP_GAP);
  }
  expect(headerFade(0, 59, true)).toEqual({ band: 0, hold: 0 });
});

test("a conversation with portraits keeps its gradual blur through the name", () => {
  const { band, hold } = headerFade(147, 59, false);
  expect(hold * band).toBeCloseTo(59);
  expect(band).toBe(191);
});
