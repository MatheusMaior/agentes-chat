import { describe, expect, test } from "bun:test";
import { CHAT_RHYTHM, CHAT_STYLES } from "@agenteschat/client/lib/chat-look";
import { eventRowFrame, isPage, rhythmOf, rowFrame, rowGapOf } from "../../src/features/chat/logic";

describe("one rhythm, the web's numbers (chat-rhythm-css.test.ts holds them to the sheet)", () => {
  test("from what shows to what shows: a row gives its plate's room back, whatever stands next to it", () => {
    for (const style of CHAT_STYLES) {
      const { part, turn, block } = CHAT_RHYTHM[style];
      for (const gap of [part, turn]) {
        const above = rowFrame(block, turn);
        const row = rowFrame(block, gap);
        // Row under a row: the plate under the first, its given-back room, the second's top and its plate.
        expect(above.paddingVertical + above.marginBottom + row.marginTop + row.paddingVertical).toBe(gap);
        // Row under a line, which has no plate.
        expect(row.marginTop + row.paddingVertical).toBe(gap);
        // A line under a row, at `gap`: the row ends on what shows.
        expect(above.paddingVertical + above.marginBottom).toBe(0);
      }
    }
  });

  test("a standalone event and its actions centre on the conversation, clear of both edges", () => {
    for (const style of CHAT_STYLES) {
      const { turn, part } = CHAT_RHYTHM[style];
      for (const gap of [turn, part]) {
        expect(eventRowFrame(gap)).toEqual({ paddingHorizontal: 16, marginTop: gap });
      }
      for (const kind of ["summary", "card"] as const) {
        expect(eventRowFrame(turn, kind).marginTop).toBe(turn);
        expect(eventRowFrame(part, kind)).toEqual({ paddingHorizontal: 16, marginTop: 8 });
      }
    }
  });

  test("a page has a rhythm of its own: the air says where a turn ends, my bubbles stand close, the rest keep the web's", () => {
    for (const style of CHAT_STYLES) {
      const rhythm = rhythmOf(style);
      const gap = (grouped: boolean, mine = false, card = false) => rowGapOf(style, { grouped, card, mine });
      expect(gap(false)).toBe(rhythm.turn);
      if (!isPage(style)) {
        expect(rhythm).toEqual(CHAT_RHYTHM[style]);
        continue;
      }
      // Between speakers at least twice what stands inside a turn: with no frame around the words, air is the frame.
      expect(rhythm.turn).toBeGreaterThanOrEqual(2 * gap(true));
      expect(rhythm.turn).toBeGreaterThanOrEqual(2 * rhythm.part);
      expect(rhythm.turn).toBeGreaterThanOrEqual(2 * rhythm.card);
      // Two of mine in a row are one thing said in parts. A card of mine keeps a card's room.
      expect(gap(true, true)).toBeLessThan(gap(true));
      expect(gap(true, true, true)).toBe(gap(true));
    }
  });
});
