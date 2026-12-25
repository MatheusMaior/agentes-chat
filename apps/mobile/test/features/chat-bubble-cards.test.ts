import { expect, test } from "bun:test";
import {
  bareLineInset,
  bubbleFaceAt,
  CHAT_TEXT,
  CHAT_TEXT_MAX_SCALE,
  chatQuietOf,
  chatTitleOf,
  PAGE_TEXT,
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

test("a request's title and its quiet lines follow the words they stand among: a bubble's, or a page's larger ones", () => {
  // The default size of each look: 16 on 23 in bubbles, 17 on 26 on a page.
  expect([chatTitleOf(CHAT_TEXT.md), chatQuietOf(CHAT_TEXT.md)]).toEqual([
    { fontSize: 16, lineHeight: 21 },
    { fontSize: 15, lineHeight: 20 },
  ]);
  expect([chatTitleOf(PAGE_TEXT.md, true), chatQuietOf(PAGE_TEXT.md, true)]).toEqual([
    { fontSize: 17, lineHeight: 23 },
    { fontSize: 15, lineHeight: 21 },
  ]);
  // At every size a person picks, the title leads the quiet lines and never stands on a line looser than the words'.
  for (const [texts, page] of [
    [CHAT_TEXT, false],
    [PAGE_TEXT, true],
  ] as const)
    for (const text of Object.values(texts)) {
      const [title, quiet] = [chatTitleOf(text, page), chatQuietOf(text, page)];
      expect(title.fontSize).toBeGreaterThan(quiet.fontSize);
      expect(title.lineHeight).toBeLessThan(text.lineHeight);
      expect(quiet.lineHeight / quiet.fontSize).toBeGreaterThan(1.25);
    }
});
