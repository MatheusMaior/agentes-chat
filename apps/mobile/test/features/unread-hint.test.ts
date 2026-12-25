import { describe, expect, test } from "bun:test";
import { scrollToReveal, unreadOutOfView } from "@agenteschat/client/lib/unread";
import { goesTo, PAST, pastEdges, sightNow } from "../../src/features/chats/unread-hint";

describe("the words over the list's edges while an unread conversation is out of sight", () => {
  const ROW = 76;
  // The third, the sixth and the fifteenth conversations are unread.
  const rows = [2, 5, 14].map((i) => ({ top: i * ROW, bottom: (i + 1) * ROW }));
  /** A phone 800 tall, its bars at the head and at the foot over the list, `lift` more of the foot's while it is whole. */
  const sight = (y: number, lift = 0) => sightNow(y, 800, { top: 100, bottom: 100 }, lift);

  test("stand at the edge a row is wholly past, at both with one each way, at none while a part of it shows", () => {
    expect(pastEdges(rows, null, sight(0))).toBe(PAST.below);
    expect(pastEdges(rows, null, sight(3 * ROW - 1))).toBe(PAST.below);
    expect(pastEdges(rows, null, sight(3 * ROW))).toBe(PAST.above | PAST.below);
    expect(pastEdges(rows, null, sight(14 * ROW))).toBe(PAST.above);
    expect(pastEdges([{ top: 0, bottom: ROW }], null, sight(0))).toBe(PAST.none);
    expect(pastEdges([], null, sight(0))).toBe(PAST.none);
  });

  test("at the foot they wait for the list's own words, which count the same, to be out of sight", () => {
    const words = { top: -44, bottom: 0 };
    expect(pastEdges(rows, words, sight(-300))).toBe(PAST.none);
    expect(pastEdges(rows, words, sight(-1))).toBe(PAST.none);
    expect(pastEdges(rows, words, sight(0))).toBe(PAST.below);
    // Under tall widgets the list's words are not in sight yet either.
    expect(pastEdges(rows, words, sight(-700))).toBe(PAST.below);
    expect(pastEdges(rows, { top: 700, bottom: 744 }, sight(3 * ROW))).toBe(PAST.above);
  });

  test("a row under the bar at the foot is out of sight, and in sight once the bar folds", () => {
    const last = [{ top: 580, bottom: 580 + ROW }];
    expect(pastEdges(last, null, sight(0, 40))).toBe(PAST.below);
    expect(pastEdges(last, null, sight(0))).toBe(PAST.none);
  });

  test("wherever the list is, they say what a press finds, and the press brings that row in whole", () => {
    for (let y = 0; y <= 15 * ROW; y += 7)
      for (const lift of [0, 40]) {
        const now = sight(y, lift);
        const found = unreadOutOfView(rows, now);
        expect(pastEdges(rows, null, now)).toBe((found.above ? PAST.above : 0) | (found.below ? PAST.below : 0));
        for (const row of [found.above, found.below]) {
          if (!row) continue;
          const there = sight(y + scrollToReveal(row, now), lift);
          expect(row.top).toBeGreaterThanOrEqual(there.top);
          expect(row.bottom).toBeLessThanOrEqual(there.bottom);
        }
      }
  });

  test("a press never takes the list past its ends, with the bars' room in its content or around it", () => {
    // Fifteen rows, the last one under the bar at the foot.
    const long = 15 * ROW;
    const around = { top: 100, bottom: 100, lead: 0 };
    expect(goesTo(400, 60, 800, long, around)).toBe(400 + 60 - 100);
    expect(goesTo(400, 900, 800, long, around)).toBe(long + 100 - 800);
    const inside = { top: 100, bottom: 100, lead: 100 };
    expect(goesTo(400, 60, 800, long + 200, inside)).toBe(460);
    expect(goesTo(400, 900, 800, long + 200, inside)).toBe(long + 200 - 800);
    // A row at the head of the list, under words a press needn't bring back.
    expect(goesTo(300, -500, 800, long, around)).toBe(-100);
    expect(goesTo(300, -500, 800, long + 200, inside)).toBe(0);
  });
});
