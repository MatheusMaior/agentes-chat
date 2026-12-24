import { expect, test } from "bun:test";
import {
  bareLineInset,
  bubbleFaceAt,
  CHAT_TEXT,
  CHAT_TEXT_MAX_SCALE,
  chatTitleOf,
  workCardTop,
} from "../../src/features/chat/logic";

test("Stop stays on the first line with a full iOS and Android target across all chat text sizes", () => {
  for (const text of Object.values(CHAT_TEXT)) {
    for (const scale of [0.85, 1, 1.3, CHAT_TEXT_MAX_SCALE]) {
      const line = chatTitleOf(text).lineHeight * scale;
      for (const pad of [10, 12]) {
        for (const target of [44, 48]) {
          const top = workCardTop(line, pad, target);
          expect(top.title + line / 2).toBeCloseTo(top.stop + target / 2);
          expect(top.title).toBeGreaterThanOrEqual(pad - 0.001);
          expect(top.stop).toBeGreaterThanOrEqual(0);
        }
        expect(workCardTop(line, pad, 0).title).toBeCloseTo(pad);
      }
    }
  }
});

test("in bubbles, a stopped reply's line with no bubble behind it starts where the name does", () => {
  const bubbleX = 14;
  // In the face's lane, alone in its turn or not: on the bubbles' words' edge, a grouped row's (no name over it) too.
  for (const run of ["solo", "start", "end"] as const) expect(bareLineInset(bubbleFaceAt(run), bubbleX)).toBe(bubbleX);
  // No bubbles, or no faces: the words' edge itself.
  expect(bareLineInset(null, bubbleX)).toBe(0);
});
