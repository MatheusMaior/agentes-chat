import { describe, expect, test } from "bun:test";
import { CHAT_RHYTHM, CHAT_STYLES } from "@agenteschat/client/lib/chat-look";
import { eventRowFrame, rowFrame } from "../../src/features/chat/logic";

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
});
