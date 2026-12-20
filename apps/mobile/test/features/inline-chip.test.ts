import { describe, expect, test } from "bun:test";
import { CHAT_TEXT } from "../../src/features/chat/logic";
import { CAPS_MIDDLE, inlineChipBox } from "../../src/ui/type-scale";

describe("a message's link in a message's words, on the phone", () => {
  test("its plate is the line's height, centred on the capitals' middle, in room no taller than the letters", () => {
    for (const text of Object.values(CHAT_TEXT)) {
      for (const k of [1, 1.3, 2]) {
        const box = inlineChipBox(text, k, 390);
        expect(box.height).toBe(text.lineHeight * k);
        // A line of any message holds it whole.
        expect(box.maxWidth).toBe(195);
        // A view in a line stands on the baseline: its middle is the capitals' when it is their height.
        expect(box.room / 2).toBeCloseTo(CAPS_MIDDLE * text.fontSize * k, 6);
        // Taller than the font's ascent, Android would push the line's baseline down under it.
        expect(box.room).toBeLessThan(text.fontSize * k);
      }
    }
  });
});
